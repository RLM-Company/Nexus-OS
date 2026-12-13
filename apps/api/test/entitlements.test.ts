import { afterEach, expect, it, vi } from "vitest";
import { openDatabase, runMigrations } from "@cosmora/db";
import { AccountStore, QuotaExceededError } from "../src/account-settings/account-store.js";
import {
  entitlementCatalog,
  entitlementNotices,
  entitlementTimeline,
  entitlementStatus,
  grantPlanTerm,
  grantTokenCredits,
  parseEntitlementPolicy,
  previewEntitlement
} from "../src/account-settings/entitlements.js";

const dbs: ReturnType<typeof openDatabase>[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const db of dbs.splice(0)) db.close();
});
const config = {
  default_plan: "base",
  plans: [
    {
      code: "base",
      version: 1,
      limits: [{ meter: "model_tokens", daily: 60, monthly: 80 }]
    },
    {
      code: "extended",
      version: 1,
      limits: [
        { meter: "model_tokens", daily: 100, monthly: 300 },
        { meter: "media:image", daily: 1, monthly: 2 }
      ]
    }
  ]
};
const fixture = async () => {
  const db = openDatabase(":memory:");
  dbs.push(db);
  await runMigrations(db);
  const policy = parseEntitlementPolicy(JSON.stringify(config))!;
  const account = new AccountStore(db.sqlite, null, null, policy);
  return { db, policy, account };
};

it("enforces UTC day and month allowances and consumes only excess monthly token credits", async () => {
  const { db, policy, account } = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  grantTokenCredits(db.sqlite, "a", "fixture-credit", 40);
  grantTokenCredits(db.sqlite, "a", "fixture-credit", 40);
  expect(() => grantTokenCredits(db.sqlite, "b", "fixture-credit", 40)).toThrow(
    "CREDIT_GRANT_CONFLICT"
  );
  account.reserve("a", "r1", 0, 60, "main", "p", "mock", "m");
  expect(() => account.reserve("a", "r2", 0, 1, "main", "p", "mock", "m")).toThrow(
    QuotaExceededError
  );
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
  account.reserve("a", "r2", 0, 40, "main", "p", "mock", "m");
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({
    credits: { granted: 40, consumed: 20, available: 20 },
    limits: [{ daily_remaining: 20, monthly_remaining: 0 }]
  });
  expect(() => account.reserve("a", "r2", 0, 40, "main", "p", "mock", "m")).toThrow(
    QuotaExceededError
  );
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({
    credits: { available: 20 },
    limits: [{ daily_remaining: 60, monthly_remaining: 80 }]
  });
  expect(entitlementStatus(db.sqlite, "b", policy)).toMatchObject({
    credits: { available: 0 }
  });
});

it("freezes an issued plan revision, rejects overlapping terms and reverts on expiry", async () => {
  const { db, policy, account } = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  const term = {
    owner: "a",
    source: "fixture-term-1",
    plan: "extended",
    startsAt: "2026-12-01T00:00:00.000Z",
    endsAt: "2027-01-01T00:00:00.000Z"
  };
  grantPlanTerm(db.sqlite, policy, term);
  grantPlanTerm(db.sqlite, policy, term);
  expect(() => grantPlanTerm(db.sqlite, policy, { ...term, source: "other" })).toThrow(
    "PLAN_TERM_OVERLAP"
  );
  grantPlanTerm(db.sqlite, policy, {
    ...term,
    source: "fixture-term-2",
    plan: "base",
    startsAt: term.endsAt,
    endsAt: "2027-02-01T00:00:00.000Z"
  });
  account.reserve("a", "image-1", 0, 200000, "main", "p", "mock", "m", "media:image");
  expect(() =>
    account.reserve("a", "image-2", 0, 200000, "main", "p", "mock", "m", "media:image")
  ).toThrow(QuotaExceededError);
  const changed = parseEntitlementPolicy(
    JSON.stringify({
      ...config,
      plans: [config.plans[0], { code: "extended", version: 2, limits: [] }]
    })
  )!;
  expect(entitlementStatus(db.sqlite, "a", changed)).toMatchObject({
    plan_code: "extended",
    plan_version: 1
  });
  vi.setSystemTime(new Date("2027-01-01T00:00:00Z"));
  expect(entitlementStatus(db.sqlite, "a", changed)).toMatchObject({
    plan_code: "base",
    automatic_renewal: false
  });
  expect(() =>
    account.reserve("a", "image-3", 0, 200000, "main", "p", "mock", "m", "media:image")
  ).toThrow(QuotaExceededError);
});

