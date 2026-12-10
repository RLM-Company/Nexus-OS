import { Type, type Static } from "typebox";
import { GeneralChatSchema } from "./domain.js";

const identity = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
});
export const CreateChatBranchSchema = Type.Union([
  Type.Object(
    {
      client_branch_id: identity,
      message_id: Type.String({ minLength: 1, maxLength: 128 }),
      kind: Type.Literal("edit"),
      content: Type.String({ minLength: 1, maxLength: 100_000, pattern: "\\S" })
    },
    { additionalProperties: false }
  ),
  Type.Object(
    {
      client_branch_id: identity,
      message_id: Type.String({ minLength: 1, maxLength: 128 }),
      kind: Type.Literal("regenerate")
    },
    { additionalProperties: false }
  )
]);
export type CreateChatBranch = Static<typeof CreateChatBranchSchema>;
export const ForkChatSchema = Type.Object(
  {
    client_branch_id: identity,
    message_id: Type.String({ minLength: 1, maxLength: 128 }),
    kind: Type.Literal("fork")
  },
  { additionalProperties: false }
);
export type ForkChat = Static<typeof ForkChatSchema>;
export const ForkChatResponseSchema = Type.Object(
  { chat: GeneralChatSchema },
  { additionalProperties: false }
);
export type ForkChatResponse = Static<typeof ForkChatResponseSchema>;
export const ChatBranchListSchema = Type.Object(
  {
    root_chat_id: Type.String(),
    fork_origin: Type.Optional(Type.Object({ chat_id: Type.String(), message_id: Type.String() })),
    items: Type.Array(
      Type.Object(
        {
          chat_id: Type.String(),
          parent_chat_id: Type.Optional(Type.String()),
          title: Type.String(),
          kind: Type.Union([
            Type.Literal("original"),
            Type.Literal("edit"),
            Type.Literal("regenerate")
          ]),
          created_at: Type.String()
        },
        { additionalProperties: false }
      )
    )
  },
  { additionalProperties: false }
);
export type ChatBranchList = Static<typeof ChatBranchListSchema>;
