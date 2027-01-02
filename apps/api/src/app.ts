import type { CustomConnectorCatalog } from "./integrations/custom-connector-catalog.js";
import {
  orderReceiver,
  registerOrderRoutes
} from "./integrations/custom-connector-orders-routes.js";
import type { OrderInbox } from "./integrations/custom-connector-orders.js";
import { adaptProjectReasoningRequest } from "./account-settings/adaptive-reasoning.js";
import { registerBusinessScenarioRoutes } from "./business-scenario-routes.js"; // Harness 2 wiring (2 lines)
import { registerDocumentWorkspaceRoutes } from "./document-workspace-routes.js";
import { registerGithubIssueRoutes } from "./github-issue-routes.js";
import type { ContextMemoryRanker } from "@cosmora/contracts";
import type {
  IndexedMemoryRecall,
  ProjectMembershipStore,
  StarsCollaborationStore
} from "@cosmora/db";
import { registerRuntimeClockRoutes } from "./runtime-clock-routes.js";
import { registerContextMemoryRoutes } from "./context-memory-routes.js";
import { registerProjectSourceRoutes } from "./project-source-routes.js";
import { registerProjectMembershipRoutes } from "./project-membership-routes.js";
import { registerHistoryCompactionRoutes } from "./history-compaction-routes.js";
import { ComputerControlService } from "./computer-control/service.js";
import { registerComputerControlRoutes } from "./computer-control/routes.js";
import { registerApexRoutes } from "./apex-routes.js";
import { registerConnectorRoutes } from "./connector-routes.js";
import type { CustomConnectorStore } from "./integrations/custom-connector-store.js";
import type { CustomConnectorGrantStore } from "./integrations/custom-connector-grant-store.js";
import type { CustomConnectorExecution } from "./integrations/custom-connector-execution.js";
import { registerCustomConnectorExecutionRoutes } from "./integrations/custom-connector-execution-routes.js";
import type { CustomConnectorOAuth } from "./integrations/custom-connector-oauth.js";
import { registerCustomOAuthRoutes } from "./integrations/custom-connector-oauth-routes.js";
import { assertCustomOwnerSession } from "./integrations/custom-connector-session.js";
import { registerCustomConnectorReadiness } from "./integrations/custom-connector-readiness.js";
import type { CustomMcpStore } from "./integrations/custom-connector-mcp-store.js";
import type { CustomMcpExecution } from "./integrations/custom-connector-mcp-execution.js";
import { registerCustomMcpRoutes } from "./integrations/custom-connector-mcp-routes.js";
import type { CustomConnectorBuilder } from "./integrations/custom-connector-builder-service.js";
import { registerCustomConnectorBuilderRoutes } from "./integrations/custom-connector-builder-routes.js";
import type {
  CustomConnectorModeStore,
  CustomMode
} from "./integrations/custom-connector-mode-store.js";
import { registerCustomConnectorModeRoutes } from "./integrations/custom-connector-mode-routes.js";
import { CustomConnectorHandoff } from "./integrations/custom-connector-handoff.js";
import {
  createStarsProposalGuard,
  createStarsToolGuard
} from "./integrations/custom-connector-stars-guard.js";
import { registerCustomConnectorLibraryRoutes } from "./integrations/custom-connector-library-routes.js";
import { streamWithServices, type ServiceToolAccess } from "./integrations/chat-tools.js";
import type { McpDiscovery } from "./mcp-discovery.js";
import { registerProjectKnowledgeRoutes } from "./project-knowledge-routes.js";
import { registerProjectAutomationRoutes } from "./project-automation-routes.js";
import { ProjectAutomation } from "./project-automation.js";
import { ProjectKnowledge } from "./project-knowledge.js";
import type { ProjectAutomationStore } from "@cosmora/db";
import type { PayStore } from "@cosmora/db";
import type { PayGateway } from "./pay-gateway.js";
import { registerPayRoutes } from "./pay-routes.js";
import type { PayFulfillment } from "./pay-fulfillment.js";
import { registerFinanceControlRoutes } from "./finance-control-routes.js";
import { registerSecurityAndLegalRoutes, type LegalDocument } from "./security-legal-routes.js";
import { registerSupportRoutes } from "./support-routes.js";
import type { SupportRelayKeys } from "./support-channel-intake.js";
import type { SupportDeliveryAdapters } from "./support-delivery-outbox.js";
import { RuntimeClock } from "@cosmora/model-gateway";
import { ContextTooLargeError } from "@cosmora/core";
import { TypeBoxValidatorCompiler, type TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { ServerConfig } from "@cosmora/config";
import { composeDemoManagerPlan, type ChatService, type ManagerService } from "@cosmora/core";
import {
  AgentBlueprintListResponseSchema,
  AgentBlueprintSchema,
  AgentFunctionListResponseSchema,
  AgentFunctionDefinitionSchema,
  AgentInstanceListResponseSchema,
  AgentInstanceSchema,
  AgentStudioDecisionEventListResponseSchema,
  ApiErrorSchema,
  EntityIdSchema,
  ActivateEmergencyStopRequestSchema,
  ActivateAgentTeamRequestSchema,
  ActivateAgentTeamResponseSchema,
  AgentTeamPartsResponseSchema,
  AUTONOMY_MATRIX,
  BehaviorPatternListResponseSchema,
  BehaviorPatternSchema,
  ClearEmergencyStopRequestSchema,
  CapabilityProfilePreviewResponseSchema,
  CapabilityProfileResponseSchema,
  ConfirmationDecisionRequestSchema,
  ConfirmationListResponseSchema,
  ConfirmationRequestSchema,
  ConfirmAgentTeamRequestSchema,
  ConfirmAgentTeamResponseSchema,
  CreateMessageRequestSchema,
  CreateDemoManagerRunRequestSchema,
  CreateAgentBlueprintRequestSchema,
  CreateAgentBlueprintVersionRequestSchema,
  CreateAgentFunctionRequestSchema,
  CreateAgentFunctionVersionRequestSchema,
  CreateBehaviorPatternRequestSchema,
  CreateBehaviorPatternVersionRequestSchema,
  CreateProjectRequestSchema,
  EmergencyStopClearanceEventSchema,
  EmergencyStopClearanceListResponseSchema,
  EmergencyStopStateSchema,
  HealthResponseSchema,
  IdentityAuditListResponseSchema,
  IdentityActorSchema,
  MessageAcceptedResponseSchema,
  ModelRuntimeStatusSchema,
  OwnerSessionListResponseSchema,
  OwnerSessionViewSchema,
  ProjectDetailResponseSchema,
  ProjectSchema,
  DemoManagerRunListResponseSchema,
  DemoManagerRunSchema,
  ProjectListResponseSchema,
  ProjectUsageLimitPreviewResponseSchema,
  ProjectUsageLimitResponseSchema,
  ProjectUsageSummarySchema,
  PolicyDecisionTraceListResponseSchema,
  PolicyRecoveryRequiredListResponseSchema,
  ProposeDelegatedAgentRequestSchema,
  ProposeRootAgentRequestSchema,
  PERMISSION_MODE_RANK,
  PlanAgentTeamRequestSchema,
  PlanAgentTeamResponseSchema,
  RevokeSessionRequestSchema,
  RunCancelResponseSchema,
  RuntimeOperationsStatusSchema,
  UpdateCapabilityProfileRequestSchema,
  UpdateProjectUsageLimitRequestSchema,
  UpdateProjectTitleRequestSchema,
  createCapabilityProfile,
  hasUniqueCapabilityOverrideIds,
  isValidChatAttachments,
  requiresStepUp,
  type ApiError,
  type AgentBlueprintListResponse,
  type AgentFunctionListResponse,
  type AgentInstanceListResponse,
  type AgentStudioDecisionEventListResponse,
  type BehaviorPatternListResponse,
  type CapabilityId,
  type CapabilityProfilePreviewResponse,
  type CapabilityProfileResponse,
  type ConfirmationListResponse,
  type EmergencyStopClearanceEvent,
  type EmergencyStopClearanceListResponse,
  type EmergencyStopState,
  type HealthResponse,
  type IdentityAuditListResponse,
  type IdentityContext,
  type IdentitySession,
  type MessageAcceptedResponse,
  type DemoManagerArtifact,
  type DemoManagerRun,
  type DemoManagerRunListResponse,
  type ModelRuntimeStatus,
  type OwnerSessionListResponse,
  type OwnerSessionView,
  type ProjectDetailResponse,
  type ProjectListResponse,
  type ProjectUsageLimit,
  type ProjectUsageLimitPreviewResponse,
  type ProjectUsageLimitResponse,
  type ProjectUsageSummary,
  type PolicyDecisionTraceListResponse,
  type PolicyRecoveryRequiredListResponse,
  type RunCancelResponse,
  type RuntimeOperationsStatus,
  type StreamEvent
} from "@cosmora/contracts";
import {
  AgentBlueprintConflictError,
  AgentBlueprintNotFoundError,
  AgentBlueprintValidationError,
  type AgentBlueprintStore,
  AgentInstanceDelegationError,
  AgentInstanceNotFoundError,
  AgentInstanceValidationError,
  type AgentInstanceStore,
  AgentStudioIdempotencyConflictError,
  type AgentStudioMutationStore,
  AgentStudioMutationValidationError,
  AgentTeamCompositionDriftError,
  AgentTeamValidationError,
  type AgentTeamStore,
  AgentTeamRunValidationError,
  AgentTeamRunNotFoundError,
  type AgentTeamRunStore,
  DemoManagerStoreValidationError,
  IdempotencyConflictError,
  ProjectChatQueueFullError,
  PatternLibraryConflictError,
  PatternLibraryNotFoundError,
  PatternLibraryValidationError,
  ProjectUsageLimitExceededError,
  UsageLimitConflictError,
  type DatabaseHealth,
  type DemoManagerStore,
  type EmergencyStopStore,
  type GeneralChatStore,
  type IdentityStore,
  type PolicyStore,
  type PatternLibraryStore,
  type ProjectStore,
  type StoredMessage,
  type StoredDemoManagerRun,
  type StoredRun,
  type UsageStore
} from "@cosmora/db";
import type { ScheduledDispatchStore } from "@cosmora/db";
import type { AutomationStore } from "@cosmora/db";
import { registerAutomationRoutes } from "./automation-routes.js";
import type { ProjectCorrectionRuleStore, ProjectSourceStore } from "@cosmora/db";
import {
  GatewayRunError,
  type ModelGateway,
  type ModelGatewayStreamEvent
} from "@cosmora/model-gateway";
import { createHash, randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { Type } from "typebox";
import {
  canAccessOwnerApi,
  LOCAL_DEVELOPMENT_IDENTITY,
  StaticIdentityResolver,
  type RequestIdentityResolver,
  type StepUpProofConsumer
} from "./identity.js";
import { EmergencyStopActivatedError, RuntimeMetrics } from "./operations.js";
import type { DemoManagerCoordinator } from "./demo-manager-coordinator.js";
import type { ManagerWorkStore, StarsMissionStore, StarsOrgStore, MeetingStore } from "@cosmora/db";
import { registerArtifactContextRoutes } from "./artifact-context-routes.js";
import type { ManagerWorkCoordinator } from "./manager-work-coordinator.js";
import { registerManagerWorkRoutes } from "./manager-work-routes.js";
import { registerStarsMissionRoutes } from "./stars-mission-routes.js";
import { resolveStarsContext } from "./stars-context-access.js";
import { registerStarsAgentContextRoutes } from "./stars-agent-context-routes.js";
import { registerStarsTriggerRoutes } from "./stars-trigger-routes.js";
import { registerMeetingRoutes } from "./meeting-routes.js";
import { registerIntelligenceGraphWorkspaceRoutes } from "./intelligence-graph-workspace-routes.js";
import type { IntelligenceGraphWorkspaceService } from "@cosmora/core";
import {
  autonomyProfileStepUpChallenge,
  projectUsageLimitStepUpChallenge
} from "./step-up-challenge.js";
import { registerDeveloperApiRoutes } from "./developer-api/routes.js";
import { registerDeveloperStarsRoutes } from "./developer-api/stars-routes.js";
import { DeveloperTaskRuntime } from "./developer-api/task-runtime.js";
import {
  DeveloperWebhookRuntime,
  type DeveloperWebhookTransport
} from "./developer-api/webhook-runtime.js";
import type { DeveloperApiStore } from "@cosmora/db";
import { registerGeneralChatRoutes, type ActiveModelRun } from "./general-chat-routes.js";
import { registerCodeAgentRoutes } from "./code-agent/routes.js";
import { CodeAgentService } from "./code-agent/service.js";
import { CodeAgentStore } from "./code-agent/store.js";
import type { CodeAgentWorkspaceRunner, ConnectorTransport } from "@cosmora/tool-runtime";
import { configuredCodeAgentExecutor } from "./code-agent/executor.js";
import { GithubIntegration, type GithubDraftStore } from "./github-integration.js";
import { registerGithubRoutes } from "./github-routes.js";
import { WebSearch, registerWebSearchRoutes } from "./web-search.js";
import { registerProjectMaterialsRoutes } from "./project-materials-routes.js";
import { projectAccess } from "./project-access.js";
import { registerAccountRoutes } from "./account-settings/routes.js";
import { registerPrivacyRoutes } from "./account-settings/privacy/routes.js";
import type { OwnerPrivacyCoordinator } from "./account-settings/privacy/coordinator.js";
import { registerTableGenerationRoutes } from "./table-generation-routes.js";
import type { TableGenerationService } from "./table-generation-service.js";
import { registerDocumentLibraryRoutes } from "./document-library-routes.js";
import {
  registerDocumentsV2Routes,
  type DocumentsV2RouteDependencies
} from "./documents-v2-routes.js";
import { registerDocumentAnswerRoutes } from "./document-answer-routes.js";
import type { DocumentAnswerService } from "./document-answer-service.js";
import { registerChatHistorySearchRoutes } from "./chat-history-search-routes.js";
import { registerPresentationWorkRoutes } from "./presentation-work-routes.js";
import { registerPresentationRoutes } from "./presentation-routes.js";
import { registerPresentationSourceRoutes } from "./presentation-source-routes.js";
import { registerPresentationReferenceRoutes } from "./presentation-reference-routes.js";
import { registerPresentationReferenceSearchRoutes } from "./presentation-reference-search-routes.js";
import { registerPresentationReferenceAnalysisRoutes } from "./presentation-reference-analysis.js";
import { registerPresentationDesignRoutes } from "./presentation-design-routes.js";
import { registerPresentationDesignAiRoutes } from "./presentation-design-ai-routes.js";
import { registerPresentationPlanRoutes } from "./presentation-plan-routes.js";
import { registerPresentationRenderRoutes } from "./presentation-render-routes.js";
import { registerNotificationRoutes } from "./notification-routes.js";
import { registerAdaptiveUIRoutes, type AdaptiveUIStore } from "./adaptive-ui-routes.js";
import { registerScheduledDispatchRoutes } from "./scheduled-dispatch-routes.js";
import { registerProjectCorrectionRuleRoutes } from "./project-correction-rule-routes.js";
import { registerOwnerSkillRoutes } from "./owner-skill-routes.js";
import { registerRegistrationRoutes, type RegistrationOptions } from "./registration-routes.js";
import { registerGoogleDriveRoutes, safeDriveLogUrl } from "./cloud-storage/google-drive-routes.js";
import type { GoogleDriveRuntime } from "./cloud-storage/google-drive-runtime.js";
import type { ResearchOwnerBudget } from "./research/research-synthesis.js";
import type { CodeOwnerBudget } from "./code-agent/owner-budget.js";
import type { AccountStore } from "./account-settings/account-store.js";
import type {
  DocumentLibraryStore,
  ChatHistorySearchStore,
  PresentationStore,
  PresentationManifestStore,
  PresentationReferenceStore,
  PresentationRenderStore,
  ImageStudioStore,
  NotificationStore,
  OwnerSkillStore
} from "@cosmora/db";
import { QuotaExceededError } from "./account-settings/account-store.js";
import { registerResearchRoutes } from "./research/research-routes.js";
import { ResearchDocuments } from "./research/research-documents.js";
import type { ResearchCoordinator } from "./research/research-coordinator.js";
import type { ResearchStore } from "./research/research-store.js";
import { registerMediaRoutes } from "./media/media-routes.js";
import { registerVoiceRoutes } from "./voice/voice-routes.js";
import { registerImageStudioWorkBriefRoutes } from "./media/image-studio-work-brief-routes.js";
import { registerImageStudioLibraryRoutes } from "./media/image-studio-library-routes.js";
import { registerImageStudioAssistantRoutes } from "./media/image-studio-assistant-routes.js";
import { registerImageStudioCriticRoutes } from "./media/image-studio-critic-routes.js";
import { registerCanvasRoutes } from "./canvas/canvas-routes.js";
import { registerGameSiteEditRoutes } from "./games/games-sites-edit-routes.js";
import type { CanvasArtifactStore } from "@cosmora/db";
import type { MediaService } from "./media/media-service.js";

import type { ServiceConnection } from "./service-integrations.js";
import type { ServiceAccounts } from "./integrations/oauth-runtime.js";

export interface AppDependencies {
  serviceAccounts?: ServiceAccounts;
  customConnectorStore?: CustomConnectorStore;
  orderInbox?: OrderInbox;
  customConnectorCatalog?: CustomConnectorCatalog;
  customConnectorBuilder?: CustomConnectorBuilder;
  customConnectorModeStore?: CustomConnectorModeStore;
  customMcpRuntime?: { store: CustomMcpStore; execution: CustomMcpExecution };
  customConnectorRuntime?: {
    grants: CustomConnectorGrantStore;
    execution: CustomConnectorExecution;
    oauth?: CustomConnectorOAuth;
  };
  serviceConnections?: readonly ServiceConnection[];
  mcpDiscovery?: McpDiscovery | undefined;
  indexedRecall?: IndexedMemoryRecall | undefined;
  semanticRanker?: ContextMemoryRanker | undefined;
  googleDrive?: GoogleDriveRuntime;
  /** Owner-approved HTTP connector transport; injected by the server, never from descriptors. */
  httpConnectorTransport?: ConnectorTransport;
  httpConnectorWriteTransport?: ConnectorTransport;
  /** Fixture-only Calendar/Mail transports for controlled test contours. */
  fixtureServiceAdapters?: {
    transports: Record<string, ConnectorTransport>;
  };
  computerControl?: { enabled: boolean };
  runtimeClock?: RuntimeClock;
  config: ServerConfig;
  accountStore?: AccountStore;
  ownerPrivacy?: OwnerPrivacyCoordinator;
  documentLibrary?: DocumentLibraryStore;
  documentsV2?: DocumentsV2RouteDependencies;
  tableGeneration?: TableGenerationService;
  documentAnswerService?: DocumentAnswerService;
  chatHistorySearchStore?: ChatHistorySearchStore;
  presentationStore?: PresentationStore;
  presentationManifestStore?: PresentationManifestStore;
  presentationReferenceStore?: PresentationReferenceStore;
  presentationRenderStore?: PresentationRenderStore;
  imageStudioStore?: ImageStudioStore;
  notificationStore?: NotificationStore;
  ownerSkillStore?: OwnerSkillStore;
  researchBudget?: ResearchOwnerBudget;
  ownerBudget?: CodeOwnerBudget;
  codeAgentService?: CodeAgentService;
  researchCoordinatorCreated?: (coordinator: ResearchCoordinator) => void;
  accountModel?: { provider: string; model: string; capabilities: Record<string, boolean> };
  database: DatabaseHealth;
  adaptiveUIStore?: AdaptiveUIStore;
  scheduledDispatchStore?: ScheduledDispatchStore;
  automationStore?: AutomationStore;
  projectCorrectionRuleStore?: ProjectCorrectionRuleStore;
  identityStore?: IdentityStore;
  registration?: RegistrationOptions;
  generalChatStore?: GeneralChatStore;
  projectStore?: ProjectStore;
  projectSourceStore?: ProjectSourceStore;
  projectMembershipStore?: ProjectMembershipStore;
  starsCollaborationStore?: StarsCollaborationStore;
  demoManagerStore?: DemoManagerStore;
  demoManagerCoordinator?: DemoManagerCoordinator;
  managerWorkStore?: ManagerWorkStore;
  starsMissionStore?: StarsMissionStore;
  starsOrgStore?: StarsOrgStore;
  meetingStore?: MeetingStore;
  projectAutomationStore?: ProjectAutomationStore;
  payStore?: PayStore;
  payGateway?: PayGateway;
  payRelayKey?: string;
  payPlans?: Record<string, number>;
  payFulfillment?: PayFulfillment;
  financeAdmins?: readonly string[];
  securityAdmins?: readonly string[];
  supportAdmins?: readonly string[];
  supportRelayKeys?: SupportRelayKeys;
  supportDeliveryAdapters?: SupportDeliveryAdapters;
  supportEscalationMinutes?: number | null;
  legalDocuments?: readonly LegalDocument[];
  managerWorkCoordinator?: ManagerWorkCoordinator;
  usageStore?: UsageStore;
  emergencyStopStore?: EmergencyStopStore;
  policyStore?: PolicyStore;
  patternLibraryStore?: PatternLibraryStore;
  agentBlueprintStore?: AgentBlueprintStore;
  agentInstanceStore?: AgentInstanceStore;
  agentStudioMutationStore?: AgentStudioMutationStore;
  agentTeamStore?: AgentTeamStore;
  agentTeamRunStore?: AgentTeamRunStore;
  modelGateway?: ModelGateway;
  serviceToolsCreated?: (tools: ServiceToolAccess) => void;
  developerApiStore?: DeveloperApiStore;
  developerWebhookTransport?: DeveloperWebhookTransport;
  chat?: ChatService;
  manager?: ManagerService;
  modelRegistryVersion?: string;
  modelContextWindowTokens?: number;
  identityResolver?: RequestIdentityResolver;
  stepUpProofConsumer?: StepUpProofConsumer;
  closeDatabase?: () => void;
  runtimeMetrics?: RuntimeMetrics;
  managerRunExecutionMode?: "stream" | "background";
  generalChatRunExecutionMode?: "stream" | "background";
  codeAgentRunner?: CodeAgentWorkspaceRunner;
  githubIntegration?: GithubIntegration;
  githubDraftStore?: GithubDraftStore;
  webSearch?: WebSearch;
  researchStore?: ResearchStore;
  mediaService?: MediaService;
  canvasStore?: CanvasArtifactStore;
  now?: () => string;
  /** Explicit integration-only switch; absent is OFF. */
  intelligenceGraphWorkspace?: { enabled: boolean; service: IntelligenceGraphWorkspaceService };
}

const stepUpToken = (value: string | string[] | undefined): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

const emergencyStopClearanceChallenge = (
  scope: "process" | "project",
  projectId: string | null,
  activatedAt: string
): string =>
  `emergency-stop-clearance:${JSON.stringify({
    scope,
    project_id: projectId,
    activated_at: activatedAt
  })}`;

const profileUpdateRequiresStepUp = (
  baseLevel: keyof (typeof AUTONOMY_MATRIX)[CapabilityId],
  overrides: Array<{ capability_id: CapabilityId; mode: keyof typeof PERMISSION_MODE_RANK }>
): boolean =>
  baseLevel === "A6" ||
  overrides.some(
    (override) =>
      override.mode === "FULL" ||
      (requiresStepUp([override.capability_id]) &&
        PERMISSION_MODE_RANK[override.mode] >
          PERMISSION_MODE_RANK[AUTONOMY_MATRIX[override.capability_id][baseLevel]])
  );

const usageLimitUpdateRequiresStepUp = (
  current: ProjectUsageLimit,
  next: {
    max_total_tokens: number | null;
    max_cost: { amount: number; currency: "USD" | "RUB" } | null;
  }
): boolean => {
  const expandsTokens =
    current.max_total_tokens !== null &&
    (next.max_total_tokens === null || next.max_total_tokens > current.max_total_tokens);
  const expandsCost =
    current.max_cost !== null &&
    (next.max_cost === null ||
      next.max_cost.currency !== current.max_cost.currency ||
      next.max_cost.amount > current.max_cost.amount);
  return expandsTokens || expandsCost;
};

const errorBody = (
  requestId: string,
  code: ApiError["error"]["code"],
  message: string,
  retryable = false
): ApiError => ({ error: { code, message, request_id: requestId, retryable } });

const AgentStudioProjectParamsSchema = Type.Object(
  { projectId: Type.String({ minLength: 1 }) },
  { additionalProperties: false }
);

const AgentStudioPatternQuerySchema = Type.Object(
  { include_archived: Type.Optional(Type.Boolean({ default: false })) },
  { additionalProperties: false }
);

const AgentStudioDecisionEventQuerySchema = Type.Object(
  { limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })) },
  { additionalProperties: false }
);

