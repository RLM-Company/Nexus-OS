import { recordMapping, type RecordMapping } from "@cosmora/core/connector-records";
import { findRecordReader } from "./custom-connector-created-record.js";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import {
  compatibilityIssue,
  ConnectorFieldError,
  connectorImportError,
  diagnosticIdentifier
} from "./custom-connector-compatibility.js";

type Obj = Record<string, unknown>;
type Scalar = "string" | "integer" | "number" | "boolean";
type Literal = string | number | boolean;
type ScalarShape = { type: Scalar; enum?: Literal[]; minimum?: number; maximum?: number };
type Field = { name: string; required: boolean } & ScalarShape;
type ItemShape = ScalarShape | { type: "object"; fields: BodyField[] };
export type BodyShape =
  ItemShape | { type: "array"; items: ItemShape; minItems: number; maxItems: number };
type BodyField = { name: string; required: boolean } & BodyShape;
type Parameter = Field & { location: "path" | "query" };
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Auth = "api_key" | "bearer" | "basic" | "oauth2" | "unsupported";
const methods = ["get", "post", "put", "patch", "delete"] as const;
const scalarTypes = new Set(["string", "integer", "number", "boolean"]);
const identifier = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/u;
const fieldName = /^[A-Za-z_][A-Za-z0-9_.-]{0,79}$/u;
const forbiddenKey = new Set(["__proto__", "prototype", "constructor"]);
const dangerousArgument =
  /^(?:_method|authorization|cookie|host|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret)$/iu;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const isObject = (value: unknown): value is Obj =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const obj = (value: unknown, field = ""): Obj => {
  if (!isObject(value)) throw new ConnectorFieldError("CUSTOM_SPEC_SHAPE_INVALID", field);
  return value;
};

function inspectJson(root: unknown) {
  let count = 0;
  const walk = (value: unknown, depth: number) => {
    if (++count > 30_000 || depth > 32) throw Error("CUSTOM_SPEC_COMPLEXITY_LIMIT");
    if (Array.isArray(value)) {
      if (value.length > 2000) throw Error("CUSTOM_SPEC_COMPLEXITY_LIMIT");
      for (const child of value) walk(child, depth + 1);
    } else if (isObject(value)) {
      for (const [key, child] of Object.entries(value)) {
        if (forbiddenKey.has(key)) throw Error("CUSTOM_SPEC_FORBIDDEN_KEY");
        // No external references, remote schemas or network resolution.
        if (key === "$ref" && (typeof child !== "string" || !child.startsWith("#/")))
          throw Error("CUSTOM_SPEC_EXTERNAL_REFERENCE");
        walk(child, depth + 1);
      }
    }
  };
  walk(root, 0);
}

function dereference(root: Obj, input: unknown, field = ""): Obj {
  let current = obj(input, field);
  const seen = new Set<string>();
  while (Object.hasOwn(current, "$ref")) {
    const ref = current.$ref;
    if (
      typeof ref !== "string" ||
      !ref.startsWith("#/") ||
      seen.has(ref) ||
      seen.size >= 8 ||
      Object.keys(current).length !== 1
    )
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_REFERENCE", field + ".$ref");
    seen.add(ref);
    let next: unknown = root;
    for (const segment of ref.slice(2).split("/")) {
      const key = segment.replace(/~1/gu, "/").replace(/~0/gu, "~");
      const parent = obj(next, field + ".$ref");
      if (forbiddenKey.has(key) || !Object.hasOwn(parent, key))
        throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_REFERENCE", field + ".$ref");
      next = parent[key];
    }
    current = obj(next, field + ".$ref");
  }
  return current;
}

// A syntactic draft check, NOT DNS/SSRF clearance. No I/O is performed.
// Execution will require independent destination and egress validation.
function baseUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw Error("CUSTOM_BASE_URL_INVALID");
  }
  if (
    value.length > 512 ||
    /[\s\\%?#]/u.test(value) ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    isIP(url.hostname.replace(/^\[|\]$/gu, "")) ||
    !url.hostname.includes(".") ||
    /(?:^|\.)(?:localhost|local|internal|home|lan|onion)$/iu.test(url.hostname) ||
    !/^\/(?:[A-Za-z0-9_.-]+\/?)*$/u.test(url.pathname) ||
    url.pathname.split("/").some((part) => part === "." || part === "..") ||
    value.includes("/../") ||
    value.includes("/./")
  )
    throw Error("CUSTOM_BASE_URL_INVALID");
  return url.origin + url.pathname.replace(/\/$/u, "");
}

