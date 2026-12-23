import { Type, type Static } from "typebox";

const Id = Type.String({ pattern: "^[A-Za-z0-9_-]{1,80}$" });
export const OrganizationMessageTargetSchema = Type.Union([
  Type.Object({ kind: Type.Literal("direct"), assignment_id: Id }, { additionalProperties: false }),
  Type.Object(
    {
      kind: Type.Literal("group"),
      assignment_ids: Type.Array(Id, { minItems: 2, maxItems: 32, uniqueItems: true })
    },
    { additionalProperties: false }
  ),
  Type.Object(
    { kind: Type.Literal("department"), department_id: Id },
    { additionalProperties: false }
  ),
  Type.Object({ kind: Type.Literal("broadcast") }, { additionalProperties: false }),
  Type.Object(
    { kind: Type.Literal("escalation"), assignment_id: Id },
    { additionalProperties: false }
  )
]);
export const OrganizationMessageInputSchema = Type.Object(
  {
    client_request_id: Id,
    expected_version: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 }),
    target: OrganizationMessageTargetSchema,
    text: Type.String({ minLength: 1, maxLength: 4000 })
  },
  { additionalProperties: false }
);
export type OrganizationMessageInput = Static<typeof OrganizationMessageInputSchema>;
export type OrganizationMessageTarget = Static<typeof OrganizationMessageTargetSchema>;

export type OrganizationMessageRecipient = {
  assignment_id: string;
  participant_id: string;
  department_id: string;
  title: string;
  name: string;
};
export type OrganizationMessageArtifact = {
  artifact_id: string;
  project_id: string;
  work_id: string;
  name: string;
  version: number;
  bytes: number;
  sha256: string;
};
export type OrganizationMessage = {
  sequence: number;
  team_scope: string;
  organization_version: number;
  client_request_id: string;
  author:
    | { kind: "owner"; actor_id: string }
    | {
        kind: "agent";
        assignment_id: string;
        participant_id: string;
        work_id: string;
        graph_id: string;
        node_id: string;
      };
  target: OrganizationMessageTarget;
  recipients: OrganizationMessageRecipient[];
  text: string;
  /** Server-resolved published references, never model-supplied paths. */
  artifacts?: OrganizationMessageArtifact[];
  conversation?: { kind: "request" } | { kind: "reply"; request_sequence: number };
  created_at: string;
  delivery_status: "recorded";
  execution_enabled: false;
};
/** Owner-selected inbox and direct outbound audience for one Work dispatch. */
export type OrganizationCommunicationGrant = {
  experience?: "personal" | "network";
  recipient_assignment_ids: string[];
  inbox_sequences: number[];
};
export type OrganizationMessagePage = { items: OrganizationMessage[]; next_cursor: number | null };

export type StarsCase = {
  result?: "worked" | "failed" | "unknown";
  situation: string;
  action: string;
  outcome: string;
  lesson: string;
};
export function parseStarsCase(raw: string): StarsCase | null {
  if (raw.length > 2500) return null;
  try {
    const obj: unknown = JSON.parse(raw);
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const hasResult = Object.hasOwn(obj, "result");
    if (Object.keys(obj).length !== (hasResult ? 5 : 4)) return null;
    if (hasResult) {
      const result = (obj as { result: unknown }).result;
      if (result !== "worked" && result !== "failed" && result !== "unknown") return null;
    }
    const fields = ["situation", "action", "outcome", "lesson"] as const;
    for (const key of fields) {
      const v = (obj as Record<string, unknown>)[key];
      if (
        typeof v !== "string" ||
        !v.trim() ||
        v.length > 360 ||
        /[\p{Cc}\p{Cf}]|https?:\/\/|\S+@\S+|(?:sk-|github_pat_|ghp_)\S{8,}|(?:password|token|пароль|токен|api[_ -]?key)\s*[:=]|bearer\s+/iu.test(
          v
        )
      )
        return null;
    }
    return obj as StarsCase;
  } catch {
    return null;
  }
}