const PolicyDecisionTraceQuerySchema = Type.Object(
  { limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })) },
  { additionalProperties: false }
);

const PolicyRecoveryRequiredQuerySchema = Type.Object(
  { limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 })) },
  { additionalProperties: false }
);

const AgentStudioCreateHeadersSchema = Type.Object(
  { "idempotency-key": Type.String({ minLength: 1, maxLength: 256 }) },
  { additionalProperties: true }
);

const AgentStudioFunctionParamsSchema = Type.Object(
  {
    projectId: Type.String({ minLength: 1 }),
    functionId: Type.String({ minLength: 1 })
  },
  { additionalProperties: false }
);

const AgentStudioPatternParamsSchema = Type.Object(
  {
    projectId: Type.String({ minLength: 1 }),
    patternId: Type.String({ minLength: 1 })
  },
  { additionalProperties: false }
);

const AgentStudioBlueprintParamsSchema = Type.Object(
  {
    projectId: Type.String({ minLength: 1 }),
    blueprintId: Type.String({ minLength: 1 })
  },
  { additionalProperties: false }
);

const AgentStudioTeamParamsSchema = Type.Object(
  {
    projectId: Type.String({ minLength: 1 }),
    compositionId: Type.String({ minLength: 1, maxLength: 64 })
  },
  { additionalProperties: false }
);

const sendAgentStudioMutationError = (
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply
): FastifyReply => {
  if (
    error instanceof PatternLibraryNotFoundError ||
    error instanceof AgentBlueprintNotFoundError ||
    error instanceof AgentInstanceNotFoundError ||
    error instanceof AgentTeamRunNotFoundError
  ) {
    return reply
      .status(404)
      .send(
        errorBody(request.id, "AGENT_STUDIO_OBJECT_NOT_FOUND", "Agent Studio object not found")
      );
  }
  if (error instanceof AgentStudioIdempotencyConflictError) {
    return reply
      .status(409)
      .send(
        errorBody(
          request.id,
          "IDEMPOTENCY_CONFLICT",
          "Idempotency key was already used for another Agent Studio create request"
        )
      );
  }
  if (error instanceof AgentInstanceDelegationError) {
    return reply
      .status(403)
      .send(
        errorBody(
          request.id,
          "POLICY_DENIED",
          "Delegated agent proposal is outside the parent grant"
        )
      );
  }
  if (error instanceof AgentTeamCompositionDriftError) {
    return reply
      .status(409)
      .send(
        errorBody(
          request.id,
          "CONFLICT",
          "Stored team composition does not match its recorded blueprint roster"
        )
      );
  }
  if (
    error instanceof PatternLibraryConflictError ||
    error instanceof AgentBlueprintConflictError
  ) {
    return reply
      .status(409)
      .send(errorBody(request.id, "CONFLICT", "Agent Studio object changed; refresh and retry"));
  }
  if (
    error instanceof PatternLibraryValidationError ||
    error instanceof AgentBlueprintValidationError ||
    error instanceof AgentInstanceValidationError ||
    error instanceof AgentStudioMutationValidationError ||
    error instanceof AgentTeamValidationError ||
    error instanceof AgentTeamRunValidationError
  ) {
    return reply
      .status(400)
      .send(errorBody(request.id, "VALIDATION_ERROR", "Agent Studio request is invalid"));
  }
  throw error;
};

const acceptedResponse = (
  accepted: NonNullable<ReturnType<ProjectStore["findByClientMessageId"]>>
): MessageAcceptedResponse => ({
  project: accepted.project,
  chat_id: accepted.chatId,
  user_message: accepted.userMessage,
  run_id: accepted.run.id,
  stream_url: `/api/v1/runs/${accepted.run.id}/events`
});

const demoManagerResponse = (
  run: StoredDemoManagerRun,
  store: DemoManagerStore
): DemoManagerRun => ({
  demo_run_id: run.demo_run_id,
  project_id: run.project_id,
  source_run_id: run.source_run_id,
  owner_goal: run.owner_goal,
  graph: run.graph,
  status: run.status,
  checkpoint: run.checkpoint,
  error_code: run.error_code,
  created_at: run.created_at,
  updated_at: run.updated_at,
  artifacts: store
    .listArtifacts(run.demo_run_id, run.owner_id)
    .map((artifact): DemoManagerArtifact => ({
      artifact_id: artifact.artifact_id,
      demo_run_id: artifact.demo_run_id,
      project_id: artifact.project_id,
      task_id: artifact.task_id,
      kind: artifact.kind,
      content: artifact.content,
      created_at: artifact.created_at
    }))
});

const sendEvent = (reply: FastifyReply, event: StreamEvent): void => {
  if (reply.raw.destroyed || reply.raw.writableEnded) return;
  reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
};

const endEventStream = (reply: FastifyReply): void => {
  if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
};

const completedReplay = (
  reply: FastifyReply,
  runId: string,
  message: StoredMessage,
  provider: string,
  model: string
): void => {
  const timestamp = new Date().toISOString();
  sendEvent(reply, { type: "run.started", data: { run_id: runId, timestamp } });
  sendEvent(reply, { type: "message.started", data: { run_id: runId, message_id: message.id } });
  if (message.content) {
    sendEvent(reply, {
      type: "message.delta",
      data: { run_id: runId, message_id: message.id, seq: 0, delta: message.content }
    });
  }
  sendEvent(reply, {
    type: "message.completed",
    data: {
      run_id: runId,
      message_id: message.id,
      size: message.content.length,
      finish_reason: "replayed"
    }
  });
  sendEvent(reply, {
    type: "run.completed",
    data: { run_id: runId, provider, model_resolved: model }
  });
};

const waitForObserverPoll = async (signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, 50);
    timer.unref?.();
    signal.addEventListener("abort", done, { once: true });
  });
};

const observePersistedRun = async (
  reply: FastifyReply,
  store: ProjectStore,
  initialRun: StoredRun,
  ownerId: string,
  signal: AbortSignal
): Promise<void> => {
  let observedMessageId: string | null = null;
  let sentLength = 0;
  let sequence = 0;

  const observeMessage = (run: StoredRun, message: StoredMessage): void => {
    if (observedMessageId !== message.id) {
      observedMessageId = message.id;
      sentLength = 0;
      sequence = 0;
      sendEvent(reply, {
        type: "run.started",
        data: { run_id: run.id, timestamp: run.updated_at }
      });
      sendEvent(reply, {
        type: "message.started",
        data: { run_id: run.id, message_id: message.id }
      });
    }
    if (message.content.length > sentLength) {
      sendEvent(reply, {
        type: "message.delta",
        data: {
          run_id: run.id,
          message_id: message.id,
          seq: sequence++,
          delta: message.content.slice(sentLength)
        }
      });
      sentLength = message.content.length;
    }
  };

  while (!signal.aborted && !reply.raw.destroyed && !reply.raw.writableEnded) {
    const run = store.getRun(initialRun.id, ownerId);
    if (!run) break;
    const message = store.getAssistantMessage(run.id, ownerId);

    if (run.status === "cancelled") {
      sendEvent(reply, { type: "run.cancelled", data: { run_id: run.id } });
      break;
    }
    if (run.status === "failed") {
      sendEvent(reply, {
        type: "run.failed",
        data: {
          run_id: run.id,
          error_code: message?.error_code ?? "INTERRUPTED",
          retryable: false
        }
      });
      break;
    }
    if (run.status === "succeeded" && message) {
      if (observedMessageId === null) {
        completedReplay(
          reply,
          run.id,
          message,
          run.provider ?? "unknown",
          run.model_resolved ?? "unknown"
        );
      } else {
        observeMessage(run, message);
        sendEvent(reply, {
          type: "message.completed",
          data: {
            run_id: run.id,
            message_id: message.id,
            size: message.content.length,
            finish_reason: "observed"
          }
        });
        sendEvent(reply, {
          type: "run.completed",
          data: {
            run_id: run.id,
            provider: run.provider ?? "unknown",
            model_resolved: run.model_resolved ?? "unknown"
          }
        });
      }
      break;
    }
    if (run.status === "running" && message) observeMessage(run, message);

    await waitForObserverPoll(signal);
  }
};