function pathNames(path: string) {
  if (
    path.length > 256 ||
    !/^\/(?:[A-Za-z0-9_.-]+|\{[A-Za-z_][A-Za-z0-9_-]{0,79}\})?(?:\/(?:[A-Za-z0-9_.-]+|\{[A-Za-z_][A-Za-z0-9_-]{0,79}\}))*$/u.test(
      path
    ) ||
    path.split("/").some((part) => part === "." || part === "..")
  )
    return null;
  const names = [...path.matchAll(/\{([^}]+)\}/gu)].map((match) => match[1]!);
  if (new Set(names).size !== names.length) return null;
  return names;
}

const scalarConstraints = [
  "allOf",
  "oneOf",
  "anyOf",
  "not",
  "const",
  "nullable",
  "pattern",
  "format",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "default",
  "readOnly",
  "writeOnly"
];

export function scalarSchema(shape: ScalarShape): ScalarShape {
  const { type, minimum, maximum } = shape;
  return {
    type,
    ...(shape.enum ? { enum: shape.enum } : {}),
    ...(minimum !== undefined ? { minimum } : {}),
    ...(maximum !== undefined ? { maximum } : {})
  };
}

function scalar(root: Obj, raw: unknown, field: string): ScalarShape {
  const schema = dereference(root, raw, field);
  const constraint = scalarConstraints.find((key) => Object.hasOwn(schema, key));
  if (constraint || typeof schema.type !== "string" || !scalarTypes.has(schema.type))
    throw new ConnectorFieldError(
      "CUSTOM_UNSUPPORTED_SCHEMA",
      field + "." + (constraint ?? "type")
    );
  const type = schema.type as Scalar;
  const result: ScalarShape = { type };
  for (const bound of ["minimum", "maximum"] as const) {
    const n = schema[bound];
    if (n === undefined) continue;
    if (
      (type !== "number" && type !== "integer") ||
      typeof n !== "number" ||
      !Number.isFinite(n) ||
      Math.abs(n) > Number.MAX_SAFE_INTEGER ||
      (type === "integer" && !Number.isSafeInteger(n)) ||
      (bound === "maximum" && result.minimum !== undefined && n < result.minimum)
    )
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", field + "." + bound);
    result[bound] = n;
  }
  const values = schema.enum;
  if (values !== undefined) {
    // Enumerations enter model-visible schemas. Keep them to short, typed
    // choices, not arbitrary examples, free text or fixed single values.
    const valid = (v: unknown): v is Literal => {
      if (type === "string")
        return (
          typeof v === "string" &&
          /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,47}$/u.test(v) &&
          !/^(?:sk-|gh[pousr]_|github_pat_|glpat-|xox[baprs]-|AKIA)/iu.test(v)
        );
      if (type === "boolean") return typeof v === "boolean";
      return (
        typeof v === "number" &&
        Number.isFinite(v) &&
        Math.abs(v) <= Number.MAX_SAFE_INTEGER &&
        (type !== "integer" || Number.isSafeInteger(v)) &&
        (result.minimum === undefined || v >= result.minimum) &&
        (result.maximum === undefined || v <= result.maximum)
      );
    };
    if (
      !Array.isArray(values) ||
      values.length < 2 ||
      values.length > 32 ||
      !values.every(valid) ||
      new Set(values).size !== values.length
    )
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", field + ".enum");
    result.enum = values;
  }
  return result;
}

