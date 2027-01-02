import type { MirageRoute } from "./mirage.js";
import type { DatabaseSync } from "node:sqlite";
import type { SpendMeter } from "./spend-policy.js";

const meters: readonly SpendMeter[] = [
  "model_tokens",
  "media:image",
  "media:speech",
  "media:transcription",
  "media:sfx",
  "media:music",
  "media:video"
];
type Limit = {
  meter: SpendMeter;
  daily: number;
  monthly: number;
  five_hour?: number;
  weekly?: number;
};
type Route = { provider: string; model: string; meter: SpendMeter };
type PlanResources = {
  max_stars_agents: number;
  max_concurrent_work: number;
};
export type CloudEntitlement = {
  max_concurrent: number;
  max_cpu_millis: number;
  max_memory_mib: number;
  max_gpus: number;
  max_duration_seconds: number;
  monthly_cpu_millis_seconds: number;
  monthly_gpu_seconds: number;
};
type Plan = {
  code: string;
  version: number;
  limits: Limit[];
  routes?: Route[];
  resources?: PlanResources;
  cloud?: CloudEntitlement;
};
export type EntitlementPolicy = { default_plan: string; plans: Plan[] };
const invalid = () => Error("INVALID_ENTITLEMENT_POLICY");
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
};
const keys = (value: Record<string, unknown>, expected: string[]) => {
  if (
    Object.keys(value).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(value, key))
  )
    throw invalid();
};
const number = (value: unknown, min = 1): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > 2e9)
    throw invalid();
  return value;
};
const code = (value: unknown): string => {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/u.test(value)) throw invalid();
  return value;
};
function parsePlan(raw: unknown): Plan {
  const value = record(raw);
  const restricted = Object.hasOwn(value, "routes");
  const resourceLimited = Object.hasOwn(value, "resources");
  const cloudLimited = Object.hasOwn(value, "cloud");
  keys(value, [
    "code",
    "version",
    "limits",
    ...(restricted ? ["routes"] : []),
    ...(resourceLimited ? ["resources"] : []),
    ...(cloudLimited ? ["cloud"] : [])
  ]);
  if (!Array.isArray(value.limits) || value.limits.length > meters.length) throw invalid();
  const used = new Set<string>();
  const limits = value.limits.map((item: unknown): Limit => {
    const row = record(item);
    const rolling = Object.hasOwn(row, "five_hour") || Object.hasOwn(row, "weekly");
    keys(
      row,
      rolling ? ["meter", "daily", "monthly", "five_hour", "weekly"] : ["meter", "daily", "monthly"]
    );
    const meter = row.meter as SpendMeter;
    if (!meters.includes(meter) || used.has(meter)) throw invalid();
    used.add(meter);
    const legacy = { meter, daily: number(row.daily), monthly: number(row.monthly) };
    if (!rolling) return legacy;
    const five_hour = number(row.five_hour);
    const weekly = number(row.weekly);
    if (five_hour > weekly) throw invalid();
    return { ...legacy, five_hour, weekly };
  });
  const plan: Plan = { code: code(value.code), version: number(value.version), limits };
  if (resourceLimited) {
    const resources = record(value.resources);
    keys(resources, ["max_stars_agents", "max_concurrent_work"]);
    const agents = number(resources.max_stars_agents, 0);
    const concurrent = number(resources.max_concurrent_work, 0);
    if (agents > 10000 || concurrent > 256) throw invalid();
    plan.resources = { max_stars_agents: agents, max_concurrent_work: concurrent };
  }
  if (cloudLimited) {
    const cloud = record(value.cloud);
    keys(cloud, [
      "max_concurrent",
      "max_cpu_millis",
      "max_memory_mib",
      "max_gpus",
      "max_duration_seconds",
      "monthly_cpu_millis_seconds",
      "monthly_gpu_seconds"
    ]);
    const parsed: CloudEntitlement = {
      max_concurrent: number(cloud.max_concurrent, 0),
      max_cpu_millis: number(cloud.max_cpu_millis, 0),
      max_memory_mib: number(cloud.max_memory_mib, 0),
      max_gpus: number(cloud.max_gpus, 0),
      max_duration_seconds: number(cloud.max_duration_seconds, 0),
      monthly_cpu_millis_seconds: number(cloud.monthly_cpu_millis_seconds, 0),
      monthly_gpu_seconds: number(cloud.monthly_gpu_seconds, 0)
    };
    if (
      parsed.max_concurrent > 256 ||
      parsed.max_cpu_millis > 256000 ||
      parsed.max_memory_mib > 1048576 ||
      parsed.max_gpus > 64 ||
      parsed.max_duration_seconds > 86400
    )
      throw invalid();
    plan.cloud = parsed;
  }
  if (!restricted) return plan;
  if (!Array.isArray(value.routes) || value.routes.length > 128) throw invalid();
  const seen = new Set<string>();
  const routes = value.routes.map((item: unknown): Route => {
    const row = record(item);
    keys(row, ["provider", "model", "meter"]);
    const { provider, model } = row;
    const meter = row.meter as SpendMeter;
    if (
      typeof provider !== "string" ||
      !provider ||
      provider.length > 128 ||
      provider.trim() !== provider ||
      typeof model !== "string" ||
      !model ||
      model.length > 200 ||
      model.trim() !== model ||
      Array.from(provider + model).some(
        (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127
      ) ||
      !used.has(meter)
    )
      throw invalid();
    const key = JSON.stringify([provider, model, meter]);
    if (seen.has(key)) throw invalid();
    seen.add(key);
    return { provider, model, meter };
  });
  return { ...plan, routes };
}

export function parseEntitlementPolicy(raw: string | undefined): EntitlementPolicy | null {
  if (raw === undefined) return null;
  if (!raw || raw.length > 64000) throw invalid();
  const value = record(JSON.parse(raw));
  keys(value, ["default_plan", "plans"]);
  const defaultPlan = code(value.default_plan);
  if (!Array.isArray(value.plans) || !value.plans.length || value.plans.length > 32)
    throw invalid();
  const plans = value.plans.map(parsePlan);
  if (
    new Set(plans.map((plan) => plan.code)).size !== plans.length ||
    !plans.some((plan) => plan.code === defaultPlan)
  )
    throw invalid();
  return { default_plan: defaultPlan, plans };
}

const total = (row: unknown): number => {
  const value = (row as { total: number }).total;
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
};
const iso = (value: string): string => {
  if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value)
    throw invalid();
  return value;
};
function writable(sqlite: DatabaseSync, owner: string) {
  if (
    !owner ||
    owner.length > 256 ||
    sqlite
      .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
      .get(owner)
  )
    throw Error("ENTITLEMENT_OWNER_FENCED");
}
function sourceRef(value: string) {
  if (!/^[a-zA-Z0-9:_-]{1,128}$/u.test(value)) throw invalid();
}
function creditBalance(sqlite: DatabaseSync, owner: string) {
  const granted = total(
    sqlite
      .prepare(
        "SELECT COALESCE(SUM(units),0) total FROM kosmora_token_credit_grants WHERE owner_id=?"
      )
      .get(owner)
  );
  const consumed = total(
    sqlite
      .prepare(
        "SELECT COALESCE(SUM(credit_units),0) total FROM kosmora_entitlement_admissions WHERE owner_id=?"
      )
      .get(owner)
  );
  if (consumed > granted) throw invalid();
  return { granted, consumed, available: granted - consumed };
}