it("rolls back plan consumption when monetary admission rejects the same operation", async () => {
  const { db, policy } = await fixture();
  const account = new AccountStore(
    db.sqlite,
    null,
    {
      currency: "USD",
      global_limit_micros: 10,
      owner_limit_micros: 10,
      run_limit_micros: 10,
      rates: []
    },
    policy
  );
  expect(() => account.reserve("a", "r1", 0, 20, "main", "p", "mock", "m")).toThrow(
    QuotaExceededError
  );
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_entitlement_admissions").get()?.n).toBe(
    0
  );
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({
    limits: [{ daily_remaining: 60 }]
  });
});

it("keeps a previously admitted attempt fenced even when policies are switched off", async () => {
  const { db, account } = await fixture();
  const id = account.reserve("a", "once", 0, 20, "main", "p", "mock", "m");
  account.releaseBeforeDispatch(id);
  const disabled = new AccountStore(db.sqlite);
  expect(() => disabled.reserve("a", "once", 0, 20, "main", "p", "mock", "m")).toThrow(
    QuotaExceededError
  );
  expect(disabled.reserve("a", "new", 0, 20, "main", "p", "mock", "m")).toBeTruthy();
});

it("previews frozen plan allowances without consuming credits or bypassing the actual gate", async () => {
  const { db, policy, account } = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  grantTokenCredits(db.sqlite, "a", "preview-credit", 40);
  account.reserve("a", "first", 0, 60, "main", "p", "mock", "m");
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
  const request = { owner: "a", meter: "model_tokens" as const, units: 40 };
  expect(previewEntitlement(db.sqlite, policy, request)).toEqual({
    plan_code: "base",
    plan_version: 1,
    included_units: 20,
    credit_units: 20,
    reserved: false
  });
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({
    credits: { available: 40 },
    limits: [{ daily_remaining: 60, monthly_remaining: 20 }]
  });
  account.reserve("a", "second", 0, 40, "main", "p", "mock", "m");
  expect(() => previewEntitlement(db.sqlite, policy, request)).toThrow("PLAN_DAILY_LIMIT");
  expect(() => account.reserve("a", "third", 0, 40, "main", "p", "mock", "m")).toThrow(
    QuotaExceededError
  );
});

it("enforces optional rolling five-hour and seven-day caps with exact boundaries", async () => {
  const { db } = await fixture();
  const policy = parseEntitlementPolicy(
    JSON.stringify({
      default_plan: "base",
      plans: [
        {
          code: "base",
          version: 2,
          limits: [
            { meter: "model_tokens", daily: 1000, monthly: 5000, five_hour: 60, weekly: 100 }
          ]
        }
      ]
    })
  )!;
  const account = new AccountStore(db.sqlite, null, null, policy);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T22:00:00Z"));
  const request = { owner: "a", meter: "model_tokens" as const, units: 1 };
  const id = account.reserve("a", "window-first", 0, 60, "main", "p", "mock", "m");
  account.releaseBeforeDispatch(id);
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({
    limits: [
      {
        rolling_windows: {
          five_hour: {
            limit: 60,
            used: 60,
            remaining: 0,
            next_expiry_at: "2026-12-02T03:00:00.000Z"
          },
          weekly: { limit: 100, used: 60, remaining: 40 }
        }
      }
    ]
  });
  vi.setSystemTime(new Date("2026-12-02T02:59:59.999Z"));
  expect(() => previewEntitlement(db.sqlite, policy, request)).toThrow("PLAN_FIVE_HOUR_LIMIT");
  expect(() => account.reserve("a", "window-denied", 0, 1, "main", "p", "mock", "m")).toThrow(
    QuotaExceededError
  );
  expect(entitlementStatus(db.sqlite, "b", policy)).toMatchObject({
    limits: [{ rolling_windows: { five_hour: { used: 0 }, weekly: { used: 0 } } }]
  });
  vi.setSystemTime(new Date("2026-12-02T03:00:00Z"));
  const restarted = new AccountStore(db.sqlite, null, null, policy);
  restarted.reserve("a", "window-second", 0, 40, "main", "p", "mock", "m");
  grantTokenCredits(db.sqlite, "a", "window-credit", 1000);
  expect(() => previewEntitlement(db.sqlite, policy, request)).toThrow("PLAN_WEEKLY_LIMIT");
  vi.setSystemTime(new Date("2026-12-08T21:59:59.999Z"));
  expect(() => previewEntitlement(db.sqlite, policy, request)).toThrow("PLAN_WEEKLY_LIMIT");
  vi.setSystemTime(new Date("2026-12-08T22:00:00Z"));
  expect(previewEntitlement(db.sqlite, policy, request).reserved).toBe(false);
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({
    limits: [{ rolling_windows: { five_hour: { used: 0 }, weekly: { used: 40, remaining: 60 } } }]
  });
});