function parameters(root: Obj, raw: unknown, swagger: boolean, field: string) {
  const result = new Map<string, Parameter>();
  if (raw === undefined) return result;
  if (!Array.isArray(raw) || raw.length > 64)
    throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_PARAMETER", field);
  for (const [index, value] of (raw as unknown[]).entries()) {
    const at = field + "[" + index + "]";
    const parameter = dereference(root, value, at);
    if (swagger && parameter.in === "body") continue;
    const name = parameter.name;
    if (
      typeof name !== "string" ||
      !fieldName.test(name) ||
      forbiddenKey.has(name) ||
      dangerousArgument.test(name)
    )
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_PARAMETER", at + ".name");
    const location = parameter.in;
    if (location !== "path" && location !== "query")
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_PARAMETER", at + ".in");
    if (
      parameter.allowReserved === true ||
      parameter.allowEmptyValue === true ||
      Object.hasOwn(parameter, "content") ||
      (parameter.style !== undefined &&
        parameter.style !== (location === "path" ? "simple" : "form"))
    )
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_PARAMETER", at);
    if (location === "path" && parameter.required !== true)
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_PARAMETER", at + ".required");
    const shape = swagger
      ? scalar(root, parameter, at)
      : scalar(root, parameter.schema, at + ".schema");
    const key = location + ":" + name;
    if (result.has(key)) throw new ConnectorFieldError("CUSTOM_DUPLICATE_PARAMETER", at);
    result.set(key, { name, location, ...shape, required: parameter.required === true });
  }
  return result;
}

const annotations = new Set(["type", "title", "description", "example", "examples", "deprecated"]);
function checkKeys(schema: Obj, allowed: string[], field: string) {
  const extra = Object.keys(schema).find((key) => !annotations.has(key) && !allowed.includes(key));
  if (extra !== undefined)
    throw new ConnectorFieldError(
      "CUSTOM_UNSUPPORTED_SCHEMA",
      scalarConstraints.includes(extra) || ["enum", "minimum", "maximum"].includes(extra)
        ? field + "." + extra
        : field
    );
}

function bodyFields(root: Obj, raw: unknown, field: string): BodyField[] {
  // Count expanded occurrences, including shared local references. An input-size
  // limit alone cannot bound the resulting tool definition.
  let remaining = 256;
  const visit = (input: unknown, depth: number, at: string): BodyShape => {
    if (--remaining < 0 || depth > 6)
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at);
    const schema = dereference(root, input, at);
    if (schema.type === "array") {
      checkKeys(schema, ["items", "minItems", "maxItems"], at);
      const { minItems = 0, maxItems = 100 } = schema;
      if (typeof minItems !== "number" || !Number.isInteger(minItems) || minItems < 0)
        throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".minItems");
      if (
        typeof maxItems !== "number" ||
        !Number.isInteger(maxItems) ||
        maxItems > 100 ||
        minItems > maxItems
      )
        throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".maxItems");
      if (!isObject(schema.items))
        throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".items");
      const items = visit(schema.items, depth + 1, at + ".items");
      if (items.type === "array")
        throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".items.type");
      return { type: "array", items, minItems, maxItems };
    }
    if (schema.type !== "object") {
      checkKeys(schema, ["enum", "minimum", "maximum"], at);
      return scalar(root, schema, at);
    }
    checkKeys(schema, ["properties", "required", "additionalProperties"], at);
    const { properties, required = [] } = schema;
    if (schema.additionalProperties !== false)
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".additionalProperties");
    if (!isObject(properties) || Object.keys(properties).length > 64)
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".properties");
    if (
      !Array.isArray(required) ||
      required.some((name) => typeof name !== "string" || !Object.hasOwn(properties, name)) ||
      new Set(required).size !== required.length
    )
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".required");
    const fields = Object.entries(properties)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) => {
        if (!fieldName.test(name) || forbiddenKey.has(name) || dangerousArgument.test(name))
          throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", at + ".properties");
        const key = diagnosticIdentifier(name) ? JSON.stringify(name) : "*";
        const child = visit(value, depth + 1, at + ".properties[" + key + "]");
        return { name, ...child, required: required.includes(name) };
      });
    return { type: "object", fields };
  };
  const body = visit(raw, 0, field);
  if (body.type !== "object")
    throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SCHEMA", field + ".type");
  return body.fields;
}

