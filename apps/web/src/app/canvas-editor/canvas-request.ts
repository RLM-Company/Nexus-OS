export const endpoint = (projectId: string) =>
  `/api/v1/projects/${encodeURIComponent(projectId)}/canvas`;
export async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    ...options,
    signal: options?.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
    headers: {
      ...(options?.body ? { "content-type": "application/json" } : {}),
      ...options?.headers
    }
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { code?: string; currentVersion?: number };
    } | null;
    const error = new Error(detail?.error?.code ?? `HTTP ${response.status}`) as Error & {
      currentVersion?: number;
      status: number;
    };
    error.status = response.status;
    if (detail?.error?.currentVersion !== undefined)
      error.currentVersion = detail.error.currentVersion;
    throw error;
  }
  const result = response.status === 204 ? (undefined as T) : ((await response.json()) as T);
  if (options?.signal?.aborted) throw new DOMException("Canvas scope changed", "AbortError");
  return result;
}
