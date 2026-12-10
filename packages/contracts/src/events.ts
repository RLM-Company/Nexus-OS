import { Type, type Static } from "typebox";
import { EntityIdSchema, IsoDateTimeSchema } from "./primitives.js";

const RunRefSchema = Type.Object({ run_id: EntityIdSchema }, { additionalProperties: false });

export const StreamEventSchema = Type.Union([
  Type.Object({
    type: Type.Literal("run.progress"),
    data: Type.Object(
      {
        run_id: EntityIdSchema,
        sequence: Type.Integer({ minimum: 1 }),
        stage: Type.Union([
          Type.Literal("source_read_started"),
          Type.Literal("source_read_settled")
        ])
      },
      { additionalProperties: false }
    )
  }),
  /** The run was accepted and is waiting before model dispatch. Emitted before
   * run.started so queue time can be measured without inventing it. */
  Type.Object({
    type: Type.Literal("queued"),
    data: Type.Object(
      { run_id: EntityIdSchema, timestamp: IsoDateTimeSchema },
      { additionalProperties: false }
    )
  }),
  /** A validated tool call from the Model Gateway, forwarded to chat observers.
   * Never an executable partial argument delta. */
  Type.Object({
    type: Type.Literal("tool.call"),
    data: Type.Object(
      {
        run_id: EntityIdSchema,
        id: Type.String({ minLength: 1, maxLength: 128 }),
        name: Type.String({ minLength: 1, maxLength: 128 }),
        arguments: Type.String()
      },
      { additionalProperties: false }
    )
  }),
  Type.Object({
    type: Type.Literal("run.started"),
    data: Type.Object(
      { run_id: EntityIdSchema, timestamp: IsoDateTimeSchema },
      { additionalProperties: false }
    )
  }),
  Type.Object({
    type: Type.Literal("message.started"),
    data: Type.Object(
      { run_id: EntityIdSchema, message_id: EntityIdSchema },
      { additionalProperties: false }
    )
  }),
  Type.Object({
    type: Type.Literal("message.delta"),
    data: Type.Object(
      {
        run_id: EntityIdSchema,
        message_id: EntityIdSchema,
        seq: Type.Integer({ minimum: 0 }),
        delta: Type.String()
      },
      { additionalProperties: false }
    )
  }),
  Type.Object({
    type: Type.Literal("message.completed"),
    data: Type.Object(
      {
        run_id: EntityIdSchema,
        message_id: EntityIdSchema,
        size: Type.Integer({ minimum: 0 }),
        finish_reason: Type.String({ minLength: 1, maxLength: 128 })
      },
      { additionalProperties: false }
    )
  }),
  Type.Object({
    type: Type.Literal("run.completed"),
    data: Type.Object(
      {
        run_id: EntityIdSchema,
        provider: Type.String({ minLength: 1, maxLength: 128, pattern: "^[^\\s]+$" }),
        model_resolved: Type.String({ minLength: 1, maxLength: 256, pattern: "^[^\\s]+$" })
      },
      { additionalProperties: false }
    )
  }),
  Type.Object({
    type: Type.Literal("run.failed"),
    data: Type.Object(
      {
        run_id: EntityIdSchema,
        error_code: Type.String({ minLength: 1, maxLength: 128, pattern: "^[^\\s]+$" }),
        retryable: Type.Boolean()
      },
      { additionalProperties: false }
    )
  }),
  Type.Object({
    type: Type.Literal("run.cancelled"),
    data: RunRefSchema
  }),
  Type.Object({
    type: Type.Literal("heartbeat"),
    data: Type.Object({ timestamp: IsoDateTimeSchema }, { additionalProperties: false })
  })
]);
export type StreamEvent = Static<typeof StreamEventSchema>;