it("rejects incomplete or inverted rolling configurations", () => {
  const parse = (extra: object) =>
    parseEntitlementPolicy(
      JSON.stringify({
        default_plan: "base",
        plans: [
          {
            code: "base",
            version: 2,
            limits: [{ meter: "model_tokens", daily: 60, monthly: 80, ...extra }]
          }
        ]
      })
    );
  expect(() => parse({ five_hour: 10 })).toThrow("INVALID_ENTITLEMENT_POLICY");
  expect(() => parse({ five_hour: 20, weekly: 10 })).toThrow("INVALID_ENTITLEMENT_POLICY");
  expect(() => parse({ five_hour: 0, weekly: 10 })).toThrow("INVALID_ENTITLEMENT_POLICY");
  expect(parse({ five_hour: 10, weekly: 40 })?.plans[0]?.limits[0]).toMatchObject({
    five_hour: 10,
    weekly: 40
  });
});

it("exposes only configured plan revisions, without invented prices or limits", async () => {
  const { policy } = await fixture();
  expect(entitlementCatalog(null)).toMatchObject({
    configured: false,
    default_plan: null,
    plans: []
  });
  const result = entitlementCatalog(policy);
  expect(result).toMatchObject({
    configured: true,
    default_plan: "base",
    plans: config.plans
  });
  expect(result).not.toHaveProperty("prices");
  result.plans[0]!.limits[0]!.daily = 1;
  expect(policy.plans[0]!.limits[0]!.daily).toBe(60);
});

it("uses the time index for rolling queries and keeps earlier receipts", async () => {
  const { db, account } = await fixture();
  account.reserve("a", "indexed-run", 0, 20, "main", "p", "mock", "m");
  const plan = db.sqlite
    .prepare(
      `EXPLAIN QUERY PLAN SELECT SUM(units), MIN(created_at), MAX(created_at)
       FROM kosmora_entitlement_admissions WHERE owner_id=? AND meter=? AND created_at>?`
    )
    .all("a", "model_tokens", "2026-01-01T00:00:00.000Z");
  expect(JSON.stringify(plan)).toContain("kosmora_entitlement_admissions_time_idx");
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_entitlement_admissions").get()?.n).toBe(
    1
  );
});

