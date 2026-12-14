import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { IdentityContext } from "@cosmora/contracts";
import { Type } from "typebox";
import type { IdentityStore } from "@cosmora/db";
import { assertCustomOwnerSession } from "./integrations/custom-connector-session.js";

export function parseFinanceAdmins(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const values: unknown = JSON.parse(raw);
  if (
    !Array.isArray(values) ||
    values.length !== 2 ||
    values.some(
      (value: unknown) => typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/u.test(value)
    ) ||
    new Set(values).size !== 2
  )
    throw Error("INVALID_FINANCE_ADMIN_IDS");
  return values as string[];
}

type Dependencies = {
  sqlite: DatabaseSync;
  admins: readonly string[];
  identityFor: (request: FastifyRequest) => IdentityContext;
  origin: string;
  identityStore?: Pick<IdentityStore, "getSession" | "getActor">;
};

export function registerFinanceControlRoutes(app: FastifyInstance, options: Dependencies) {
  const { sqlite, admins, identityFor } = options;
  const origin = new URL(options.origin).origin;
  const path = "/api/v1/finance-admin";
  const activeAdmin = (owner: string) =>
    admins.includes(owner) &&
    !sqlite
      .prepare("SELECT 1 FROM kosmora_owner_data_lifecycle WHERE owner_id=? AND state<>'active'")
      .get(owner);
  const authorized = (identity: IdentityContext) =>
    admins.length === 2 &&
    new Set(admins).size === 2 &&
    admins.includes(identity.owner_id) &&
    identity.actor_kind === "owner" &&
    identity.actor_id === identity.owner_id &&
    identity.assurance !== "local" &&
    activeAdmin(identity.owner_id);
  const guarded = (
    request: FastifyRequest,
    reply: FastifyReply,
    mutate: boolean,
    fn: (actor: string) => unknown
  ) => {
    reply.header("Cache-Control", "private, no-store");
    const identity = identityFor(request);
    if (!authorized(identity)) return reply.code(403).send({ error: "FINANCE_ADMIN_REQUIRED" });
    if (
      mutate &&
      (identity.assurance !== "multi_factor" ||
        request.headers.origin !== origin ||
        request.headers["x-kosmora-finance-consent"] !== "explicit")
    )
      return reply.code(403).send({ error: "FINANCE_MFA_AND_CONSENT_REQUIRED" });
    if (mutate) {
      try {
        assertCustomOwnerSession(identity, options.identityStore);
      } catch {
        return reply.code(403).send({ error: "FINANCE_MFA_AND_CONSENT_REQUIRED" });
      }
    }
    return reply.send(fn(identity.actor_id));
  };
  app.get(path + "/summary", (request, reply) =>
    guarded(request, reply, false, () => {
      sqlite.exec("SAVEPOINT finance_admin_snapshot");
      try {
        const report = {
          confirmed_gross_minor: sqlite
            .prepare(
              "SELECT COALESCE(SUM(amount_minor),0) total,COUNT(*) orders FROM pay_orders WHERE status='succeeded' AND currency='RUB'"
            )
            .get(),
          verified_refund_minor: sqlite
            .prepare("SELECT COALESCE(SUM(amount_minor),0) total FROM kosmora_verified_refunds")
            .get()?.total,
          refund_reconciliation_complete: false,
          uncertain_creates: sqlite
            .prepare(
              "SELECT COUNT(*) total FROM pay_orders p JOIN pay_order_dispatches d ON d.order_id=p.id WHERE p.status='created' AND p.provider_payment_id IS NULL"
            )
            .get()?.total,
          pending_orders: sqlite
            .prepare("SELECT COUNT(*) total FROM pay_orders WHERE status IN ('created','pending')")
            .get()?.total,
          fulfilled_orders: sqlite
            .prepare("SELECT COUNT(*) total FROM kosmora_pay_fulfillments")
            .get()?.total,
          admitted_costs: sqlite
            .prepare(
              "SELECT currency,meter,SUM(ceiling_micros) admitted_micros,COUNT(*) attempts FROM kosmora_spend_admissions GROUP BY currency,meter ORDER BY currency,meter"
            )
            .all(),
          unsettled_holds: sqlite.prepare("SELECT COUNT(*) total FROM kosmora_usage_holds").get()
            ?.total,
          receipt_diagnostics: {
            spend_receipts: sqlite.prepare("SELECT COUNT(*) n FROM kosmora_spend_admissions").get()
              ?.n,
            entitlement_receipts: sqlite
              .prepare("SELECT COUNT(*) n FROM kosmora_entitlement_admissions")
              .get()?.n,
            inconsistent_pairs: sqlite
              .prepare(
                `SELECT COUNT(*) n FROM kosmora_spend_admissions s
                 JOIN kosmora_entitlement_admissions e ON e.id=s.id
                 WHERE e.owner_id<>s.owner_id OR e.run_id<>s.run_id OR e.attempt<>s.attempt
                   OR e.stage<>s.stage OR e.meter<>s.meter OR e.units<>s.units`
              )
              .get()?.n,
            media_without_exact_quote: sqlite
              .prepare(
                `SELECT COUNT(*) n FROM kosmora_media_usage m
                 WHERE NOT EXISTS (
                   SELECT 1 FROM kosmora_spend_admissions s
                   WHERE s.id=m.hold_id AND s.owner_id=m.owner_id
                     AND s.run_id='media:'||m.operation_id AND s.attempt=1 AND s.stage='main'
                     AND s.provider_id=m.provider_id AND s.model_id=m.model_id
                     AND s.meter='media:'||m.kind AND s.units=1
                 )`
              )
              .get()?.n
          },
          invoices_reconciled: false,
          actual_profit: null,
          bank_balance: null,
          execution_enabled: false
        };
        sqlite.exec("RELEASE finance_admin_snapshot");
        return report;
      } catch (error) {
        sqlite.exec("ROLLBACK TO finance_admin_snapshot; RELEASE finance_admin_snapshot");
        throw error;
      }
    })
  );
  app.get(path + "/proposals", (request, reply) =>
    guarded(request, reply, false, () => ({
      items: sqlite
        .prepare(
          `SELECT p.*, (SELECT COUNT(*) FROM kosmora_finance_approvals a
            WHERE a.proposal_id=p.id AND a.actor_id<>p.created_by AND a.actor_id IN (?,?)
            AND NOT EXISTS (SELECT 1 FROM kosmora_owner_data_lifecycle l
              WHERE l.owner_id=a.actor_id AND l.state<>'active')) approvals
            FROM kosmora_finance_proposals p ORDER BY p.created_at DESC,p.id LIMIT 100`
        )
        .all(admins[0]!, admins[1]!)
        .map((row) => ({
          ...row,
          state:
            String(row.expires_at) <= new Date().toISOString()
              ? "expired"
              : !activeAdmin(String(row.created_by))
                ? "administrator_changed"
                : Number(row.approvals) > 0
                  ? "approved_for_manual_review"
                  : "awaiting_second_admin",
          executed: false
        }))
    }))
  );
  type Body = {
    kind: "refund_review" | "payout_review";
    order_id?: string;
    amount_minor: number;
    reason: string;
  };
  app.post<{ Body: Body }>(
    path + "/proposals",
    {
      schema: {
        body: Type.Object(
          {
            kind: Type.Union([Type.Literal("refund_review"), Type.Literal("payout_review")]),
            order_id: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
            amount_minor: Type.Integer({ minimum: 1, maximum: 100000000 }),
            reason: Type.String({ minLength: 1, maxLength: 300 })
          },
          { additionalProperties: false }
        )
      }
    },
    (request, reply) =>
      guarded(request, reply, true, (actor) => {
        const body = request.body;
        if (!body.reason.trim() || Boolean(body.order_id) !== (body.kind === "refund_review"))
          return { accepted: false, error: "INVALID_PROPOSAL" };
        if (
          body.kind === "refund_review" &&
          !sqlite
            .prepare(
              "SELECT 1 FROM pay_orders p WHERE id=? AND status='succeeded' AND currency='RUB' AND amount_minor=? AND NOT EXISTS (SELECT 1 FROM kosmora_verified_refunds r WHERE r.order_id=p.id) AND EXISTS (SELECT 1 FROM pay_order_events e WHERE e.order_id=p.id AND e.owner_id=p.owner_id AND e.status='succeeded' AND e.source='provider.verified_read')"
            )
            .get(body.order_id!, body.amount_minor)
        )
          return { accepted: false, error: "VERIFIED_FULL_ORDER_REQUIRED" };
        const id = randomUUID();
        const time = Date.now();
        try {
          sqlite
            .prepare(
              "INSERT INTO kosmora_finance_proposals(id,kind,order_id,amount_minor,currency,reason,created_by,created_at,expires_at) VALUES(?,?,?,?,'RUB',?,?,?,?)"
            )
            .run(
              id,
              body.kind,
              body.order_id ?? null,
              body.amount_minor,
              body.reason.trim(),
              actor,
              new Date(time).toISOString(),
              new Date(time + 86400000).toISOString()
            );
          return { accepted: true, id, state: "awaiting_second_admin", executed: false };
        } catch {
          return { accepted: false, error: "PROPOSAL_CONFLICT" };
        }
      })
  );
  app.post<{ Params: { id: string } }>(
    path + "/proposals/:id/approve",
    { schema: { params: Type.Object({ id: Type.String({ minLength: 1, maxLength: 64 }) }) } },
    (request, reply) =>
      guarded(request, reply, true, (actor) => {
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          const row = sqlite
            .prepare("SELECT * FROM kosmora_finance_proposals WHERE id=?")
            .get(request.params.id);
          if (
            !row ||
            row.created_by === actor ||
            !activeAdmin(String(row.created_by)) ||
            !activeAdmin(actor) ||
            String(row.expires_at) <= new Date().toISOString()
          ) {
            sqlite.exec("ROLLBACK");
            return { accepted: false, error: "INDEPENDENT_APPROVAL_REQUIRED" };
          }
          sqlite
            .prepare(
              "INSERT OR IGNORE INTO kosmora_finance_approvals(proposal_id,actor_id,created_at) VALUES(?,?,?)"
            )
            .run(request.params.id, actor, new Date().toISOString());
          sqlite.exec("COMMIT");
          return { accepted: true, state: "approved_for_manual_review", executed: false };
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      })
  );
}