/** Rebuild the same closed schema for agent proposals and portable packages.
 * Never forward annotations, sample data or application-specific fields. */
export function connectorObjectSchema(fields: readonly BodyField[]): Obj {
  function project(shape: BodyShape): Obj {
    if (shape.type === "object") return connectorObjectSchema(shape.fields);
    if (shape.type === "array")
      return {
        type: "array",
        items: project(shape.items),
        minItems: shape.minItems,
        maxItems: shape.maxItems
      };
    return scalarSchema(shape);
  }
  return {
    type: "object",
    additionalProperties: false,
    required: fields.filter((field) => field.required).map((field) => field.name),
    properties: Object.fromEntries(fields.map((field) => [field.name, project(field)]))
  };
}

function requestBody(
  root: Obj,
  path: Obj,
  operation: Obj,
  swagger: boolean,
  pathField: string,
  operationField: string
) {
  if (swagger) {
    const bodyParameters = (raw: unknown, parent: string) =>
      (Array.isArray(raw) ? (raw as unknown[]) : []).flatMap((item, index) => {
        const field = parent + ".parameters[" + index + "]";
        const body = dereference(root, item, field);
        return body.in === "body" ? [{ body, field }] : [];
      });
    const bodies = [
      ...bodyParameters(path.parameters, pathField),
      ...bodyParameters(operation.parameters, operationField)
    ];
    if (!bodies.length) return null;
    if (bodies.length !== 1)
      throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_BODY", bodies[1]!.field);
    const consumes = operation.consumes ?? root.consumes;
    if (!Array.isArray(consumes) || !consumes.includes("application/json"))
      throw new ConnectorFieldError(
        "CUSTOM_UNSUPPORTED_BODY",
        operation.consumes === undefined ? "consumes" : operationField + ".consumes"
      );
    const { body, field } = bodies[0]!;
    return {
      required: body.required === true,
      fields: bodyFields(root, body.schema, field + ".schema")
    };
  }
  if (operation.requestBody === undefined) return null;
  const field = operationField + ".requestBody";
  const body = dereference(root, operation.requestBody, field);
  const media = obj(body.content, field + ".content")["application/json"];
  if (!isObject(media))
    throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_BODY", field + ".content");
  return {
    required: body.required === true,
    fields: bodyFields(root, media.schema, field + '.content["application/json"].schema')
  };
}

function securityRequirements(root: Obj, operation: Obj) {
  if (Object.hasOwn(operation, "security")) return operation.security;
  return Object.hasOwn(root, "security") ? root.security : [];
}

function authKinds(root: Obj, operation: Obj, swagger: boolean, field: string): Auth[] {
  const security = securityRequirements(root, operation);
  if (!Array.isArray(security) || security.length > 16)
    throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SECURITY", field);
  const definitions = swagger ? "securityDefinitions" : "components.securitySchemes";
  const schemes = obj(
    swagger
      ? (root.securityDefinitions ?? {})
      : (obj(root.components ?? {}, "components").securitySchemes ?? {}),
    definitions
  );
  const kinds = new Set<Auth>();
  for (const [index, alternative] of (security as unknown[]).entries()) {
    const at = field + "[" + index + "]";
    const requirement = obj(alternative, at);
    for (const name of Object.keys(requirement)) {
      if (!Object.hasOwn(schemes, name))
        throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_SECURITY", at);
      const scheme = dereference(root, schemes[name], definitions);
      const type = scheme.type;
      if (type === "apiKey") kinds.add("api_key");
      else if (type === "oauth2") kinds.add("oauth2");
      else if (type === "basic" || (type === "http" && scheme.scheme === "basic"))
        kinds.add("basic");
      else if (type === "http" && scheme.scheme === "bearer") kinds.add("bearer");
      else kinds.add("unsupported");
    }
  }
  return [...kinds].sort();
}

type ExactAuth =
  | { kind: "none" }
  | { kind: "bearer" }
  | { kind: "api_key"; name: string }
  | { kind: "oauth2"; authorization_url: string; token_url: string; scopes: string[] };
