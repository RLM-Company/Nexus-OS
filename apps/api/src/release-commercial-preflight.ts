import { parseEntitlementPolicy, planAllowsRoute } from "./account-settings/entitlements.js";
import { parseSpendPolicy, quoteSpend, type SpendMeter } from "./account-settings/spend-policy.js";
import { parsePayOffers } from "./pay-fulfillment.js";
import { parseFinanceAdmins } from "./finance-control-routes.js";
import { parseLegalDocuments, parseSecurityAdmins } from "./security-legal-routes.js";

const meters = [
  "model_tokens",
  "media:image",
  "media:speech",
  "media:transcription",
  "media:sfx",
  "media:music",
  "media:video"
] as const;
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("PRELAUNCH_CONFIG_INVALID");
  return value as Record<string, unknown>;
};
const text = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && value === value.trim();
const serialized = (value: unknown) => (value === undefined ? undefined : JSON.stringify(value));

/** Offline preflight of an operator-supplied configuration proposal. Reuses
 * production parsers and quote calculation, without creating accounts,
 * reservations, payments, provider connections or changing environment.
 */
export function assessCommercialProposal(raw: unknown, now = Date.now()) {
  const input = record(raw);
  if (
    Object.keys(input).some(
      (key) =>
        ![
          "entitlements",
          "spend",
          "offers",
          "finance_admins",
          "security_admins",
          "legal_documents",
          "routes"
        ].includes(key)
    ) ||
    !Number.isFinite(now) ||
    !Array.isArray(input.routes) ||
    input.routes.length > 128
  )
    throw Error("PRELAUNCH_CONFIG_INVALID");
  const entitlement = parseEntitlementPolicy(serialized(input.entitlements));
  const spend = parseSpendPolicy(serialized(input.spend));
  const offers = parsePayOffers(serialized(input.offers), entitlement);
  const finance = parseFinanceAdmins(serialized(input.finance_admins));
  const security = parseSecurityAdmins(serialized(input.security_admins));
  const documents = parseLegalDocuments(serialized(input.legal_documents));
  const blockers: string[] = [];
  if (!entitlement) blockers.push("ENTITLEMENT_POLICY_MISSING");
  if (!spend) blockers.push("SPEND_POLICY_MISSING");
  if (!finance.length) blockers.push("FINANCE_ADMINS_MISSING");
  if (!security.length) blockers.push("SECURITY_ADMINS_MISSING");
  if (documents.length !== 2) blockers.push("LEGAL_TEXTS_MISSING");
  if (!input.routes.length) blockers.push("ROUTE_SCOPE_MISSING");
  const seen = new Set<string>();
  const routes = input.routes.map((value: unknown, index: number) => {
    const row = record(value);
    if (
      Object.keys(row).length !== 4 ||
      !text(row.provider, 128) ||
      !text(row.model, 200) ||
      !meters.includes(row.meter as SpendMeter) ||
      typeof row.max_units !== "number" ||
      !Number.isSafeInteger(row.max_units) ||
      row.max_units < 1 ||
      row.max_units > 2_000_000_000
    )
      throw Error("PRELAUNCH_ROUTE_INVALID");
    const meter = row.meter as SpendMeter;
    const key = JSON.stringify([row.provider, row.model, meter]);
    if (seen.has(key)) throw Error("PRELAUNCH_ROUTE_DUPLICATE");
    seen.add(key);
    const plan = entitlement?.plans.find((item) => item.code === entitlement.default_plan);
    const limit = plan?.limits.find((item) => item.meter === meter);
    const defaultPlanAllows =
      !!plan &&
      !!limit &&
      planAllowsRoute(plan, { provider: row.provider, model: row.model, meter }) &&
      row.max_units <= limit.daily &&
      row.max_units <= limit.monthly &&
      (limit.five_hour === undefined || row.max_units <= limit.five_hour) &&
      (limit.weekly === undefined || row.max_units <= limit.weekly);
    let quote: number | null = null;
    if (spend) {
      try {
        quote = quoteSpend(
          spend,
          { provider: row.provider, model: row.model, meter, units: row.max_units },
          now
        ).ceiling_micros;
      } catch {
        // Missing or expired price is not free usage.
      }
    }
    const bounded =
      quote !== null &&
      !!spend &&
      quote <= spend.run_limit_micros &&
      quote <= spend.owner_limit_micros &&
      quote <= spend.global_limit_micros;
    if (!defaultPlanAllows || !bounded) blockers.push("ROUTE_" + index + "_NOT_BOUNDED");
    return { index, meter, default_plan_allows: defaultPlanAllows, quote_within_limits: bounded };
  });
  return {
    format: "kosmora.commercial-proposal.v1",
    plan_count: entitlement?.plans.length ?? 0,
    offer_count: offers?.length ?? 0,
    finance_admin_count: finance.length,
    security_admin_count: security.length,
    legal_document_count: documents.length,
    currency: spend?.currency ?? null,
    routes,
    blockers,
    configuration_checks_passed: blockers.length === 0,
    merchant_live_verified: false,
    provider_invoice_reconciled: false,
    administrator_accounts_verified: false,
    legal_review_verified: false,
    deployment_authorized: false
  };
}
