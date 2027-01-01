import { randomBytes, randomUUID, createHash } from "node:crypto";
import { upgradeAccountProfileColumns, upgradeAccountTaskDecomposition } from "@cosmora/db";
import { MirageUnavailable, type MirageRoute } from "./mirage.js";
import { ACCOUNT_MIGRATION_SQL } from "./migration.js";
import { admitSpend, spendStatus, type SpendPolicy, type SpendMeter } from "./spend-policy.js";
import {
  admitEntitlement,
  mirageAllowed,
  entitlementCatalog,
  entitlementCloud,
  entitlementResources,
  entitlementTimeline,
  entitlementNotices,
  entitlementStatus,
  type EntitlementPolicy
} from "./entitlements.js";
import type { DatabaseSync } from "node:sqlite";
import {
  EXECUTION_SCHEMA,
  MEDIA_USAGE_SCHEMA,
  MODEL_PROFILES,
  type ExecutionPreferences
} from "./execution-profile.js";

import {
  communicationPreferences,
  type CommunicationPreferences
} from "./communication-preferences.js";

export type Gender = "masculine" | "feminine" | "neutral";
export type OptimizeFor = "balanced" | "quality" | "latency" | "cost";
export type AccountPreferences = {
  version: number;
  relay_enabled: boolean;
  response_language: "ru" | "en";
  optimize_for: OptimizeFor;
  preferred_provider: string | null;
  preferred_model: string | null;
  chat_style: "standard" | "concise" | "detailed";
  task_decomposition: boolean;
  max_total_tokens: number | null;
  /** Имя пользователя для приветствия и обращения; пустое = не задано. */
  display_name: string;
  /** В каком роде обращаться к пользователю. */
  user_gender: Gender;
  /** В каком роде говорит ассистент; neutral — отдельный вариант. */
  assistant_gender: Gender;
  updated_at: string | null;
  communication?: CommunicationPreferences;
};
export type PreferenceUpdate = Omit<
  AccountPreferences,
  | "version"
  | "updated_at"
  | "display_name"
  | "user_gender"
  | "assistant_gender"
  | "task_decomposition"
  | "communication"
> & {
  expected_version: number;
  /** Необязательны для обратной совместимости со старыми клиентами/тестами. */
  display_name?: string;
  user_gender?: Gender;
  assistant_gender?: Gender;
  task_decomposition?: boolean;
};
type RecordRow = Record<string, unknown>;
const now = () => new Date().toISOString();
const defaults: AccountPreferences = {
  version: 0,
  relay_enabled: false,
  response_language: "ru",
  optimize_for: "balanced",
  preferred_provider: null,
  preferred_model: null,
  chat_style: "standard",
  task_decomposition: false,
  max_total_tokens: null,
  display_name: "",
  user_gender: "masculine",
  assistant_gender: "neutral",
  updated_at: null
};
export class PreferenceConflictError extends Error {}
export class CanonicalUsageConflictError extends Error {
  readonly code = "CANONICAL_USAGE_CONFLICT";
}
export class DispatchConflictError extends Error {}
export class QuotaExceededError extends Error {
  readonly code = "USAGE_LIMIT_EXCEEDED";
}
const total = (row: unknown): number => Number((row as { total: number }).total ?? 0);
const boundedLimit = (value: number | null): void => {
  if (value !== null && (!Number.isSafeInteger(value) || value < 1 || value > 2_000_000_000))
    throw new Error("Invalid token quota");
};

// Shared by normal completion and startup recovery. Privacy-retained accounting
// is canonical evidence too; unknown or malformed historical values never release a hold.
const CANONICAL_HOLD_EVIDENCE = `SELECT owner_id,run_id,attempt,input_tokens,output_tokens FROM (
  SELECT c.owner_id,u.run_id,u.attempt,u.status,u.actual_input_tokens input_tokens,
    u.actual_output_tokens output_tokens,u.calculated_cost_amount cost_amount,u.currency
    FROM general_chat_model_usage u JOIN general_chats c ON c.id=u.chat_id
  UNION ALL SELECT p.owner_id,u.run_id,u.attempt,u.status,u.actual_input_tokens,
    u.actual_output_tokens,u.calculated_cost_amount,u.currency
    FROM model_usage_ledger u JOIN projects p ON p.id=u.project_id
  UNION ALL SELECT owner_id,run_id,attempt,'committed',input_tokens,output_tokens,cost_amount,currency
    FROM kosmora_auxiliary_model_usage
  UNION ALL SELECT owner_id,run_id,attempt,status,actual_input_tokens,actual_output_tokens,
    calculated_cost_amount,currency FROM kosmora_retained_accounting
) WHERE status='committed' AND typeof(input_tokens)='integer' AND typeof(output_tokens)='integer'
  AND input_tokens>=0 AND output_tokens>=0 AND input_tokens<=9007199254740991-output_tokens
  AND typeof(cost_amount) IN ('integer','real') AND cost_amount BETWEEN 0 AND 9007199254740991
  AND currency IN ('USD','RUB')`;

export class AccountStore {
  constructor(
    readonly sqlite: DatabaseSync,
    private readonly operatorTokenCeiling: number | null = null,
    private readonly spendPolicy: SpendPolicy | null = null,
    private readonly entitlementPolicy: EntitlementPolicy | null = null,
    private readonly mirage: MirageRoute | null = null
  ) {
    boundedLimit(operatorTokenCeiling);
  }

