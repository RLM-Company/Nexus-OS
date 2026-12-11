export type AdditionalModelRoute = {
  providerId: string;
  modelId: string;
  protocol: "openai-compatible" | "anthropic-compatible";
  baseUrl: string;
  secretEnv: string;
  enabled: boolean;
};

export type ProviderPoolConfig = {
  routes: AdditionalModelRoute[];
  fallbackProviders: string[];
  maxConcurrent: number;
  requestsPerMinute: number;
};

type RawPool = {
  MODEL_ADDITIONAL_ROUTES?: string;
  MODEL_FALLBACK_PROVIDERS?: string;
  MODEL_PROVIDER_MAX_CONCURRENT?: string;
  MODEL_PROVIDER_REQUESTS_PER_MINUTE?: string;
};

const providerId = /^[a-zA-Z0-9_-]{1,128}$/u;
const modelId = /^[a-zA-Z0-9._:/-]{1,200}$/u;
const secretEnv = /^MODEL_PROVIDER_KEY_[A-Z0-9_]{1,80}$/u;
const invalid = (field: keyof RawPool) => Error("Invalid server configuration: /" + field);

export function parseProviderPool(
  raw: RawPool,
  primaryProtocol: "mock" | "openai-compatible" | "anthropic-compatible"
): ProviderPoolConfig | undefined {
  if (
    raw.MODEL_ADDITIONAL_ROUTES === undefined &&
    raw.MODEL_FALLBACK_PROVIDERS === undefined &&
    raw.MODEL_PROVIDER_MAX_CONCURRENT === undefined &&
    raw.MODEL_PROVIDER_REQUESTS_PER_MINUTE === undefined
  )
    return undefined;
  let routes: AdditionalModelRoute[];
  try {
    const value: unknown = JSON.parse(raw.MODEL_ADDITIONAL_ROUTES ?? "[]");
    if (!Array.isArray(value) || value.length > 32) throw Error();
    const seen = new Set<string>();
    const secrets = new Map<string, string>();
    routes = value.map((item: unknown) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) throw Error();
      const route = item as Record<string, unknown>;
      if (
        Object.keys(route).some(
          (key) =>
            !["providerId", "modelId", "protocol", "baseUrl", "secretEnv", "enabled"].includes(key)
        ) ||
        typeof route.providerId !== "string" ||
        !providerId.test(route.providerId) ||
        route.providerId === "mock" ||
        typeof route.modelId !== "string" ||
        !modelId.test(route.modelId) ||
        (route.protocol !== "openai-compatible" && route.protocol !== "anthropic-compatible") ||
        typeof route.baseUrl !== "string" ||
        typeof route.secretEnv !== "string" ||
        !secretEnv.test(route.secretEnv) ||
        (route.enabled !== undefined && typeof route.enabled !== "boolean")
      )
        throw Error();
      const url = new URL(route.baseUrl);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.href.length > 1024
      )
        throw Error();
      const key = JSON.stringify([route.providerId, route.modelId]);
      if (seen.has(key)) throw Error();
      seen.add(key);
      // A secret may be reused across models of one provider at the exact same API base.
      const binding = JSON.stringify([
        route.providerId,
        url.href.replace(/\/+$/u, ""),
        route.protocol
      ]);
      if (secrets.has(route.secretEnv) && secrets.get(route.secretEnv) !== binding) throw Error();
      secrets.set(route.secretEnv, binding);
      return {
        providerId: route.providerId,
        modelId: route.modelId,
        protocol: route.protocol,
        baseUrl: url.href.replace(/\/+$/u, ""),
        secretEnv: route.secretEnv,
        enabled: route.enabled === true
      };
    });
  } catch {
    throw invalid("MODEL_ADDITIONAL_ROUTES");
  }
  if (primaryProtocol === "mock" && routes.some((route) => route.enabled))
    throw invalid("MODEL_ADDITIONAL_ROUTES");
  const fallbackProviders = raw.MODEL_FALLBACK_PROVIDERS
    ? raw.MODEL_FALLBACK_PROVIDERS.split(",")
    : [];
  if (
    fallbackProviders.length > 16 ||
    new Set(fallbackProviders).size !== fallbackProviders.length ||
    fallbackProviders.some(
      (id) =>
        !providerId.test(id) || !routes.some((route) => route.enabled && route.providerId === id)
    )
  )
    throw invalid("MODEL_FALLBACK_PROVIDERS");
  const maxConcurrent = Number(raw.MODEL_PROVIDER_MAX_CONCURRENT ?? 8);
  const requestsPerMinute = Number(raw.MODEL_PROVIDER_REQUESTS_PER_MINUTE ?? 60);
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 64)
    throw invalid("MODEL_PROVIDER_MAX_CONCURRENT");
  if (!Number.isInteger(requestsPerMinute) || requestsPerMinute < 1 || requestsPerMinute > 6000)
    throw invalid("MODEL_PROVIDER_REQUESTS_PER_MINUTE");
  return { routes, fallbackProviders, maxConcurrent, requestsPerMinute };
}