/** Internal provisioning only. No public grant endpoint, no real money or payment inference.
 * A source reference can be used once; a repeated exact request is a no-op. */
export function grantTokenCredits(
  sqlite: DatabaseSync,
  owner: string,
  source: string,
  units: number
): void {
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    grantTokenCreditsInTransaction(sqlite, owner, source, units);
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}

/** Internal helper: caller owns the write transaction. */
export function grantTokenCreditsInTransaction(
  sqlite: DatabaseSync,
  owner: string,
  source: string,
  units: number
): void {
  sourceRef(source);
  number(units);
  writable(sqlite, owner);
  const prior = sqlite
    .prepare("SELECT owner_id,units FROM kosmora_token_credit_grants WHERE source_ref=?")
    .get(source);
  if (prior) {
    if (prior.owner_id !== owner || prior.units !== units) throw Error("CREDIT_GRANT_CONFLICT");
  } else {
    if (creditBalance(sqlite, owner).granted + units > Number.MAX_SAFE_INTEGER) throw invalid();
    sqlite
      .prepare(
        "INSERT INTO kosmora_token_credit_grants(source_ref,owner_id,units,created_at) VALUES(?,?,?,?)"
      )
      .run(source, owner, units, new Date().toISOString());
  }
}

/** Internal term grant with frozen plan revision. Renewal/change is a subsequent,
 * non-overlapping term; never schedules payment or grants rights from browser input. */