  effectiveTokenLimit(owner: string): number | null {
    const preference = this.get(owner).max_total_tokens;
    if (this.operatorTokenCeiling === null) return preference;
    return preference === null
      ? this.operatorTokenCeiling
      : Math.min(preference, this.operatorTokenCeiling);
  }

  planLifecycle(owner: string) {
    const time = new Date().toISOString();
    return {
      ...entitlementTimeline(this.sqlite, owner, this.entitlementPolicy, time),
      quota: entitlementNotices(this.sqlite, owner, this.entitlementPolicy, time),
      cloud: {
        available: false,
        reason: "REMOTE_NODE_NOT_CONFIGURED",
        entitlement: entitlementCloud(this.sqlite, owner, this.entitlementPolicy, time)
      },
      observed_at: time
    };
  }

  planResources(owner: string) {
    return entitlementResources(this.sqlite, owner, this.entitlementPolicy);
  }

  planCatalog() {
    return entitlementCatalog(this.entitlementPolicy);
  }

  quotaStatus(owner: string) {
    const used = this.summary(owner).total_counted_tokens;
    const effective = this.effectiveTokenLimit(owner);
    return {
      operator_ceiling_tokens: this.operatorTokenCeiling,
      owner_limit_tokens: this.get(owner).max_total_tokens,
      effective_limit_tokens: effective,
      counted_tokens: used,
      remaining_tokens: effective === null ? null : Math.max(0, effective - used),
      scope: "lifetime" as const,
      monetary_ceiling_enforced: this.spendPolicy !== null,
      monetary_admission: spendStatus(this.sqlite, owner, this.spendPolicy),
      entitlement: entitlementStatus(this.sqlite, owner, this.entitlementPolicy)
    };
  }
  /** Deliberately separate from the main Drizzle migration journal: integrator may apply SQL in its own migration. */
  migrate(): void {
    this.sqlite.exec(EXECUTION_SCHEMA);
    this.sqlite.exec(MEDIA_USAGE_SCHEMA);
    this.sqlite.exec(ACCOUNT_MIGRATION_SQL);
    this.sqlite.exec(
      "CREATE TABLE IF NOT EXISTS kosmora_reasoning_preferences (owner_id TEXT PRIMARY KEY, effort TEXT CHECK (effort IN ('low','medium','high')));"
    );
    upgradeAccountProfileColumns(this.sqlite);
    upgradeAccountTaskDecomposition(this.sqlite);
  }
  getReasoning(owner: string): "low" | "medium" | "high" | null {
    const row = this.sqlite
      .prepare("SELECT effort FROM kosmora_reasoning_preferences WHERE owner_id=?")
      .get(owner) as { effort: "low" | "medium" | "high" | null } | undefined;
    return row?.effort ?? null;
  }
  mirageRoute(owner: string) {
    return this.mirage && mirageAllowed(this.sqlite, this.entitlementPolicy, owner, this.mirage)
      ? this.mirage
      : null;
  }

  modelProfiles(owner: string) {
    const allowed = this.mirageRoute(owner);
    return MODEL_PROFILES.map((p) =>
      p.id !== "mirage"
        ? p
        : {
            ...p,
            available: Boolean(allowed),
            reason: allowed
              ? null
              : this.mirage
                ? "Недоступно на текущем тарифе"
                : "Модель не подключена",
            usage: this.mirageUsage(owner)
          }
    );
  }

  mirageUsage(owner: string) {
    const month = now().slice(0, 7);
    const row = this.sqlite
      .prepare(
        `SELECT COUNT(*) AS admissions,COALESCE(SUM(units),0) AS reserved_tokens,
          COUNT(actual) AS verified, COALESCE(SUM(actual),0) AS verified_tokens
        FROM (
          SELECT a.units,CASE WHEN a.stage='main' THEN
            (SELECT u.input_tokens+u.output_tokens FROM (${CANONICAL_HOLD_EVIDENCE}) u
              WHERE u.owner_id=a.owner_id AND u.run_id=a.run_id AND u.attempt=a.attempt)
            ELSE (SELECT r.input_tokens+r.output_tokens FROM kosmora_relay_usage r
              WHERE r.owner_id=a.owner_id AND r.id=a.id AND r.status='committed')
            END AS actual
          FROM kosmora_entitlement_admissions a
          WHERE a.owner_id=? AND a.month_utc=? AND a.profile='mirage'
        )`
      )
      .get(owner, month);
    return {
      month,
      admissions: Number(row?.admissions ?? 0),
      reserved_tokens: Number(row?.reserved_tokens ?? 0),
      verified_tokens: Number(row?.verified_tokens ?? 0),
      verified: Number(row?.verified ?? 0)
    };
  }

