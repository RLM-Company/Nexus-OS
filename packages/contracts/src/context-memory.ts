import { Type, type Static } from "typebox";
import { IsoDateTimeSchema } from "./primitives.js";

const id = Type.String({ minLength: 1, maxLength: 128 });
const text = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: "\\S" });
export const MemoryTargetSchema = Type.Object(
  { kind: Type.Union([Type.Literal("chat"), Type.Literal("project")]), id },
  { additionalProperties: false }
);
export type MemoryTarget = Static<typeof MemoryTargetSchema>;
export const MemorySourceInputSchema = Type.Object(
  {
    kind: Type.Union([Type.Literal("chat_message"), Type.Literal("project_message")]),
    message_id: id,
    quote: text(2000)
  },
  { additionalProperties: false }
);
export const ContextMemoryInputSchema = Type.Object(
  {
    scope: Type.Union([Type.Literal("personal"), Type.Literal("chat"), Type.Literal("project")]),
    scope_id: Type.Union([id, Type.Null()]),
    kind: Type.Union([
      Type.Literal("fact"),
      Type.Literal("preference"),
      Type.Literal("decision"),
      Type.Literal("constraint"),
      Type.Literal("hypothesis")
    ]),
    title: text(160),
    content: text(2000),
    pinned: Type.Boolean(),
    expires_at: Type.Union([IsoDateTimeSchema, Type.Null()]),
    source: Type.Union([MemorySourceInputSchema, Type.Null()])
  },
  { additionalProperties: false }
);
export type ContextMemoryInput = Static<typeof ContextMemoryInputSchema>;
export const ContextMemoryCreateSchema = Type.Object(
  { ...ContextMemoryInputSchema.properties, client_creation_id: Type.Optional(id) },
  { additionalProperties: false }
);
export const ContextMemoryUpdateSchema = Type.Object(
  {
    ...ContextMemoryInputSchema.properties,
    expected_version: Type.Integer({ minimum: 1, maximum: 1_000_000 })
  },
  { additionalProperties: false }
);
export const ContextMemorySettingsInputSchema = Type.Object(
  {
    enabled: Type.Boolean(),
    compact_history: Type.Optional(Type.Boolean()),
    use_personal: Type.Boolean(),
    source_chat_ids: Type.Array(id, { maxItems: 32, uniqueItems: true }),
    project_ids: Type.Array(id, { maxItems: 8, uniqueItems: true }),
    expected_version: Type.Integer({ minimum: 0, maximum: 1_000_000 })
  },
  { additionalProperties: false }
);
export type ContextMemorySettingsInput = Static<typeof ContextMemorySettingsInputSchema>;
export interface ContextMemorySettings extends Omit<
  ContextMemorySettingsInput,
  "expected_version"
> {
  compact_history: boolean;
  version: number;
}
export interface ContextMemorySource {
  kind: "chat_message" | "project_message";
  message_id: string;
  chat_id: string;
  project_id: string | null;
  role: "user" | "assistant";
  /** Runtime evidence may leave this empty when its literal text is already in item.text.
   * Persisted source inputs still require a nonempty, verified original quote. */
  quote: string;
  sha256: string;
}
export interface ContextMemoryEntry extends Omit<ContextMemoryInput, "source"> {
  id: string;
  version: number;
  source: ContextMemorySource | null;
  source_status: "current" | "changed" | "unavailable" | "manual";
  /** True when expires_at is in the past: the entry is retained for history but
   * is never recalled. Optional for older snapshots. */
  expired?: boolean;
  created_at: string;
  updated_at: string;
}
export interface ContextMemoryEvidence {
  reference: string;
  kind: "memory" | "history";
  text: string;
  title: string;
  source: ContextMemorySource | null;
  memory_kind?: ContextMemoryInput["kind"];
  /** Persisted scope metadata. A reference is the stable record identity; a title is not. */
  memory_scope?: ContextMemoryInput["scope"];
  memory_scope_id?: string | null;
  version?: number;
  excerpt_only: boolean;
  priority?: boolean;
  sequence?: number;
  /** Trusted hybrid retrieval order, not model confidence or source authority. */
  retrieval_rank?: number;
  /** Set by recall when this item actually answered the query, not merely kept
   * as a mandatory constraint/preference. Drives the bundle honesty signal. */
  matched?: boolean;
}
export interface ContextMemoryBundle {
  format: "kosmora.context-memory.v1";
  target: MemoryTarget;
  items: ContextMemoryEvidence[];
  omitted: number;
  priority_omitted: number;
  /** UTF-8 size of this entire JSON bundle; conservative bound, NOT actual model tokens. */
  bytes: number;
  budget_bytes: number;
  retrieval: "lexical" | "hybrid";
  /** Machine-readable honesty signal. "absent" means no recalled source actually
   * answers the current question: the items may still contain mandatory
   * constraints/preferences that must stay in context, but they are NOT an answer
   * or a confirmation. Never set "matched" from topical similarity alone.
   * Optional for older fixtures; the active store always sets it. */
  answer_evidence?: "matched" | "absent";
  /** How many items actually matched the query (query-term overlap or a passing
   * semantic gate), excluding items kept only because they are mandatory.
   * Optional for older fixtures; the active store always sets it. */
  matched_items?: number;
  semantic_retrieval?: {
    encoder: string;
    candidates: number;
    limited: boolean;
    index?: {
      state: "building" | "ready" | "capacity" | "blocked";
      indexed_sources: number;
      indexed_chunks: number;
      scan_limited: boolean;
    };
  };
}

/** Local, transient inference only. Implementations must bound time and concurrency. */
export interface ContextMemoryRanker {
  rank(
    query: string,
    passages: readonly string[],
    signal?: AbortSignal
  ): Promise<{ encoder: string; scores: number[] }>;
}
export interface ContextMemoryEncoder extends ContextMemoryRanker {
  readonly encoder: string;
  /** Join native work retired by cancellation, without stopping other owners' active requests. */
  drain(): Promise<void>;
  /** Low-priority caller may skip IO while the shared encoder is cold/busy. */
  readyForBackground?(): boolean;
  embed(
    kind: "query" | "passage",
    texts: readonly string[],
    signal?: AbortSignal
  ): Promise<{ encoder: string; vectors: (number[] | null)[] }>;
}