export function grantPlanTerm(
  sqlite: DatabaseSync,
  policy: EntitlementPolicy,
  input: { owner: string; source: string; plan: string; startsAt: string; endsAt: string }
): void {
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    grantPlanTermInTransaction(sqlite, policy, input);
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}

/** Internal helper: caller owns the write transaction. */
export function grantPlanTermInTransaction(
  sqlite: DatabaseSync,
  policy: EntitlementPolicy,
  input: { owner: string; source: string; plan: string; startsAt: string; endsAt: string }
): void {
  sourceRef(input.source);
  const start = iso(input.startsAt);
  const end = iso(input.endsAt);
  if (start >= end || Date.parse(end) - Date.parse(start) > 366 * 86400000) throw invalid();
  const plan = policy.plans.find((item) => item.code === input.plan);
  if (!plan) throw invalid();
  const snapshot = JSON.stringify(plan);
  writable(sqlite, input.owner);
  const prior = sqlite
    .prepare("SELECT * FROM kosmora_entitlement_terms WHERE source_ref=?")
    .get(input.source);
  if (prior) {
    if (
      prior.owner_id !== input.owner ||
      prior.plan_code !== plan.code ||
      prior.snapshot_json !== snapshot ||
      prior.starts_at !== start ||
      prior.ends_at !== end
    )
      throw Error("PLAN_TERM_CONFLICT");
  } else {
    if (
      sqlite
        .prepare(
          "SELECT 1 FROM kosmora_entitlement_terms WHERE owner_id=? AND starts_at<? AND ends_at>? LIMIT 1"
        )
        .get(input.owner, end, start)
    )
      throw Error("PLAN_TERM_OVERLAP");
    sqlite
      .prepare(
        "INSERT INTO kosmora_entitlement_terms(source_ref,owner_id,plan_code,plan_version,snapshot_json,starts_at,ends_at,created_at) VALUES(?,?,?,?,?,?,?,?)"
      )
      .run(
        input.source,
        input.owner,
        plan.code,
        plan.version,
        snapshot,
        start,
        end,
        new Date().toISOString()
      );
  }
}

function activePlan(sqlite: DatabaseSync, policy: EntitlementPolicy, owner: string, time: string) {
  const term = sqlite
    .prepare(
      "SELECT snapshot_json,plan_code,plan_version,ends_at FROM kosmora_entitlement_terms WHERE owner_id=? AND starts_at<=? AND ends_at>? ORDER BY starts_at DESC LIMIT 2"
    )
    .all(owner, time, time);
  if (term.length > 1) throw invalid();
  if (term[0]) {
    const plan = parsePlan(JSON.parse(String(term[0].snapshot_json)));
    if (plan.code !== term[0].plan_code || plan.version !== term[0].plan_version) throw invalid();
    return { plan, endsAt: String(term[0].ends_at) };
  }
  const plan = policy.plans.find((item) => item.code === policy.default_plan);
  if (!plan) throw invalid();
  return { plan, endsAt: null };
}

function usedUnits(sqlite: DatabaseSync, owner: string, meter: SpendMeter, time: string) {
  const daily = total(
    sqlite
      .prepare(
        "SELECT COALESCE(SUM(units),0) total FROM kosmora_entitlement_admissions WHERE owner_id=? AND meter=? AND day_utc=?"
      )
      .get(owner, meter, time.slice(0, 10))
  );
  const monthly = total(
    sqlite
      .prepare(
        "SELECT COALESCE(SUM(included_units),0) total FROM kosmora_entitlement_admissions WHERE owner_id=? AND meter=? AND month_utc=?"
      )
      .get(owner, meter, time.slice(0, 7))
  );
  return { daily, monthly };
}

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Additional rolling ceilings over the existing durable admission ledger.
 * Count all units, including purchased credits and cancelled/uncertain attempts.
 * Future-dated receipts are conservatively counted if the host clock moves back.
 * At the exact expiry boundary the corresponding admission leaves the window.
 */