  getExecution(owner: string): ExecutionPreferences {
    const row = this.sqlite
      .prepare(
        "SELECT version,model_profile,autonomy,turbo FROM kosmora_execution_preferences WHERE owner_id=?"
      )
      .get(owner) as (Omit<ExecutionPreferences, "turbo"> & { turbo: number }) | undefined;
    return row
      ? { ...row, turbo: row.turbo === 1 }
      : { version: 0, model_profile: "mars", autonomy: 2, turbo: false };
  }
  setExecution(
    owner: string,
    next: Omit<ExecutionPreferences, "version"> & { expected_version: number }
  ): ExecutionPreferences {
    if (
      !MODEL_PROFILES.some((p) => p.id === next.model_profile) ||
      !Number.isInteger(next.autonomy) ||
      next.autonomy < 0 ||
      next.autonomy > 6 ||
      typeof next.turbo !== "boolean" ||
      !Number.isSafeInteger(next.expected_version) ||
      next.expected_version < 0
    )
      throw new Error("Invalid execution preferences");
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      if (next.model_profile === "mirage" && !this.mirageRoute(owner))
        throw new MirageUnavailable();
      const current = this.getExecution(owner);
      if (current.version !== next.expected_version) throw new PreferenceConflictError();
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_execution_preferences(owner_id,version,model_profile,autonomy,turbo,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version,model_profile=excluded.model_profile,autonomy=excluded.autonomy,turbo=excluded.turbo,updated_at=excluded.updated_at`
        )
        .run(
          owner,
          current.version + 1,
          next.model_profile,
          next.autonomy,
          next.turbo ? 1 : 0,
          now()
        );
      this.sqlite.exec("COMMIT");
      return this.getExecution(owner);
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
  setReasoning(owner: string, effort: "low" | "medium" | "high" | null): void {
    this.sqlite
      .prepare(
        "INSERT INTO kosmora_reasoning_preferences(owner_id,effort) VALUES(?,?) ON CONFLICT(owner_id) DO UPDATE SET effort=excluded.effort"
      )
      .run(owner, effort);
  }
  get(owner: string): AccountPreferences {
    const row = this.sqlite
      .prepare("SELECT * FROM kosmora_account_preferences WHERE owner_id=?")
      .get(owner) as RecordRow | undefined;
    const communication = communicationPreferences(this.sqlite, owner);
    const settings: AccountPreferences = row
      ? {
          version: Number(row.version),
          relay_enabled: Boolean(row.relay_enabled),
          response_language: row.response_language as "ru" | "en",
          optimize_for: row.optimize_for as OptimizeFor,
          preferred_provider: row.preferred_provider as string | null,
          preferred_model: row.preferred_model as string | null,
          task_decomposition: row.task_decomposition === 1,
          chat_style: row.chat_style as AccountPreferences["chat_style"],
          max_total_tokens: row.max_total_tokens as number | null,
          display_name: typeof row.display_name === "string" ? row.display_name : "",
          user_gender: (row.user_gender as Gender) ?? "masculine",
          assistant_gender: (row.assistant_gender as Gender) ?? "neutral",
          updated_at: row.updated_at as string
        }
      : { ...defaults };
    return communication.version ? { ...settings, communication } : settings;
  }
  update(owner: string, next: PreferenceUpdate): AccountPreferences {
    boundedLimit(next.max_total_tokens);
    const genders: Gender[] = ["masculine", "feminine", "neutral"];
    if (
      !["ru", "en"].includes(next.response_language) ||
      !["balanced", "quality", "latency", "cost"].includes(next.optimize_for) ||
      !["standard", "concise", "detailed"].includes(next.chat_style) ||
      typeof next.relay_enabled !== "boolean" ||
      (next.task_decomposition !== undefined && typeof next.task_decomposition !== "boolean") ||
      (next.display_name !== undefined &&
        (typeof next.display_name !== "string" ||
          next.display_name.length > 80 ||
          /[\r\n\t]/.test(next.display_name))) ||
      (next.user_gender !== undefined && !genders.includes(next.user_gender)) ||
      (next.assistant_gender !== undefined && !genders.includes(next.assistant_gender)) ||
      !Number.isSafeInteger(next.expected_version)
    )
      throw new Error("Invalid preferences");
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const current = this.get(owner);
      if (current.version !== next.expected_version)
        throw new PreferenceConflictError("Settings were changed elsewhere");
      const displayName = next.display_name?.trim() ?? current.display_name;
      const userGender = next.user_gender ?? current.user_gender;
      const assistantGender = next.assistant_gender ?? current.assistant_gender;
      const insert = this.sqlite
        .prepare(`INSERT INTO kosmora_account_preferences (owner_id,version,relay_enabled,response_language,optimize_for,preferred_provider,preferred_model,chat_style,max_total_tokens,display_name,user_gender,assistant_gender,task_decomposition,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id) DO UPDATE SET version=excluded.version,relay_enabled=excluded.relay_enabled,response_language=excluded.response_language,optimize_for=excluded.optimize_for,preferred_provider=excluded.preferred_provider,preferred_model=excluded.preferred_model,chat_style=excluded.chat_style,max_total_tokens=excluded.max_total_tokens,display_name=excluded.display_name,user_gender=excluded.user_gender,assistant_gender=excluded.assistant_gender,task_decomposition=excluded.task_decomposition,updated_at=excluded.updated_at`);
      insert.run(
        owner,
        current.version + 1,
        Number(next.relay_enabled),
        next.response_language,
        next.optimize_for,
        next.preferred_provider,
        next.preferred_model,
        next.chat_style,
        next.max_total_tokens,
        displayName,
        userGender,
        assistantGender,
        Number(next.task_decomposition ?? current.task_decomposition),
        now()
      );
      this.sqlite.exec("COMMIT");
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
    return this.get(owner);
  }
  getRelay(owner: string, chatId: string): boolean {
    const row = this.sqlite
      .prepare(
        `SELECT p.relay_enabled FROM kosmora_chat_preferences p JOIN general_chats c ON c.id=p.chat_id AND c.owner_id=p.owner_id WHERE p.owner_id=? AND p.chat_id=?`
      )
      .get(owner, chatId) as { relay_enabled: number } | undefined;
    return row ? Boolean(row.relay_enabled) : this.get(owner).relay_enabled;
  }
  chatRelayOverride(owner: string, chatId: string): boolean | null {
    const row = this.sqlite
      .prepare(
        `SELECT p.relay_enabled FROM kosmora_chat_preferences p JOIN general_chats c ON c.id=p.chat_id WHERE c.owner_id=? AND p.chat_id=?`
      )
      .get(owner, chatId) as { relay_enabled: number } | undefined;
    return row ? Boolean(row.relay_enabled) : null;
  }
  setChatRelay(owner: string, chatId: string, enabled: boolean | null): void {
    if (
      !this.sqlite
        .prepare("SELECT 1 FROM general_chats WHERE id=? AND owner_id=?")
        .get(chatId, owner)
    )
      throw new Error("Chat not found");
    if (enabled === null)
      this.sqlite
        .prepare("DELETE FROM kosmora_chat_preferences WHERE owner_id=? AND chat_id=?")
        .run(owner, chatId);
    else
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_chat_preferences(chat_id,owner_id,relay_enabled) VALUES(?,?,?) ON CONFLICT(chat_id) DO UPDATE SET relay_enabled=excluded.relay_enabled`
        )
        .run(chatId, owner, Number(enabled));
  }
  private legacyTokens(owner: string): number {
    // Previous failed/cancelled/reserved attempts may have been charged. Count their upper bounds.
    const general = total(
      this.sqlite
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN u.status='committed' AND u.actual_input_tokens IS NOT NULL AND u.actual_output_tokens IS NOT NULL AND u.calculated_cost_amount IS NOT NULL AND u.currency IS NOT NULL THEN u.actual_input_tokens+u.actual_output_tokens ELSE u.estimated_input_tokens+u.max_output_tokens END),0) AS total FROM general_chat_model_usage u JOIN general_chats c ON c.id=u.chat_id WHERE c.owner_id=?`
        )
        .get(owner)
    );
    const projects = total(
      this.sqlite
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN u.status='committed' AND u.actual_input_tokens IS NOT NULL AND u.actual_output_tokens IS NOT NULL AND u.calculated_cost_amount IS NOT NULL AND u.currency IS NOT NULL THEN u.actual_input_tokens+u.actual_output_tokens ELSE u.estimated_input_tokens+u.max_output_tokens END),0) AS total FROM model_usage_ledger u JOIN projects p ON p.id=u.project_id WHERE p.owner_id=?`
        )
        .get(owner)
    );
    const retained = total(
      this.sqlite
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN status='committed' AND actual_input_tokens IS NOT NULL AND actual_output_tokens IS NOT NULL AND calculated_cost_amount IS NOT NULL AND currency IS NOT NULL THEN actual_input_tokens+actual_output_tokens ELSE estimated_input_tokens+max_output_tokens END),0) total FROM kosmora_retained_accounting WHERE owner_id=?`
        )
        .get(owner)
    );
    const aux = total(
      this.sqlite
        .prepare(
          `SELECT COALESCE(SUM(input_tokens+output_tokens),0) total FROM kosmora_auxiliary_model_usage WHERE owner_id=?`
        )
        .get(owner)
    );
    const media = total(
      this.sqlite
        .prepare(
          "SELECT COALESCE(SUM(CASE WHEN status='committed' THEN input_tokens+output_tokens WHEN status='cancelled' THEN 0 ELSE reserved_tokens END),0) total FROM kosmora_media_usage WHERE owner_id=?"
        )
        .get(owner)
    );
    return general + projects + retained + aux + media;
  }
  summary(owner: string) {
    const historic = this.legacyTokens(owner);
    const relay = total(
      this.sqlite
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN status='committed' THEN COALESCE(input_tokens,reserved_tokens)+COALESCE(output_tokens,0) ELSE reserved_tokens END),0) total FROM kosmora_relay_usage WHERE owner_id=?`
        )
        .get(owner)
    );
    const holds = total(
      this.sqlite
        .prepare(
          `SELECT COALESCE(SUM(h.max_tokens),0) total FROM kosmora_usage_holds h WHERE h.owner_id=?
      AND NOT EXISTS (SELECT 1 FROM general_chat_model_usage u JOIN general_chats c ON c.id=u.chat_id WHERE c.owner_id=h.owner_id AND u.run_id=h.run_id AND u.attempt=h.attempt)
      AND NOT EXISTS (SELECT 1 FROM model_usage_ledger u JOIN projects p ON p.id=u.project_id WHERE p.owner_id=h.owner_id AND u.run_id=h.run_id AND u.attempt=h.attempt)
      AND NOT EXISTS (SELECT 1 FROM kosmora_auxiliary_model_usage a WHERE a.owner_id=h.owner_id AND a.run_id=h.run_id AND a.attempt=h.attempt)
      AND NOT EXISTS (SELECT 1 FROM kosmora_media_usage m WHERE m.owner_id=h.owner_id AND m.hold_id=h.id)
      AND NOT EXISTS (SELECT 1 FROM kosmora_retained_accounting r WHERE r.owner_id=h.owner_id AND r.run_id=h.run_id AND r.attempt=h.attempt)
    `
        )
        .get(owner)
    );
    return {
      model_tokens_or_upper_bound: historic,
      translation_tokens_or_upper_bound: relay,
      in_flight_or_uncertain_holds: holds,
      total_counted_tokens: historic + relay + holds,
      max_total_tokens: this.get(owner).max_total_tokens,
      currency_cost: "unknown" as const
    };
  }
  reserve(
    owner: string,
    runId: string,
    attempt: number,
    maxTokens: number,
    kind: "main" | "to_en" | "from_en",
    chatId: string,
    provider: string,
    model: string,
    meter: SpendMeter = "model_tokens",
    dispatch?: "project" | "document" | "documents-v2" | "tables-v2" | "custom-connectors-v2"
  ): string {
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) throw new Error("Invalid reservation");
    if (!Number.isSafeInteger(attempt) || attempt < 0)
      throw new Error("Invalid reservation attempt");
    const id = randomUUID();
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const fence = this.sqlite
        .prepare(
          "SELECT state FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'"
        )
        .get(owner);
      if (fence) throw new Error("OWNER_DATA_FENCED");
      const dedicated =
        meter === "model_tokens" &&
        this.mirage?.provider === provider &&
        this.mirage.model === model;
      if (
        dedicated &&
        (this.getExecution(owner).model_profile !== "mirage" || !this.mirageRoute(owner))
      )
        throw new MirageUnavailable();
      // Reading an existing hold is idempotent. Only a fresh hold may start an external call.
      // Check the owning run and previous outcomes inside the same write transaction.
      if (dispatch) {
        let active: unknown;
        switch (dispatch) {
          case "project":
            active = this.sqlite
              .prepare(
                "SELECT 1 FROM runs r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.project_id=? AND p.owner_id=? AND r.status='running'"
              )
              .get(runId, chatId, owner);
            break;
          case "document":
            active = this.sqlite
              .prepare(
                "SELECT 1 FROM document_answer_runs WHERE id=? AND project_id=? AND owner_id=? AND status='running'"
              )
              .get(runId, chatId, owner);
            break;
          case "documents-v2":
            active = this.sqlite
              .prepare(
                "SELECT 1 FROM documents_v2_generation_jobs WHERE id=? AND project_id=? AND owner_id=? AND status='running'"
              )
              .get(runId, chatId, owner);
            break;
          case "tables-v2":
          case "custom-connectors-v2":
            // These services mint a fresh UUID per call and recheck permission on either side of reserve.
            active = this.sqlite
              .prepare(
                "SELECT 1 FROM projects WHERE id=? AND owner_id=? AND status='ACTIVE' AND NOT EXISTS (SELECT 1 FROM runs WHERE id=?) AND NOT EXISTS (SELECT 1 FROM document_answer_runs WHERE id=?) AND NOT EXISTS (SELECT 1 FROM documents_v2_generation_jobs WHERE id=?)"
              )
              .get(chatId, owner, runId, runId, runId);
            break;
        }
        if (
          kind !== "main" ||
          !active ||
          this.sqlite
            .prepare(
              `SELECT 1 FROM kosmora_usage_holds WHERE run_id=? AND attempt=?
           UNION ALL SELECT 1 FROM model_usage_ledger WHERE run_id=? AND attempt=?
           UNION ALL SELECT 1 FROM kosmora_auxiliary_model_usage WHERE owner_id=? AND run_id=? AND attempt=?
           UNION ALL SELECT 1 FROM kosmora_retained_accounting WHERE owner_id=? AND run_id=? AND attempt=? LIMIT 1`
            )
            .get(runId, attempt, runId, attempt, owner, runId, attempt, owner, runId, attempt)
        )
          throw new DispatchConflictError("DISPATCH_CONFLICT");
      }
      // Prior policy-controlled admissions remain one-shot after policy disablement.
      const priorAdmission = this.sqlite
        .prepare(
          `SELECT 1 FROM kosmora_spend_admissions WHERE run_id=? AND attempt=? AND stage=?
           UNION ALL SELECT 1 FROM kosmora_entitlement_admissions WHERE run_id=? AND attempt=? AND stage=? LIMIT 1`
        )
        .get(runId, attempt, kind, runId, attempt, kind);
      if (priorAdmission)
        throw new QuotaExceededError("Spend admission already exists; no redispatch");
      if (
        (this.spendPolicy || this.entitlementPolicy) &&
        (kind === "main"
          ? this.sqlite
              .prepare("SELECT 1 FROM kosmora_usage_holds WHERE run_id=? AND attempt=?")
              .get(runId, attempt)
          : this.sqlite
              .prepare("SELECT 1 FROM kosmora_relay_usage WHERE run_id=? AND attempt=? AND stage=?")
              .get(runId, attempt, kind))
      )
        throw new QuotaExceededError("Spend admission already exists; no redispatch");
      if (kind === "main") {
        const existing = this.sqlite
          .prepare(
            "SELECT id,owner_id,max_tokens FROM kosmora_usage_holds WHERE run_id=? AND attempt=?"
          )
          .get(runId, attempt) as { id: string; owner_id: string; max_tokens: number } | undefined;
        if (existing) {
          if (existing.owner_id !== owner || existing.max_tokens !== maxTokens)
            throw Error("RESERVATION_CONFLICT");
          this.sqlite.exec("COMMIT");
          return existing.id;
        }
      } else {
        const prior = this.sqlite
          .prepare(
            "SELECT id,owner_id,chat_id,provider_id,model_id,reserved_tokens FROM kosmora_relay_usage WHERE run_id=? AND stage=? AND attempt=?"
          )
          .get(runId, kind, attempt) as
          | {
              id: string;
              owner_id: string;
              chat_id: string | null;
              provider_id: string;
              model_id: string;
              reserved_tokens: number;
            }
          | undefined;
        if (prior) {
          if (
            prior.owner_id !== owner ||
            prior.chat_id !== chatId ||
            prior.provider_id !== provider ||
            prior.model_id !== model ||
            prior.reserved_tokens !== maxTokens
          )
            throw Error("RESERVATION_CONFLICT");
          this.sqlite.exec("COMMIT");
          return prior.id;
        }
      }
      const limit = this.effectiveTokenLimit(owner);
      const counted = this.summary(owner).total_counted_tokens;
      if (
        !Number.isSafeInteger(counted) ||
        counted < 0 ||
        !Number.isSafeInteger(counted + maxTokens) ||
        (limit !== null && counted + maxTokens > limit)
      )
        throw new QuotaExceededError("Token budget would be exceeded");
      if (this.entitlementPolicy) {
        try {
          admitEntitlement(this.sqlite, this.entitlementPolicy, {
            id,
            owner,
            runId,
            attempt,
            stage: kind,
            meter,
            provider,
            model,
            ...(dedicated ? { profile: "mirage" as const } : {}),
            units: meter === "model_tokens" ? maxTokens : 1
          });
        } catch {
          throw new QuotaExceededError("Plan entitlement denied");
        }
      }
      if (this.spendPolicy) {
        try {
          admitSpend(this.sqlite, this.spendPolicy, {
            id,
            owner,
            runId,
            attempt,
            stage: kind,
            provider,
            model,
            meter,
            units: meter === "model_tokens" ? maxTokens : 1
          });
        } catch {
          throw new QuotaExceededError("Monetary admission denied");
        }
      }
      if (kind === "main") {
        this.sqlite
          .prepare(
            `INSERT INTO kosmora_usage_holds(id,owner_id,run_id,attempt,max_tokens,status,created_at) VALUES(?,?,?,?,?,'reserved',?)`
          )
          .run(id, owner, runId, attempt, maxTokens, now());
      } else
        this.sqlite
          .prepare(
            `INSERT INTO kosmora_relay_usage(id,owner_id,chat_id,run_id,stage,attempt,provider_id,model_id,status,reserved_tokens,created_at) VALUES(?,?,?,?,?,?,?,?,'reserved',?,?)`
          )
          .run(id, owner, chatId, runId, kind, attempt, provider, model, maxTokens, now());
      this.sqlite.exec("COMMIT");
      return id;
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
  completeReservation(
    id: string,
    kind: "main" | "to_en" | "from_en",
    input: number | null,
    output: number | null
  ): void {
    if (kind === "main") {
      // Existing canonical run ledger is committed by the chat runtime. Only release after it commits.
      // A caller cannot erase an unknown hold: require canonical usage first.
      const hold = this.sqlite
        .prepare("SELECT owner_id,run_id,attempt FROM kosmora_usage_holds WHERE id=?")
        .get(id) as { owner_id: string; run_id: string; attempt: number } | undefined;
      if (!hold) return;
      const canonical = this.sqlite
        .prepare(
          `SELECT 1 FROM (${CANONICAL_HOLD_EVIDENCE}) WHERE owner_id=? AND run_id=? AND attempt=?`
        )
        .get(hold.owner_id, hold.run_id, hold.attempt);
      if (canonical) this.sqlite.prepare("DELETE FROM kosmora_usage_holds WHERE id=?").run(id);
      else this.uncertainReservation(id, "main");
    } else {
      if (input === null || output === null) {
        this.uncertainReservation(id, kind);
        return;
      }
      if (
        !Number.isSafeInteger(input) ||
        input < 0 ||
        !Number.isSafeInteger(output) ||
        output < 0 ||
        !Number.isSafeInteger(input + output)
      )
        throw Error("CANONICAL_USAGE_INVALID");
      this.sqlite.exec("BEGIN IMMEDIATE");
      try {
        const prior = this.sqlite
          .prepare(
            "SELECT stage,status,input_tokens,output_tokens FROM kosmora_relay_usage WHERE id=?"
          )
          .get(id) as
          | {
              stage: string;
              status: string;
              input_tokens: number | null;
              output_tokens: number | null;
            }
          | undefined;
        if (!prior || prior.stage !== kind) throw Error("RESERVATION_MISSING");
        if (
          prior.status === "committed" &&
          (prior.input_tokens !== input || prior.output_tokens !== output)
        )
          throw new CanonicalUsageConflictError(
            "Recorded translation usage differs from the replay"
          );
        if (prior.status !== "committed")
          this.sqlite
            .prepare(
              "UPDATE kosmora_relay_usage SET status='committed',input_tokens=?,output_tokens=? WHERE id=?"
            )
            .run(input, output, id);
        this.sqlite.exec("COMMIT");
      } catch (error) {
        this.sqlite.exec("ROLLBACK");
        throw error;
      }
    }
  }
  /** On restart, settle only holds backed by fully verified canonical usage.
   * Unknown tokens/pricing and all other reservations remain counted at their upper bound. */
  reconcileKnownCanonicalHolds(): number {
    const result = this.sqlite
      .prepare(
        `DELETE FROM kosmora_usage_holds WHERE EXISTS
          (SELECT 1 FROM (${CANONICAL_HOLD_EVIDENCE}) e WHERE e.owner_id=kosmora_usage_holds.owner_id
           AND e.run_id=kosmora_usage_holds.run_id AND e.attempt=kosmora_usage_holds.attempt)`
      )
      .run();
    return Number(result.changes);
  }
  uncertainReservation(id: string, kind: "main" | "to_en" | "from_en"): void {
    if (kind === "main")
      this.sqlite
        .prepare(
          `UPDATE kosmora_usage_holds SET status='uncertain' WHERE id=? AND status='reserved'`
        )
        .run(id);
    else
      this.sqlite
        .prepare(
          `UPDATE kosmora_relay_usage SET status='uncertain' WHERE id=? AND stage=? AND status='reserved'`
        )
        .run(id, kind);
  }
  /** Caller proves gateway iterator is still paused at route.selected; only local failures qualify. */
  releaseBeforeDispatch(id: string): void {
    this.sqlite.prepare("DELETE FROM kosmora_usage_holds WHERE id=? AND status='reserved'").run(id);
  }
  /** Independent document answers have canonical owner-scoped accounting, not a fake chat ledger. */
  completeAuxiliary(
    owner: string,
    runId: string,
    attempt: number,
    kind: "document",
    provider: string,
    model: string,
    input: number,
    output: number,
    cost: number | null,
    currency: string | null
  ): void {
    if (
      !Number.isSafeInteger(input) ||
      input < 0 ||
      !Number.isSafeInteger(output) ||
      output < 0 ||
      !Number.isSafeInteger(input + output) ||
      !Number.isSafeInteger(attempt) ||
      attempt < 0 ||
      cost === null ||
      !Number.isFinite(cost) ||
      cost < 0 ||
      cost > Number.MAX_SAFE_INTEGER ||
      (currency !== "USD" && currency !== "RUB")
    )
      throw Error("CANONICAL_USAGE_UNAVAILABLE");
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const h = this.sqlite
        .prepare("SELECT id FROM kosmora_usage_holds WHERE owner_id=? AND run_id=? AND attempt=?")
        .get(owner, runId, attempt) as { id: string } | undefined;
      const prior = this.sqlite
        .prepare(
          "SELECT kind,provider_id,model_id,input_tokens,output_tokens,cost_amount,currency FROM kosmora_auxiliary_model_usage WHERE owner_id=? AND run_id=? AND attempt=?"
        )
        .get(owner, runId, attempt) as
        | {
            kind: string;
            provider_id: string;
            model_id: string;
            input_tokens: number;
            output_tokens: number;
            cost_amount: number;
            currency: string;
          }
        | undefined;
      if (!h && !prior) throw Error("RESERVATION_MISSING");
      if (
        prior &&
        (prior.kind !== kind ||
          prior.provider_id !== provider ||
          prior.model_id !== model ||
          prior.input_tokens !== input ||
          prior.output_tokens !== output ||
          prior.cost_amount !== cost ||
          prior.currency !== currency)
      )
        throw new CanonicalUsageConflictError("Recorded document usage differs from the replay");
      this.sqlite
        .prepare(
          `INSERT INTO kosmora_auxiliary_model_usage(owner_id,run_id,attempt,kind,provider_id,model_id,input_tokens,output_tokens,cost_amount,currency,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner_id,run_id,attempt) DO NOTHING`
        )
        .run(owner, runId, attempt, kind, provider, model, input, output, cost, currency, now());
      if (h) this.sqlite.prepare("DELETE FROM kosmora_usage_holds WHERE id=?").run(h.id);
      this.sqlite.exec("COMMIT");
    } catch (e) {
      this.sqlite.exec("ROLLBACK");
      throw e;
    }
  }
  usage(owner: string, limit = 150) {
    const cap = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = this.sqlite
      .prepare(
        `SELECT 'chat' kind,u.chat_id chat_id,u.run_id,u.provider_id,u.model_requested model_id,u.status,u.actual_input_tokens input_tokens,u.actual_output_tokens output_tokens,u.estimated_input_tokens+u.max_output_tokens reserved_tokens,u.calculated_cost_amount cost_amount,u.currency,u.created_at,NULL stage FROM general_chat_model_usage u JOIN general_chats c ON c.id=u.chat_id WHERE c.owner_id=?
      UNION ALL SELECT 'project',p.id,u.run_id,u.provider_id,u.model_requested,u.status,u.actual_input_tokens,u.actual_output_tokens,u.estimated_input_tokens+u.max_output_tokens,u.calculated_cost_amount,u.currency,u.created_at,NULL stage FROM model_usage_ledger u JOIN projects p ON p.id=u.project_id WHERE p.owner_id=?
      UNION ALL SELECT 'translation',chat_id,run_id,provider_id,model_id,status,input_tokens,output_tokens,reserved_tokens,NULL,NULL,created_at,stage FROM kosmora_relay_usage WHERE owner_id=?
      UNION ALL SELECT 'retained-' || source,NULL,run_id,provider_id,model_requested,status,actual_input_tokens,actual_output_tokens,estimated_input_tokens+max_output_tokens,calculated_cost_amount,currency,created_at,NULL FROM kosmora_retained_accounting WHERE owner_id=?
      UNION ALL SELECT kind,NULL,run_id,provider_id,model_id,'committed',input_tokens,output_tokens,input_tokens+output_tokens,cost_amount,currency,created_at,NULL FROM kosmora_auxiliary_model_usage WHERE owner_id=?
      UNION ALL SELECT 'media-'||kind,NULL,operation_id,provider_id,model_id,status,input_tokens,output_tokens,reserved_tokens,NULL,NULL,created_at,NULL FROM kosmora_media_usage WHERE owner_id=?
      ORDER BY created_at DESC LIMIT ?`
      )
      .all(owner, owner, owner, owner, owner, owner, cap);
    return { summary: this.summary(owner), rows };
  }
  exportData(owner: string) {
    // Full owner-scoped rows from known application tables, with no truncation.
    // Auth sessions and immutable operational security audits are purposefully excluded.
    const query = (sql: string) => this.sqlite.prepare(sql).all(owner);
    return {
      format: "kosmora-account-export-v1",
      created_at: now(),
      preferences: this.get(owner),
      chat_preferences: query(
        "SELECT p.chat_id,p.relay_enabled FROM kosmora_chat_preferences p JOIN general_chats c ON c.id=p.chat_id WHERE c.owner_id=?"
      ),
      chats: query("SELECT * FROM general_chats WHERE owner_id=?"),
      chat_messages: query(
        "SELECT m.* FROM general_chat_messages m JOIN general_chats c ON c.id=m.chat_id WHERE c.owner_id=?"
      ),
      chat_runs: query(
        "SELECT r.* FROM general_chat_runs r JOIN general_chats c ON c.id=r.chat_id WHERE c.owner_id=?"
      ),
      chat_usage: query(
        "SELECT u.* FROM general_chat_model_usage u JOIN general_chats c ON c.id=u.chat_id WHERE c.owner_id=?"
      ),
      projects: query("SELECT * FROM projects WHERE owner_id=?"),
      project_chats: query(
        "SELECT c.* FROM chats c JOIN projects p ON p.id=c.project_id WHERE p.owner_id=?"
      ),
      project_messages: query(
        "SELECT m.* FROM messages m JOIN projects p ON p.id=m.project_id WHERE p.owner_id=?"
      ),
      project_runs: query(
        "SELECT r.* FROM runs r JOIN projects p ON p.id=r.project_id WHERE p.owner_id=?"
      ),
      project_usage: query(
        "SELECT u.* FROM model_usage_ledger u JOIN projects p ON p.id=u.project_id WHERE p.owner_id=?"
      ),
      project_materials: query(
        "SELECT m.* FROM project_materials m JOIN projects p ON p.id=m.project_id WHERE p.owner_id=?"
      ),
      manager_work: query(
        "SELECT w.* FROM manager_work w JOIN projects p ON p.id=w.project_id WHERE p.owner_id=?"
      ),
      manager_work_files: query(
        "SELECT f.* FROM manager_work_files f JOIN manager_work w ON w.id=f.execution_id WHERE w.owner_id=?"
      ),
      github_change_drafts: query("SELECT * FROM github_change_drafts WHERE owner_id=?"),
      relay_usage: query("SELECT * FROM kosmora_relay_usage WHERE owner_id=?"),
      usage_holds: query("SELECT * FROM kosmora_usage_holds WHERE owner_id=?"),
      spend_admissions: query("SELECT * FROM kosmora_spend_admissions WHERE owner_id=?"),
      entitlement_terms: query("SELECT * FROM kosmora_entitlement_terms WHERE owner_id=?"),
      cloud_compute_admissions: query(
        "SELECT * FROM kosmora_cloud_compute_admissions WHERE owner_id=?"
      ),
      entitlement_admissions: query(
        "SELECT * FROM kosmora_entitlement_admissions WHERE owner_id=?"
      ),
      token_credit_grants: query("SELECT * FROM kosmora_token_credit_grants WHERE owner_id=?"),
      pay_offers: query("SELECT * FROM kosmora_pay_offers WHERE owner_id=?"),
      pay_fulfillments: query("SELECT * FROM kosmora_pay_fulfillments WHERE owner_id=?"),
      note: "Authentication sessions, immutable security audits, and unrelated external provider data are not included."
    };
  }
  createDeleteChallenge(owner: string) {
    const token = randomBytes(24).toString("base64url");
    const digest = createHash("sha256").update(token).digest("hex");
    this.sqlite
      .prepare(
        `INSERT INTO kosmora_data_delete_challenges(owner_id,digest,expires_at) VALUES(?,?,?) ON CONFLICT(owner_id) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`
      )
      .run(owner, digest, new Date(Date.now() + 5 * 60_000).toISOString());
    return {
      confirmation_token: token,
      expires_in_seconds: 300,
      required_phrase: "УДАЛИТЬ МОИ ДАННЫЕ"
    };
  }
  /** Disabled: direct chat/project cascades previously destroyed accounting and ignored adjacent stores. */
  deleteData(_owner: string, _token: string, _phrase: string): never {
    void _owner;
    void _token;
    void _phrase;
    throw new Error("Use OwnerPrivacyCoordinator with all mandatory adapters and quiesce");
  }
}
