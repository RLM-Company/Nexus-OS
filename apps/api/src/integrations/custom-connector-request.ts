import type { CustomConnectorDraft } from "./custom-connector-store.js";

type Operation = CustomConnectorDraft["operations"][number];
type Field = { name: string; type: "string" | "integer" | "number" | "boolean"; required: boolean };
type Values = Record<string, unknown>;
const record = (value: unknown): Values => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw Error("CUSTOM_ARGUMENTS_INVALID");
  return value as Values;
};

function validateFields(fields: readonly Field[], raw: unknown) {
  const values = raw === undefined ? {} : record(raw);
  if (Object.keys(values).some((key) => !fields.some((field) => field.name === key)))
    throw Error("CUSTOM_ARGUMENT_NOT_DECLARED");
  const result: Record<string, string | number | boolean> = Object.create(null) as Record<
    string,
    string | number | boolean
  >;
  for (const field of fields) {
    if (!Object.hasOwn(values, field.name)) {
      if (field.required) throw Error("CUSTOM_ARGUMENT_REQUIRED");
      continue;
    }
    const value = values[field.name];
    if (
      (field.type === "string" &&
        (typeof value !== "string" || value.length > 4096 || /[\p{Cc}]/u.test(value))) ||
      (field.type === "boolean" && typeof value !== "boolean") ||
      (field.type === "integer" && !Number.isSafeInteger(value)) ||
      (field.type === "number" && (typeof value !== "number" || !Number.isFinite(value)))
    )
      throw Error("CUSTOM_ARGUMENT_TYPE_INVALID");
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean")
      throw Error("CUSTOM_ARGUMENT_TYPE_INVALID");
    result[field.name] = value;
  }
  return result;
}

/** Pure request plan; never accepts arbitrary URLs, headers, methods or credentials from arguments. */
export function planCustomConnectorRequest(
  draft: CustomConnectorDraft,
  operationId: string,
  raw: unknown
) {
  const operation = draft.operations.find((item) => item.id === operationId);
  if (!operation) throw Error("CUSTOM_OPERATION_NOT_FOUND");
  const args = record(raw);
  if (Object.keys(args).some((key) => !["path", "query", "body"].includes(key)))
    throw Error("CUSTOM_ARGUMENT_NOT_DECLARED");
  const path = validateFields(
    operation.parameters.filter((field) => field.location === "path"),
    args.path
  );
  const query = validateFields(
    operation.parameters.filter((field) => field.location === "query"),
    args.query
  );
  const route = operation.path.replace(/\{([^}]+)\}/gu, (_, name: string) => {
    if (!Object.hasOwn(path, name)) throw Error("CUSTOM_ARGUMENT_REQUIRED");
    const value = String(path[name]);
    // Never allow encoded delimiters, dot-segments or Unicode normalization ambiguity in path arguments.
    if (!/^[A-Za-z0-9_.~-]{1,256}$/u.test(value) || value === "." || value === "..")
      throw Error("CUSTOM_PATH_ARGUMENT_INVALID");
    return encodeURIComponent(value);
  });
  const url = new URL(draft.base_url + route);
  const base = new URL(draft.base_url);
  if (url.origin !== base.origin || url.pathname !== base.pathname.replace(/\/$/u, "") + route)
    throw Error("CUSTOM_REQUEST_DESTINATION_CHANGED");
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, String(value));
  let body: string | undefined;
  if (operation.body) {
    if (args.body === undefined && operation.body.required) throw Error("CUSTOM_ARGUMENT_REQUIRED");
    if (args.body !== undefined)
      body = JSON.stringify(validateFields(operation.body.fields, args.body));
  } else if (args.body !== undefined) throw Error("CUSTOM_ARGUMENT_NOT_DECLARED");
  if (url.href.length > 8192 || (body !== undefined && Buffer.byteLength(body) > 64_000))
    throw Error("CUSTOM_REQUEST_SIZE_LIMIT");
  return {
    operation_id: operation.id,
    method: operation.method,
    url: url.href,
    ...(body === undefined ? {} : { body }),
    confirmation_required: true as const
  };
}

export type CustomRequestPlan = ReturnType<typeof planCustomConnectorRequest>;
export type CustomDraftOperation = Operation;