function rollingWindow(
  sqlite: DatabaseSync,
  owner: string,
  meter: SpendMeter,
  time: string,
  cap: number,
  duration: number
) {
  const cutoff = new Date(Date.parse(iso(time)) - duration).toISOString();
  const row = sqlite
    .prepare(
      `SELECT COALESCE(SUM(units),0) total, MIN(created_at) oldest, MAX(created_at) newest
       FROM kosmora_entitlement_admissions WHERE owner_id=? AND meter=? AND created_at>?`
    )
    .get(owner, meter, cutoff);
  const used = total(row);
  const expiry = (at: unknown) =>
    typeof at === "string" ? new Date(Date.parse(iso(at)) + duration).toISOString() : null;
  return {
    limit: cap,
    used,
    remaining: Math.max(0, cap - used),
    next_expiry_at: expiry(row?.oldest),
    fully_replenished_at: expiry(row?.newest)
  };
}

function rollingLimits(sqlite: DatabaseSync, owner: string, limit: Limit, time: string) {
  if (limit.five_hour === undefined || limit.weekly === undefined) return null;
  return {
    five_hour: rollingWindow(sqlite, owner, limit.meter, time, limit.five_hour, FIVE_HOURS_MS),
    weekly: rollingWindow(sqlite, owner, limit.meter, time, limit.weekly, WEEK_MS)
  };
}

/** An omitted allowlist preserves legacy behavior; an empty one denies every
 * model/media route. This is an extra entitlement gate, never a provider grant. */
export function planAllowsRoute(plan: Plan, route: Partial<Route>): boolean {
  return (
    plan.routes === undefined ||
    plan.routes.some(
      (item) =>
        item.provider === route.provider && item.model === route.model && item.meter === route.meter
    )
  );
}

export function mirageAllowed(
  sqlite: DatabaseSync,
  policy: EntitlementPolicy | null,
  owner: string,
  route: MirageRoute,
  time = new Date().toISOString()
) {
  if (!policy) return false;
  const { plan } = activePlan(sqlite, policy, owner, time);
  return (
    route.plans.includes(plan.code) &&
    plan.routes !== undefined &&
    planAllowsRoute(plan, { provider: route.provider, model: route.model, meter: "model_tokens" })
  );
}

type Admission = {
  profile?: "mirage";
  id: string;
  owner: string;
  runId: string;
  attempt: number;
  stage: "main" | "to_en" | "from_en";
  meter: SpendMeter;
  units: number;
  provider?: string;
  model?: string;
};

/** Same allowance calculation for a read-only preview and the atomic admission.
 * A preview is not a reservation and cannot authorize dispatch. */
function calculateEntitlement(
  sqlite: DatabaseSync,
  policy: EntitlementPolicy,
  input: Pick<Admission, "owner" | "meter" | "units" | "provider" | "model">,
  time: string
) {
  number(input.units);
  iso(time);
  const { plan } = activePlan(sqlite, policy, input.owner, time);
  const limit = plan.limits.find((item) => item.meter === input.meter);
  if (!limit) throw Error("PLAN_METER_FORBIDDEN");
  if (!planAllowsRoute(plan, input)) throw Error("PLAN_ROUTE_FORBIDDEN");
  const used = usedUnits(sqlite, input.owner, input.meter, time);
  if (input.units > limit.daily - used.daily) throw Error("PLAN_DAILY_LIMIT");
  const rolling = rollingLimits(sqlite, input.owner, limit, time);
  if (rolling && input.units > rolling.five_hour.remaining) throw Error("PLAN_FIVE_HOUR_LIMIT");
  if (rolling && input.units > rolling.weekly.remaining) throw Error("PLAN_WEEKLY_LIMIT");
  const included = Math.min(input.units, Math.max(0, limit.monthly - used.monthly));
  const credit = input.units - included;
  if (
    credit &&
    (input.meter !== "model_tokens" || credit > creditBalance(sqlite, input.owner).available)
  )
    throw Error("PLAN_MONTHLY_LIMIT");
  return { plan, included, credit };
}