it("enforces exact tier routes atomically and freezes them in purchased terms", async () => {
  const { db } = await fixture();
  const route = { provider: "mock", model: "permitted", meter: "model_tokens" };
  const base = { ...config.plans[0]!, routes: [route] };
  const paid = { ...config.plans[1]!, routes: [{ ...route, model: "premium" }] };
  const policy = parseEntitlementPolicy(
    JSON.stringify({ default_plan: "base", plans: [base, paid] })
  )!;
  const account = new AccountStore(db.sqlite, null, null, policy);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  const reserve = (owner: string, run: string, model: string, provider = "mock") =>
    account.reserve(owner, run, 0, 10, "main", "p", provider, model);
  expect(() => reserve("a", "denied", "premium")).toThrow(QuotaExceededError);
  expect(() => reserve("a", "wrong-provider", "permitted", "other")).toThrow(QuotaExceededError);
  expect(db.sqlite.prepare("SELECT COUNT(*) n FROM kosmora_entitlement_admissions").get()?.n).toBe(
    0
  );
  expect(() =>
    previewEntitlement(db.sqlite, policy, { owner: "a", meter: "model_tokens", units: 10 })
  ).toThrow("PLAN_ROUTE_FORBIDDEN");
  expect(reserve("a", "allowed", "permitted")).toBeTruthy();
  grantPlanTerm(db.sqlite, policy, {
    owner: "a",
    source: "route-term",
    plan: "extended",
    startsAt: "2026-12-01T00:00:00.000Z",
    endsAt: "2026-12-02T00:00:00.000Z"
  });
  const changed = parseEntitlementPolicy(
    JSON.stringify({ default_plan: "base", plans: [base, { ...paid, version: 2, routes: [] }] })
  )!;
  const updated = new AccountStore(db.sqlite, null, null, changed);
  expect(updated.reserve("a", "paid", 0, 10, "main", "p", "mock", "premium")).toBeTruthy();
  expect(() => reserve("b", "foreign", "premium")).toThrow(QuotaExceededError);
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
  expect(() => reserve("a", "expired", "premium")).toThrow(QuotaExceededError);
  expect(entitlementStatus(db.sqlite, "a", policy)).toMatchObject({ routes: [route] });
});

it("rejects duplicate and unentitled meters in route allowlists", () => {
  const route = { provider: "mock", model: "m", meter: "model_tokens" };
  const parse = (routes: object[]) =>
    parseEntitlementPolicy(
      JSON.stringify({
        default_plan: "base",
        plans: [{ ...config.plans[0], routes }]
      })
    );
  expect(() => parse([route, route])).toThrow("INVALID_ENTITLEMENT_POLICY");
  expect(() => parse([{ ...route, meter: "media:image" }])).toThrow("INVALID_ENTITLEMENT_POLICY");
  expect(parse([])?.plans[0]?.routes).toEqual([]);
});

it("reports scheduled terms without changing the plan before their exact start", async () => {
  const { db, policy } = await fixture();
  grantPlanTerm(db.sqlite, policy, {
    owner: "a",
    source: "timeline-term",
    plan: "extended",
    startsAt: "2026-12-02T00:00:00.000Z",
    endsAt: "2026-12-03T00:00:00.000Z"
  });
  const before = "2026-12-01T23:59:59.999Z";
  expect(entitlementTimeline(db.sqlite, "a", policy, before)).toMatchObject({
    active: { plan_code: "base", ends_at: null },
    scheduled: [{ plan_code: "extended", starts_at: "2026-12-02T00:00:00.000Z" }],
    automatic_renewal: false
  });
  expect(entitlementTimeline(db.sqlite, "b", policy, before).scheduled).toEqual([]);
  expect(entitlementTimeline(db.sqlite, "a", policy, "2026-12-02T00:00:00.000Z")).toMatchObject({
    active: { plan_code: "extended" },
    scheduled: []
  });
  expect(entitlementTimeline(db.sqlite, "a", policy, "2026-12-03T00:00:00.000Z")).toMatchObject({
    active: { plan_code: "base" },
    scheduled: []
  });
});

it("derives exhausted quota notices and separates purchased credits", async () => {
  const { db, policy, account } = await fixture();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00Z"));
  account.reserve("a", "notice-first", 0, 60, "main", "p", "mock", "m");
  expect(entitlementNotices(db.sqlite, "a", policy).notices).toEqual([
    {
      meter: "model_tokens",
      period: "daily",
      state: "exhausted",
      next_change_at: "2026-12-02T00:00:00.000Z"
    }
  ]);
  vi.setSystemTime(new Date("2026-12-02T00:00:00Z"));
  account.reserve("a", "notice-second", 0, 20, "main", "p", "mock", "m");
  grantTokenCredits(db.sqlite, "a", "notice-credit", 40);
  expect(entitlementNotices(db.sqlite, "a", policy).notices).toEqual([
    {
      meter: "model_tokens",
      period: "monthly",
      state: "credits_available",
      next_change_at: "2027-01-01T00:00:00.000Z"
    }
  ]);
  expect(entitlementNotices(db.sqlite, "b", policy).notices).toEqual([]);
  expect(entitlementNotices(db.sqlite, "a", null)).toEqual({ configured: false, notices: [] });
});