/** A flattened auth classification is never authority to execute. Admit only
 * one unambiguous supported requirement; leave all other schemes review-only. */
function exactAuth(root: Obj, operation: Obj, swagger: boolean): ExactAuth | null {
  const security = securityRequirements(root, operation);
  if (!Array.isArray(security)) return null;
  if (!security.length) return { kind: "none" };
  if (security.length !== 1) return null;
  const requirements = Object.entries(obj(security[0]));
  if (!requirements.length) return { kind: "none" };
  if (requirements.length !== 1) return null;
  const [name, scopes] = requirements[0]!;
  if (!Array.isArray(scopes)) return null;
  const schemes = obj(
    swagger ? (root.securityDefinitions ?? {}) : (obj(root.components ?? {}).securitySchemes ?? {})
  );
  if (!Object.hasOwn(schemes, name)) return null;
  const scheme = dereference(root, schemes[name]);
  if (scheme.type === "oauth2" && !swagger) {
    // OAuth is executable only through an independently operator-registered
    // profile, never through an endpoint or token supplied by a draft.
    if (!isObject(scheme.flows) || !isObject(scheme.flows.authorizationCode)) return null;
    const flow = scheme.flows.authorizationCode;
    if (
      typeof flow.authorizationUrl !== "string" ||
      typeof flow.tokenUrl !== "string" ||
      !isObject(flow.scopes) ||
      scopes.length > 32 ||
      new Set(scopes).size !== scopes.length ||
      scopes.some(
        (scope: unknown) =>
          typeof scope !== "string" ||
          !/^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/u.test(scope) ||
          !Object.hasOwn(flow.scopes as Obj, scope)
      )
    )
      return null;
    try {
      baseUrl(flow.authorizationUrl);
      baseUrl(flow.tokenUrl);
      return {
        kind: "oauth2",
        authorization_url: new URL(flow.authorizationUrl).href,
        token_url: new URL(flow.tokenUrl).href,
        scopes: (scopes as string[]).sort()
      };
    } catch {
      return null;
    }
  }
  if (scopes.length !== 0) return null;
  if (scheme.type === "http" && scheme.scheme === "bearer") return { kind: "bearer" };
  if (scheme.type === "apiKey" && scheme.in === "header" && typeof scheme.name === "string") {
    const header = scheme.name.toLowerCase();
    if (
      /^(?:x-api-key|api-key|x-auth-token|x-access-token|x-[a-z0-9-]{1,40}-api-key)$/u.test(header)
    )
      return { kind: "api_key", name: header };
  }
  return null;
}

export type CustomConnectorDraftInput = {
  connectorId: string;
  baseUrl: string;
  document: string;
};

/** Compile uploaded JSON into a deterministic, inert, review-only proposal.
 * No document text, credentials, examples, remote references, executable code,
 * or automatic network destinations are imported into the runtime.
 * The supported subset is deliberately explicit; other operations are skipped.
 */
export function compileCustomConnectorDraft(input: CustomConnectorDraftInput) {
  return compile(input);
}

// Keep diagnostics outside the stored draft, its receipt and portable packages.
// Preview and save share one parser and the same decision about partial imports.
export function previewCustomConnectorDraft(input: CustomConnectorDraftInput) {
  const issues: Array<ReturnType<typeof compatibilityIssue>> = [];
  const draft = compile(input, issues);
  const recordReaders = draft.skipped.length
    ? []
    : draft.operations.flatMap((op) => {
        const reader = findRecordReader(draft.base_url, draft.operations, op);
        return reader
          ? [{ operation_id: op.id, read_operation_id: reader.id, parameter: reader.parameter }]
          : [];
      });
  return {
    ...draft,
    ...(recordReaders.length ? { record_readers: recordReaders } : {}),
    compatibility: { can_save: !connectorImportError(draft), issues }
  };
}

// A small document can repeat the same local reference in hundreds of fields.
// Count each use, including array items, before materializing any model tools.
function choiceBytes(shape: BodyShape): number {
  if (shape.type === "object")
    return shape.fields.reduce((sum, item) => sum + choiceBytes(item), 0);
  if (shape.type === "array") return choiceBytes(shape.items);
  return shape.enum ? Buffer.byteLength(JSON.stringify(shape.enum)) : 0;
}