export const buildApp = (dependencies: AppDependencies): FastifyInstance => {
  const now = dependencies.now ?? (() => new Date().toISOString());
  const identityResolver =
    dependencies.identityResolver ??
    (dependencies.config.nodeEnv === "production"
      ? null
      : new StaticIdentityResolver(LOCAL_DEVELOPMENT_IDENTITY));
  if (!identityResolver) {
    throw new Error("Production requires an explicit verified identity resolver");
  }

  const app = Fastify({
    bodyLimit: 3_000_000,
    logger:
      dependencies.config.nodeEnv === "test"
        ? false
        : {
            level: dependencies.config.logLevel,
            serializers: {
              req: (request: FastifyRequest) => {
                const port = request.raw?.socket?.remotePort;
                return {
                  method: request.method,
                  url: safeDriveLogUrl(request.url).split("?", 1)[0] ?? "",
                  hostname: request.hostname,
                  remoteAddress: request.ip,
                  ...(port === undefined ? {} : { remotePort: port })
                };
              }
            },
            redact: [
              "req.headers.authorization",
              "req.headers.cookie",
              "req.headers.x-step-up-token",
              "req.headers.x-kosmora-computer-token",
              "req.headers.x-api-key"
            ]
          }
  }).withTypeProvider<TypeBoxTypeProvider>();

  const activeRuns = new Map<string, ActiveModelRun>();
  const runObservers = new Set<AbortController>();
  const managerRunsExecuteInBackground = dependencies.managerRunExecutionMode === "background";
  const runtimeMetrics = dependencies.runtimeMetrics ?? new RuntimeMetrics();
  const projectSourceStore =
    dependencies.projectSourceStore ?? dependencies.managerWorkStore?.sources;
  const projectMembershipStore = dependencies.projectMembershipStore;
  const projectCorrectionRuleStore =
    dependencies.projectCorrectionRuleStore ?? dependencies.managerWorkStore?.correctionRules;
  const requestIdentities = new WeakMap<FastifyRequest, IdentityContext>();
  const identityFor = (request: FastifyRequest): IdentityContext => {
    const identity = requestIdentities.get(request);
    if (!identity) throw new Error("Authenticated request is missing its identity context");
    return identity;
  };

  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?", 1)[0] ?? "";
    if (path === "/api/v1/health") return;
    if (
      request.method === "POST" &&
      dependencies.accountStore &&
      (path === "/api/v1/support/relay/email" || path === "/api/v1/support/relay/telegram")
    )
      return;
    if (request.method === "POST" && dependencies.payStore && path === "/api/v1/pay/relay") return;
    // Signed inbound webhook deliveries authenticate with HMAC inside the route.
    if (dependencies.orderInbox && request.method === "POST" && orderReceiver.test(request.url))
      return;
    if (request.method === "POST" && path.startsWith("/api/v1/developer/v1/webhooks/receive/"))
      return;
    if (
      dependencies.registration &&
      (path === "/login" ||
        path === "/register" ||
        path === "/resend-verification" ||
        path === "/forgot-password" ||
        path === "/auth/register" ||
        path === "/auth/resend-verification" ||
        path === "/auth/login" ||
        path === "/auth/confirm" ||
        path === "/auth/recovery/request" ||
        path === "/auth/recovery/reset" ||
        path === "/auth/google" ||
        path === "/auth/google/link" ||
        path === "/auth/google/callback" ||
        path === "/auth/microsoft" ||
        path === "/auth/microsoft/link" ||
        path === "/auth/microsoft/callback" ||
        path === "/auth/telegram" ||
        path === "/auth/account" ||
        path === "/auth/account/email" ||
        path === "/auth/account/password" ||
        path === "/auth/account/method/remove" ||
        path === "/auth/account/sessions" ||
        path === "/auth/account/sessions/revoke" ||
        path === "/auth/account/email-change/request" ||
        path === "/auth/account/email-change/confirm" ||
        path === "/auth/account/activity" ||
        path === "/auth/account/mfa" ||
        path === "/auth/account/mfa/start" ||
        path === "/auth/account/mfa/confirm" ||
        path === "/auth/mfa" ||
        path === "/auth/logout" ||
        path === "/auth/verify")
    )
      return;
    let identity: IdentityContext | null = null;
    try {
      identity = await identityResolver.resolve(request);
    } catch {
      app.log.warn({ requestId: request.id }, "Identity resolution failed closed");
    }
    if (!identity) {
      return reply
        .status(401)
        .send(errorBody(request.id, "UNAUTHORIZED", "Verified identity is required"));
    }
    if (!canAccessOwnerApi(identity)) {
      app.log.warn(
        {
          requestId: request.id,
          actorId: identity.actor_id,
          actorKind: identity.actor_kind
        },
        "Non-owner actor denied at owner API boundary"
      );
      return reply
        .status(403)
        .send(errorBody(request.id, "FORBIDDEN", "Owner authority is required"));
    }
    requestIdentities.set(request, identity);
  });

  if (dependencies.intelligenceGraphWorkspace?.enabled) {
    if (!dependencies.projectStore) throw new Error("Graph workspace requires ProjectStore");
    registerIntelligenceGraphWorkspaceRoutes(app, {
      enabled: true,
      service: dependencies.intelligenceGraphWorkspace.service,
      projects: dependencies.projectStore,
      materials: dependencies.projectStore,
      identity: identityResolver
    });
  }

  registerBusinessScenarioRoutes({ app, identityFor }); // Harness 2 wiring (line 2 of 2)
  app.get(
    "/api/v1/navigation-context",
    {
      schema: {
        response: {
          200: Type.Object(
            { owner_id: Type.String({ minLength: 1, maxLength: 160 }) },
            { additionalProperties: false }
          )
        }
      }
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      return { owner_id: identityFor(request).owner_id };
    }
  );

  if (dependencies.projectStore) {
    const projects = dependencies.projectStore;
    app.post(
      "/api/v1/projects/empty",
      {
        schema: {
          body: Type.Object(
            {
              title: Type.String({ minLength: 1, maxLength: 160, pattern: "\\S" }),
              client_project_id: Type.String({
                pattern:
                  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$"
              })
            },
            { additionalProperties: false }
          ),
          response: { 201: ProjectDetailResponseSchema, 409: ApiErrorSchema }
        },
        validatorCompiler: TypeBoxValidatorCompiler
      },
      (request, reply) => {
        const owner = identityFor(request).owner_id;
        const project = projects.createEmptyProject(
          request.body.client_project_id,
          request.body.title,
          owner
        );
        dependencies.policyStore?.ensureProfile(project.id);
        dependencies.usageStore?.ensureLimit(project.id, owner);
        reply.code(201);
        return {
          project,
          chat_id: projects.getMainChatId(project.id, owner)!,
          messages: projects.listMessages(project.id, owner)
        };
      }
    );
  }
  if (dependencies.registration) registerRegistrationRoutes(app, dependencies.registration);
  registerGoogleDriveRoutes(
    app,
    dependencies.googleDrive,
    dependencies.config.webOrigin,
    identityFor
  );
  registerRuntimeClockRoutes(app, dependencies.runtimeClock ?? new RuntimeClock());
  const nativeServiceTools = registerConnectorRoutes(
    app,
    dependencies.policyStore,
    "owner",
    {
      pilot: dependencies.mcpDiscovery,
      projects: dependencies.projectStore,
      stop: dependencies.emergencyStopStore,
      ownerActive: (ownerId) =>
        (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
      origin: dependencies.config.webOrigin,
      identityFor
    },
    dependencies.googleDrive,
    dependencies.httpConnectorTransport,
    dependencies.githubIntegration,
    dependencies.fixtureServiceAdapters,
    dependencies.serviceConnections,
    dependencies.serviceAccounts,
    dependencies.httpConnectorWriteTransport
  );
  registerCustomConnectorReadiness(
    app,
    {
      identityFor,
      ownerActive: (ownerId) =>
        (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active"
    },
    {
      draft_library: Boolean(dependencies.customConnectorStore),
      ai_builder: Boolean(dependencies.customConnectorBuilder),
      proposal_modes: Boolean(dependencies.customConnectorModeStore),
      ...(dependencies.orderInbox ? { order_inbox: true } : {}),
      http: Boolean(dependencies.customConnectorRuntime),
      oauth: Boolean(dependencies.customConnectorRuntime?.oauth),
      mcp: Boolean(dependencies.customMcpRuntime),
      catalog: Boolean(dependencies.customConnectorStore && dependencies.customConnectorCatalog)
    }
  );
  const modeTools = (ownerId: string, projectId: string, mode: "chat" | "project_chat") =>
    dependencies.customConnectorModeStore?.tools(
      { ownerId, projectId },
      mode,
      () =>
        Boolean(dependencies.projectStore?.getProject(projectId, ownerId)) &&
        Boolean(dependencies.emergencyStopStore) &&
        !dependencies.emergencyStopStore?.getBlockingStop(projectId, ownerId) &&
        (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active"
    ) ?? [];
  const serviceTools: ServiceToolAccess = {
    forChat: (ownerId, projectId) => [
      ...nativeServiceTools.forChat(ownerId, projectId),
      ...modeTools(ownerId, projectId, "chat")
    ],
    forProjectChat: (ownerId, projectId) => [
      ...nativeServiceTools.forChat(ownerId, projectId),
      ...modeTools(ownerId, projectId, "project_chat")
    ]
  };
  dependencies.serviceToolsCreated?.(serviceTools);
  // Production external dispatch must not outlive the authenticated MFA session.
  // Non-production fixtures use explicit static identities and no real providers.
  const assertCustomSessionCurrent = (request: FastifyRequest) => {
    if (dependencies.config.nodeEnv === "production")
      assertCustomOwnerSession(identityFor(request), dependencies.identityStore);
  };
  if (dependencies.orderInbox)
    registerOrderRoutes(
      app,
      {
        ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
        ownerActive: (ownerId) =>
          (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
        origin: dependencies.config.webOrigin,
        identityFor,
        assertSessionCurrent: assertCustomSessionCurrent
      },
      dependencies.orderInbox,
      dependencies.starsMissionStore
    );
  dependencies.customConnectorModeStore?.setStarsAuthority(createStarsToolGuard(dependencies));
  if (dependencies.customConnectorModeStore)
    registerCustomConnectorModeRoutes(
      app,
      {
        ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
        ...(dependencies.emergencyStopStore ? { stop: dependencies.emergencyStopStore } : {}),
        ownerActive: (ownerId) =>
          (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
        origin: dependencies.config.webOrigin,
        identityFor,
        assertSessionCurrent: assertCustomSessionCurrent
      },
      dependencies.customConnectorModeStore,
      dependencies.customConnectorRuntime
        ? new CustomConnectorHandoff(
            dependencies.customConnectorModeStore,
            dependencies.customConnectorRuntime.execution,
            createStarsProposalGuard(dependencies)
          )
        : undefined,
      ({ ownerId, projectId }) => {
        const subjects = new Map<
          string,
          { mode: CustomMode; subject_id: string; status: string; label?: string }
        >();
        const works = dependencies.managerWorkStore;
        // A scheduled procedure must be grantable BEFORE its first execution.
        // Never offer a floating permission for follow_latest: resolve one exact version.
        for (const trigger of dependencies.automationStore?.listTriggers(ownerId, projectId) ??
          []) {
          if (trigger.status !== "enabled" || !works || subjects.size >= 100) continue;
          const workflow = works.workflows.get(projectId, ownerId, trigger.workflow_id);
          if (!workflow) continue;
          const version =
            trigger.version_policy === "follow_latest"
              ? workflow.version
              : trigger.definition_version;
          const definition =
            version === workflow.version
              ? workflow
              : works.workflows
                  .versions(projectId, ownerId, workflow.id)
                  .find((row) => row.version === version)?.definition;
          if (!definition) continue;
          for (const node of definition.nodes) {
            if (subjects.size >= 100) break;
            const subject = trigger.id + ":" + String(version) + ":" + node.id;
            subjects.set("automation:" + subject, {
              mode: "automation",
              subject_id: subject,
              status: trigger.status,
              label: (definition.name + " / " + node.title).slice(0, 160)
            });
          }
        }
        for (const work of works?.list(projectId, ownerId) ?? []) {
          if (["completed", "failed", "cancelled"].includes(work.status)) continue;
          const target = dependencies.customConnectorModeStore?.workTarget(
            work,
            work.dag_binding ? (works?.dag.get(work.dag_binding.graph_id, ownerId) ?? null) : null
          );
          if (target)
            subjects.set(target.mode + ":" + target.subject, {
              mode: target.mode,
              subject_id: target.subject,
              status: work.status
            });
        }
        for (const run of dependencies.codeAgentService?.deps.store.list(projectId, ownerId) ??
          []) {
          if (["failed", "cancelled", "published"].includes(run.status)) continue;
          subjects.set("koscode:" + run.id, {
            mode: "koscode",
            subject_id: run.id,
            status: run.status,
            label: run.task.slice(0, 160)
          });
        }
        return [...subjects.values()].slice(0, 100);
      }
    );
  registerCustomConnectorBuilderRoutes(
    app,
    {
      ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
      ownerActive: (ownerId) =>
        (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
      origin: dependencies.config.webOrigin,
      identityFor
    },
    dependencies.customConnectorBuilder
  );
  if (dependencies.customConnectorStore)
    registerCustomConnectorLibraryRoutes(
      app,
      {
        ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
        ownerActive: (ownerId) =>
          (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
        origin: dependencies.config.webOrigin,
        identityFor
      },
      dependencies.customConnectorStore,
      dependencies.customConnectorCatalog
    );
  if (dependencies.customConnectorRuntime)
    registerCustomConnectorExecutionRoutes(
      app,
      {
        ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
        ...(dependencies.emergencyStopStore ? { stop: dependencies.emergencyStopStore } : {}),
        ownerActive: (ownerId) =>
          (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
        origin: dependencies.config.webOrigin,
        identityFor,
        assertSessionCurrent: assertCustomSessionCurrent
      },
      dependencies.customConnectorRuntime.grants,
      dependencies.customConnectorRuntime.execution,
      dependencies.customConnectorRuntime.oauth
    );
  if (dependencies.customConnectorRuntime?.oauth)
    registerCustomOAuthRoutes(
      app,
      {
        ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
        ...(dependencies.emergencyStopStore ? { stop: dependencies.emergencyStopStore } : {}),
        ownerActive: (ownerId) =>
          (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
        origin: dependencies.config.webOrigin,
        identityFor,
        assertSessionCurrent: assertCustomSessionCurrent
      },
      dependencies.customConnectorRuntime.oauth
    );
  if (dependencies.customMcpRuntime)
    registerCustomMcpRoutes(
      app,
      {
        ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
        ...(dependencies.emergencyStopStore ? { stop: dependencies.emergencyStopStore } : {}),
        ownerActive: (ownerId) =>
          (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active",
        origin: dependencies.config.webOrigin,
        identityFor,
        assertSessionCurrent: assertCustomSessionCurrent
      },
      dependencies.customMcpRuntime.store,
      dependencies.customMcpRuntime.execution
    );
  if (dependencies.projectStore) registerApexRoutes(app, dependencies.projectStore, identityFor);
  if (dependencies.payStore)
    registerPayRoutes(app, {
      store: dependencies.payStore,
      plans: dependencies.payPlans ?? {},
      ...(dependencies.payFulfillment ? { fulfillment: dependencies.payFulfillment } : {}),
      ...(dependencies.payGateway ? { gateway: dependencies.payGateway } : {}),
      ...(dependencies.payRelayKey ? { relayKey: dependencies.payRelayKey } : {}),
      stopped: () =>
        dependencies.emergencyStopStore?.getProcessStop() !== null &&
        dependencies.emergencyStopStore?.getProcessStop() !== undefined,
      identityFor
    });

  app.get(
    "/api/v1/health",
    { schema: { response: { 200: HealthResponseSchema, 503: HealthResponseSchema } } },
    async (_request, reply) => {
      let database: HealthResponse["database"] = "ok";
      try {
        dependencies.database.ping();
      } catch {
        database = "error";
      }
      const response: HealthResponse = {
        status: database === "ok" ? "ok" : "degraded",
        version: "0.1.0",
        database,
        timestamp: new Date().toISOString()
      };
      return reply.status(database === "ok" ? 200 : 503).send(response);
    }
  );

  app.get(
    "/api/v1/ui/composer-draft-scope",
    { schema: { response: { 200: Type.Object({ scope: Type.String() }) } } },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const identity = identityFor(request);
      return {
        scope:
          identity.assurance === "local" &&
          identity.owner_id === LOCAL_DEVELOPMENT_IDENTITY.owner_id
            ? "local"
            : createHash("sha256")
                .update("kosmora-browser-draft:" + identity.owner_id)
                .digest("hex")
      };
    }
  );

  if (dependencies.projectStore)
    registerGithubIssueRoutes({
      app,
      integration: dependencies.githubIntegration ?? new GithubIntegration(),
      projects: dependencies.projectStore,
      identityFor
    });
  registerGithubRoutes({
    app,
    integration: dependencies.githubIntegration ?? new GithubIntegration(),
    identityFor,
    ...(dependencies.githubDraftStore ? { drafts: dependencies.githubDraftStore } : {}),
    ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
    ...(dependencies.emergencyStopStore ? { emergency: dependencies.emergencyStopStore } : {})
  });
  if (
    dependencies.githubIntegration &&
    dependencies.githubDraftStore &&
    dependencies.projectStore &&
    dependencies.policyStore &&
    dependencies.emergencyStopStore &&
    dependencies.modelGateway &&
    dependencies.manager
  ) {
    const code =
      dependencies.codeAgentService ??
      new CodeAgentService({
        store: new CodeAgentStore(dependencies.githubDraftStore.sqlite),
        github: dependencies.githubIntegration,
        drafts: dependencies.githubDraftStore,
        projects: dependencies.projectStore,
        policy: dependencies.policyStore,
        emergency: dependencies.emergencyStopStore,
        gateway: dependencies.modelGateway,
        manager: dependencies.manager,
        runner: dependencies.codeAgentRunner ?? configuredCodeAgentExecutor(),
        ...(dependencies.ownerBudget ? { ownerBudget: dependencies.ownerBudget } : {})
      });
    registerCodeAgentRoutes(app, code, identityFor);
    app.addHook("preClose", () => code.stop());
  }
  registerDocumentWorkspaceRoutes(app, identityFor);
  if (dependencies.tableGeneration)
    registerTableGenerationRoutes(app, dependencies.tableGeneration, identityFor);
  if (dependencies.documentsV2)
    registerDocumentsV2Routes(
      app,
      dependencies.documentsV2,
      identityFor,
      dependencies.mediaService
    );
  if (dependencies.documentLibrary)
    registerDocumentLibraryRoutes(
      app,
      dependencies.documentLibrary,
      identityFor,
      (projectId, owner) => projectSourceStore?.excludedDocumentFileIds(projectId, owner) ?? []
    );
  if (dependencies.documentAnswerService)
    registerDocumentAnswerRoutes(
      app,
      dependencies.documentAnswerService,
      identityFor,
      // Harness 2: project-level file exclusions are enforced before extraction.
      (projectId, owner) => projectSourceStore?.excludedDocumentFileIds(projectId, owner) ?? []
    );
  if (dependencies.chatHistorySearchStore)
    registerChatHistorySearchRoutes(app, dependencies.chatHistorySearchStore, identityFor);
  if (dependencies.presentationStore)
    registerPresentationRoutes(
      app,
      dependencies.presentationStore,
      identityFor,
      dependencies.canvasStore
    );
  if (dependencies.presentationStore && dependencies.presentationManifestStore)
    registerPresentationSourceRoutes(
      app,
      dependencies.presentationStore,
      dependencies.presentationManifestStore,
      identityFor
    );
  if (
    dependencies.presentationStore &&
    dependencies.presentationManifestStore &&
    dependencies.presentationReferenceStore
  )
    registerPresentationReferenceRoutes(
      app,
      dependencies.presentationStore,
      dependencies.presentationManifestStore,
      dependencies.presentationReferenceStore,
      identityFor,
      dependencies.mediaService
    );
  if (dependencies.presentationStore)
    registerPresentationReferenceSearchRoutes(
      app,
      dependencies.presentationStore,
      dependencies.webSearch ?? new WebSearch(),
      identityFor
    );
  if (
    dependencies.presentationStore &&
    dependencies.presentationManifestStore &&
    dependencies.presentationReferenceStore &&
    dependencies.generalChatStore
  )
    registerPresentationReferenceAnalysisRoutes({
      app,
      decks: dependencies.presentationStore,
      manifests: dependencies.presentationManifestStore,
      refs: dependencies.presentationReferenceStore,
      chats: dependencies.generalChatStore,
      identityFor
    });
  if (dependencies.presentationStore && dependencies.presentationManifestStore)
    registerPresentationDesignRoutes(
      app,
      dependencies.presentationStore,
      dependencies.presentationManifestStore,
      identityFor
    );
  if (
    dependencies.presentationStore &&
    dependencies.presentationManifestStore &&
    dependencies.generalChatStore
  )
    registerPresentationDesignAiRoutes({
      app,
      decks: dependencies.presentationStore,
      manifests: dependencies.presentationManifestStore,
      chats: dependencies.generalChatStore,
      identityFor
    });
  if (dependencies.presentationStore && dependencies.presentationManifestStore)
    registerPresentationPlanRoutes({
      app,
      decks: dependencies.presentationStore,
      manifests: dependencies.presentationManifestStore,
      chats: dependencies.generalChatStore,
      identityFor
    });
  if (
    dependencies.presentationStore &&
    dependencies.presentationManifestStore &&
    dependencies.presentationReferenceStore &&
    dependencies.presentationRenderStore &&
    dependencies.mediaService
  )
    registerPresentationRenderRoutes({
      app,
      decks: dependencies.presentationStore,
      manifests: dependencies.presentationManifestStore,
      refs: dependencies.presentationReferenceStore,
      renders: dependencies.presentationRenderStore,
      media: dependencies.mediaService,
      chats: dependencies.generalChatStore,
      identityFor
    });
  if (dependencies.presentationStore && dependencies.managerWorkStore && dependencies.projectStore)
    registerPresentationWorkRoutes({
      app,
      presentations: dependencies.presentationStore,
      works: dependencies.managerWorkStore,
      projects: dependencies.projectStore,
      identityFor
    });
  if (dependencies.adaptiveUIStore)
    registerAdaptiveUIRoutes(app, dependencies.adaptiveUIStore, identityFor);
  if (dependencies.notificationStore)
    registerNotificationRoutes(app, dependencies.notificationStore, identityFor);
  if (dependencies.ownerSkillStore)
    registerOwnerSkillRoutes(
      app,
      dependencies.ownerSkillStore,
      identityFor,
      dependencies.generalChatStore
    );
  if (
    dependencies.generalChatStore &&
    dependencies.projectStore &&
    dependencies.scheduledDispatchStore
  )
    registerScheduledDispatchRoutes({
      app,
      store: dependencies.scheduledDispatchStore,
      chats: dependencies.generalChatStore,
      projects: dependencies.projectStore,
      ...(dependencies.managerWorkStore ? { works: dependencies.managerWorkStore } : {}),
      ...(dependencies.starsMissionStore ? { stars: dependencies.starsMissionStore } : {}),
      ...(dependencies.githubIntegration ? { github: dependencies.githubIntegration } : {}),
      identityFor
    });
  if (
    dependencies.automationStore &&
    dependencies.projectStore &&
    dependencies.managerWorkStore &&
    dependencies.managerWorkCoordinator
  )
    registerAutomationRoutes({
      app,
      store: dependencies.automationStore,
      workflows: dependencies.managerWorkStore,
      projects: dependencies.projectStore,
      coordinator: dependencies.managerWorkCoordinator,
      ...(dependencies.starsMissionStore ? { stars: dependencies.starsMissionStore } : {}),
      identityFor
    });
  if (projectCorrectionRuleStore)
    registerProjectCorrectionRuleRoutes({
      app,
      store: projectCorrectionRuleStore,
      identityFor
    });
  registerWebSearchRoutes(app, dependencies.webSearch ?? new WebSearch());
  if (dependencies.researchStore && dependencies.projectStore && dependencies.policyStore) {
    const coordinator = registerResearchRoutes({
      app,
      store: dependencies.researchStore,
      ...(dependencies.documentLibrary && projectSourceStore
        ? {
            documents: new ResearchDocuments(dependencies.documentLibrary, (project, owner) =>
              projectSourceStore.excludedDocumentFileIds(project, owner)
            )
          }
        : {}),
      ...(dependencies.modelGateway ? { gateway: dependencies.modelGateway } : {}),
      ...(dependencies.manager ? { manager: dependencies.manager } : {}),
      ...(dependencies.researchBudget ? { ownerBudget: dependencies.researchBudget } : {}),
      search: dependencies.webSearch ?? new WebSearch(),
      projects: dependencies.projectStore,
      policy: dependencies.policyStore,
      identityFor,
      excludedSourceIds: (run) =>
        new Set(
          projectSourceStore
            ?.exclusions(run.project_id, run.owner_id)
            .items.filter((source) => source.source_kind === "research_page")
            .map((source) => source.source_id)
        ),
      ...(dependencies.emergencyStopStore ? { emergency: dependencies.emergencyStopStore } : {})
    });
    dependencies.researchCoordinatorCreated?.(coordinator);
    app.addHook("onClose", () => coordinator.stop());
  }
  if (dependencies.managerWorkStore && dependencies.projectStore)
    registerImageStudioWorkBriefRoutes(
      app,
      dependencies.managerWorkStore,
      dependencies.projectStore,
      identityFor
    );
  if (dependencies.mediaService)
    registerMediaRoutes(app, dependencies.mediaService, identityFor, dependencies.generalChatStore);
  registerVoiceRoutes(app, {
    media: dependencies.mediaService,
    identityFor,
    origin: dependencies.config.webOrigin,
    epoch: (ownerId) => {
      const overview = dependencies.ownerPrivacy?.overview(ownerId);
      return overview && overview.lifecycle !== "active" ? null : (overview?.epoch ?? 0);
    },
    stopped: () => Boolean(dependencies.emergencyStopStore?.getProcessStop())
  });
  if (dependencies.imageStudioStore)
    registerImageStudioLibraryRoutes(
      app,
      dependencies.imageStudioStore,
      identityFor,
      dependencies.mediaService
    );
  if (dependencies.mediaService && dependencies.generalChatStore) {
    registerImageStudioAssistantRoutes(app, dependencies.generalChatStore, identityFor);
    registerImageStudioCriticRoutes(
      app,
      dependencies.mediaService,
      dependencies.generalChatStore,
      identityFor,
      dependencies.imageStudioStore
    );
  }
  if (dependencies.canvasStore) registerCanvasRoutes(app, dependencies.canvasStore, identityFor);
  if (dependencies.canvasStore)
    registerGameSiteEditRoutes(app, dependencies.canvasStore, identityFor);
  if (dependencies.projectStore)
    registerProjectMaterialsRoutes(
      app,
      dependencies.projectStore,
      identityFor,
      projectMembershipStore
    );
  if (dependencies.projectStore)
    registerProjectKnowledgeRoutes(
      app,
      {
        projects: dependencies.projectStore,
        ...(dependencies.canvasStore ? { canvas: dependencies.canvasStore } : {}),
        ...(dependencies.managerWorkStore ? { work: dependencies.managerWorkStore } : {}),
        ...(dependencies.documentLibrary ? { documents: dependencies.documentLibrary } : {})
      },
      identityFor
    );
  if (dependencies.projectStore && dependencies.canvasStore)
    registerArtifactContextRoutes(
      app,
      dependencies.projectStore,
      dependencies.canvasStore,
      identityFor,
      dependencies.managerWorkStore,
      dependencies.researchStore
    );
  if (
    dependencies.projectAutomationStore &&
    dependencies.projectStore &&
    dependencies.managerWorkStore
  )
    registerProjectAutomationRoutes(
      app,
      new ProjectAutomation(
        dependencies.projectAutomationStore,
        dependencies.managerWorkStore,
        new ProjectKnowledge({
          ...(dependencies.canvasStore ? { canvas: dependencies.canvasStore } : {}),
          work: dependencies.managerWorkStore,
          ...(dependencies.documentLibrary ? { documents: dependencies.documentLibrary } : {})
        }),
        now
      ),
      dependencies.projectStore,
      identityFor,
      dependencies.managerWorkCoordinator?.dag
    );

  if (dependencies.identityStore) {
    const identityStore = dependencies.identityStore;
    const sessionView = (session: IdentitySession, currentSessionId: string): OwnerSessionView => {
      const actor = identityStore.getActor(session.actor_id, session.owner_id);
      if (!actor) throw new Error("Identity session references a missing actor");
      return {
        ...session,
        actor_kind: actor.kind,
        current: session.session_id === currentSessionId
      };
    };

    app.get(
      "/api/v1/identity/sessions",
      { schema: { response: { 200: OwnerSessionListResponseSchema } } },
      (request) => {
        const identity = identityFor(request);
        const response: OwnerSessionListResponse = {
          items: identityStore
            .listSessions(identity.owner_id)
            .map((session) => sessionView(session, identity.session_id))
        };
        return response;
      }
    );

    app.get(
      "/api/v1/identity/audit-events",
      {
        schema: {
          querystring: {
            type: "object",
            properties: {
              limit: { type: "integer", minimum: 1, maximum: 100, default: 50 }
            },
            additionalProperties: false
          },
          response: { 200: IdentityAuditListResponseSchema, 400: ApiErrorSchema }
        }
      },
      (request) => {
        const limit = request.query.limit ?? 50;
        const response: IdentityAuditListResponse = {
          items: identityStore.listRecentAuditEvents(identityFor(request).owner_id, limit),
          limit
        };
        return response;
      }
    );

    // Account moderation is deliberately scoped to non-owner technical actors.
    // Corporate owners cannot be removed using this API.
    const actorModerationBody = Type.Object(
      { reason: Type.String({ minLength: 8, maxLength: 256, pattern: "\\S.{6}\\S" }) },
      { additionalProperties: false }
    );
    const actorModerationParams = Type.Object(
      { actorId: Type.String({ minLength: 1, maxLength: 256 }) },
      { additionalProperties: false }
    );
    app.get("/api/v1/identity/actor-moderations", (request, reply) => {
      reply.header("cache-control", "private, no-store");
      return { items: identityStore.listActorModerations(identityFor(request).owner_id) };
    });

    for (const action of ["suspend", "restore"] as const) {
      app.post(
        `/api/v1/identity/actors/:actorId/${action}`,
        {
          schema: {
            params: actorModerationParams,
            body: actorModerationBody,
            response: {
              200: IdentityActorSchema,
              403: ApiErrorSchema,
              404: ApiErrorSchema
            }
          }
        },
        async (request, reply) => {
          const identity = identityFor(request);
          if (identity.assurance !== "multi_factor") {
            return reply
              .status(403)
              .send(
                errorBody(request.id, "STEP_UP_REQUIRED", "Multi-factor authentication is required")
              );
          }
          const actor = identityStore.getActor(request.params.actorId, identity.owner_id);
          if (!actor) {
            return reply
              .status(404)
              .send(errorBody(request.id, "IDENTITY_ACTOR_NOT_FOUND", "Identity actor not found"));
          }
          if (actor.kind === "owner" || actor.actor_id === identity.actor_id) {
            return reply
              .status(403)
              .send(errorBody(request.id, "FORBIDDEN", "Owner accounts cannot be moderated here"));
          }
          if (action === "suspend" && actor.status === "active") {
            identityStore.disableActor(
              actor.actor_id,
              identity.owner_id,
              identity.actor_id,
              request.body.reason
            );
          } else if (action === "restore" && actor.status === "disabled") {
            identityStore.enableActor(
              actor.actor_id,
              identity.owner_id,
              identity.actor_id,
              request.body.reason
            );
          }
          const updated = identityStore.getActor(actor.actor_id, identity.owner_id);
          if (!updated) {
            return reply
              .status(404)
              .send(errorBody(request.id, "IDENTITY_ACTOR_NOT_FOUND", "Identity actor not found"));
          }
          app.log.info(
            {
              actorId: identity.actor_id,
              targetActorId: actor.actor_id,
              action,
              status: updated.status
            },
            "Owner-moderated technical actor"
          );
          return updated;
        }
      );
    }

    app.post(
      "/api/v1/identity/sessions/:sessionId/revoke",
      {
        schema: {
          params: {
            type: "object",
            properties: { sessionId: { type: "string", minLength: 1 } },
            required: ["sessionId"],
            additionalProperties: false
          },
          body: RevokeSessionRequestSchema,
          response: { 200: OwnerSessionViewSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        const existing = identityStore
          .listSessions(identity.owner_id)
          .find((session) => session.session_id === request.params.sessionId);
        if (!existing) {
          return reply
            .status(404)
            .send(
              errorBody(request.id, "IDENTITY_SESSION_NOT_FOUND", "Identity session not found")
            );
        }
        if (existing.status === "active") {
          identityStore.revokeSession(
            existing.session_id,
            identity.owner_id,
            identity.actor_id,
            request.body.reason
          );
        }
        const updated = identityStore.getSession(existing.session_id, identity.owner_id);
        if (!updated) {
          return reply
            .status(404)
            .send(
              errorBody(request.id, "IDENTITY_SESSION_NOT_FOUND", "Identity session not found")
            );
        }
        return sessionView(updated, identity.session_id);
      }
    );
  }

  if (dependencies.emergencyStopStore) {
    const stopStore = dependencies.emergencyStopStore;

    app.get(
      "/api/v1/operations/status",
      { schema: { response: { 200: RuntimeOperationsStatusSchema } } },
      (request) => {
        const identity = identityFor(request);
        const response: RuntimeOperationsStatus = runtimeMetrics.snapshot(
          stopStore,
          [...activeRuns.values()].filter((active) => active.ownerId === identity.owner_id).length,
          identity.owner_id
        );
        return response;
      }
    );

    app.get(
      "/api/v1/operations/emergency-stop",
      {
        schema: {
          querystring: Type.Object(
            { project_id: Type.String({ minLength: 1 }) },
            { additionalProperties: false }
          ),
          response: { 200: Type.Union([EmergencyStopStateSchema, Type.Null()]) }
        }
      },
      (request) => stopStore.getProjectStop(request.query.project_id, identityFor(request).owner_id)
    );

    app.post(
      "/api/v1/operations/emergency-stop",
      {
        schema: {
          body: ActivateEmergencyStopRequestSchema,
          response: { 200: EmergencyStopStateSchema, 400: ApiErrorSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        if (
          (request.body.scope === "project" && !request.body.project_id) ||
          (request.body.scope === "process" && request.body.project_id !== undefined)
        ) {
          return reply
            .status(400)
            .send(errorBody(request.id, "VALIDATION_ERROR", "Request validation failed"));
        }
        const identity = identityFor(request);
        const state =
          request.body.scope === "process"
            ? stopStore.activateProcess(request.body.reason, identity.actor_id)
            : stopStore.activateProject(
                request.body.project_id as string,
                request.body.reason,
                identity.actor_id,
                identity.owner_id
              );
        if (!state) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }

        let interruptedRuns = 0;
        for (const active of activeRuns.values()) {
          if (state.scope === "process" || active.projectId === state.project_id) {
            active.controller.abort(new EmergencyStopActivatedError());
            interruptedRuns += 1;
          }
        }
        app.log.error(
          {
            scope: state.scope,
            projectId: state.project_id,
            interruptedRuns,
            activatedBy: state.activated_by
          },
          "Emergency stop activated"
        );
        const response: EmergencyStopState = state;
        return response;
      }
    );

    app.get(
      "/api/v1/operations/emergency-stop/clearance-events",
      {
        schema: {
          querystring: Type.Object(
            {
              limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100, default: 50 }))
            },
            { additionalProperties: false }
          ),
          response: { 200: EmergencyStopClearanceListResponseSchema }
        }
      },
      (request) => {
        const identity = identityFor(request);
        const limit = request.query.limit ?? 50;
        const response: EmergencyStopClearanceListResponse = {
          items: stopStore.listRecentClearances(identity.owner_id, limit),
          limit
        };
        return response;
      }
    );

    app.post(
      "/api/v1/operations/emergency-stop/clearance",
      {
        validatorCompiler: TypeBoxValidatorCompiler,
        schema: {
          body: ClearEmergencyStopRequestSchema,
          response: {
            200: EmergencyStopClearanceEventSchema,
            400: ApiErrorSchema,
            403: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        if (
          (request.body.scope === "project" && !request.body.project_id) ||
          (request.body.scope === "process" && request.body.project_id !== undefined) ||
          request.body.reason.trim().length === 0
        ) {
          return reply
            .status(400)
            .send(errorBody(request.id, "VALIDATION_ERROR", "Request validation failed"));
        }

        const identity = identityFor(request);
        const projectId: string | null =
          request.body.scope === "project" ? (request.body.project_id as string) : null;
        if (
          projectId !== null &&
          !dependencies.projectStore?.getProject(projectId, identity.owner_id)
        ) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }

        const active =
          request.body.scope === "process"
            ? stopStore.getProcessStop()
            : stopStore.getProjectStop(projectId as string, identity.owner_id);
        if (!active || active.activated_at !== request.body.expected_activated_at) {
          return reply
            .status(409)
            .send(
              errorBody(
                request.id,
                "EMERGENCY_STOP_CONFLICT",
                "Emergency-stop activation changed or is no longer active"
              )
            );
        }
        if (
          active.scope === "process" &&
          (dependencies.config.runtimeEmergencyStop || active.activated_by === "system:environment")
        ) {
          return reply
            .status(409)
            .send(
              errorBody(
                request.id,
                "ENVIRONMENT_EMERGENCY_STOP_LOCKED",
                "Environment-triggered process stop requires offline operator recovery"
              )
            );
        }

        const token = stepUpToken(request.headers["x-step-up-token"]);
        const verified =
          token !== null &&
          dependencies.stepUpProofConsumer !== undefined &&
          (await dependencies.stepUpProofConsumer.consume({
            token,
            identity,
            purpose: "emergency_stop_clearance",
            challenge: emergencyStopClearanceChallenge(
              active.scope,
              active.project_id,
              active.activated_at
            )
          }));
        if (!verified) {
          return reply
            .status(403)
            .send(errorBody(request.id, "STEP_UP_REQUIRED", "Step-up verification required"));
        }

        const clearance =
          active.scope === "process"
            ? stopStore.clearProcess({
                expectedActivatedAt: active.activated_at,
                actorId: identity.actor_id,
                ownerId: identity.owner_id,
                reason: request.body.reason
              })
            : stopStore.clearProject(active.project_id as string, {
                expectedActivatedAt: active.activated_at,
                actorId: identity.actor_id,
                ownerId: identity.owner_id,
                reason: request.body.reason
              });
        if (!clearance) {
          return reply
            .status(409)
            .send(
              errorBody(
                request.id,
                "EMERGENCY_STOP_CONFLICT",
                "Emergency-stop activation changed or is no longer active"
              )
            );
        }
        app.log.warn(
          {
            eventId: clearance.event_id,
            scope: clearance.scope,
            projectId: clearance.project_id,
            activatedAt: clearance.activated_at,
            clearedBy: clearance.cleared_by
          },
          "Emergency stop cleared"
        );
        const response: EmergencyStopClearanceEvent = clearance;
        return response;
      }
    );
  }

  app.get("/api/v1/model-runtime/providers", (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
    return {
      routes: dependencies.modelGateway?.configuredRoutes() ?? [],
      primary: {
        provider_id: dependencies.config.modelProviderId,
        model_id: dependencies.config.modelName
      },
      live_probe_performed: false
    };
  });

  app.get("/api/v1/studio/provider-status", (request, reply) => {
    reply.header("cache-control", "private, no-store");
    const identity = identityFor(request);
    if (identity.actor_kind !== "owner" || identity.actor_id !== identity.owner_id)
      return reply.code(403).send({ error: { code: "OWNER_REQUIRED" } });
    const textRoute = (vision: boolean) => {
      if (dependencies.config.modelProvider === "mock")
        return { configured: false, reason: "FIXTURE_ONLY" };
      if (!dependencies.modelGateway || !dependencies.chat)
        return { configured: false, reason: "ROUTE_UNAVAILABLE" };
      try {
        const probe = dependencies.chat.buildRequest({
          chatId: randomUUID(),
          runId: randomUUID(),
          messages: []
        });
        probe.routing.fallback_allowed = false;
        if (vision) probe.routing.required_features.push("vision");
        dependencies.modelGateway.assertRoute(probe);
        return { configured: true, reason: null };
      } catch {
        return { configured: false, reason: "ROUTE_UNAVAILABLE" };
      }
    };
    return {
      text: textRoute(false),
      vision: textRoute(true),
      search: { configured: dependencies.webSearch?.configured ?? false },
      image: dependencies.mediaService?.imageStudioCapability() ?? {
        ready: false,
        reason: "MEDIA_UNAVAILABLE"
      },
      live_probe_performed: false
    };
  });

  app.get(
    "/api/v1/model-runtime",
    { schema: { response: { 200: ModelRuntimeStatusSchema } } },
    () => {
      let supportsVision = false;
      if (
        dependencies.modelGateway &&
        dependencies.chat &&
        dependencies.config.modelProvider !== "mock"
      ) {
        try {
          const probe = dependencies.chat.buildRequest({
            chatId: randomUUID(),
            runId: randomUUID(),
            messages: []
          });
          probe.routing.required_features = [
            ...new Set([...probe.routing.required_features, "vision" as const])
          ];
          probe.routing.fallback_allowed = false;
          dependencies.modelGateway.assertRoute(probe);
          supportsVision = true;
        } catch {
          /* A local routing probe, never a paid request or fallback. */
        }
      }
      const response: ModelRuntimeStatus = {
        mode: dependencies.config.modelProvider,
        provider: dependencies.config.modelProviderId,
        model: dependencies.config.modelName,
        registry_version: dependencies.modelRegistryVersion ?? null,
        credential_configured:
          dependencies.config.modelProvider !== "mock" && dependencies.config.modelApiKeyConfigured,
        ...(supportsVision ? { supports_vision: true } : {}),
        fallback_to_mock:
          dependencies.config.modelFallbackToMock && dependencies.config.nodeEnv !== "production",
        max_attempts_per_route: dependencies.config.modelMaxAttemptsPerRoute,
        ...(dependencies.modelContextWindowTokens
          ? { context_window_tokens: dependencies.modelContextWindowTokens }
          : {}),
        max_output_tokens: dependencies.config.managerMaxOutputTokens
      };
      return response;
    }
  );

  if (
    dependencies.managerWorkStore &&
    dependencies.managerWorkCoordinator &&
    dependencies.projectStore
  ) {
    registerManagerWorkRoutes({
      app,
      store: dependencies.managerWorkStore,
      ...(dependencies.googleDrive?.bundles ? { drive: dependencies.googleDrive.bundles } : {}),
      ...(dependencies.generalChatStore ? { chats: dependencies.generalChatStore } : {}),
      ...(dependencies.documentLibrary ? { library: dependencies.documentLibrary } : {}),
      ...(dependencies.documentAnswerService
        ? { answers: dependencies.documentAnswerService.store }
        : {}),
      excludedDocuments: (projectId, owner) =>
        projectSourceStore?.excludedDocumentFileIds(projectId, owner) ?? [],
      coordinator: dependencies.managerWorkCoordinator,
      projects: dependencies.projectStore,
      ...(dependencies.projectMembershipStore
        ? { membership: dependencies.projectMembershipStore }
        : {}),
      nodeBudget: {
        max_input_tokens: Math.min(3_000_000, (dependencies.modelContextWindowTokens ?? 32000) * 3),
        max_output_tokens: Math.min(300_000, dependencies.config.managerMaxOutputTokens * 3)
      },
      identityFor
    });
  }

  if (dependencies.starsMissionStore)
    registerStarsTriggerRoutes({
      app,
      missions: dependencies.starsMissionStore,
      identityFor
    });
  if (dependencies.starsMissionStore)
    registerStarsMissionRoutes({
      app,
      store: dependencies.starsMissionStore,
      ...(projectMembershipStore ? { membership: projectMembershipStore } : {}),
      ...(dependencies.projectStore ? { projects: dependencies.projectStore } : {}),
      ...(dependencies.managerWorkCoordinator
        ? { dag: dependencies.managerWorkCoordinator.dag }
        : {}),
      ...(dependencies.agentTeamRunStore ? { teamRuns: dependencies.agentTeamRunStore } : {}),
      ...(dependencies.starsOrgStore ? { orgStore: dependencies.starsOrgStore } : {}),
      ...(dependencies.starsCollaborationStore
        ? { collaboration: dependencies.starsCollaborationStore }
        : {}),
      identityFor
    });
  if (dependencies.starsMissionStore && dependencies.generalChatStore)
    registerStarsAgentContextRoutes({
      app,
      identityFor,
      resolveMission: (ownerId, missionId, requested) => {
        if (!projectSourceStore) return null;
        const target = resolveStarsContext(dependencies, ownerId, missionId, requested);
        if (!target || dependencies.emergencyStopStore?.getBlockingStop(target.project_id, ownerId))
          return null;
        return target;
      },
      revokedSources: (ownerId, projectId) =>
        projectSourceStore!.excludedSourceIds(projectId, ownerId),
      knowledge: (ownerId, businessId, projectId) =>
        dependencies
          .generalChatStore!.contextMemory.projectContextEntries(projectId, ownerId)
          .map((item) => ({
            id: item.id,
            scope: "project",
            kind:
              item.kind === "decision" || item.kind === "constraint"
                ? item.kind
                : item.kind === "fact" || item.kind === "hypothesis"
                  ? "fact"
                  : "skill",
            title: item.title,
            text: item.content,
            origin: {
              owner_id: ownerId,
              business_id: businessId,
              ...(item.scope_id ? { project_id: item.scope_id } : {}),
              ...(item.source
                ? {
                    source_id: item.source.message_id,
                    sha256: item.source.sha256
                  }
                : {})
            },
            version: item.version,
            updated_at: item.updated_at,
            ...(item.pinned ? { priority: true } : {}),
            expires_at: item.expires_at,
            revocable: item.source_status === "current" || item.source_status === "manual",
            revoked: item.source_status === "unavailable" || item.source_status === "changed"
          }))
    });

  if (dependencies.meetingStore)
    registerMeetingRoutes({
      app,
      store: dependencies.meetingStore,
      media: dependencies.mediaService,
      identityFor,
      ownerActive: (ownerId) =>
        (dependencies.ownerPrivacy?.overview(ownerId).lifecycle ?? "active") === "active"
    });

  if (dependencies.computerControl?.enabled) {
    if (
      !dependencies.accountStore ||
      !dependencies.projectStore ||
      !dependencies.emergencyStopStore ||
      !dependencies.policyStore ||
      !dependencies.modelGateway ||
      !dependencies.manager ||
      !dependencies.ownerBudget
    )
      throw new Error(
        "Computer control requires verified identity, accounting, projects and model runtime"
      );
    const computer = new ComputerControlService({
      account: dependencies.accountStore,
      projects: dependencies.projectStore,
      emergency: dependencies.emergencyStopStore,
      gateway: dependencies.modelGateway,
      manager: dependencies.manager,
      budget: dependencies.ownerBudget,
      policy: dependencies.policyStore,
      semanticRanker: dependencies.semanticRanker,
      indexedRecall: dependencies.indexedRecall
    });
    registerComputerControlRoutes(app, computer, identityFor);
    dependencies.ownerPrivacy?.register(computer.privacyAdapter());
    app.addHook("preClose", () => computer.stop());
  }

  if (dependencies.accountStore && dependencies.accountModel)
    registerAccountRoutes(app, dependencies.accountStore, identityFor, dependencies.accountModel);
  if (dependencies.accountStore)
    registerFinanceControlRoutes(app, {
      sqlite: dependencies.accountStore.sqlite,
      admins: dependencies.financeAdmins ?? [],
      ...(dependencies.identityStore ? { identityStore: dependencies.identityStore } : {}),
      identityFor,
      origin: dependencies.config.webOrigin
    });
  if (dependencies.accountStore)
    registerSecurityAndLegalRoutes(app, {
      sqlite: dependencies.accountStore.sqlite,
      admins: dependencies.securityAdmins ?? [],
      documents: dependencies.legalDocuments ?? [],
      identityFor,
      origin: dependencies.config.webOrigin
    });
  if (dependencies.accountStore)
    registerSupportRoutes(app, {
      sqlite: dependencies.accountStore.sqlite,
      admins: dependencies.supportAdmins ?? [],
      relayKeys: dependencies.supportRelayKeys ?? {},
      deliveryAdapters: dependencies.supportDeliveryAdapters ?? {},
      escalationMinutes: dependencies.supportEscalationMinutes ?? null,
      ...(dependencies.identityStore ? { identityStore: dependencies.identityStore } : {}),
      identityFor,
      origin: dependencies.config.webOrigin
    });
  if (dependencies.accountStore && dependencies.ownerPrivacy)
    registerPrivacyRoutes(app, dependencies.ownerPrivacy, dependencies.accountStore, identityFor);

  if (dependencies.generalChatStore)
    registerContextMemoryRoutes(
      app,
      dependencies.generalChatStore.contextMemory,
      identityFor,
      (target, owner) =>
        target.kind === "project" && projectSourceStore
          ? projectSourceStore.excludedSourceIds(target.id, owner)
          : []
    );
  if (projectSourceStore)
    registerProjectSourceRoutes(app, projectSourceStore, identityFor, projectMembershipStore);
  if (projectMembershipStore)
    registerProjectMembershipRoutes(
      app,
      projectMembershipStore,
      identityFor,
      dependencies.starsCollaborationStore ? dependencies.starsCollaborationStore : undefined
    );
  if (dependencies.developerApiStore && dependencies.modelGateway && dependencies.chat) {
    const tasks =
      dependencies.managerWorkStore &&
      dependencies.managerWorkCoordinator &&
      dependencies.projectStore
        ? new DeveloperTaskRuntime({
            tasks: dependencies.developerApiStore,
            works: dependencies.managerWorkStore,
            coordinator: dependencies.managerWorkCoordinator,
            projects: dependencies.projectStore,
            inputTokens: Math.min(3_000_000, (dependencies.modelContextWindowTokens ?? 32000) * 3),
            outputTokens: Math.min(300_000, dependencies.config.managerMaxOutputTokens * 3)
          })
        : undefined;
    const webhooks = new DeveloperWebhookRuntime(
      dependencies.developerApiStore,
      dependencies.developerWebhookTransport
    );
    app.addHook("onReady", () => {
      webhooks.start();
      return Promise.resolve();
    });
    app.addHook("onClose", () => webhooks.stop());
    if (tasks) {
      app.addHook("onReady", () => {
        tasks.start();
        return Promise.resolve();
      });
      app.addHook("onClose", () => {
        tasks.stop();
        return Promise.resolve();
      });
    }
    registerDeveloperApiRoutes({
      app,
      store: dependencies.developerApiStore,
      identityFor,
      gateway: dependencies.modelGateway,
      chat: dependencies.chat,
      ...(tasks ? { tasks } : {})
    });
    if (dependencies.starsMissionStore)
      registerDeveloperStarsRoutes({
        app,
        store: dependencies.developerApiStore,
        missions: dependencies.starsMissionStore,
        projects: dependencies.projectStore!,
        identityFor
      });
  }
  if (dependencies.generalChatStore && dependencies.modelGateway && dependencies.chat) {
    registerHistoryCompactionRoutes(
      app,
      dependencies.generalChatStore,
      dependencies.chat,
      identityFor
    );
    registerGeneralChatRoutes({
      serviceTools,
      app,
      store: dependencies.generalChatStore,
      modelGateway: dependencies.modelGateway,
      taskSplitRoutes: dependencies.config.chatTaskSplitRoutes,
      chat: dependencies.chat,
      ...(dependencies.accountStore ? { accountStore: dependencies.accountStore } : {}),
      ...(dependencies.projectStore ? { projectStore: dependencies.projectStore } : {}),
      ...(dependencies.projectMembershipStore
        ? { projectMembership: dependencies.projectMembershipStore }
        : {}),
      ...(dependencies.managerWorkStore
        ? { projectMemory: dependencies.managerWorkStore.memory }
        : {}),
      search: dependencies.webSearch ?? new WebSearch(),
      runtimeMetrics,
      activeRuns,
      runObservers,
      ...(dependencies.generalChatRunExecutionMode
        ? { runExecutionMode: dependencies.generalChatRunExecutionMode }
        : {}),
      identityFor,
      ...(dependencies.emergencyStopStore
        ? { emergencyStopStore: dependencies.emergencyStopStore }
        : {})
    });
  }

  if (
    dependencies.projectStore &&
    dependencies.patternLibraryStore &&
    dependencies.agentBlueprintStore &&
    dependencies.agentInstanceStore &&
    dependencies.agentStudioMutationStore
  ) {
    const projectStore = dependencies.projectStore;
    const patterns = dependencies.patternLibraryStore;
    const blueprints = dependencies.agentBlueprintStore;
    const instances = dependencies.agentInstanceStore;
    const mutations = dependencies.agentStudioMutationStore;
    const isOwnedProject = (projectId: string, ownerId: string): boolean =>
      projectStore.getProject(projectId, ownerId) !== null;

    app.get(
      "/api/v1/projects/:projectId/agent-studio/functions",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          response: { 200: AgentFunctionListResponseSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const response: AgentFunctionListResponse = {
          items: patterns.listFunctions(identity, request.params.projectId)
        };
        return response;
      }
    );

    app.get(
      "/api/v1/projects/:projectId/agent-studio/patterns",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          querystring: AgentStudioPatternQuerySchema,
          response: { 200: BehaviorPatternListResponseSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const response: BehaviorPatternListResponse = {
          items: patterns.listPatterns(
            identity,
            request.params.projectId,
            request.query.include_archived ?? false
          )
        };
        return response;
      }
    );

    app.get(
      "/api/v1/projects/:projectId/agent-studio/blueprints",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          response: { 200: AgentBlueprintListResponseSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const response: AgentBlueprintListResponse = {
          items: blueprints.listBlueprints(identity, request.params.projectId)
        };
        return response;
      }
    );

    app.get(
      "/api/v1/projects/:projectId/agent-studio/proposals",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          response: { 200: AgentInstanceListResponseSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const response: AgentInstanceListResponse = {
          items: instances.listInstances(identity, request.params.projectId)
        };
        return response;
      }
    );

    app.get(
      "/api/v1/projects/:projectId/agent-studio/decision-events",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          querystring: AgentStudioDecisionEventQuerySchema,
          response: { 200: AgentStudioDecisionEventListResponseSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const response: AgentStudioDecisionEventListResponse = {
          items: mutations.listDecisionEvents(
            identity,
            request.params.projectId,
            request.query.limit ?? 50
          )
        };
        return response;
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/proposals",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: ProposeRootAgentRequestSchema,
          response: {
            200: AgentInstanceSchema,
            201: AgentInstanceSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "proposal.root",
            request: request.body,
            execute: () =>
              instances.proposeRoot(identity, {
                project_id: request.params.projectId,
                blueprint_ref: request.body.blueprint_ref
              }),
            reference_of: (value) => ({ id: value.instance_id, version: 1 }),
            resolve: (reference) =>
              instances.getInstance(identity, request.params.projectId, reference.id)
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/proposals/delegated",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: ProposeDelegatedAgentRequestSchema,
          response: {
            200: AgentInstanceSchema,
            201: AgentInstanceSchema,
            400: ApiErrorSchema,
            403: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "proposal.delegated",
            request: request.body,
            execute: () =>
              instances.proposeDelegated(identity, {
                project_id: request.params.projectId,
                parent_instance_id: request.body.parent_instance_id,
                blueprint_ref: request.body.blueprint_ref
              }),
            reference_of: (value) => ({ id: value.instance_id, version: 1 }),
            resolve: (reference) =>
              instances.getInstance(identity, request.params.projectId, reference.id)
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/functions",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: CreateAgentFunctionRequestSchema,
          response: {
            200: AgentFunctionDefinitionSchema,
            201: AgentFunctionDefinitionSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "function.create",
            request: request.body,
            execute: () =>
              patterns.createFunction(identity, {
                project_id: request.params.projectId,
                ...request.body
              }),
            reference_of: (value) => ({ id: value.function_id, version: value.version }),
            resolve: (reference) =>
              patterns.getFunction(
                identity,
                reference.id,
                reference.version,
                request.params.projectId
              )
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/functions/:functionId/versions",
      {
        schema: {
          params: AgentStudioFunctionParamsSchema,
          body: CreateAgentFunctionVersionRequestSchema,
          response: {
            201: AgentFunctionDefinitionSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const current = patterns
          .listFunctions(identity, request.params.projectId)
          .find(
            (item) =>
              item.function_id === request.params.functionId &&
              item.project_id === request.params.projectId
          );
        if (!current) {
          return reply
            .status(404)
            .send(
              errorBody(
                request.id,
                "AGENT_STUDIO_OBJECT_NOT_FOUND",
                "Agent Studio object not found"
              )
            );
        }
        const { expected_version: expectedVersion, ...input } = request.body;
        try {
          return reply.status(201).send(
            mutations.change(identity, {
              project_id: request.params.projectId,
              operation: "function.version",
              execute: () =>
                patterns.createFunctionVersion(
                  identity,
                  request.params.functionId,
                  input,
                  expectedVersion
                ),
              reference_of: (value) => ({ id: value.function_id, version: value.version })
            })
          );
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/patterns",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: CreateBehaviorPatternRequestSchema,
          response: {
            200: BehaviorPatternSchema,
            201: BehaviorPatternSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "pattern.create",
            request: request.body,
            execute: () =>
              patterns.createPattern(identity, {
                project_id: request.params.projectId,
                ...request.body
              }),
            reference_of: (value) => ({ id: value.pattern_id, version: value.version }),
            resolve: (reference) =>
              patterns.getPattern(
                identity,
                reference.id,
                reference.version,
                request.params.projectId
              )
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/patterns/:patternId/versions",
      {
        schema: {
          params: AgentStudioPatternParamsSchema,
          body: CreateBehaviorPatternVersionRequestSchema,
          response: {
            201: BehaviorPatternSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const current = patterns
          .listPatterns(identity, request.params.projectId, true)
          .find(
            (item) =>
              item.pattern_id === request.params.patternId &&
              item.project_id === request.params.projectId
          );
        if (!current) {
          return reply
            .status(404)
            .send(
              errorBody(
                request.id,
                "AGENT_STUDIO_OBJECT_NOT_FOUND",
                "Agent Studio object not found"
              )
            );
        }
        const { expected_version: expectedVersion, ...input } = request.body;
        try {
          return reply.status(201).send(
            mutations.change(identity, {
              project_id: request.params.projectId,
              operation: "pattern.version",
              execute: () =>
                patterns.createPatternVersion(
                  identity,
                  request.params.patternId,
                  input,
                  expectedVersion
                ),
              reference_of: (value) => ({ id: value.pattern_id, version: value.version })
            })
          );
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/patterns/:patternId/archive",
      {
        schema: {
          params: AgentStudioPatternParamsSchema,
          response: {
            200: BehaviorPatternSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const current = patterns
          .listPatterns(identity, request.params.projectId, true)
          .find(
            (item) =>
              item.pattern_id === request.params.patternId &&
              item.project_id === request.params.projectId
          );
        if (!current) {
          return reply
            .status(404)
            .send(
              errorBody(
                request.id,
                "AGENT_STUDIO_OBJECT_NOT_FOUND",
                "Agent Studio object not found"
              )
            );
        }
        try {
          return mutations.change(identity, {
            project_id: request.params.projectId,
            operation: "pattern.archive",
            execute: () => patterns.archivePattern(identity, request.params.patternId),
            reference_of: (value) => ({ id: value.pattern_id, version: value.version }),
            changed: () => current.archived_at === null
          });
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/blueprints",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: CreateAgentBlueprintRequestSchema,
          response: {
            200: AgentBlueprintSchema,
            201: AgentBlueprintSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "blueprint.create",
            request: request.body,
            execute: () =>
              blueprints.createBlueprint(identity, {
                ...request.body,
                project_id: request.params.projectId,
                grant: { ...request.body.grant, project_id: request.params.projectId }
              }),
            reference_of: (value) => ({ id: value.blueprint_id, version: value.version }),
            resolve: (reference) =>
              blueprints.getBlueprint(
                identity,
                reference.id,
                reference.version,
                request.params.projectId
              )
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/blueprints/:blueprintId/versions",
      {
        schema: {
          params: AgentStudioBlueprintParamsSchema,
          body: CreateAgentBlueprintVersionRequestSchema,
          response: {
            201: AgentBlueprintSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const current = blueprints
          .listBlueprints(identity, request.params.projectId)
          .find((item) => item.blueprint_id === request.params.blueprintId);
        if (!current) {
          return reply
            .status(404)
            .send(
              errorBody(
                request.id,
                "AGENT_STUDIO_OBJECT_NOT_FOUND",
                "Agent Studio object not found"
              )
            );
        }
        const { expected_version: expectedVersion, ...input } = request.body;
        try {
          return reply.status(201).send(
            mutations.change(identity, {
              project_id: request.params.projectId,
              operation: "blueprint.version",
              execute: () =>
                blueprints.createBlueprintVersion(
                  identity,
                  request.params.blueprintId,
                  {
                    ...input,
                    grant: { ...input.grant, project_id: request.params.projectId }
                  },
                  expectedVersion
                ),
              reference_of: (value) => ({ id: value.blueprint_id, version: value.version })
            })
          );
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );
  }

  if (
    dependencies.projectStore &&
    dependencies.agentStudioMutationStore &&
    dependencies.agentTeamStore
  ) {
    const projectStore = dependencies.projectStore;
    const mutations = dependencies.agentStudioMutationStore;
    const teams = dependencies.agentTeamStore;
    const isOwnedProject = (projectId: string, ownerId: string): boolean =>
      projectStore.getProject(projectId, ownerId) !== null;

    app.post(
      "/api/v1/projects/:projectId/agent-studio/teams/plan",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: PlanAgentTeamRequestSchema,
          response: {
            200: PlanAgentTeamResponseSchema,
            201: PlanAgentTeamResponseSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        // Single-agent default: no unexpired blueprint roster means nothing is
        // proposed and nothing needs confirmation; there is no composition to
        // record a mutation for.
        const planned = teams.plan(identity, request.params.projectId);
        if (planned.composition_id === "") {
          return reply.status(200).send(planned);
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "team.plan",
            request: request.body,
            execute: () => planned,
            reference_of: (value) => ({ id: value.composition_id, version: 1 }),
            resolve: (reference) =>
              teams.resolvePlan(identity, request.params.projectId, reference.id)
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    app.post(
      "/api/v1/projects/:projectId/agent-studio/teams/confirm",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: ConfirmAgentTeamRequestSchema,
          response: {
            200: ConfirmAgentTeamResponseSchema,
            201: ConfirmAgentTeamResponseSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "team.confirm",
            request: request.body,
            execute: () =>
              teams.confirm(identity, request.params.projectId, request.body.instance_ids),
            reference_of: (value) => ({ id: value.composition_id, version: 1 }),
            resolve: (reference) =>
              teams.resolveConfirm(identity, request.params.projectId, reference.id)
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );
  }

  if (
    dependencies.projectStore &&
    dependencies.agentStudioMutationStore &&
    dependencies.agentTeamRunStore
  ) {
    const projectStore = dependencies.projectStore;
    const mutations = dependencies.agentStudioMutationStore;
    const runs = dependencies.agentTeamRunStore;
    const isOwnedProject = (projectId: string, ownerId: string): boolean =>
      projectStore.getProject(projectId, ownerId) !== null;

    // Activate a confirmed composition into its part DAG. The mutation keeps
    // this owner-authorized step idempotent; activation itself performs no
    // model dispatch (run_plan remains the explicit paid-operation gate).
    app.post(
      "/api/v1/projects/:projectId/agent-studio/teams/activate",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          headers: AgentStudioCreateHeadersSchema,
          body: ActivateAgentTeamRequestSchema,
          response: {
            200: ActivateAgentTeamResponseSchema,
            201: ActivateAgentTeamResponseSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          const result = mutations.create(identity, {
            project_id: request.params.projectId,
            idempotency_key: request.headers["idempotency-key"],
            operation: "team.activate",
            request: request.body,
            execute: () =>
              runs.activate(identity, request.params.projectId, request.body.composition_id),
            reference_of: (value) => ({ id: value.composition_id, version: 1 }),
            resolve: (reference) => runs.activate(identity, request.params.projectId, reference.id)
          });
          return reply
            .header("idempotency-replayed", String(result.replayed))
            .status(result.replayed ? 200 : 201)
            .send(result.value);
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );

    // Read-only lifecycle of the parts: status and published artifact counts
    // are projected from the DAG nodes and work_artifact_versions on each call.
    app.get(
      "/api/v1/projects/:projectId/agent-studio/teams/:compositionId/parts",
      {
        schema: {
          params: AgentStudioTeamParamsSchema,
          response: {
            200: AgentTeamPartsResponseSchema,
            400: ApiErrorSchema,
            404: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        const identity = identityFor(request);
        if (!isOwnedProject(request.params.projectId, identity.owner_id)) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        try {
          return reply
            .status(200)
            .send(runs.parts(identity, request.params.projectId, request.params.compositionId));
        } catch (error) {
          return sendAgentStudioMutationError(error, request, reply);
        }
      }
    );
  }

  if (dependencies.projectStore && dependencies.modelGateway && dependencies.manager) {
    const store = dependencies.projectStore;
    const modelGateway = dependencies.modelGateway;
    const manager = dependencies.manager;
    const demoManagerStore = dependencies.demoManagerStore;
    const demoManagerCoordinator = dependencies.demoManagerCoordinator;

    app.get(
      "/api/v1/projects",
      { schema: { response: { 200: ProjectListResponseSchema } } },
      (request) => {
        const owner = identityFor(request).owner_id;
        const owned = store.listProjects(owner);
        const membership = dependencies.projectMembershipStore;
        const shared = membership
          ? membership
              .sharedWith(owner)
              .filter((project) => !owned.some((item) => item.id === project.id))
              .map((project) => project as ProjectListResponse["items"][number])
          : [];
        const response: ProjectListResponse = {
          items: [...owned, ...shared]
        };
        return response;
      }
    );

    app.post(
      "/api/v1/projects",
      {
        schema: {
          body: CreateProjectRequestSchema,
          response: {
            400: ApiErrorSchema,
            201: MessageAcceptedResponseSchema,
            200: MessageAcceptedResponseSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        if (!isValidChatAttachments(request.body.attachments ?? [])) {
          return reply
            .status(400)
            .send(errorBody(request.id, "VALIDATION_ERROR", "Invalid attachments"));
        }
        const accepted = store.createProject(
          request.body.initial_message,
          request.body.client_message_id,
          identityFor(request).owner_id,
          request.body.attachments,
          request.body.history_excerpt
        );
        dependencies.policyStore?.ensureProfile(accepted.project.id);
        dependencies.usageStore?.ensureLimit(accepted.project.id, identityFor(request).owner_id);
        return reply.status(accepted.duplicate ? 200 : 201).send(acceptedResponse(accepted));
      }
    );

    if (dependencies.usageStore) {
      const usageStore = dependencies.usageStore;

      app.get(
        "/api/v1/projects/:projectId/usage-summary",
        {
          schema: {
            params: {
              type: "object",
              properties: { projectId: { type: "string", minLength: 1 } },
              required: ["projectId"],
              additionalProperties: false
            },
            response: { 200: ProjectUsageSummarySchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          const ownerId = identityFor(request).owner_id;
          if (!store.getProject(request.params.projectId, ownerId)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const summary = usageStore.getProjectSummary(request.params.projectId, ownerId);
          if (!summary) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const response: ProjectUsageSummary = summary;
          return response;
        }
      );

      app.get(
        "/api/v1/projects/:projectId/usage-limit",
        {
          schema: {
            params: AgentStudioProjectParamsSchema,
            response: { 200: ProjectUsageLimitResponseSchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          const ownerId = identityFor(request).owner_id;
          const limit = usageStore.ensureLimit(request.params.projectId, ownerId);
          if (!limit) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const response: ProjectUsageLimitResponse = { limit };
          return response;
        }
      );

      app.post(
        "/api/v1/projects/:projectId/usage-limit/preview",
        {
          validatorCompiler: TypeBoxValidatorCompiler,
          schema: {
            params: AgentStudioProjectParamsSchema,
            body: UpdateProjectUsageLimitRequestSchema,
            response: {
              200: ProjectUsageLimitPreviewResponseSchema,
              404: ApiErrorSchema,
              409: ApiErrorSchema
            }
          }
        },
        async (request, reply) => {
          const ownerId = identityFor(request).owner_id;
          const current = usageStore.ensureLimit(request.params.projectId, ownerId);
          if (!current) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          if (current.version !== request.body.expected_version) {
            return reply
              .status(409)
              .send(
                errorBody(request.id, "USAGE_LIMIT_CONFLICT", "Project usage limit version changed")
              );
          }
          const proposedLimit: ProjectUsageLimit = {
            project_id: current.project_id,
            version: current.version + 1,
            max_total_tokens: request.body.max_total_tokens,
            max_cost: request.body.max_cost,
            created_at: current.created_at,
            updated_at: new Date().toISOString()
          };
          const response: ProjectUsageLimitPreviewResponse = {
            current_version: current.version,
            proposed_limit: proposedLimit,
            requires_step_up: usageLimitUpdateRequiresStepUp(current, request.body)
          };
          return response;
        }
      );

      app.put(
        "/api/v1/projects/:projectId/usage-limit",
        {
          validatorCompiler: TypeBoxValidatorCompiler,
          schema: {
            params: AgentStudioProjectParamsSchema,
            body: UpdateProjectUsageLimitRequestSchema,
            response: {
              200: ProjectUsageLimitResponseSchema,
              403: ApiErrorSchema,
              404: ApiErrorSchema,
              409: ApiErrorSchema
            }
          }
        },
        async (request, reply) => {
          const identity = identityFor(request);
          const current = usageStore.ensureLimit(request.params.projectId, identity.owner_id);
          if (!current) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          if (current.version !== request.body.expected_version) {
            return reply
              .status(409)
              .send(
                errorBody(request.id, "USAGE_LIMIT_CONFLICT", "Project usage limit version changed")
              );
          }
          if (usageLimitUpdateRequiresStepUp(current, request.body)) {
            const token = stepUpToken(request.headers["x-step-up-token"]);
            const verified =
              token !== null &&
              dependencies.stepUpProofConsumer !== undefined &&
              (await dependencies.stepUpProofConsumer.consume({
                token,
                identity,
                purpose: "project_usage_limit_expansion",
                challenge: projectUsageLimitStepUpChallenge(request.params.projectId, request.body)
              }));
            if (!verified) {
              return reply
                .status(403)
                .send(errorBody(request.id, "STEP_UP_REQUIRED", "Step-up verification required"));
            }
          }
          try {
            const response: ProjectUsageLimitResponse = {
              limit: usageStore.updateLimit(
                request.params.projectId,
                request.body,
                identity.owner_id
              )
            };
            return response;
          } catch (error) {
            if (error instanceof UsageLimitConflictError) {
              return reply
                .status(409)
                .send(
                  errorBody(
                    request.id,
                    "USAGE_LIMIT_CONFLICT",
                    "Project usage limit version changed"
                  )
                );
            }
            throw error;
          }
        }
      );
    }

    if (dependencies.policyStore) {
      const policyStore = dependencies.policyStore;

      app.get(
        "/api/v1/projects/:projectId/autonomy-profile",
        {
          schema: {
            params: {
              type: "object",
              properties: { projectId: { type: "string", minLength: 1 } },
              required: ["projectId"],
              additionalProperties: false
            },
            response: { 200: CapabilityProfileResponseSchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          if (!store.getProject(request.params.projectId, identityFor(request).owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const profile = policyStore.ensureProfile(request.params.projectId);
          if (!profile) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const response: CapabilityProfileResponse = { profile };
          return response;
        }
      );

      app.get(
        "/api/v1/projects/:projectId/decision-trace",
        {
          schema: {
            params: AgentStudioProjectParamsSchema,
            querystring: PolicyDecisionTraceQuerySchema,
            response: { 200: PolicyDecisionTraceListResponseSchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          if (!store.getProject(request.params.projectId, identityFor(request).owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const limit = request.query.limit ?? 50;
          const response: PolicyDecisionTraceListResponse = {
            items: policyStore.listDecisionTrace(request.params.projectId, limit),
            limit
          };
          return response;
        }
      );

      app.get(
        "/api/v1/projects/:projectId/recovery-required",
        {
          schema: {
            params: AgentStudioProjectParamsSchema,
            querystring: PolicyRecoveryRequiredQuerySchema,
            response: { 200: PolicyRecoveryRequiredListResponseSchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          if (!store.getProject(request.params.projectId, identityFor(request).owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const limit = request.query.limit ?? 50;
          const response: PolicyRecoveryRequiredListResponse = {
            items: policyStore.listRecoveryRequired(request.params.projectId, limit),
            limit
          };
          return response;
        }
      );

      app.post(
        "/api/v1/projects/:projectId/autonomy-profile/preview",
        {
          validatorCompiler: TypeBoxValidatorCompiler,
          schema: {
            params: {
              type: "object",
              properties: { projectId: { type: "string", minLength: 1 } },
              required: ["projectId"],
              additionalProperties: false
            },
            body: UpdateCapabilityProfileRequestSchema,
            response: {
              200: CapabilityProfilePreviewResponseSchema,
              400: ApiErrorSchema,
              404: ApiErrorSchema,
              409: ApiErrorSchema
            }
          }
        },
        async (request, reply) => {
          const identity = identityFor(request);
          if (!store.getProject(request.params.projectId, identity.owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const current = policyStore.getProfile(request.params.projectId);
          if (!current) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          if (current.version !== request.body.expected_version) {
            return reply
              .status(409)
              .send(
                errorBody(
                  request.id,
                  "AUTONOMY_PROFILE_CONFLICT",
                  "Autonomy profile version changed"
                )
              );
          }
          if (!hasUniqueCapabilityOverrideIds(request.body.overrides)) {
            return reply
              .status(400)
              .send(errorBody(request.id, "VALIDATION_ERROR", "Point override IDs must be unique"));
          }
          const response: CapabilityProfilePreviewResponse = {
            current_version: current.version,
            proposed_profile: createCapabilityProfile({
              profileId: current.profile_id,
              projectId: current.project_id,
              baseLevel: request.body.base_level,
              overrides: request.body.overrides,
              version: current.version + 1,
              issuedAt: new Date().toISOString()
            }),
            requires_step_up: profileUpdateRequiresStepUp(
              request.body.base_level,
              request.body.overrides
            )
          };
          return response;
        }
      );

      app.put(
        "/api/v1/projects/:projectId/autonomy-profile",
        {
          validatorCompiler: TypeBoxValidatorCompiler,
          schema: {
            params: {
              type: "object",
              properties: { projectId: { type: "string", minLength: 1 } },
              required: ["projectId"],
              additionalProperties: false
            },
            body: UpdateCapabilityProfileRequestSchema,
            response: {
              200: CapabilityProfileResponseSchema,
              400: ApiErrorSchema,
              404: ApiErrorSchema,
              409: ApiErrorSchema,
              403: ApiErrorSchema
            }
          }
        },
        async (request, reply) => {
          const identity = identityFor(request);
          if (!store.getProject(request.params.projectId, identity.owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const current = policyStore.ensureProfile(request.params.projectId);
          if (!current) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          if (current.version !== request.body.expected_version) {
            return reply
              .status(409)
              .send(
                errorBody(
                  request.id,
                  "AUTONOMY_PROFILE_CONFLICT",
                  "Autonomy profile version changed"
                )
              );
          }
          if (!hasUniqueCapabilityOverrideIds(request.body.overrides)) {
            return reply
              .status(400)
              .send(errorBody(request.id, "VALIDATION_ERROR", "Point override IDs must be unique"));
          }
          if (profileUpdateRequiresStepUp(request.body.base_level, request.body.overrides)) {
            const token = stepUpToken(request.headers["x-step-up-token"]);
            const verified =
              token !== null &&
              dependencies.stepUpProofConsumer !== undefined &&
              (await dependencies.stepUpProofConsumer.consume({
                token,
                identity,
                purpose: "autonomy_profile_escalation",
                challenge: autonomyProfileStepUpChallenge(request.params.projectId, request.body)
              }));
            if (!verified) {
              return reply
                .status(403)
                .send(errorBody(request.id, "STEP_UP_REQUIRED", "Step-up verification required"));
            }
          }
          const profile = policyStore.updateProfile({
            projectId: request.params.projectId,
            baseLevel: request.body.base_level,
            overrides: request.body.overrides,
            expectedVersion: request.body.expected_version
          });
          if (!profile) {
            return reply
              .status(409)
              .send(
                errorBody(
                  request.id,
                  "AUTONOMY_PROFILE_CONFLICT",
                  "Autonomy profile version changed"
                )
              );
          }
          const response: CapabilityProfileResponse = { profile };
          return response;
        }
      );

      app.get(
        "/api/v1/projects/:projectId/confirmations",
        {
          schema: {
            params: {
              type: "object",
              properties: { projectId: { type: "string", minLength: 1 } },
              required: ["projectId"],
              additionalProperties: false
            },
            querystring: {
              type: "object",
              properties: {
                status: {
                  type: "string",
                  enum: ["PENDING", "APPROVED", "REJECTED", "EXPIRED", "CONSUMED"]
                }
              },
              additionalProperties: false
            },
            response: { 200: ConfirmationListResponseSchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          if (!store.getProject(request.params.projectId, identityFor(request).owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const response: ConfirmationListResponse = {
            items: policyStore.listConfirmations(request.params.projectId, request.query.status)
          };
          return response;
        }
      );

      app.post(
        "/api/v1/confirmations/:confirmationId/approve",
        {
          schema: {
            params: {
              type: "object",
              properties: { confirmationId: { type: "string", minLength: 1 } },
              required: ["confirmationId"],
              additionalProperties: false
            },
            body: ConfirmationDecisionRequestSchema,
            response: {
              200: ConfirmationRequestSchema,
              403: ApiErrorSchema,
              404: ApiErrorSchema,
              409: ApiErrorSchema
            }
          }
        },
        async (request, reply) => {
          const identity = identityFor(request);
          const pending = policyStore.getConfirmation(request.params.confirmationId);
          if (!pending || !store.getProject(pending.project_id, identity.owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "CONFIRMATION_NOT_FOUND", "Confirmation not found"));
          }
          if (
            pending.status !== "PENDING" ||
            pending.challenge_nonce !== request.body.challenge_nonce
          ) {
            return reply
              .status(409)
              .send(
                errorBody(
                  request.id,
                  "CONFIRMATION_ALREADY_DECIDED",
                  "Confirmation cannot be approved"
                )
              );
          }
          const preconditionAt = now();
          if (Date.parse(pending.expires_at) < Date.parse(preconditionAt)) {
            policyStore.decideConfirmation({
              confirmationId: request.params.confirmationId,
              challengeNonce: request.body.challenge_nonce,
              decision: "approve",
              decidedBy: identity.actor_id,
              approvalMethod: "session",
              decidedAt: preconditionAt
            });
            return reply
              .status(409)
              .send(errorBody(request.id, "CONFIRMATION_EXPIRED", "Confirmation expired"));
          }
          let approvalMethod: "session" | "step_up" = "session";
          if (pending.requires_step_up) {
            const token = stepUpToken(request.headers["x-step-up-token"]);
            const verified =
              token !== null &&
              dependencies.stepUpProofConsumer !== undefined &&
              (await dependencies.stepUpProofConsumer.consume({
                token,
                identity,
                purpose: "critical_tool_confirmation",
                challenge: request.body.challenge_nonce
              }));
            if (!verified) {
              return reply
                .status(403)
                .send(errorBody(request.id, "STEP_UP_REQUIRED", "Step-up verification required"));
            }
            approvalMethod = "step_up";
          }
          const decidedAt = now();
          const decision = policyStore.decideConfirmation({
            confirmationId: request.params.confirmationId,
            challengeNonce: request.body.challenge_nonce,
            decision: "approve",
            decidedBy: identity.actor_id,
            approvalMethod,
            decidedAt,
            ...(request.body.reason === undefined ? {} : { reason: request.body.reason })
          });
          if (decision.status === "APPROVED") return decision.confirmation;
          if (decision.status === "NOT_FOUND") {
            return reply
              .status(404)
              .send(errorBody(request.id, "CONFIRMATION_NOT_FOUND", "Confirmation not found"));
          }
          if (decision.status === "EXPIRED") {
            return reply
              .status(409)
              .send(errorBody(request.id, "CONFIRMATION_EXPIRED", "Confirmation expired"));
          }
          if (decision.status === "STEP_UP_REQUIRED") {
            return reply
              .status(403)
              .send(errorBody(request.id, "STEP_UP_REQUIRED", "Step-up verification required"));
          }
          return reply
            .status(409)
            .send(
              errorBody(
                request.id,
                "CONFIRMATION_ALREADY_DECIDED",
                "Confirmation cannot be approved"
              )
            );
        }
      );

      app.post(
        "/api/v1/confirmations/:confirmationId/reject",
        {
          schema: {
            params: {
              type: "object",
              properties: { confirmationId: { type: "string", minLength: 1 } },
              required: ["confirmationId"],
              additionalProperties: false
            },
            body: ConfirmationDecisionRequestSchema,
            response: { 200: ConfirmationRequestSchema, 404: ApiErrorSchema, 409: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          const pending = policyStore.getConfirmation(request.params.confirmationId);
          if (!pending || !store.getProject(pending.project_id, identityFor(request).owner_id)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "CONFIRMATION_NOT_FOUND", "Confirmation not found"));
          }
          const decision = policyStore.decideConfirmation({
            confirmationId: request.params.confirmationId,
            challengeNonce: request.body.challenge_nonce,
            decision: "reject",
            decidedBy: identityFor(request).actor_id,
            approvalMethod: "session",
            ...(request.body.reason === undefined ? {} : { reason: request.body.reason })
          });
          if (decision.status === "REJECTED") return decision.confirmation;
          if (decision.status === "NOT_FOUND") {
            return reply
              .status(404)
              .send(errorBody(request.id, "CONFIRMATION_NOT_FOUND", "Confirmation not found"));
          }
          if (decision.status === "EXPIRED") {
            return reply
              .status(409)
              .send(errorBody(request.id, "CONFIRMATION_EXPIRED", "Confirmation expired"));
          }
          return reply
            .status(409)
            .send(
              errorBody(
                request.id,
                "CONFIRMATION_ALREADY_DECIDED",
                "Confirmation cannot be rejected"
              )
            );
        }
      );
    }

    app.get(
      "/api/v1/projects/:projectId",
      {
        schema: {
          params: {
            type: "object",
            properties: { projectId: { type: "string", minLength: 1 } },
            required: ["projectId"],
            additionalProperties: false
          },
          querystring: Type.Object({
            q: Type.Optional(Type.String({ minLength: 1, maxLength: 200 }))
          }),
          response: { 200: ProjectDetailResponseSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const access = projectAccess(
          projectMembershipStore,
          request.params.projectId,
          identityFor(request).owner_id
        );
        const project = access && store.getProject(access.projectId, access.ownerId);
        const chatId = access && store.getMainChatId(access.projectId, access.ownerId);
        if (!access || !project || !chatId) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        const response: ProjectDetailResponse = {
          project,
          chat_id: chatId,
          messages: store.listMessages(project.id, access.ownerId)
        };
        const query = request.query.q?.trim().toLocaleLowerCase();
        if (query)
          response.messages = response.messages.filter((message) =>
            message.content.toLocaleLowerCase().includes(query)
          );
        reply.header("Cache-Control", "private, no-store");
        return response;
      }
    );

    app.patch(
      "/api/v1/projects/:projectId",
      {
        schema: {
          params: AgentStudioProjectParamsSchema,
          body: UpdateProjectTitleRequestSchema,
          response: {
            200: Type.Object({ project: ProjectSchema }, { additionalProperties: false }),
            404: ApiErrorSchema
          }
        },
        validatorCompiler: TypeBoxValidatorCompiler
      },
      async (request, reply) => {
        const project = store.renameProject(
          request.params.projectId,
          identityFor(request).owner_id,
          request.body.title
        );
        if (!project)
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        return { project };
      }
    );

    app.get(
      "/api/v1/projects/:projectId/send-receipts/:clientMessageId",
      {
        schema: {
          params: Type.Object({
            projectId: Type.String({ minLength: 1, maxLength: 128 }),
            clientMessageId: EntityIdSchema
          }),
          response: { 200: MessageAcceptedResponseSchema, 404: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        reply.header("Cache-Control", "no-store");
        const receipt = store.findByClientMessageId(
          request.params.clientMessageId,
          identityFor(request).owner_id
        );
        if (!receipt || receipt.project.id !== request.params.projectId) {
          return reply
            .status(404)
            .send(errorBody(request.id, "CHAT_SEND_RECEIPT_NOT_FOUND", "Send receipt not found"));
        }
        return acceptedResponse(receipt);
      }
    );

    app.post(
      "/api/v1/projects/:projectId/messages",
      {
        schema: {
          params: {
            type: "object",
            properties: { projectId: { type: "string", minLength: 1 } },
            required: ["projectId"],
            additionalProperties: false
          },
          body: CreateMessageRequestSchema,
          response: {
            400: ApiErrorSchema,
            202: MessageAcceptedResponseSchema,
            200: MessageAcceptedResponseSchema,
            404: ApiErrorSchema,
            409: ApiErrorSchema
          }
        }
      },
      async (request, reply) => {
        if (!isValidChatAttachments(request.body.attachments ?? [])) {
          return reply
            .status(400)
            .send(errorBody(request.id, "VALIDATION_ERROR", "Invalid attachments"));
        }
        if (request.body.enqueue && !managerRunsExecuteInBackground)
          return reply
            .status(409)
            .send(errorBody(request.id, "CONFLICT", "Background queue unavailable"));
        const accepted = store.createMessage(
          request.params.projectId,
          request.body.content,
          request.body.client_message_id,
          identityFor(request).owner_id,
          request.body.attachments,
          managerRunsExecuteInBackground ? 8 : undefined
        );
        if (!accepted) {
          return reply
            .status(404)
            .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
        }
        dependencies.policyStore?.ensureProfile(accepted.project.id);
        dependencies.usageStore?.ensureLimit(accepted.project.id, identityFor(request).owner_id);
        return reply.status(accepted.duplicate ? 200 : 202).send(acceptedResponse(accepted));
      }
    );

    if (demoManagerStore && demoManagerCoordinator) {
      const projectParamsSchema = Type.Object(
        { projectId: Type.String({ minLength: 1 }) },
        { additionalProperties: false }
      );
      const demoRunParamsSchema = Type.Object(
        {
          projectId: Type.String({ minLength: 1 }),
          demoRunId: Type.String({ minLength: 1 })
        },
        { additionalProperties: false }
      );
      const demoRunForProject = (
        projectId: string,
        demoRunId: string,
        ownerId: string
      ): StoredDemoManagerRun | null => {
        const run = demoManagerStore.get(demoRunId, ownerId);
        return run?.project_id === projectId ? run : null;
      };

      app.get(
        "/api/v1/projects/:projectId/manager-demo-runs",
        {
          schema: {
            params: projectParamsSchema,
            response: { 200: DemoManagerRunListResponseSchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          const ownerId = identityFor(request).owner_id;
          if (!store.getProject(request.params.projectId, ownerId)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const response: DemoManagerRunListResponse = {
            items: demoManagerStore
              .listForProject(request.params.projectId, ownerId)
              .map((run) => demoManagerResponse(run, demoManagerStore))
          };
          return response;
        }
      );

      app.post(
        "/api/v1/projects/:projectId/manager-demo-runs",
        {
          schema: {
            params: projectParamsSchema,
            body: CreateDemoManagerRunRequestSchema,
            response: {
              200: DemoManagerRunSchema,
              201: DemoManagerRunSchema,
              400: ApiErrorSchema,
              404: ApiErrorSchema,
              409: ApiErrorSchema
            }
          }
        },
        async (request, reply) => {
          const ownerId = identityFor(request).owner_id;
          if (!store.getProject(request.params.projectId, ownerId)) {
            return reply
              .status(404)
              .send(errorBody(request.id, "PROJECT_NOT_FOUND", "Project not found"));
          }
          const source = store.getRun(request.body.source_run_id, ownerId);
          if (!source || source.project_id !== request.params.projectId) {
            return reply
              .status(404)
              .send(errorBody(request.id, "RUN_NOT_FOUND", "Source run not found"));
          }
          const existing = demoManagerStore.getBySourceRun(request.body.source_run_id, ownerId);
          try {
            const plan = composeDemoManagerPlan({
              projectId: request.params.projectId,
              ownerGoal: request.body.owner_goal,
              createdAt: new Date().toISOString(),
              createId: randomUUID
            });
            const run = demoManagerStore.create({
              projectId: request.params.projectId,
              sourceRunId: request.body.source_run_id,
              ownerGoal: request.body.owner_goal,
              graph: plan.graph,
              ownerId
            });
            if (!run) {
              return reply
                .status(404)
                .send(errorBody(request.id, "RUN_NOT_FOUND", "Source run not found"));
            }
            return reply
              .status(existing ? 200 : 201)
              .send(demoManagerResponse(run, demoManagerStore));
          } catch (error) {
            if (error instanceof DemoManagerStoreValidationError) {
              return reply.status(409).send(errorBody(request.id, "CONFLICT", error.message));
            }
            throw error;
          }
        }
      );

      app.get(
        "/api/v1/projects/:projectId/manager-demo-runs/:demoRunId",
        {
          schema: {
            params: demoRunParamsSchema,
            response: { 200: DemoManagerRunSchema, 404: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          const run = demoRunForProject(
            request.params.projectId,
            request.params.demoRunId,
            identityFor(request).owner_id
          );
          if (!run) {
            return reply
              .status(404)
              .send(errorBody(request.id, "RUN_NOT_FOUND", "Manager demo run not found"));
          }
          return demoManagerResponse(run, demoManagerStore);
        }
      );

      app.post(
        "/api/v1/projects/:projectId/manager-demo-runs/:demoRunId/execute",
        {
          schema: {
            params: demoRunParamsSchema,
            response: { 200: DemoManagerRunSchema, 404: ApiErrorSchema, 409: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          const ownerId = identityFor(request).owner_id;
          const before = demoRunForProject(
            request.params.projectId,
            request.params.demoRunId,
            ownerId
          );
          if (!before) {
            return reply
              .status(404)
              .send(errorBody(request.id, "RUN_NOT_FOUND", "Manager demo run not found"));
          }
          if (before.status !== "queued") {
            return reply
              .status(409)
              .send(errorBody(request.id, "CONFLICT", "Manager demo run cannot start"));
          }
          const executed = demoManagerCoordinator.execute(before.demo_run_id, ownerId);
          if (!executed) {
            return reply
              .status(404)
              .send(errorBody(request.id, "RUN_NOT_FOUND", "Manager demo run not found"));
          }
          return demoManagerResponse(executed, demoManagerStore);
        }
      );

      app.post(
        "/api/v1/projects/:projectId/manager-demo-runs/:demoRunId/cancel",
        {
          schema: {
            params: demoRunParamsSchema,
            response: { 200: DemoManagerRunSchema, 404: ApiErrorSchema, 409: ApiErrorSchema }
          }
        },
        async (request, reply) => {
          const ownerId = identityFor(request).owner_id;
          const before = demoRunForProject(
            request.params.projectId,
            request.params.demoRunId,
            ownerId
          );
          if (!before) {
            return reply
              .status(404)
              .send(errorBody(request.id, "RUN_NOT_FOUND", "Manager demo run not found"));
          }
          if (before.status !== "queued" && before.status !== "running") {
            return reply
              .status(409)
              .send(errorBody(request.id, "RUN_ALREADY_FINISHED", "Manager demo run is finished"));
          }
          const cancelled = demoManagerStore.cancel(before.demo_run_id, ownerId);
          if (!cancelled) throw new Error("Demo Manager run disappeared during cancellation");
          return demoManagerResponse(cancelled, demoManagerStore);
        }
      );
    }

    app.post(
      "/api/v1/runs/:runId/cancel",
      {
        schema: {
          params: {
            type: "object",
            properties: { runId: { type: "string", minLength: 1 } },
            required: ["runId"],
            additionalProperties: false
          },
          response: { 200: RunCancelResponseSchema, 404: ApiErrorSchema, 409: ApiErrorSchema }
        }
      },
      async (request, reply) => {
        const cancelled = store.cancelRun(request.params.runId, identityFor(request).owner_id);
        if (cancelled === null) {
          return reply.status(404).send(errorBody(request.id, "RUN_NOT_FOUND", "Run not found"));
        }
        if (cancelled === "finished") {
          return reply
            .status(409)
            .send(errorBody(request.id, "RUN_ALREADY_FINISHED", "Run is already finished"));
        }
        activeRuns
          .get(request.params.runId)
          ?.controller.abort(new Error("Run was cancelled by the owner"));
        const response: RunCancelResponse = {
          run_id: request.params.runId,
          status: "cancelled"
        };
        return response;
      }
    );

    app.get(
      "/api/v1/runs/:runId/events",
      {
        schema: {
          params: {
            type: "object",
            properties: { runId: { type: "string", minLength: 1 } },
            required: ["runId"],
            additionalProperties: false
          }
        }
      },
      async (request, reply) => {
        const ownerId = identityFor(request).owner_id;
        const run = store.getRun(request.params.runId, ownerId);
        const conversation = store.getConversationForRun(request.params.runId, ownerId);
        if (!run || conversation.length === 0) {
          return reply.status(404).send(errorBody(request.id, "RUN_NOT_FOUND", "Run not found"));
        }
        if (!managerRunsExecuteInBackground && activeRuns.has(run.id)) {
          return reply
            .status(409)
            .send(errorBody(request.id, "CONFLICT", "Run is already streaming"));
        }

        reply.hijack();
        reply.raw.writeHead(200, {
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "content-type": "text/event-stream; charset=utf-8",
          "x-accel-buffering": "no"
        });
        reply.raw.write(": connected\n\n");

        const existing = store.getAssistantMessage(run.id, ownerId);
        if (run.status === "cancelled") {
          sendEvent(reply, { type: "run.cancelled", data: { run_id: run.id } });
          endEventStream(reply);
          return reply;
        }
        if (run.status === "failed") {
          sendEvent(reply, {
            type: "run.failed",
            data: {
              run_id: run.id,
              error_code: existing?.error_code ?? "INTERRUPTED",
              retryable: false
            }
          });
          endEventStream(reply);
          return reply;
        }
        if (run.status === "succeeded" && existing) {
          completedReplay(
            reply,
            run.id,
            existing,
            run.provider ?? "unknown",
            run.model_resolved ?? "unknown"
          );
          endEventStream(reply);
          return reply;
        }

        if (managerRunsExecuteInBackground) {
          const observer = new AbortController();
          const stopObserving = (): void => observer.abort();
          runObservers.add(observer);
          reply.raw.once("close", stopObserving);
          try {
            await observePersistedRun(reply, store, run, ownerId, observer.signal);
          } finally {
            reply.raw.off("close", stopObserving);
            runObservers.delete(observer);
          }
          endEventStream(reply);
          return reply;
        }

        const blockingStop = dependencies.emergencyStopStore?.getBlockingStop(
          run.project_id,
          ownerId
        );
        if (blockingStop) {
          store.startAssistantMessage(run.id, ownerId);
          store.failRun(run.id, "EMERGENCY_STOP");
          runtimeMetrics.runFailed("EMERGENCY_STOP");
          sendEvent(reply, {
            type: "run.failed",
            data: { run_id: run.id, error_code: "EMERGENCY_STOP", retryable: false }
          });
          app.log.warn(
            { runId: run.id, projectId: run.project_id, stopScope: blockingStop.scope },
            "Model run blocked by emergency stop"
          );
          endEventStream(reply);
          return reply;
        }

        const assistant = store.startAssistantMessage(run.id, ownerId);
        if (!assistant) {
          endEventStream(reply);
          return reply;
        }

        sendEvent(reply, {
          type: "run.started",
          data: { run_id: run.id, timestamp: new Date().toISOString() }
        });
        sendEvent(reply, {
          type: "message.started",
          data: { run_id: run.id, message_id: assistant.id }
        });

        let sequence = 0;
        let size = assistant.content.length;
        let completed: Extract<ModelGatewayStreamEvent, { type: "response.completed" }> | undefined;
        const controller = new AbortController();
        activeRuns.set(run.id, { projectId: run.project_id, ownerId, controller });
        runtimeMetrics.runStarted();
        const accountHolds = new Map<number, string>();
        try {
          const baseRequest = manager.buildRequest({
            includeMessageTimes: true,
            adaptiveUI: true,
            visualResponses: true,
            projectId: run.project_id,
            runId: run.id,
            materials: store.getMaterialsForRun(run.id, ownerId),
            messages: conversation
          });
          const modelRequest = adaptProjectReasoningRequest(
            baseRequest,
            conversation.findLast((message) => message.role === "user"),
            ownerId,
            dependencies.accountStore,
            modelGateway
          );
          for await (const event of streamWithServices(
            modelGateway,
            modelRequest,
            serviceTools.forProjectChat!(ownerId, run.project_id),
            controller.signal
          )) {
            if (event.type === "route.selected") {
              runtimeMetrics.routeSelected();
              app.log.info(
                {
                  runId: run.id,
                  projectId: run.project_id,
                  attempt: event.route.attempt,
                  provider: event.route.provider_id,
                  model: event.route.model_id,
                  registryVersion: event.route.registry_version
                },
                "Model route attempt selected"
              );
              const hold = dependencies.accountStore?.reserve(
                ownerId,
                run.id,
                event.route.attempt,
                event.route.estimated_input_tokens + event.route.max_output_tokens,
                "main",
                run.project_id,
                event.route.provider_id,
                event.route.model_id
              );
              if (hold) accountHolds.set(event.route.attempt, hold);
              let reserved: ReturnType<ProjectStore["reserveModelUsage"]>;
              try {
                reserved = store.reserveModelUsage(run.id, event.route, ownerId);
              } catch (error) {
                if (hold) dependencies.accountStore?.releaseBeforeDispatch(hold);
                throw error;
              }
              if (!reserved) {
                if (hold) dependencies.accountStore?.releaseBeforeDispatch(hold);
                throw new GatewayRunError(
                  "ROUTE_UNAVAILABLE",
                  event.route.provider_id,
                  "Run cannot reserve the selected model route",
                  false
                );
              }
            } else if (event.type === "route.failed") {
              runtimeMetrics.routeFailed(event.errorCode);
              app.log.warn(
                {
                  runId: run.id,
                  projectId: run.project_id,
                  attempt: event.route.attempt,
                  provider: event.route.provider_id,
                  model: event.route.model_id,
                  errorCode: event.errorCode,
                  retryable: event.retryable
                },
                "Model route attempt failed"
              );
              store.failModelUsage(run.id, event.route.attempt, event.errorCode);
              const hold = accountHolds.get(event.route.attempt);
              if (hold) dependencies.accountStore?.uncertainReservation(hold, "main");
            } else if (event.type === "text.delta") {
              store.appendAssistantDelta(assistant.id, event.delta);
              size += event.delta.length;
              sendEvent(reply, {
                type: "message.delta",
                data: {
                  run_id: run.id,
                  message_id: assistant.id,
                  seq: sequence++,
                  delta: event.delta
                }
              });
            } else if (event.type === "response.completed") {
              if (event.finishReason === "tool_calls") {
                if (
                  !store.commitModelTurn(run.id, ownerId, event.model, event.usage, {
                    attempt: event.route.attempt,
                    calculatedCost: event.calculatedCost
                  })
                )
                  throw new GatewayRunError(
                    "INTERRUPTED",
                    "integrations",
                    "Run is no longer active",
                    false
                  );
                const hold = accountHolds.get(event.route.attempt);
                if (hold)
                  dependencies.accountStore?.completeReservation(
                    hold,
                    "main",
                    event.usage.inputTokens,
                    event.usage.outputTokens
                  );
              } else completed = event;
            }
          }
          if (!completed) {
            throw new GatewayRunError(
              "PROVIDER_ERROR",
              "gateway",
              "Provider stream ended without completion",
              true
            );
          }
          store.completeRun(run.id, completed.provider, completed.model, completed.usage, {
            attempt: completed.route.attempt,
            calculatedCost: completed.calculatedCost
          });
          const hold = accountHolds.get(completed.route.attempt);
          if (hold)
            dependencies.accountStore?.completeReservation(
              hold,
              "main",
              completed.usage.inputTokens,
              completed.usage.outputTokens
            );
          runtimeMetrics.runCompleted();
          app.log.info(
            {
              runId: run.id,
              projectId: run.project_id,
              attempt: completed.route.attempt,
              provider: completed.provider,
              model: completed.model,
              inputTokens: completed.usage.inputTokens,
              outputTokens: completed.usage.outputTokens,
              calculatedCost: completed.calculatedCost
            },
            "Model run completed"
          );
          sendEvent(reply, {
            type: "message.completed",
            data: {
              run_id: run.id,
              message_id: assistant.id,
              size,
              finish_reason: completed.finishReason
            }
          });
          sendEvent(reply, {
            type: "run.completed",
            data: {
              run_id: run.id,
              provider: completed.provider,
              model_resolved: completed.model
            }
          });
        } catch (error) {
          if (controller.signal.reason instanceof EmergencyStopActivatedError) {
            store.failRun(run.id, "EMERGENCY_STOP");
            runtimeMetrics.runFailed("EMERGENCY_STOP");
            sendEvent(reply, {
              type: "run.failed",
              data: { run_id: run.id, error_code: "EMERGENCY_STOP", retryable: false }
            });
            endEventStream(reply);
            app.log.error(
              { runId: run.id, projectId: run.project_id },
              "Active model run interrupted by emergency stop"
            );
            return reply;
          }

          const currentRun = store.getRun(run.id, ownerId);
          if (currentRun?.status === "cancelled") {
            runtimeMetrics.runCancelled();
            sendEvent(reply, { type: "run.cancelled", data: { run_id: run.id } });
            endEventStream(reply);
            return reply;
          }
          if (controller.signal.aborted) {
            store.failRun(run.id, "INTERRUPTED");
            runtimeMetrics.runFailed("INTERRUPTED");
            sendEvent(reply, {
              type: "run.failed",
              data: { run_id: run.id, error_code: "INTERRUPTED", retryable: true }
            });
            endEventStream(reply);
            app.log.warn(
              { runId: run.id, projectId: run.project_id },
              "Active model run interrupted by API lifecycle"
            );
            return reply;
          }
          if (
            error instanceof ProjectUsageLimitExceededError ||
            error instanceof QuotaExceededError
          ) {
            store.failRun(run.id, error.code);
            runtimeMetrics.runFailed("USAGE_LIMIT_EXCEEDED");
            sendEvent(reply, {
              type: "run.failed",
              data: { run_id: run.id, error_code: error.code, retryable: false }
            });
            app.log.warn(
              { runId: run.id, projectId: run.project_id, limitCode: error.code },
              "Model route blocked by project usage limit"
            );
            endEventStream(reply);
            return reply;
          }
          const gatewayError =
            error instanceof ContextTooLargeError
              ? new GatewayRunError("CONTEXT_TOO_LARGE", "gateway", error.message, false)
              : error instanceof GatewayRunError
                ? error
                : new GatewayRunError("PROVIDER_ERROR", "gateway", "Model gateway failed", true, {
                    cause: error
                  });
          const code = gatewayError.code;
          store.failRun(run.id, code);
          runtimeMetrics.runFailed(code);
          sendEvent(reply, {
            type: "run.failed",
            data: { run_id: run.id, error_code: code, retryable: gatewayError.retryable }
          });
          app.log.warn(
            { error: gatewayError, runId: run.id, provider: gatewayError.provider },
            "Model provider run failed"
          );
        } finally {
          for (const hold of accountHolds.values())
            dependencies.accountStore?.uncertainReservation(hold, "main");
          activeRuns.delete(run.id);
        }
        endEventStream(reply);
        return reply;
      }
    );
  }

  app.setErrorHandler((error, request, reply) => {
    if (
      typeof error === "object" &&
      error !== null &&
      "statusCode" in error &&
      error.statusCode === 413
    ) {
      return reply
        .status(413)
        .send(errorBody(request.id, "VALIDATION_ERROR", "Request body is too large"));
    }
    if (error instanceof ProjectChatQueueFullError) {
      return reply
        .status(409)
        .send(errorBody(request.id, "CONFLICT", "Project chat queue is full"));
    }
    if (error instanceof IdempotencyConflictError) {
      return reply
        .status(409)
        .send(
          errorBody(
            request.id,
            "IDEMPOTENCY_CONFLICT",
            "Idempotency key was already used for another request"
          )
        );
    }
    if (
      typeof error === "object" &&
      error !== null &&
      ("validation" in error || ("statusCode" in error && error.statusCode === 400))
    ) {
      return reply
        .status(400)
        .send(errorBody(request.id, "VALIDATION_ERROR", "Request validation failed"));
    }
    request.log.error(error);
    return reply
      .status(500)
      .send(errorBody(request.id, "INTERNAL_ERROR", "Internal server error", true));
  });

  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send(errorBody(request.id, "ROUTE_NOT_FOUND", "Route not found"))
  );

  app.addHook("preClose", () => {
    dependencies.mediaService?.stop();
    for (const observer of runObservers) observer.abort();
    for (const active of activeRuns.values()) {
      active.controller.abort(new Error("API process is shutting down"));
    }
  });

  if (dependencies.closeDatabase) {
    app.addHook("onClose", () => dependencies.closeDatabase?.());
  }
  return app;
};
