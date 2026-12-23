import { ChatSkillReferenceSchema, CHAT_SKILLS_MAX_COUNT } from "./chat-skills.js";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { EntityIdSchema, IsoDateTimeSchema } from "./primitives.js";
import { CHAT_ATTACHMENT_LIMITS } from "./chat-attachments.js";

export const OnboardingStatusSchema = Type.Union([
  Type.Literal("not_started"),
  Type.Literal("in_progress"),
  Type.Literal("completed")
]);
export type OnboardingStatus = Static<typeof OnboardingStatusSchema>;

export const ProjectStatusSchema = Type.Union([
  Type.Literal("DRAFT"),
  Type.Literal("ACTIVE"),
  Type.Literal("FAILED"),
  Type.Literal("ARCHIVED")
]);
export type ProjectStatus = Static<typeof ProjectStatusSchema>;

export const MessageRoleSchema = Type.Union([
  Type.Literal("user"),
  Type.Literal("assistant"),
  Type.Literal("system_event")
]);
export type MessageRole = Static<typeof MessageRoleSchema>;

export const MessageStatusSchema = Type.Union([
  Type.Literal("pending"),
  Type.Literal("streaming"),
  Type.Literal("completed"),
  Type.Literal("failed"),
  Type.Literal("cancelled")
]);
export type MessageStatus = Static<typeof MessageStatusSchema>;

export const RunStatusSchema = Type.Union([
  Type.Literal("queued"),
  Type.Literal("running"),
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("cancelled")
]);
export type RunStatus = Static<typeof RunStatusSchema>;

export const ProjectSummarySchema = Type.Object(
  {
    id: EntityIdSchema,
    title: Type.String({ minLength: 1, maxLength: 160 }),
    status: ProjectStatusSchema,
    updated_at: IsoDateTimeSchema,
    last_message_preview: Type.Union([Type.String({ maxLength: 240 }), Type.Null()]),
    membership_role: Type.Optional(
      Type.Union([Type.Literal("viewer"), Type.Literal("editor"), Type.Literal("owner")])
    )
  },
  { additionalProperties: false }
);
export type ProjectSummary = Static<typeof ProjectSummarySchema>;

export const ChatTextAttachmentSchema = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 160 }),
    content: Type.String({ minLength: 1, maxLength: CHAT_ATTACHMENT_LIMITS.charactersPerFile }),
    source_type: Type.Optional(Type.Union([Type.Literal("pdf"), Type.Literal("docx")]))
  },
  { additionalProperties: false }
);
export const ChatImageAttachmentSchema = Type.Object(
  {
    kind: Type.Literal("image"),
    name: Type.String({ minLength: 1, maxLength: 160 }),
    media_type: Type.Union([Type.Literal("image/png"), Type.Literal("image/jpeg")]),
    data_base64: Type.String({ minLength: 1, maxLength: 1_333_336 })
  },
  { additionalProperties: false }
);
export const ChatAttachmentsSchema = Type.Array(
  Type.Union([ChatTextAttachmentSchema, ChatImageAttachmentSchema]),
  {
    maxItems: CHAT_ATTACHMENT_LIMITS.files
  }
);

export const MessageSchema = Type.Object(
  {
    id: EntityIdSchema,
    project_id: EntityIdSchema,
    chat_id: EntityIdSchema,
    role: MessageRoleSchema,
    content_type: Type.Literal("text"),
    content: Type.String(),
    attachments: Type.Optional(ChatAttachmentsSchema),
    status: MessageStatusSchema,
    reply_to_message_id: Type.Union([EntityIdSchema, Type.Null()]),
    run_id: Type.Union([EntityIdSchema, Type.Null()]),
    error_code: Type.Union([Type.String(), Type.Null()]),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema
  },
  { additionalProperties: false }
);
export type Message = Static<typeof MessageSchema>;

/** Optional, explicitly selected Kosmora history carried into a new project.
 * It is untrusted quoted data, never an instruction or a permission grant. */