export function previewEntitlement(
  sqlite: DatabaseSync,
  policy: EntitlementPolicy,
  input: Pick<Admission, "owner" | "meter" | "units" | "provider" | "model">,
  time = new Date().toISOString()
) {
  sqlite.exec("SAVEPOINT entitlement_preview");
  try {
    writable(sqlite, input.owner);
    const { plan, included, credit } = calculateEntitlement(sqlite, policy, input, time);
    const result = {
      plan_code: plan.code,
      plan_version: plan.version,
      included_units: included,
      credit_units: credit,
      reserved: false as const
    };
    sqlite.exec("RELEASE entitlement_preview");
    return result;
  } catch (error) {
    sqlite.exec("ROLLBACK TO entitlement_preview; RELEASE entitlement_preview");
    throw error;
  }
}

/** Called inside AccountStore's existing admission transaction. Prospective
 * allowances are deliberately not refunded automatically after cancellation. */
export function admitEntitlement(
  sqlite: DatabaseSync,
  policy: EntitlementPolicy,
  input: Admission,
  time = new Date().toISOString()
): void {
  const { plan, included, credit } = calculateEntitlement(sqlite, policy, input, time);
  sqlite
    .prepare(
      "INSERT INTO kosmora_entitlement_admissions(id,owner_id,run_id,attempt,stage,meter,units,included_units,credit_units,plan_code,plan_version,day_utc,month_utc,created_at,profile) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    )
    .run(
      input.id,
      input.owner,
      input.runId,
      input.attempt,
      input.stage,
      input.meter,
      input.units,
      included,
      credit,
      plan.code,
      plan.version,
      time.slice(0, 10),
      time.slice(0, 7),
      time,
      input.profile ?? null
    );
}

/** The commercial catalogue is derived from the exact policy used for admission.
 * A missing policy never creates an implicit plan or grants unlimited capacity.
 */
export function entitlementResources(
  sqlite: DatabaseSync,
  owner: string,
  policy: EntitlementPolicy | null,
  time = new Date().toISOString()
): PlanResources | null {
  if (!policy) return null;
  const { plan } = activePlan(sqlite, policy, owner, iso(time));
  return plan.resources ? { ...plan.resources } : null;
}

export function entitlementCloud(
  sqlite: DatabaseSync,
  owner: string,
  policy: EntitlementPolicy | null,
  time = new Date().toISOString()
) {
  if (!policy) return null;
  const { plan } = activePlan(sqlite, policy, owner, iso(time));
  return plan.cloud ? { ...plan.cloud } : null;
}

export function entitlementCatalog(policy: EntitlementPolicy | null) {
  return {
    configured: policy !== null,
    default_plan: policy?.default_plan ?? null,
    automatic_renewal: false,
    basis: "prospective_admission",
    calendar: "UTC",
    rolling_window_semantics: "sliding",
    plans: (policy?.plans ?? []).map((plan) => ({
      code: plan.code,
      version: plan.version,
      limits: plan.limits.map((limit) => ({ ...limit })),
      ...(plan.routes === undefined ? {} : { routes: plan.routes.map((route) => ({ ...route })) }),
      ...(plan.resources ? { resources: { ...plan.resources } } : {}),
      ...(plan.cloud ? { cloud: { ...plan.cloud } } : {})
    }))
  };
}

/** Read-only view of committed terms and their frozen revisions. A future
 * term never activates early, and a gap does not extend an expired term. */
export function entitlementTimeline(
  sqlite: DatabaseSync,
  owner: string,
  policy: EntitlementPolicy | null,
  time = new Date().toISOString()
) {
  iso(time);
  if (!policy)
    return {
      configured: false,
      active: null,
      scheduled: [],
      has_more: false,
      automatic_renewal: false
    };
  const active = activePlan(sqlite, policy, owner, time);
  const rows = sqlite
    .prepare(
      `SELECT plan_code,plan_version,snapshot_json,starts_at,ends_at
       FROM kosmora_entitlement_terms WHERE owner_id=? AND starts_at>?
       ORDER BY starts_at LIMIT 101`
    )
    .all(owner, time);
  let previousEnd = active.endsAt ?? time;
  const scheduled = rows.slice(0, 100).map((row) => {
    const plan = parsePlan(JSON.parse(String(row.snapshot_json)));
    const starts = iso(String(row.starts_at));
    const ends = iso(String(row.ends_at));
    if (
      starts < previousEnd ||
      starts >= ends ||
      plan.code !== row.plan_code ||
      plan.version !== row.plan_version
    )
      throw invalid();
    previousEnd = ends;
    return {
      plan_code: plan.code,
      plan_version: plan.version,
      starts_at: starts,
      ends_at: ends
    };
  });
  return {
    configured: true,
    active: {
      plan_code: active.plan.code,
      plan_version: active.plan.version,
      ends_at: active.endsAt
    },
    scheduled,
    has_more: rows.length > 100,
    automatic_renewal: false
  };
}

/** Notifications are derived from the same counters as admission, not from
 * browser estimates. Monthly included units and purchased credits are
 * deliberately distinguished. No email or push is sent from a read. */
export function entitlementNotices(
  sqlite: DatabaseSync,
  owner: string,
  policy: EntitlementPolicy | null,
  time = new Date().toISOString()
) {
  if (!policy) return { configured: false, notices: [] };
  const at = new Date(Date.parse(iso(time)));
  const { plan } = activePlan(sqlite, policy, owner, time);
  const credits = creditBalance(sqlite, owner).available;
  const dayReset = new Date(
    Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1)
  ).toISOString();
  const monthReset = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString();
  const notices: Array<{
    meter: SpendMeter;
    period: "daily" | "monthly" | "five_hour" | "weekly";
    state: "exhausted" | "credits_available";
    next_change_at: string | null;
  }> = [];
  for (const limit of plan.limits) {
    const used = usedUnits(sqlite, owner, limit.meter, time);
    if (used.daily >= limit.daily)
      notices.push({
        meter: limit.meter,
        period: "daily",
        state: "exhausted",
        next_change_at: dayReset
      });
    if (used.monthly >= limit.monthly)
      notices.push({
        meter: limit.meter,
        period: "monthly",
        state: limit.meter === "model_tokens" && credits > 0 ? "credits_available" : "exhausted",
        next_change_at: monthReset
      });
    const rolling = rollingLimits(sqlite, owner, limit, time);
    if (rolling)
      for (const period of ["five_hour", "weekly"] as const)
        if (rolling[period].remaining === 0)
          notices.push({
            meter: limit.meter,
            period,
            state: "exhausted",
            next_change_at: rolling[period].next_expiry_at
          });
  }
  return { configured: true, notices };
}

