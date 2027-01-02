import { connectorMasterKey, readOwnerMfaKey } from "./integrations/custom-connector-isolation.js";
import { executeIsolatedHttpsRequest } from "./integrations/custom-connector-https.js";
import { configuredCustomConnectorCatalog } from "./integrations/custom-connector-catalog.js";
import { TableGenerationService } from "./table-generation-service.js";
import type { DocumentSourceScope } from "@cosmora/db";
import { createDocumentGenerationTransport } from "./documents-v2-generation-transport.js";
import { configuredDocumentsV2 } from "./documents-v2-runtime.js";
import { meetingPrivacy } from "./meeting-privacy.js";
import { parseMirageRoute } from "./account-settings/mirage.js";
import { EnvironmentSecretResolver, loadServerConfig } from "@cosmora/config";
import { configuredMcpDiscovery } from "./mcp-discovery.js";
import { configuredServiceConnections } from "./service-integrations.js";
import { configuredServiceAccounts } from "./integrations/oauth-runtime.js";
import { CustomConnectorStore } from "./integrations/custom-connector-store.js";
import { OrderInbox } from "./integrations/custom-connector-orders.js";
import { CustomConnectorGrantStore } from "./integrations/custom-connector-grant-store.js";
import { CustomConnectorExecution } from "./integrations/custom-connector-execution.js";
import {
  CustomConnectorOAuth,
  configuredCustomOAuthProfiles,
  matchingCustomOAuthProfile,
  customOAuthProfileDigest
} from "./integrations/custom-connector-oauth.js";
import { CustomCredentialCipher } from "./integrations/custom-connector-credentials.js";
import { customConnectorGrantPrivacy } from "./integrations/custom-connector-grant-privacy.js";
import { CustomMcpStore } from "./integrations/custom-connector-mcp-store.js";
import { CustomMcpExecution } from "./integrations/custom-connector-mcp-execution.js";
import { CustomConnectorBuilder } from "./integrations/custom-connector-builder-service.js";
import { CustomConnectorModeStore } from "./integrations/custom-connector-mode-store.js";
import { serviceAccountsPrivacy } from "./integrations/oauth-privacy.js";
import { WORK_EXECUTION_CONCURRENCY } from "@cosmora/contracts";
import { ElevenLabsMediaAdapter, RuntimeClock } from "@cosmora/model-gateway";
import {
  AgentBlueprintStore,
  DocumentLibraryStore,
  CanvasArtifactStore,
  DocumentAnswerStore,
  ChatHistorySearchStore,
  PresentationStore,
  PresentationManifestStore,
  PresentationReferenceStore,
  PresentationRenderStore,
  ImageStudioStore,
  NotificationStore,
  OwnerSkillStore,
  SqliteIntelligenceGraphWorkspaceRepository,
  AgentInstanceStore,
  AgentStudioMutationStore,
  AgentTeamStore,
  AgentTeamRunStore,
  DemoManagerStore,
  ManagerWorkStore,
  StarsMissionStore,
  StarsOrgStore,
  MeetingStore,
  EmergencyStopStore,
  IdentityStore,
  openDatabase,
  PolicyStore,
  PatternLibraryStore,
  ScheduledDispatchStore,
  AutomationStore,
  ProjectCorrectionRuleStore,
  runMigrations,
  upgradeAccountProfileColumns,
  StepUpProofStore,
  ProjectMembershipStore,
  StarsCollaborationStore,
  DeveloperApiStore,
  UsageStore
} from "@cosmora/db";
import { validateAgentDelegation } from "@cosmora/policy-engine";
import { buildApp } from "./app.js";
import { TeamGraphAdapter } from "./team-graph-adapter.js";
import {
  BearerSessionIdentityResolver,
  LOCAL_DEVELOPMENT_IDENTITY,
  StaticIdentityResolver,
  StoredStepUpProofConsumer
} from "./identity.js";
import { GeneralChatBackgroundRunCoordinator } from "./general-chat-background-run-coordinator.js";
import type { ServiceToolAccess } from "./integrations/chat-tools.js";
import { createDeveloperIdentityResolver } from "./developer-api/developer-key-resolver.js";
import { GeneralChatRuntimeStore } from "./general-chat-runtime-store.js";
import { ManagerBackgroundRunCoordinator } from "./manager-background-run-coordinator.js";
import { DemoManagerCoordinator } from "./demo-manager-coordinator.js";
import { ManagerWorkCoordinator } from "./manager-work-coordinator.js";
import { ManagerRuntimeProjectStore } from "./manager-runtime-project-store.js";
import { buildModelRuntime } from "./model-runtime.js";
import { RuntimeMetrics } from "./operations.js";
import { configuredGithub } from "./github-preflight.js";
import { GithubDraftStore } from "./github-integration.js";
import { WebSearch } from "./web-search.js";
import { AccountStore } from "./account-settings/account-store.js";
import { parseSpendPolicy } from "./account-settings/spend-policy.js";
import { parseEntitlementPolicy } from "./account-settings/entitlements.js";
import { PayFulfillment, parsePayOffers } from "./pay-fulfillment.js";
import { parseFinanceAdmins } from "./finance-control-routes.js";
import { parseSecurityAdmins, parseLegalDocuments } from "./security-legal-routes.js";
import { parseSupportRelayKeys } from "./support-channel-intake.js";
import { parsePayRelayKey } from "./pay-routes.js";
import { loadModelRegistryDocument } from "./model-runtime.js";
import { ResearchStore } from "./research/research-store.js";
import { MediaService } from "./media/media-service.js";
import { videoAssembler } from "./media/video-assembly.js";
import { runChatStudio } from "./media/chat-studio.js";
import { generateChatImage } from "./media/chat-images.js";
import { AccountMediaBudget } from "./media/account-media-budget.js";
import { resolve } from "node:path";
import { SharedOwnerBudget } from "./account-settings/shared-owner-budget.js";
import {
  OwnerPrivacyCoordinator,
  REQUIRED_PRIVACY_STORES
} from "./account-settings/privacy/coordinator.js";
import { IntelligenceGraphWorkspaceService } from "@cosmora/core";
import { intelligenceGraphPrivacyAdapter } from "./intelligence-graph-privacy.js";
import { AccountCorePrivacyAdapter } from "./account-settings/privacy/account-core-adapter.js";
import {
  DocumentsPrivacyAdapter,
  WorkPrivacyAdapter,
  ResearchIntegratedPrivacyAdapter,
  MediaIntegratedPrivacyAdapter,
  CodeIntegratedPrivacyAdapter,
  AgentStudioPrivacyAdapter,
  PolicyProjectsPrivacyAdapter
} from "./account-settings/privacy/integrated-adapters.js";
import { DocumentAnswerService } from "./document-answer-service.js";
import { ProjectResearchOwnerBudget } from "./research/research-synthesis.js";
import type { ResearchCoordinator } from "./research/research-coordinator.js";
import { CodeAgentService } from "./code-agent/service.js";
import { CodeAgentStore } from "./code-agent/store.js";
import { configuredCodeAgentExecutor } from "./code-agent/executor.js";
import { RegistrationStore } from "./registration-store.js";
import { GoogleIdentity } from "./google-identity.js";
import { MicrosoftIdentity } from "./microsoft-identity.js";
import { TelegramIdentity } from "./telegram-identity.js";
import { googleDrivePrivacyAdapter } from "./cloud-storage/google-drive-privacy.js";
import { configuredGoogleDrive } from "./cloud-storage/google-drive-runtime.js";
import { sendWithLocalMta } from "./registration-routes.js";
import { PresentationPrivacyAdapter } from "./presentation-privacy.js";
import { NotificationPrivacyAdapter } from "./notification-privacy.js";
import { AdaptiveUIStore } from "./adaptive-ui-routes.js";
import { OwnerSkillPrivacyAdapter } from "./owner-skill-privacy.js";
import { EmailChangePrivacyAdapter } from "./email-change-privacy.js";
import { canvasPrivacyAdapter } from "./canvas/canvas-privacy.js";
import { ProjectAutomationStore } from "@cosmora/db";
import { AutomationScheduler } from "./automation-scheduler.js";
import { ScheduledTaskEffects, configuredTaskMailer } from "./scheduled-task-effects.js";
import { SupportDeliveryOutbox } from "./support-delivery-outbox.js";
import { configuredSupportEscalationMinutes, SupportQueue } from "./support-queue.js";
import { configuredSupportDeliveryAdapters } from "./support-delivery-providers.js";
import { AutomationRunner } from "./automation-runner.js";
import { PayStore } from "@cosmora/db";
import { LocalMemoryRanker } from "./semantic-memory/local-ranker.js";
import { SemanticHistoryIndex } from "./semantic-memory/index-service.js";
import { SemanticMemoryPrivacy } from "./semantic-memory-privacy.js";
import { ProjectAutomationPrivacy } from "./project-automation-privacy.js";

