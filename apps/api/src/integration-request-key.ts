import { createHash } from "node:crypto";

/** JSON object order is not part of an operation's identity. Array order is. */
export function integrationArgumentHash(value: unknown): string {
  const canonical = (item: unknown, depth = 0): unknown => {
    if (depth > 64) throw Error("INTEGRATION_ARGUMENT_DEPTH");
    if (Array.isArray(item)) return item.map((child) => canonical(child, depth + 1));
    if (item !== null && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([key, child]) => [key, canonical(child, depth + 1)])
      );
    return item;
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}