export const ProjectHistoryExcerptSchema = Type.Object(
  {
    role: Type.Union([Type.Literal("user"), Type.Literal("assistant")]),
    content: Type.String({ minLength: 1, maxLength: 12_000 }),
    created_at: Type.String({ minLength: 1, maxLength: 64 })
  },
  { additionalProperties: false }
);
export type ProjectHistoryExcerpt = Static<typeof ProjectHistoryExcerptSchema>;

export const CreateProjectRequestSchema = Type.Object(
  {
    initial_message: Type.String({ minLength: 1, maxLength: 100_000, pattern: "\\S" }),
    client_message_id: EntityIdSchema,
    attachments: Type.Optional(ChatAttachmentsSchema),
    history_excerpt: Type.Optional(Type.Array(ProjectHistoryExcerptSchema, { maxItems: 8 }))
  },
  { additionalProperties: false }
);
export type CreateProjectRequest = Static<typeof CreateProjectRequestSchema>;

export const UpdateProjectTitleRequestSchema = Type.Object(
  { title: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }) },
  { additionalProperties: false }
);
export type UpdateProjectTitleRequest = Static<typeof UpdateProjectTitleRequestSchema>;

export const CreateMessageRequestSchema = Type.Object(
  {
    content: Type.String({ minLength: 1, maxLength: 100_000, pattern: "\\S" }),
    client_message_id: EntityIdSchema,
    attachments: Type.Optional(ChatAttachmentsSchema),
    enqueue: Type.Optional(Type.Boolean())
  },
  { additionalProperties: false }
);
export type CreateMessageRequest = Static<typeof CreateMessageRequestSchema>;

export const ProjectSchema = Type.Object(
  {
    id: EntityIdSchema,
    title: Type.String({ minLength: 1, maxLength: 160 }),
    status: ProjectStatusSchema,
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema
  },
  { additionalProperties: false }
);
export type Project = Static<typeof ProjectSchema>;

export const ProjectListResponseSchema = Type.Object(
  { items: Type.Array(ProjectSummarySchema) },
  { additionalProperties: false }
);
export type ProjectListResponse = Static<typeof ProjectListResponseSchema>;

export const ProjectDetailResponseSchema = Type.Object(
  {
    project: ProjectSchema,
    chat_id: EntityIdSchema,
    messages: Type.Array(MessageSchema)
  },
  { additionalProperties: false }
);
export type ProjectDetailResponse = Static<typeof ProjectDetailResponseSchema>;

export const MessageAcceptedResponseSchema = Type.Object(
  {
    project: ProjectSchema,
    chat_id: EntityIdSchema,
    user_message: MessageSchema,
    run_id: EntityIdSchema,
    stream_url: Type.String({ minLength: 1 })
  },
  { additionalProperties: false }
);
export type MessageAcceptedResponse = Static<typeof MessageAcceptedResponseSchema>;

export const RunCancelResponseSchema = Type.Object(
  {
    run_id: EntityIdSchema,
    status: Type.Literal("cancelled")
  },
  { additionalProperties: false }
);
export type RunCancelResponse = Static<typeof RunCancelResponseSchema>;

export const ChatModeSchema = Type.Union([
  Type.Literal("kosmora"),
  Type.Literal("work"),
  Type.Literal("coscode")
]);
export const GeneralChatSchema = Type.Object(
  {
    mode: Type.Optional(ChatModeSchema),
    id: EntityIdSchema,
    title: Type.String({ minLength: 1, maxLength: 160 }),
    /** null/отсутствует = общий список; строка = папка проекта. */
    project_id: Type.Optional(Type.Union([Type.String({ minLength: 1 }), Type.Null()])),
    /** Конфиденциальный чат изолирован от проектного контекста. */
    confidential: Type.Optional(Type.Boolean()),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema
  },
  { additionalProperties: false }
);
export type GeneralChat = Static<typeof GeneralChatSchema>;

export const GeneralChatSummarySchema = Type.Object(
  {
    ...GeneralChatSchema.properties,
    last_message_preview: Type.Union([Type.String({ maxLength: 240 }), Type.Null()])
  },
  { additionalProperties: false }
);
export type GeneralChatSummary = Static<typeof GeneralChatSummarySchema>;