const config = loadServerConfig();
const database = openDatabase(config.databaseUrl);
let app: ReturnType<typeof buildApp> | undefined;
let semanticRanker: LocalMemoryRanker | undefined;
let semanticIndex: SemanticHistoryIndex | undefined;
let managerBackgroundCoordinator: ManagerBackgroundRunCoordinator | undefined;
let generalChatBackgroundCoordinator: GeneralChatBackgroundRunCoordinator | undefined;
let integrationServiceTools: ServiceToolAccess | undefined;
let managerWorkCoordinator: ManagerWorkCoordinator | undefined;
let automationScheduler: AutomationScheduler | undefined;
let shuttingDown = false;
let researchCoordinator: ResearchCoordinator | null = null;
const stopResearchCoordinator = (): Promise<void> | undefined => researchCoordinator?.stop();

const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;

  if (!app) {
    await semanticIndex?.stop();
    await semanticRanker?.close();
    database.close();
    process.exitCode = 0;
    return;
  }
  app.log.info({ signal }, "Shutting down Kosmora API");
  await Promise.all([
    managerBackgroundCoordinator?.stop(),
    generalChatBackgroundCoordinator?.stop(),
    managerWorkCoordinator?.stop(),
    automationScheduler?.stop(),
    stopResearchCoordinator()
  ]);
  await app.close();
  process.exitCode = 0;
};

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  await runMigrations(database);
  upgradeAccountProfileColumns(database.sqlite);
  const operatorTokenCeiling = process.env.KOSMORA_OWNER_TOKEN_CEILING;
  if (operatorTokenCeiling !== undefined && !/^[1-9][0-9]{0,9}$/u.test(operatorTokenCeiling))
    throw Error("Invalid KOSMORA_OWNER_TOKEN_CEILING");
  const entitlementPolicy = parseEntitlementPolicy(process.env.KOSMORA_ENTITLEMENT_POLICY_JSON);
  const payOffers = parsePayOffers(process.env.KOSMORA_PAY_OFFERS_JSON, entitlementPolicy);
  const payRelayKey = parsePayRelayKey(process.env.KOSMORA_PAY_RELAY_KEY);
  const financeAdmins = parseFinanceAdmins(process.env.KOSMORA_FINANCE_ADMIN_IDS);
  const accountStore = new AccountStore(
    database.sqlite,
    operatorTokenCeiling === undefined ? null : Number(operatorTokenCeiling),
    parseSpendPolicy(process.env.KOSMORA_SPEND_POLICY_JSON),
    entitlementPolicy,
    parseMirageRoute(process.env.KOSMORA_MIRAGE_ROUTE_JSON, config)
  );
  const scheduledDispatchStore = new ScheduledDispatchStore(database.sqlite);
  const automationStore = new AutomationStore(database.sqlite);
  const projectCorrectionRuleStore = new ProjectCorrectionRuleStore(database.sqlite);
  const recoveredAccountHolds = accountStore.reconcileKnownCanonicalHolds();
  const modelRuntime = await buildModelRuntime(config, {
    clock: new RuntimeClock({ timeZone: process.env.KOSMORA_TIME_ZONE ?? "Europe/Moscow" }),
    secretResolver: new EnvironmentSecretResolver()
  });
  const projectStore = new ManagerRuntimeProjectStore(database.sqlite);
  const generalChatStore = new GeneralChatRuntimeStore(database.sqlite);
  semanticRanker = process.env.KOSMORA_SEMANTIC_MODEL_DIR
    ? new LocalMemoryRanker(process.env.KOSMORA_SEMANTIC_MODEL_DIR)
    : undefined;
  generalChatStore.contextMemory.semanticRanker = semanticRanker;
  semanticIndex = semanticRanker
    ? new SemanticHistoryIndex(database.sqlite, semanticRanker)
    : undefined;
  generalChatStore.contextMemory.indexedRecall = semanticIndex;
  const sharedBudget = new SharedOwnerBudget(accountStore, projectStore);
  const documentLibrary = new DocumentLibraryStore(database.sqlite);
  const projectMembershipStore = new ProjectMembershipStore(database.sqlite);
  const starsCollaborationStore = new StarsCollaborationStore(database.sqlite);
  const canvasStore = new CanvasArtifactStore(database.sqlite);
  const documentAnswerStore = new DocumentAnswerStore(database.sqlite);
  const documentAnswerService = new DocumentAnswerService(
    documentLibrary,
    documentAnswerStore,
    modelRuntime.gateway,
    modelRuntime.chat,
    sharedBudget
  );
  documentAnswerStore.recoverInterrupted();
  const chatHistorySearchStore = new ChatHistorySearchStore(database.sqlite);
  const presentationStore = new PresentationStore(database.sqlite);
  const presentationManifestStore = new PresentationManifestStore(database.sqlite);
  const presentationReferenceStore = new PresentationReferenceStore(database.sqlite);
  const presentationRenderStore = new PresentationRenderStore(database.sqlite);
  const imageStudioStore = new ImageStudioStore(database.sqlite);
  const notificationStore = new NotificationStore(database.sqlite);
  const supportDeliveryAdapters = configuredSupportDeliveryAdapters(process.env);
  const supportAdmins = parseSecurityAdmins(process.env.KOSMORA_SUPPORT_ADMIN_IDS);
  const configuredEscalation = configuredSupportEscalationMinutes(process.env);
  const supportEscalationMinutes = supportAdmins.length > 0 ? configuredEscalation : null;
  const supportQueue = new SupportQueue(database.sqlite);
  const supportDeliveryOutbox = new SupportDeliveryOutbox(database.sqlite, supportDeliveryAdapters);
  const adaptiveUIStore = new AdaptiveUIStore(database.sqlite);
  const ownerSkillStore = new OwnerSkillStore(database.sqlite);
  const researchStore = new ResearchStore(database.sqlite);
  const meetingStore = new MeetingStore(database.sqlite);
  const ownerPrivacy = new OwnerPrivacyCoordinator(database.sqlite, {
    required: [
      ...REQUIRED_PRIVACY_STORES,
      "intelligence-graphs",
      "project-automation",
      "computer-control",
      "cloud-storage",
      "meetings",
      "custom-connector-grants",
      ...(process.env.KOSMORA_TABLES_V2_GENERATION_ENABLED === "true" ? ["table-generation"] : [])
    ]
  });
  ownerPrivacy.register(meetingPrivacy(database.sqlite, meetingStore));
  const graphRepository = new SqliteIntelligenceGraphWorkspaceRepository(database.sqlite);
  const graphService = new IntelligenceGraphWorkspaceService(graphRepository);
  const demoManagerStore = new DemoManagerStore(database.sqlite);
  const emergencyStopStore = new EmergencyStopStore(database.sqlite);
  const identityStore = new IdentityStore(database.sqlite);
  const developerApiStore = new DeveloperApiStore(database.sqlite);
  const stepUpProofStore = new StepUpProofStore(database.sqlite);
  const runtimeMetrics = new RuntimeMetrics();
  if (recoveredAccountHolds > 0)
    process.stdout.write(
      `Reconciled ${recoveredAccountHolds} verified owner holds after restart\n`
    );
  const baseIdentityResolver =
    config.nodeEnv === "production"
      ? new BearerSessionIdentityResolver(identityStore)
      : new StaticIdentityResolver(LOCAL_DEVELOPMENT_IDENTITY);
  const identityResolver = createDeveloperIdentityResolver(developerApiStore, baseIdentityResolver);
  if (config.runtimeEmergencyStop) {
    emergencyStopStore.activateProcess(
      "RUNTIME_EMERGENCY_STOP environment switch",
      "system:environment"
    );
  }
  const recoveredRuns = projectStore.recoverInterruptedRuns();
  const recoveredChatRuns = generalChatStore.recoverInterruptedRuns();
  const managerWorkStore = new ManagerWorkStore(database.sqlite, {
    maxConcurrentWork: WORK_EXECUTION_CONCURRENCY,
    maxOwnerConcurrentWork: (owner) =>
      accountStore.planResources(owner)?.max_concurrent_work ?? null
  });
  const starsOrgStore = new StarsOrgStore(database.sqlite, {
    maxOwnerAgents: (owner) => accountStore.planResources(owner)?.max_stars_agents ?? null
  });
  managerWorkStore.contextMemory.semanticRanker = semanticRanker;
  managerWorkStore.contextMemory.indexedRecall = semanticIndex;
  const policyStore = new PolicyStore(database.sqlite);
  const customConnectorStore = new CustomConnectorStore(database.sqlite);
  const customConnectorCatalog = configuredCustomConnectorCatalog(process.env);
  const customConnectorModeStore = new CustomConnectorModeStore(
    database.sqlite,
    customConnectorStore
  );
  const customKey = connectorMasterKey(process.env);
  const orderInbox = (() => {
    if (process.env.KOSMORA_ORDER_INBOX_ENABLED !== "true" || !customKey) return undefined;
    const key = Buffer.from(customKey, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== customKey)
      throw Error("ORDER_KEY_INVALID");
    return new OrderInbox(
      database.sqlite,
      customConnectorStore,
      new CustomCredentialCipher(key),
      (scope) =>
        ownerPrivacy.overview(scope.ownerId).lifecycle !== "active" ||
        !projectStore.getProject(scope.projectId, scope.ownerId) ||
        Boolean(emergencyStopStore.getBlockingStop(scope.projectId, scope.ownerId))
    );
  })();
  const customConnectorRuntime = (() => {
    if (
      process.env.KOSMORA_CUSTOM_CONNECTOR_EXECUTION_ENABLED !== "true" ||
      process.env.KOSMORA_CUSTOM_CONNECTOR_EGRESS_APPROVED !== "true" ||
      !customKey ||
      !/^[A-Za-z0-9_-]{43}$/u.test(customKey)
    )
      return undefined;
    const key = Buffer.from(customKey, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== customKey) return undefined;
    const profiles =
      process.env.KOSMORA_CUSTOM_OAUTH_ENABLED === "true"
        ? configuredCustomOAuthProfiles(config.webOrigin, process.env)
        : [];
    const grants = new CustomConnectorGrantStore(
      database.sqlite,
      customConnectorStore,
      new CustomCredentialCipher(key),
      Date.now,
      (draft, operation) => {
        const profile = matchingCustomOAuthProfile(profiles, draft, operation);
        return profile ? customOAuthProfileDigest(profile) : undefined;
      }
    );
    const oauth = profiles.length
      ? new CustomConnectorOAuth(
          customConnectorStore,
          grants,
          profiles,
          (owner) => {
            const state = ownerPrivacy.overview(owner);
            if (state.lifecycle !== "active") throw Error("OWNER_DATA_FENCED");
            return state.epoch;
          },
          (scope) =>
            ownerPrivacy.overview(scope.ownerId).lifecycle === "active" &&
            Boolean(projectStore.getProject(scope.projectId, scope.ownerId)) &&
            !emergencyStopStore.getBlockingStop(scope.projectId, scope.ownerId)
        )
      : undefined;
    const execution = new CustomConnectorExecution(
      grants,
      policyStore,
      (scope) =>
        ownerPrivacy.overview(scope.ownerId).lifecycle !== "active" ||
        !projectStore.getProject(scope.projectId, scope.ownerId) ||
        Boolean(emergencyStopStore.getBlockingStop(scope.projectId, scope.ownerId)),
      executeIsolatedHttpsRequest,
      oauth
        ? (scope, id, revision, generation, operation, guard) =>
            oauth.refreshIfNeeded(scope, id, revision, generation, operation, guard)
        : undefined
    );
    return { grants, execution, ...(oauth ? { oauth } : {}) };
  })();
  const customMcpRuntime = (() => {
    if (
      process.env.KOSMORA_CUSTOM_MCP_EXECUTION_ENABLED !== "true" ||
      process.env.KOSMORA_CUSTOM_CONNECTOR_EGRESS_APPROVED !== "true" ||
      !customKey ||
      !/^[A-Za-z0-9_-]{43}$/u.test(customKey)
    )
      return undefined;
    const key = Buffer.from(customKey, "base64url");
    if (key.length !== 32 || key.toString("base64url") !== customKey) return undefined;
    const store = new CustomMcpStore(
      database.sqlite,
      customConnectorStore,
      new CustomCredentialCipher(key)
    );
    const execution = new CustomMcpExecution(
      store,
      policyStore,
      (scope) =>
        ownerPrivacy.overview(scope.ownerId).lifecycle !== "active" ||
        !projectStore.getProject(scope.projectId, scope.ownerId) ||
        Boolean(emergencyStopStore.getBlockingStop(scope.projectId, scope.ownerId))
    );
    return { store, execution };
  })();
  const generationAllowed = (scope: DocumentSourceScope) => {
    if (
      !projectStore.getProject(scope.project_id, scope.owner_id) ||
      emergencyStopStore.getBlockingStop(scope.project_id, scope.owner_id)
    )
      return false;
    const profile = policyStore.getProfile(scope.project_id);
    // Conservative initial policy: no conditional, scoped or overridden grants.
    // Manual model consent and confidential routing are additional requirements.
    if (!profile || profile.overrides.length) return false;
    return (["context.project.read", "workspace.write"] as const).every((capability) =>
      profile.grants.some(
        (grant) =>
          grant.capability_id === capability &&
          (grant.mode === "AUTONOMOUS" || grant.mode === "FULL") &&
          !grant.scope.length &&
          !grant.conditions.length
      )
    );
  };
  const customConnectorBuilder =
    process.env.KOSMORA_CUSTOM_CONNECTOR_BUILDER_ENABLED === "true"
      ? new CustomConnectorBuilder(
          createDocumentGenerationTransport(
            modelRuntime.gateway,
            modelRuntime.chat,
            sharedBudget,
            "custom-connectors-v2"
          ),
          (owner) => {
            const state = ownerPrivacy.overview(owner);
            if (state.lifecycle !== "active") throw Error("OWNER_DATA_FENCED");
            return state.epoch;
          },
          generationAllowed
        )
      : undefined;
  const tableGeneration =
    process.env.KOSMORA_TABLES_V2_GENERATION_ENABLED === "true"
      ? new TableGenerationService(
          createDocumentGenerationTransport(
            modelRuntime.gateway,
            modelRuntime.chat,
            sharedBudget,
            "tables-v2"
          ),
          (owner) => {
            const state = ownerPrivacy.overview(owner);
            if (state.lifecycle !== "active") throw Error("OWNER_DATA_FENCED");
            return state.epoch;
          },
          generationAllowed
        )
      : undefined;
  if (tableGeneration) ownerPrivacy.register(tableGeneration.privacyAdapter());
  const documentsV2 = configuredDocumentsV2(database.sqlite, process.env, {
    ...(semanticRanker ? { semanticRanker } : {}),
    transport: createDocumentGenerationTransport(
      modelRuntime.gateway,
      modelRuntime.chat,
      sharedBudget
    ),
    allowed: generationAllowed
  });
  managerWorkCoordinator = new ManagerWorkCoordinator({
    ...(config.managerTimeoutMs === 0 ? { operationTimeoutMs: 0 } : {}),
    ownerBudget: accountStore,
    accountStore,
    maxConcurrentWork: WORK_EXECUTION_CONCURRENCY,
    customConnectorModes: customConnectorModeStore,
    store: managerWorkStore,
    projects: projectStore,
    policy: policyStore,
    emergency: emergencyStopStore,
    gateway: modelRuntime.gateway,
    manager: modelRuntime.manager
  });
  const githubIntegration = configuredGithub(process.env, config.nodeEnv === "production");
  const githubDraftStore = new GithubDraftStore(database.sqlite);
  const codeAgentService = new CodeAgentService({
    clock: modelRuntime.clock,
    store: new CodeAgentStore(database.sqlite),
    github: githubIntegration,
    drafts: githubDraftStore,
    projects: projectStore,
    policy: policyStore,
    emergency: emergencyStopStore,
    gateway: modelRuntime.gateway,
    manager: modelRuntime.manager,
    runner: configuredCodeAgentExecutor(),
    customConnectorModes: customConnectorModeStore,
    ownerBudget: sharedBudget
  });
  const elevenLabsCredential = process.env.KOSMORA_MEDIA_ELEVENLABS_API_KEY?.trim();
  const localVideoAssembler = await videoAssembler(process.env.KOSMORA_MEDIA_FFMPEG);
  const mediaService = new MediaService({
    ...(localVideoAssembler ? { videoAssembler: localVideoAssembler } : {}),
    // Video generation is retired in the product; historical media remains readable.
    ...(process.env.KOSMORA_MEDIA_ELEVENLABS_ENABLED === "true" && elevenLabsCredential
      ? { creativeAudio: new ElevenLabsMediaAdapter(elevenLabsCredential) }
      : {}),
    imageEditingEnabled: process.env.KOSMORA_MEDIA_EDIT_ENABLED === "true",
    ...(process.env.KOSMORA_IMAGE_STUDIO_CONCURRENCY === undefined
      ? {}
      : { imageStudioConcurrency: Number(process.env.KOSMORA_IMAGE_STUDIO_CONCURRENCY) }),
    ownerBudget: new AccountMediaBudget(
      accountStore,
      process.env.KOSMORA_MEDIA_BASE_URL?.includes("cheapvibecode.ru") ? "cheapvibecode" : "openai"
    ),
    ...(process.env.KOSMORA_MEDIA_BASE_URL ? { baseUrl: process.env.KOSMORA_MEDIA_BASE_URL } : {}),
    ...(process.env.KOSMORA_MEDIA_DIR
      ? { directory: process.env.KOSMORA_MEDIA_DIR }
      : config.nodeEnv === "production"
        ? { directory: "/var/lib/cosmora/media" }
        : { directory: resolve(process.cwd(), ".data/media") }),
    ...(process.env.KOSMORA_MEDIA_OPENAI_API_KEY
      ? { apiKey: process.env.KOSMORA_MEDIA_OPENAI_API_KEY }
      : process.env.KOSMORA_MEDIA_USE_CHAT_CREDENTIAL === "true" &&
          process.env.KOSMORA_MEDIA_BASE_URL === config.modelBaseUrl &&
          process.env.MODEL_API_KEY
        ? { apiKey: process.env.MODEL_API_KEY }
        : {}),
    paidEnabled: process.env.KOSMORA_MEDIA_PAID_ENABLED === "true",
    emergencyStopped: () => emergencyStopStore.getProcessStop() !== null,
    ownerActive: (ownerId) => ownerPrivacy.overview(ownerId).lifecycle === "active"
  });
  ownerPrivacy.register(
    new AccountCorePrivacyAdapter(
      database.sqlite,
      async (owner) => {
        await Promise.all([
          managerBackgroundCoordinator?.quiesceOwner(owner),
          generalChatBackgroundCoordinator?.quiesceOwner(owner)
        ]);
      },
      (owner) => supportDeliveryOutbox.quiesce(owner)
    )
  );
  ownerPrivacy.register(
    new DocumentsPrivacyAdapter(
      database.sqlite,
      documentLibrary,
      documentAnswerStore,
      documentAnswerService,
      documentsV2?.worker,
      documentsV2?.generation
    )
  );
  ownerPrivacy.register(new WorkPrivacyAdapter(database.sqlite, managerWorkCoordinator));
  ownerPrivacy.register(
    new ResearchIntegratedPrivacyAdapter(database.sqlite, researchStore, () => researchCoordinator)
  );
  ownerPrivacy.register(new MediaIntegratedPrivacyAdapter(mediaService, imageStudioStore));
  ownerPrivacy.register(
    new CodeIntegratedPrivacyAdapter(database.sqlite, codeAgentService, githubDraftStore)
  );
  ownerPrivacy.register(new AgentStudioPrivacyAdapter(database.sqlite));
  ownerPrivacy.register(new PolicyProjectsPrivacyAdapter(database.sqlite));
  ownerPrivacy.register(
    customConnectorGrantPrivacy(
      database.sqlite,
      customConnectorRuntime?.execution,
      customMcpRuntime?.execution,
      customConnectorBuilder,
      customConnectorRuntime?.oauth
    )
  );
  ownerPrivacy.register(new PresentationPrivacyAdapter(database.sqlite));
  ownerPrivacy.register(new NotificationPrivacyAdapter(database.sqlite));
  ownerPrivacy.register(new OwnerSkillPrivacyAdapter(database.sqlite));
  ownerPrivacy.register(new EmailChangePrivacyAdapter(database.sqlite));
  ownerPrivacy.register(new SemanticMemoryPrivacy(database.sqlite, semanticIndex));
  ownerPrivacy.register(canvasPrivacyAdapter(canvasStore));
  ownerPrivacy.register(intelligenceGraphPrivacyAdapter(graphRepository));
  const taskMailer = configuredTaskMailer(
    process.env.KOSMORA_SENDMAIL_PATH,
    process.env.KOSMORA_EMAIL_FROM,
    config.webOrigin
  );
  const taskEffects = new ScheduledTaskEffects({
    sql: database.sqlite,
    schedules: scheduledDispatchStore,
    chats: generalChatStore,
    github: githubIntegration,
    stopped: () => emergencyStopStore.getProcessStop() !== null,
    ...(taskMailer ? { mailer: taskMailer } : {})
  });
  ownerPrivacy.register(
    new ProjectAutomationPrivacy(database.sqlite, (owner) => taskEffects.quiesce(owner))
  );
  const googleDrive = configuredGoogleDrive(database.sqlite, config.webOrigin);
  const serviceAccounts = configuredServiceAccounts(database.sqlite, config.webOrigin);
  if (serviceAccounts) ownerPrivacy.register(serviceAccountsPrivacy(serviceAccounts));
  ownerPrivacy.register(
    googleDrivePrivacyAdapter(
      database.sqlite,
      googleDrive.worker ?? undefined,
      googleDrive.bundleStore
    )
  );
  const agentBlueprintStore = new AgentBlueprintStore(database.sqlite);
  const agentInstanceStore = new AgentInstanceStore(database.sqlite, {
    delegationValidator: validateAgentDelegation
  });
  const starsMissionStore = new StarsMissionStore(database.sqlite);
  app = buildApp({
    customConnectorStore,
    ...(orderInbox ? { orderInbox } : {}),
    ...(customConnectorCatalog ? { customConnectorCatalog } : {}),
    customConnectorModeStore,
    ...(customConnectorBuilder ? { customConnectorBuilder } : {}),
    ...(customConnectorRuntime ? { customConnectorRuntime } : {}),
    ...(customMcpRuntime ? { customMcpRuntime } : {}),
    mcpDiscovery: configuredMcpDiscovery(process.env),
    serviceConnections: configuredServiceConnections(process.env),
    ...(serviceAccounts ? { serviceAccounts } : {}),
    serviceToolsCreated: (tools) => {
      integrationServiceTools = tools;
    },
    scheduledDispatchStore,
    automationStore,
    projectCorrectionRuleStore,
    indexedRecall: semanticIndex,
    semanticRanker,
    googleDrive,
    computerControl: { enabled: true },
    runtimeClock: modelRuntime.clock,
    intelligenceGraphWorkspace: {
      enabled: process.env.KOSMORA_GRAPH_WORKSPACE_ENABLED === "true",
      service: graphService
    },
    canvasStore,
    researchStore,
    researchBudget: new ProjectResearchOwnerBudget(database.sqlite, projectStore, accountStore),
    researchCoordinatorCreated: (coordinator) => {
      researchCoordinator = coordinator;
    },
    documentLibrary,
    ...(documentsV2 ? { documentsV2: documentsV2.routes } : {}),
    ...(tableGeneration ? { tableGeneration } : {}),
    documentAnswerService,
    projectMembershipStore,
    starsCollaborationStore,
    chatHistorySearchStore,
    presentationStore,
    presentationManifestStore,
    presentationReferenceStore,
    presentationRenderStore,
    imageStudioStore,
    notificationStore,
    supportDeliveryAdapters,
    adaptiveUIStore,
    ownerSkillStore,
    ownerPrivacy,
    ownerBudget: sharedBudget,
    codeAgentService,
    mediaService,
    webSearch: new WebSearch(
      process.env.WEB_SEARCH_ORIGIN,
      fetch,
      process.env.WEB_SEARCH_ENGINE_FALLBACK === "true"
    ),
    githubIntegration,
    githubDraftStore,
    config,
    database,
    accountStore,
    accountModel: (() => {
      const entry = loadModelRegistryDocument(
        config.modelRegistryPath ?? "config/model-registry.v1.json"
      ).entries.find(
        (e) => e.provider_id === config.modelProviderId && e.model_id === config.modelName
      );
      return {
        provider: config.modelProviderId,
        model: config.modelName,
        capabilities: {
          streaming: Boolean(entry?.capabilities.streaming),
          vision: Boolean(entry?.capabilities.vision)
        }
      };
    })(),
    identityStore,
    ...(process.env.KOSMORA_REGISTRATION_ENABLED === "1"
      ? {
          registration: {
            existingOnly: process.env.KOSMORA_EXISTING_ACCOUNT_ONLY === "1",
            origin: config.webOrigin,
            trustProxyClientIp: process.env.KOSMORA_TRUST_AUTH_PROXY_IP === "1",
            store: new RegistrationStore(database.sqlite, Date.now, readOwnerMfaKey(process.env)),
            identity: identityStore,
            accounts: accountStore,
            ...(process.env.KOSMORA_GOOGLE_CLIENT_ID && process.env.KOSMORA_GOOGLE_CLIENT_SECRET
              ? {
                  google: new GoogleIdentity(
                    process.env.KOSMORA_GOOGLE_CLIENT_ID,
                    process.env.KOSMORA_GOOGLE_CLIENT_SECRET,
                    `${config.webOrigin}/auth/google/callback`
                  )
                }
              : {}),
            ...(process.env.KOSMORA_MICROSOFT_CLIENT_ID &&
            process.env.KOSMORA_MICROSOFT_CLIENT_SECRET
              ? {
                  microsoft: new MicrosoftIdentity(
                    process.env.KOSMORA_MICROSOFT_CLIENT_ID,
                    process.env.KOSMORA_MICROSOFT_CLIENT_SECRET,
                    `${config.webOrigin}/auth/microsoft/callback`
                  )
                }
              : {}),
            ...(process.env.KOSMORA_TELEGRAM_BOT_TOKEN
              ? {
                  telegram: new TelegramIdentity(process.env.KOSMORA_TELEGRAM_BOT_TOKEN),
                  ...(process.env.KOSMORA_TELEGRAM_BOT_USERNAME
                    ? { telegramBotUsername: process.env.KOSMORA_TELEGRAM_BOT_USERNAME }
                    : {})
                }
              : {}),
            ...(process.env.KOSMORA_SENDMAIL_PATH && process.env.KOSMORA_EMAIL_FROM
              ? {
                  sendVerification: sendWithLocalMta(
                    process.env.KOSMORA_SENDMAIL_PATH,
                    process.env.KOSMORA_EMAIL_FROM
                  ),
                  sendPasswordReset: sendWithLocalMta(
                    process.env.KOSMORA_SENDMAIL_PATH,
                    process.env.KOSMORA_EMAIL_FROM,
                    "reset"
                  ),
                  sendEmailChange: sendWithLocalMta(
                    process.env.KOSMORA_SENDMAIL_PATH,
                    process.env.KOSMORA_EMAIL_FROM,
                    "email-change"
                  )
                }
              : {})
          }
        }
      : {}),
    generalChatStore,
    projectStore,
    demoManagerStore,
    managerWorkStore,
    starsMissionStore,
    starsOrgStore,
    meetingStore,
    projectAutomationStore: new ProjectAutomationStore(database.sqlite),
    // Merchant activation is a separate release. This integration exposes read-only accounting and a disabled checkout.
    payStore: new PayStore(database.sqlite),
    ...(payRelayKey ? { payRelayKey } : {}),
    financeAdmins,
    securityAdmins: parseSecurityAdmins(process.env.KOSMORA_SECURITY_ADMIN_IDS),
    supportAdmins,
    supportEscalationMinutes,
    supportRelayKeys: parseSupportRelayKeys(process.env),
    legalDocuments: parseLegalDocuments(process.env.KOSMORA_APPROVED_LEGAL_DOCUMENTS_JSON),
    ...(payOffers
      ? {
          payFulfillment: new PayFulfillment(database.sqlite, payOffers),
          payPlans: Object.fromEntries(payOffers.map((offer) => [offer.code, offer.amount_minor]))
        }
      : {}),
    managerWorkCoordinator,
    demoManagerCoordinator: new DemoManagerCoordinator(demoManagerStore),
    usageStore: new UsageStore(database.sqlite),
    emergencyStopStore,
    policyStore,
    patternLibraryStore: new PatternLibraryStore(database.sqlite),
    agentBlueprintStore,
    agentInstanceStore,
    agentTeamStore: new AgentTeamStore(database.sqlite, {
      blueprints: agentBlueprintStore,
      instances: agentInstanceStore
    }),
    agentTeamRunStore: new AgentTeamRunStore(database.sqlite, {
      instances: agentInstanceStore,
      graph: new TeamGraphAdapter(managerWorkCoordinator.dag, managerWorkStore)
    }),
    agentStudioMutationStore: new AgentStudioMutationStore(database.sqlite),
    modelGateway: modelRuntime.gateway,
    developerApiStore,
    chat: modelRuntime.chat,
    manager: modelRuntime.manager,
    modelRegistryVersion: modelRuntime.registryVersion,
    ...(modelRuntime.contextWindowTokens
      ? { modelContextWindowTokens: modelRuntime.contextWindowTokens }
      : {}),
    identityResolver,
    stepUpProofConsumer: new StoredStepUpProofConsumer(stepUpProofStore),
    runtimeMetrics,
    managerRunExecutionMode: "background",
    generalChatRunExecutionMode: "background",
    closeDatabase: () => database.close()
  });
  app.addHook("onClose", async () => {
    await semanticRanker?.close();
  });
  app.addHook("preClose", async () => {
    await documentsV2?.stop();
    await tableGeneration?.stop();
    await customConnectorBuilder?.stop();
    await semanticIndex?.stop();
  });
  if (semanticRanker)
    void semanticRanker.warmup().then((ready) => {
      app?.log.info({ semantic_memory_ready: ready }, "Local memory encoder readiness");
    });
  managerBackgroundCoordinator = new ManagerBackgroundRunCoordinator({
    ...(integrationServiceTools ? { serviceTools: integrationServiceTools } : {}),
    accountStore,
    store: projectStore,
    modelGateway: modelRuntime.gateway,
    manager: modelRuntime.manager,
    runtimeMetrics,
    emergencyStopStore,
    logger: app.log
  });
  generalChatBackgroundCoordinator = new GeneralChatBackgroundRunCoordinator({
    ...(integrationServiceTools ? { serviceTools: integrationServiceTools } : {}),
    studio: (owner, run, prompt, signal) => runChatStudio(mediaService, owner, run, prompt, signal),
    imageGeneration: (owner, prompt, signal, references, run) =>
      generateChatImage(mediaService, owner, prompt, signal, references, run),
    search: new WebSearch(
      process.env.WEB_SEARCH_ORIGIN,
      fetch,
      process.env.WEB_SEARCH_ENGINE_FALLBACK === "true"
    ),
    store: generalChatStore,
    projectContext: { projects: projectStore, memory: managerWorkStore.memory },
    modelGateway: modelRuntime.gateway,
    taskSplitRoutes: config.chatTaskSplitRoutes,
    chat: modelRuntime.chat,
    runtimeMetrics,
    emergencyStopStore,
    logger: app.log,
    accountStore
  });
  if (recoveredRuns > 0) {
    app.log.warn({ recoveredRuns }, "Recovered interrupted runs after restart");
  }
  if (recoveredChatRuns > 0) {
    app.log.warn({ recoveredChatRuns }, "Recovered interrupted ordinary-chat runs after restart");
  }
  await app.listen({ host: config.apiHost, port: config.apiPort });
  documentsV2?.start(() => app?.log.error("Documents V2 queue stopped after internal failure"));
  semanticIndex?.start();
  managerWorkCoordinator.start();
  managerBackgroundCoordinator.start();
  generalChatBackgroundCoordinator.start();
  automationScheduler = new AutomationScheduler({
    store: automationStore,
    scheduledStars: { schedules: scheduledDispatchStore, missions: starsMissionStore },
    organizationInitiatives: starsOrgStore,
    externalTick: async (now) => {
      await taskEffects.tick(now);
      if (emergencyStopStore.getProcessStop() === null) {
        if (supportEscalationMinutes !== null) {
          const escalated = supportQueue.escalateOverdue(supportEscalationMinutes, Date.parse(now));
          if (escalated > 0) app?.log.info({ escalated }, "Support escalation tick");
        }
        const delivered = await supportDeliveryOutbox.tick(2);
        if (delivered > 0) app?.log.info({ delivered }, "Support delivery tick");
      }
    },
    scheduledChats: {
      schedules: scheduledDispatchStore,
      chats: generalChatStore,
      stopped: () => emergencyStopStore.getProcessStop() !== null
    },
    starsAutomation: {
      missions: starsMissionStore,
      dag: managerWorkStore.dag
    },
    runner: new AutomationRunner({
      store: automationStore,
      workflows: managerWorkStore,
      coordinator: managerWorkCoordinator,
      projects: projectStore,
      stars: starsMissionStore
    }),
    coordinator: managerWorkCoordinator,
    logger: app.log,
    ...(process.env.KOSMORA_AUTOMATION_TICK_MS
      ? { intervalMs: Number(process.env.KOSMORA_AUTOMATION_TICK_MS) }
      : {})
  });
  automationScheduler.start();
} catch (error) {
  await Promise.all([
    managerBackgroundCoordinator?.stop(),
    generalChatBackgroundCoordinator?.stop(),
    managerWorkCoordinator?.stop(),
    automationScheduler?.stop(),
    stopResearchCoordinator()
  ]);
  if (app) {
    app.log.error(error, "Failed to start Kosmora API");
    await app.close();
  } else {
    await semanticIndex?.stop();
    await semanticRanker?.close();
    database.close();
    process.stderr.write("Failed to start Kosmora API\n");
  }
  process.exitCode = 1;
}
