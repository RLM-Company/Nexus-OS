import { EnvironmentSecretResolver, type SecretResolver, type ServerConfig } from "@cosmora/config";
import { ModelRegistryDocumentSchema, type ModelRegistryDocument } from "@cosmora/contracts";
import { ChatService, ManagerService } from "@cosmora/core";
import {
  AnthropicCompatibleAdapter,
  MockProviderAdapter,
  ModelGateway,
  ModelRegistry,
  ModelRouter,
  OpenAICompatibleAdapter,
  RuntimeClock,
  type ModelProviderAdapter
} from "@cosmora/model-gateway";
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Value } from "typebox/value";

const DEFAULT_REGISTRY_PATH = fileURLToPath(
  new URL("../../../config/model-registry.v1.json", import.meta.url)
);
const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

export interface ModelRuntime {
  clock: RuntimeClock;
  gateway: ModelGateway;
  chat: ChatService;
  manager: ManagerService;
  registryVersion: string;
  contextWindowTokens?: number;
}

export interface ModelRuntimeOptions {
  clock?: RuntimeClock;
  registryDocument?: ModelRegistryDocument;
  secretResolver?: SecretResolver;
  additionalSecretResolver?: (name: string) => Promise<string | null>;
}

export const loadModelRegistryDocument = (path: string): ModelRegistryDocument => {
  const resolvedPath = isAbsolute(path) ? path : resolve(REPOSITORY_ROOT, path);
  let candidate: unknown;
  try {
    candidate = JSON.parse(readFileSync(resolvedPath, "utf8")) as unknown;
  } catch (error) {
    throw new Error(`Failed to read Model Registry from ${path} (resolved to ${resolvedPath})`, {
      cause: error
    });
  }
  if (!Value.Check(ModelRegistryDocumentSchema, candidate)) {
    throw new Error(`Invalid Model Registry document at ${path}`);
  }
  return candidate;
};

export const buildModelRuntime = async (
  config: ServerConfig,
  options: ModelRuntimeOptions = {}
): Promise<ModelRuntime> => {
  const clock = options.clock ?? new RuntimeClock();
  const document =
    options.registryDocument ??
    loadModelRegistryDocument(config.modelRegistryPath ?? DEFAULT_REGISTRY_PATH);
  const registry = new ModelRegistry(document);
  const router = new ModelRouter(registry);
  const adapters: ModelProviderAdapter[] = [new MockProviderAdapter(config.mockProviderMode)];
  const preferredProvider = config.modelProviderId;
  const configuredModel = registry
    .list()
    .find(
      (entry) =>
        entry.status === "active" &&
        entry.provider_id === preferredProvider &&
        [entry.model_id, ...entry.aliases].includes(config.modelName)
    );

  if (config.modelProvider !== "mock") {
    const apiKey = await (options.secretResolver ?? new EnvironmentSecretResolver()).resolve(
      "MODEL_API_KEY"
    );
    if (!config.modelBaseUrl || !apiKey) {
      throw new Error("External model provider configuration is incomplete");
    }
    const registered = registry.get(preferredProvider, config.modelName);
    if (
      !registered ||
      registered.status !== "active" ||
      registered.protocol !== config.modelProvider
    ) {
      throw new Error(
        `Configured route ${preferredProvider}:${config.modelName} is not active in Model Registry ${registry.version}`
      );
    }

    if (config.modelProvider === "openai-compatible") {
      adapters.push(
        new OpenAICompatibleAdapter({
          id: preferredProvider,
          baseUrl: config.modelBaseUrl,
          apiKey,
          model: config.modelName,
          ...(preferredProvider === "cheapvibecode" &&
          config.modelBaseUrl.replace(/\/+$/, "") === "https://ru.cheapvibecode.ru/v1" &&
          ["hy4", "nemotron-3.5-super-vl"].includes(config.modelName)
            ? {
                responseModelAliases:
                  config.modelName === "hy4" ? ["hy4-free"] : ["nvidia/nemotron-3.5-super-vl:free"]
              }
            : {})
        })
      );
    } else {
      adapters.push(
        new AnthropicCompatibleAdapter({
          id: preferredProvider,
          baseUrl: config.modelBaseUrl,
          apiKey,
          model: config.modelName
        })
      );
    }
  }

  const pool = config.providerPool;
  const fallbackProviders = pool?.fallbackProviders ?? [];
  for (const route of pool?.routes ?? []) {
    if (!route.enabled) continue;
    const registered = registry.get(route.providerId, route.modelId);
    if (!registered || registered.status !== "active" || registered.protocol !== route.protocol)
      throw Error("Additional model route is not active in Model Registry");
    const duplicate = adapters.some(
      (adapter) => adapter.id === route.providerId && adapter.modelId === route.modelId
    );
    if (duplicate) throw Error("Duplicate configured model route");
    const apiKey = options.additionalSecretResolver
      ? await options.additionalSecretResolver(route.secretEnv)
      : process.env[route.secretEnv];
    if (
      !apiKey ||
      /\s/u.test(apiKey) ||
      [...apiKey].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
    )
      throw Error("Additional model provider credential unavailable");
    const binding = {
      id: route.providerId,
      model: route.modelId,
      baseUrl: route.baseUrl,
      apiKey
    };
    adapters.push(
      route.protocol === "openai-compatible"
        ? new OpenAICompatibleAdapter(binding)
        : new AnthropicCompatibleAdapter(binding)
    );
  }
  // Existing local fixtures retain their explicit mock path. A hosted external
  // runtime must not silently impersonate a live result using a mock adapter.
  const allowMockFallback = config.modelFallbackToMock && config.nodeEnv !== "production";
  const fallbackOrder = [
    ...fallbackProviders,
    ...(allowMockFallback && preferredProvider !== "mock" ? ["mock"] : [])
  ];
  const fallbackAllowed =
    fallbackOrder.length > 0 || (preferredProvider === "mock" && allowMockFallback);

  return {
    clock,
    gateway: new ModelGateway(
      adapters,
      router,
      fallbackOrder,
      {
        maxAttemptsPerRoute: config.modelMaxAttemptsPerRoute,
        retryBaseDelayMs: config.modelRetryBaseDelayMs,
        retryMaxDelayMs: config.modelRetryMaxDelayMs,
        circuitFailureThreshold: config.modelCircuitFailureThreshold,
        circuitOpenMs: config.modelCircuitOpenMs,
        noReplayAfterDispatch: config.modelProvider !== "mock",
        providerMaxConcurrent: pool?.maxConcurrent ?? 8,
        providerRequestsPerMinute: pool?.requestsPerMinute ?? 60
      },
      clock
    ),
    chat: new ChatService({
      preferredProvider,
      preferredModelAlias: config.modelName,
      fallbackAllowed,
      timeoutMs: config.managerTimeoutMs,
      maxOutputTokens: config.managerMaxOutputTokens,
      ...(configuredModel ? { contextWindowTokens: configuredModel.context_window_tokens } : {})
    }),
    manager: new ManagerService({
      preferredProvider,
      preferredModelAlias: config.modelName,
      fallbackAllowed,
      timeoutMs: config.managerTimeoutMs,
      maxOutputTokens: config.managerMaxOutputTokens,
      ...(configuredModel ? { contextWindowTokens: configuredModel.context_window_tokens } : {})
    }),
    registryVersion: registry.version,
    ...(configuredModel ? { contextWindowTokens: configuredModel.context_window_tokens } : {})
  };
};