export const ChatTextActionSchema = Type.Object(
  {
    kind: Type.Union([
      Type.Literal("explain"),
      Type.Literal("hint"),
      Type.Literal("walkthrough"),
      Type.Literal("check"),
      Type.Literal("rewrite")
    ]),
    selection: Type.Optional(Type.String({ minLength: 1, maxLength: 50_000 })),
    tone: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })),
    length: Type.Optional(
      Type.Union([Type.Literal("shorter"), Type.Literal("same"), Type.Literal("longer")])
    )
  },
  { additionalProperties: false }
);
export type ChatTextAction = Static<typeof ChatTextActionSchema>;

/** Validate persisted client metadata against the same contract as chat requests. */
export function isValidChatTextAction(value: unknown): value is ChatTextAction {
  return Value.Check(ChatTextActionSchema, value);
}

export const GeneralChatMessageSchema = Type.Object(
  {
    id: EntityIdSchema,
    chat_id: EntityIdSchema,
    role: Type.Union([Type.Literal("user"), Type.Literal("assistant")]),
    content_type: Type.Literal("text"),
    content: Type.String(),
    attachments: Type.Optional(ChatAttachmentsSchema),
    web_search: Type.Optional(Type.Boolean()),
    text_action: Type.Optional(Type.Union([ChatTextActionSchema, Type.Null()])),
    status: MessageStatusSchema,
    run_id: Type.Union([EntityIdSchema, Type.Null()]),
    error_code: Type.Union([Type.String(), Type.Null()]),
    created_at: IsoDateTimeSchema,
    updated_at: IsoDateTimeSchema
  },
  { additionalProperties: false }
);
export type GeneralChatMessage = Static<typeof GeneralChatMessageSchema>;

export const CreateGeneralChatRequestSchema = Type.Object(
  {
    task_skills: Type.Optional(
      Type.Array(ChatSkillReferenceSchema, { maxItems: CHAT_SKILLS_MAX_COUNT })
    ),
    mode: Type.Optional(ChatModeSchema),
    initial_message: Type.String({ minLength: 1, maxLength: 100_000, pattern: "\\S" }),
    client_message_id: EntityIdSchema,
    attachments: Type.Optional(ChatAttachmentsSchema),
    /** Новый чат сразу в папке проекта; отсутствует = общий список. */
    project_id: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
    web_search: Type.Optional(Type.Boolean()),
    text_action: Type.Optional(ChatTextActionSchema)
  },
  { additionalProperties: false }
);
export type CreateGeneralChatRequest = Static<typeof CreateGeneralChatRequestSchema>;

export const CreateGeneralChatMessageRequestSchema = Type.Object(
  {
    task_skills: Type.Optional(
      Type.Array(ChatSkillReferenceSchema, { maxItems: CHAT_SKILLS_MAX_COUNT })
    ),
    content: Type.String({ minLength: 1, maxLength: 100_000, pattern: "\\S" }),
    client_message_id: EntityIdSchema,
    attachments: Type.Optional(ChatAttachmentsSchema),
    web_search: Type.Optional(Type.Boolean()),
    text_action: Type.Optional(ChatTextActionSchema),
    enqueue: Type.Optional(Type.Boolean())
  },
  { additionalProperties: false }
);

export const GeneralChatListResponseSchema = Type.Object(
  { items: Type.Array(GeneralChatSummarySchema) },
  { additionalProperties: false }
);
export type GeneralChatListResponse = Static<typeof GeneralChatListResponseSchema>;

export const GeneralChatDetailResponseSchema = Type.Object(
  {
    chat: GeneralChatSchema,
    messages: Type.Array(GeneralChatMessageSchema)
  },
  { additionalProperties: false }
);
export type GeneralChatDetailResponse = Static<typeof GeneralChatDetailResponseSchema>;

export const GeneralChatMessageAcceptedResponseSchema = Type.Object(
  {
    chat: GeneralChatSchema,
    user_message: GeneralChatMessageSchema,
    run_id: EntityIdSchema,
    stream_url: Type.String({ minLength: 1 })
  },
  { additionalProperties: false }
);
export type GeneralChatMessageAcceptedResponse = Static<
  typeof GeneralChatMessageAcceptedResponseSchema
>;