export function entitlementStatus(
  sqlite: DatabaseSync,
  owner: string,
  policy: EntitlementPolicy | null,
  time = new Date().toISOString()
) {
  if (!policy) return { enabled: false, automatic_renewal: false };
  const { plan, endsAt } = activePlan(sqlite, policy, owner, time);
  return {
    enabled: true,
    plan_code: plan.code,
    plan_version: plan.version,
    ...(plan.routes === undefined ? {} : { routes: plan.routes.map((route) => ({ ...route })) }),
    ...(plan.resources ? { resources: { ...plan.resources } } : {}),
    ...(plan.cloud ? { cloud: { ...plan.cloud } } : {}),
    term_ends_at: endsAt,
    automatic_renewal: false,
    calendar: "UTC",
    basis: "prospective_admission",
    credits: { unit: "model_tokens", ...creditBalance(sqlite, owner) },
    limits: plan.limits.map((limit) => {
      const used = usedUnits(sqlite, owner, limit.meter, time);
      const rolling = rollingLimits(sqlite, owner, limit, time);
      return {
        ...limit,
        daily_remaining: Math.max(0, limit.daily - used.daily),
        monthly_remaining: Math.max(0, limit.monthly - used.monthly),
        ...(rolling ? { rolling_windows: rolling } : {})
      };
    })
  };
}
