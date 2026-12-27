import { isDeepStrictEqual } from "node:util";
import type { CustomConnectorDraft } from "./custom-connector-store.js";

type Fields = Record<string, unknown>;
const object = (value: unknown): value is Fields =>
  !!value && typeof value === "object" && !Array.isArray(value);
const issueNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

// Only the repository-scoped GitHub Issues template has this response contract.
// In particular, never infer a follow-up URL from a response link or a Location.
const issuePath =
  /^https:\/\/api\.github\.com\/repos\/([a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+)\/issues(?:\/([1-9]\d*))?$/u;

export function githubCreationRead(draft: CustomConnectorDraft, operationId: string) {
  const post = draft.operations.find((op) => op.id === operationId);
  if (
    post?.method !== "POST" ||
    post.path !== "/issues" ||
    !issuePath.test(draft.base_url + "/issues")
  )
    return;
  const reads = draft.operations.filter(
    (op) => op.method === "GET" && /^\/issues\/\{[^/]+\}$/u.test(op.path)
  );
  const read = reads[0];
  if (reads.length !== 1 || !read || read.path !== "/issues/{issue_number}" || read.body) return;
  const parameter = read.parameters[0];
  if (
    read.parameters.length !== 1 ||
    parameter?.location !== "path" ||
    parameter.name !== "issue_number" ||
    (parameter.type !== "string" && parameter.type !== "integer")
  )
    return;
  return { id: read.id, numeric: parameter.type === "integer", parameter: "issue_number" as const };
}

export function checkedIssueNumber(url: string, status: number, response: unknown) {
  const match = issuePath.exec(url);
  if (
    !match ||
    !object(response) ||
    !issueNumber(response.number) ||
    Object.hasOwn(response, "pull_request") ||
    (match[2] ? status !== 200 || String(response.number) !== match[2] : status !== 201)
  )
    return;
  const repository = "https://api.github.com/repos/" + match[1];
  const expected = repository + "/issues/" + response.number;
  const html = "https://github.com/" + match[1] + "/issues/" + response.number;
  // GitHub may canonicalize the case of the owner or repository.
  const same = (value: unknown, target: string) =>
    typeof value === "string" && value.toLowerCase() === target.toLowerCase();
  if (
    !same(response.repository_url, repository) ||
    !same(response.url, expected) ||
    (Object.hasOwn(response, "html_url") && !same(response.html_url, html))
  )
    return;
  return response.number;
}

function sameField(key: string, wanted: unknown, actual: unknown) {
  if (key !== "labels" && key !== "assignees") return isDeepStrictEqual(wanted, actual);
  if (
    !Array.isArray(wanted) ||
    !Array.isArray(actual) ||
    !wanted.every((item) => typeof item === "string")
  )
    return false;
  const field = key === "labels" ? "name" : "login";
  const names = actual.map((item) => (object(item) ? item[field] : undefined));
  if (!names.every((item) => typeof item === "string")) return false;
  // Order and login casing are irrelevant, but duplicates and extra assignments matter.
  return isDeepStrictEqual(
    wanted.map((value: string) => value.toLowerCase()).sort(),
    names.map((value) => value.toLowerCase()).sort()
  );
}

export function compareGithubIssue(url: string, expected: Fields, status: number, actual: Fields) {
  // A non-canonical path must not fall through to generic JSON matching.
  if (!issuePath.test(url)) {
    if (
      /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/issues(?:\/[^/?#]*)?\/?(?:[?#].*)?$/iu.test(
        url
      )
    )
      return { state: "unavailable" as const };
    return;
  }
  const keys = Object.keys(expected);
  if (!keys.length || !checkedIssueNumber(url, status, actual))
    return { state: "unavailable" as const };
  const missing = keys.filter((key) => !Object.hasOwn(actual, key));
  const different = keys.filter(
    (key) => Object.hasOwn(actual, key) && !sameField(key, expected[key], actual[key])
  );
  const state =
    !missing.length && !different.length
      ? ("matching" as const)
      : missing.length === keys.length
        ? ("unavailable" as const)
        : missing.length + different.length < keys.length
          ? ("partial" as const)
          : ("different" as const);
  return { state, missing, different };
}

// Save only template field identifiers, never response values or arbitrary keys.
export function githubMismatchFields(url: string, fields: string[] | undefined) {
  return issuePath.test(url)
    ? fields?.filter((key) =>
        ["title", "body", "labels", "assignees", "state", "state_reason"].includes(key)
      )
    : undefined;
}
