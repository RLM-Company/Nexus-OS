import type { ServerConfig } from "@cosmora/config";
import type { ModelRequest } from "@cosmora/contracts";
import { GatewayRunError, type ModelGateway } from "@cosmora/model-gateway";

export type MirageRoute = Readonly<{
  provider: string;
  model: string;
  plans: readonly string[];
  maxOutputTokens: number;
}>;

/** Operator opt-in binds one dedicated model already registered in the provider pool.
 * No keys, endpoint overrides or pricing in this setting. */
export function parseMirageRoute(
  raw: string | undefined,
  config: Pick<ServerConfig, "providerPool" | "modelProviderId">
): MirageRoute | null {
  if (!raw) return null;
  const invalid = () => new Error("INVALID_MIRAGE_ROUTE");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalid();
  const obj = parsed as Record<string, unknown>;
  if (obj.enabled === false && Object.keys(obj).length === 1) return null;
  const { provider, model, plans, maxOutputTokens } = obj;
  if (
    obj.enabled !== true ||
    Object.keys(obj).length !== 5 ||
    typeof provider !== "string" ||
    provider === "mock" ||
    provider === config.modelProviderId ||
    typeof model !== "string" ||
    !Array.isArray(plans) ||
    plans.length === 0 ||
    plans.length > 32 ||
    plans.some((p: unknown) => typeof p !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/u.test(p)) ||
    typeof maxOutputTokens !== "number" ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens < 1 ||
    maxOutputTokens > 100000 ||
    config.providerPool?.fallbackProviders.includes(provider) ||
    !config.providerPool?.routes.some(
      (r) => r.enabled && r.providerId === provider && r.modelId === model
    )
  )
    throw invalid();
  return Object.freeze({
    provider,
    model,
    plans: Object.freeze([...new Set(plans as string[])]),
    maxOutputTokens
  });
}

export class MirageUnavailable extends GatewayRunError {
  constructor() {
    super(
      "ROUTE_UNAVAILABLE",
      "mirage",
      "Mirage is not available for this account or environment",
      false
    );
  }
}

export function prepareMirage(
  request: ModelRequest,
  route: MirageRoute | null,
  gateway: Partial<Pick<ModelGateway, "assertRoute">>
): ModelRequest {
  if (!route || !gateway.assertRoute) throw new MirageUnavailable();
  const next: ModelRequest = {
    ...request,
    constraints: {
      ...request.constraints,
      max_output_tokens: Math.min(route.maxOutputTokens, request.constraints.max_output_tokens)
    },
    routing: {
      ...request.routing,
      preferred_provider: route.provider,
      preferred_model_alias: route.model,
      fallback_allowed: false
    }
  };
  gateway.assertRoute(next);
  return next;
}