const pathFields = new Set<string>(["parameters", "servers", "description", "summary", ...methods]);
const unsupportedMethods = new Set(["head", "options", "trace", "connect"]);

function compile(
  input: CustomConnectorDraftInput,
  issues?: Array<ReturnType<typeof compatibilityIssue>>
) {
  if (
    !identifier.test(input.connectorId) ||
    ["builder", "preview"].includes(input.connectorId.toLowerCase()) ||
    typeof input.baseUrl !== "string" ||
    typeof input.document !== "string" ||
    Buffer.byteLength(input.document) > 256_000
  )
    throw Error("CUSTOM_DRAFT_INPUT_INVALID");
  const selectedBase = baseUrl(input.baseUrl);
  const root = obj(JSON.parse(input.document) as unknown);
  inspectJson(root);
  const swagger = root.swagger === "2.0";
  if (!swagger && !(typeof root.openapi === "string" && /^3\.[01]\.\d+$/u.test(root.openapi)))
    throw Error("CUSTOM_SPEC_VERSION_UNSUPPORTED");
  const paths = obj(root.paths);
  if (Object.keys(paths).length > 128) throw Error("CUSTOM_SPEC_COMPLEXITY_LIMIT");
  const operations: Array<{
    id: string;
    method: Method;
    path: string;
    parameters: Parameter[];
    body: ReturnType<typeof requestBody>;
    auth_kinds: Auth[];
    exact_auth: ExactAuth | null;
    record_readback?: RecordMapping;
    proposed_kind: "read" | "write";
    confirmation_required: true;
    enabled: false;
  }> = [];
  const mappings = new Map<string, { index: number; path: string | null; field: string }>();
  const skipped: Array<{ operation_index: number; reason: string }> = [];
  let choiceBudget = 256_000;
  let count = 0;
  for (const [path, rawPath] of Object.entries(paths).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  )) {
    const pathItem = obj(rawPath);
    // Path-item references and inherited server overrides must not be silently ignored.
    if (Object.hasOwn(pathItem, "$ref")) throw Error("CUSTOM_PATH_ITEM_REFERENCE_UNSUPPORTED");
    const names = pathNames(path);
    const displayPath = names && diagnosticIdentifier(path) ? path : null;
    const pathField = displayPath ? "paths[" + JSON.stringify(displayPath) + "]" : "paths[*]";
    for (const method of methods) {
      if (!Object.hasOwn(pathItem, method)) continue;
      if (++count > 256) throw Error("CUSTOM_SPEC_COMPLEXITY_LIMIT");
      const operationField = pathField + "." + method;
      try {
        const operation = obj(pathItem[method], operationField);
        if (Object.hasOwn(operation, "$ref"))
          throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_REFERENCE", operationField + ".$ref");
        if (pathItem.servers !== undefined || operation.servers !== undefined)
          throw new ConnectorFieldError(
            "CUSTOM_OPERATION_SERVER_OVERRIDE",
            (pathItem.servers !== undefined ? pathField : operationField) + ".servers"
          );
        if (!names) throw new ConnectorFieldError("CUSTOM_UNSUPPORTED_PATH", pathField);
        const params = parameters(root, pathItem.parameters, swagger, pathField + ".parameters");
        for (const [key, value] of parameters(
          root,
          operation.parameters,
          swagger,
          operationField + ".parameters"
        ))
          params.set(key, value);
        const values = [...params.values()].sort((a, b) => {
          const left = a.location + ":" + a.name,
            right = b.location + ":" + b.name;
          return left < right ? -1 : left > right ? 1 : 0;
        });
        if (
          values.filter((item) => item.location === "path").length !== names.length ||
          names.some((name) => !params.has("path:" + name))
        )
          throw new ConnectorFieldError(
            "CUSTOM_UNSUPPORTED_PARAMETER",
            operationField + ".parameters"
          );
        const body = requestBody(root, pathItem, operation, swagger, pathField, operationField);
        if (method === "get" && body !== null)
          throw new ConnectorFieldError(
            "CUSTOM_UNSUPPORTED_BODY",
            operationField + (swagger ? ".parameters" : ".requestBody")
          );
        const securityField =
          operation.security === undefined ? "security" : operationField + ".security";
        const kinds = authKinds(root, operation, swagger, securityField);
        const auth = exactAuth(root, operation, swagger);
        const bytes = [...values, ...(body?.fields ?? [])].reduce(
          (sum, item) => sum + choiceBytes(item),
          0
        );
        if (bytes > 16_384 || bytes > choiceBudget)
          throw new ConnectorFieldError("CUSTOM_ENUM_EXPANSION_LIMIT", operationField);
        choiceBudget -= bytes;
        const id = "op_" + digest(method + " " + path).slice(0, 24);
        const binding = recordMapping(operation["x-kosmora-readback"]);
        if (Object.hasOwn(operation, "x-kosmora-readback")) {
          const field = operationField + ".x-kosmora-readback";
          if (method !== "post" || !binding || !auth || !body || values.length)
            throw new ConnectorFieldError("CUSTOM_RECORD_MAPPING_INVALID", field);
          mappings.set(id, { index: count, path: displayPath, field });
        }
        if (!auth)
          issues?.push(
            compatibilityIssue(
              count,
              method.toUpperCase(),
              displayPath,
              securityField,
              "CUSTOM_AUTH_REQUIREMENT_UNSUPPORTED"
            )
          );
        operations.push({
          id,
          ...(binding ? { record_readback: binding } : {}),
          method: method.toUpperCase() as Method,
          path,
          parameters: values,
          body,
          auth_kinds: kinds,
          exact_auth: auth,
          proposed_kind: method === "get" ? "read" : "write",
          confirmation_required: true,
          enabled: false
        });
      } catch (error) {
        const reason =
          error instanceof ConnectorFieldError ? error.message : "CUSTOM_UNSUPPORTED_OPERATION";
        const field =
          error instanceof ConnectorFieldError && error.field ? error.field : operationField;
        skipped.push({ operation_index: count, reason });
        issues?.push(compatibilityIssue(count, method.toUpperCase(), displayPath, field, reason));
      }
    }
    // Do not mistake unsupported methods for successful imports.
    for (const method of Object.keys(pathItem).sort()) {
      if (pathFields.has(method) || method.startsWith("x-")) continue;
      if (++count > 256) throw Error("CUSTOM_SPEC_COMPLEXITY_LIMIT");
      const reason = "CUSTOM_UNSUPPORTED_METHOD";
      skipped.push({ operation_index: count, reason });
      const known = unsupportedMethods.has(method);
      issues?.push(
        compatibilityIssue(
          count,
          known ? method.toUpperCase() : "?",
          displayPath,
          known ? pathField + "." + method : pathField,
          reason
        )
      );
    }
  }
  // Resolve only after all paths are known. A stale package or ambiguous route
  // must never silently discard the owner's readback rule and save a write.
  const resolved = operations.filter((op) => {
    const info = mappings.get(op.id);
    if (!info) return true;
    const match = findRecordReader(selectedBase, operations, op);
    if (match && match.parameter === op.record_readback?.parameter) return true;
    const reason = "CUSTOM_RECORD_READER_MISSING";
    skipped.push({ operation_index: info.index, reason });
    issues?.push(compatibilityIssue(info.index, op.method, info.path, info.field, reason));
    return false;
  });
  skipped.sort((a, b) => a.operation_index - b.operation_index);
  const draft = {
    format: "kosmora.custom-connector-draft.v1",
    connector_id: input.connectorId,
    base_url: selectedBase,
    source_format: swagger ? "swagger-2-json" : "openapi-3-json",
    source_sha256: digest(input.document),
    operations: resolved,
    skipped,
    review_required: true,
    destination_verified: false,
    credentials_imported: false,
    transport_wired: false,
    execution_enabled: false
  };
  return { ...draft, draft_sha256: digest(JSON.stringify(draft)) };
}
