import { expect, it } from "vitest";
import { assessCommercialProposal } from "../src/release-commercial-preflight.js";

const now = Date.parse("2026-12-13T12:00:00Z");
const fixture = () => ({
  entitlements: {
    default_plan: "fixture",
    plans: [
      {
        code: "fixture",
        version: 1,
        limits: [{ meter: "model_tokens", daily: 10000, monthly: 50000 }]
      }
    ]
  },
  spend: {
    currency: "RUB",
    global_limit_micros: 10000,
    owner_limit_micros: 5000,
    run_limit_micros: 1000,
    rates: [
      {
        provider: "fixture-provider",
        model: "fixture-model",
        meter: "model_tokens",
        rate_micros: 100000,
        verified_at: "2026-12-01T00:00:00Z",
        valid_until: "2027-01-01T00:00:00Z",
        reference: "fixture-reference"
      }
    ]
  },
  offers: [{ code: "fixture-offer", amount_minor: 100, kind: "term", days: 7, plan: "fixture" }],
  finance_admins: ["fixture-a", "fixture-b"],
  security_admins: ["fixture-a"],
  legal_documents: [
    { kind: "terms", version: "draft", text: "Synthetic terms" },
    { kind: "privacy_notice", version: "draft", text: "Synthetic privacy notice" }
  ],
  routes: [
    { provider: "fixture-provider", model: "fixture-model", meter: "model_tokens", max_units: 1000 }
  ]
});

it("checks existing policy parsers and exact quotes without echoing private configuration", () => {
  const report = assessCommercialProposal(fixture(), now);
  expect(report.configuration_checks_passed).toBe(true);
  expect(report.offer_count).toBe(1);
  expect(report.routes[0]).toMatchObject({
    default_plan_allows: true,
    quote_within_limits: true
  });
  expect(report.deployment_authorized).toBe(false);
  expect(report.administrator_accounts_verified).toBe(false);
  expect(JSON.stringify(report)).not.toContain("fixture-provider");
  expect(JSON.stringify(report)).not.toContain("fixture-a");
  expect(JSON.stringify(report)).not.toContain("Synthetic terms");
});

it("does not treat an omitted, expired or unbounded route as free", () => {
  const input = fixture();
  expect(assessCommercialProposal({ routes: [] }, now).configuration_checks_passed).toBe(false);
  input.routes[0]!.model = "unpriced";
  expect(assessCommercialProposal(input, now).configuration_checks_passed).toBe(false);
  input.routes[0]!.model = "fixture-model";
  expect(
    assessCommercialProposal(input, Date.parse("2027-01-01T00:00:00Z")).configuration_checks_passed
  ).toBe(false);
  input.routes[0]!.max_units = 20000;
  expect(assessCommercialProposal(input, now).configuration_checks_passed).toBe(false);
});

it("rejects duplicate administrators, invalid offers, unexpected keys and duplicate routes", () => {
  const input = fixture();
  expect(() => assessCommercialProposal({ ...input, finance_admins: ["a", "a"] }, now)).toThrow();
  expect(() =>
    assessCommercialProposal({ ...input, offers: [{ ...input.offers[0], plan: "missing" }] }, now)
  ).toThrow();
  expect(() => assessCommercialProposal({ ...input, unexpected: true }, now)).toThrow();
  expect(() =>
    assessCommercialProposal({ ...input, routes: [...input.routes, ...input.routes] }, now)
  ).toThrow("PRELAUNCH_ROUTE_DUPLICATE");
});

it("preflight rejects a proposed operation exceeding either rolling window", () => {
  const input = fixture();
  const original = input.entitlements.plans[0]!.limits[0]!;
  const limit = { ...original, five_hour: 500, weekly: 5000 };
  const proposed = {
    ...input,
    entitlements: {
      ...input.entitlements,
      plans: [{ ...input.entitlements.plans[0], limits: [limit] }]
    }
  };
  expect(assessCommercialProposal(proposed, now).configuration_checks_passed).toBe(false);
});

it("does not approve a priced route excluded by the default tariff", () => {
  const input = fixture();
  const plan = input.entitlements.plans[0]!;
  expect(
    assessCommercialProposal(
      {
        ...input,
        entitlements: { ...input.entitlements, plans: [{ ...plan, routes: [] }] }
      },
      now
    ).configuration_checks_passed
  ).toBe(false);
});
