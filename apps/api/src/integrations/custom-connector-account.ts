// This internal operation cannot be named by a draft, agent or /call route.
export const accountOperation = "owner-account-check";
export function providerAccount(base: string) {
  if (
    /^https:\/\/api\.github\.com\/repos\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/u.test(
      base
    )
  )
    return { provider: "GitHub" as const, url: "https://api.github.com/user" };
  if (/^https:\/\/gitlab\.com\/api\/v4\/projects\/[1-9]\d{0,15}$/u.test(base))
    return { provider: "GitLab" as const, url: "https://gitlab.com/api/v4/user" };
  return null;
}

export function parseAccount(provider: "GitHub" | "GitLab", body: unknown) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const data = body as Record<string, unknown>;
  const login = provider === "GitHub" ? data.login : data.username;
  if (
    typeof login !== "string" ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}(?:\[bot\])?$/u.test(login) ||
    typeof data.id !== "number" ||
    !Number.isSafeInteger(data.id) ||
    data.id < 1
  )
    return null;
  return { provider, login, id: data.id };
}
