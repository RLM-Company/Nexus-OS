import { describe, expect, it } from "vitest";
import { githubTemplate, gitlabTemplate, serviceTemplate } from "./quick-api";

type Spec = {
  paths: Record<
    string,
    Record<
      string,
      {
        parameters: { schema: { type: string } }[];
        requestBody: { content: { "application/json": { schema: { required: string[] } } } };
      }
    >
  >;
  security?: unknown;
  components: { securitySchemes: { access: { scheme?: string } } };
};
function parse(document: string) {
  return JSON.parse(document) as Spec;
}
describe("GitLab.com project profiles", () => {
  it.each(["public", "read", "write"] as const)(
    "pins %s routes and credentials to one project",
    (access) => {
      const template = gitlabTemplate(" 42 ", access);
      expect(template.connectorId).toBe("gl-42");
      expect(template.baseUrl).toBe("https://gitlab.com/api/v4/projects/42");
      const doc = parse(template.document);
      expect(doc.security).toEqual(access === "public" ? undefined : [{ access: [] }]);
      const verbs = Object.values(doc.paths).flatMap((item) => Object.keys(item));
      expect(verbs.filter((v) => v === "get")).toHaveLength(8);
      expect(verbs.filter((v) => v !== "get").sort()).toEqual(
        access === "write" ? ["post", "post", "put"] : []
      );
      if (access === "write") {
        expect(
          doc.paths["/issues"]!.post!.requestBody.content["application/json"].schema
        ).toMatchObject({
          properties: { assignee_ids: { type: "array", items: { type: "integer" } } },
          required: ["title"]
        });
      }
    }
  );
  it("only accepts canonical positive numeric project IDs", () => {
    for (const id of [
      "",
      "0",
      "01",
      "-1",
      "1.2",
      "42?x=1",
      "../42",
      "42/members",
      "team/name",
      "9007199254740992"
    ])
      expect(() => gitlabTemplate(id, "public")).toThrow();
  });
});
describe("GitHub repository profiles", () => {
  it.each(["public", "read", "write"] as const)(
    "limits %s actions to the selected repository",
    (access) => {
      const profile = githubTemplate("https://github.com/acme/demo.git", access, "docs/guide");
      expect(profile.baseUrl).toBe("https://api.github.com/repos/acme/demo");
      const { paths, security, components } = parse(profile.document);
      const verbs = Object.values(paths).flatMap((item) => Object.keys(item));
      expect(verbs.filter((v) => v === "get")).toHaveLength(18);
      expect(verbs.filter((v) => v !== "get")).toHaveLength(access === "write" ? 13 : 0);
      expect(paths["/contents/guide/{file}"]).toBeUndefined();
      expect(paths["/contents/docs/guide/{file}"]!.get).toBeDefined();
      if (access === "public") expect(security).toBeUndefined();
      else expect(components.securitySchemes.access.scheme).toBe("bearer");
      if (access === "write") {
        const required = (path: string, method: string) =>
          paths[path]![method]!.requestBody.content["application/json"].schema.required;
        expect(required("/pulls/{pull_number}/merge", "put")).toContain("sha");
        expect(required("/pulls", "post")).toContain("draft");
        expect(required("/contents/docs/guide/{file}", "put")).toContain("branch");
        for (const action of [paths["/issues"]!.post!, paths["/issues/{issue_number}"]!.patch!]) {
          expect(action.requestBody.content["application/json"].schema).toMatchObject({
            properties: {
              labels: { type: "array", items: { type: "string" } },
              assignees: { type: "array", items: { type: "string" } }
            }
          });
        }
        expect(required("/issues", "post")).toEqual(["title"]);
      }
    }
  );
  it("separates similar repository names and folder presets", () => {
    const id = (r: string, f = "") => githubTemplate(r, "read", f).connectorId;
    expect(id("a-b/c")).not.toBe(id("a/b-c"));
    expect(id("a/b", "docs")).not.toBe(id("a/b"));
    expect(id("A/b")).toBe(id("a/B"));
    expect(id("a/" + "b".repeat(100))).toMatch(/^[a-z][a-z0-9_-]{1,63}$/u);
  });
  it("blocks repository and folder escapes", () => {
    for (const r of ["a/..", "a/b/c", "https://evil.example/a/b", "a/b?key=x", "a/b%2fc"])
      expect(() => githubTemplate(r, "write")).toThrow();
    for (const f of ["../out", "src//bad", "%2f", "./foo", "src/../other", "/root"])
      expect(() => githubTemplate("a/b", "read", f)).toThrow();
  });
});
describe("Custom API", () => {
  const url = "https://api.example.com/v1";
  const example = (body: string) =>
    serviceTemplate("crm", url, [{ method: "POST", path: "/orders", body }], "none").document;

  it("only sends inferred structure and makes each example field mandatory", () => {
    const doc = example(
      '{"customer":{"name":"private-value"},"items":[{"sku":"private-item","qty":372,"tax":2.37}],"paid":true}'
    );
    expect(doc).not.toMatch(/private-|372|2\.37/);
    expect(
      parse(doc).paths["/orders"]!.post!.requestBody.content["application/json"].schema
    ).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["customer", "items", "paid"],
      properties: {
        customer: {
          type: "object",
          additionalProperties: false,
          required: ["name"],
          properties: { name: { type: "string" } }
        },
        items: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["qty", "sku", "tax"],
            properties: {
              qty: { type: "integer" },
              sku: { type: "string" },
              tax: { type: "number" }
            }
          }
        },
        paid: { type: "boolean" }
      }
    });
  });
  it("rejects ambiguous examples and nested credentials without quoting the input", () => {
    for (const raw of [
      "{",
      "{}",
      '{"x":null}',
      '{"items":[]}',
      '{"a":[1,2]}',
      '{"a":[[1]]}',
      '{"a":{"__proto__":1}}',
      '{"x":1e999}',
      '{"id":99999999999999999999}',
      '{"x":[{"api_key":"private-fixture"}]}',
      '{"x":{"password":"private-fixture"}}',
      '{"x":'.repeat(8) + "1" + "}".repeat(8)
    ]) {
      expect(() => example(raw)).toThrow(/^(?!.*private-fixture).+/);
    }
  });
  it("supports typed JSON lists while keeping query parameters scalar", () => {
    const action = { method: "POST", path: "/orders" };
    const doc = parse(
      serviceTemplate(
        "crm",
        url,
        [{ ...action, body: "ids:integer[]!, labels:string[], weights:number[], flags:boolean[]" }],
        "none"
      ).document
    );
    expect(
      doc.paths["/orders"]!.post!.requestBody.content["application/json"].schema
    ).toMatchObject({
      required: ["ids"],
      properties: {
        ids: { type: "array", items: { type: "integer" } },
        labels: { type: "array", items: { type: "string" } },
        weights: { type: "array", items: { type: "number" } },
        flags: { type: "array", items: { type: "boolean" } }
      }
    });
    for (const body of [
      "ids[]",
      "ids:integer[][]",
      "ids:number![]",
      "api_key:string[]",
      "ids,ids:integer[]"
    ])
      expect(() => serviceTemplate("crm", url, [{ ...action, body }], "none")).toThrow();
    expect(() =>
      serviceTemplate("crm", url, [{ ...action, query: "ids:integer[]" }], "none")
    ).toThrow(/JSON/);
  });
  it("combines related methods and types without including credentials", () => {
    const doc = parse(
      serviceTemplate(
        "crm",
        url,
        [
          { method: "GET", path: "/contacts/{id}", query: "page:integer" },
          { method: "PATCH", path: "/contacts/{id}", body: "name!,active:boolean" }
        ],
        "api_key"
      ).document
    );
    const fields = doc.paths["/contacts/{id}"]!;
    expect(fields.get!.parameters[1]!.schema.type).toBe("integer");
    expect(fields.patch!.requestBody.content["application/json"].schema).toMatchObject({
      properties: { active: { type: "boolean" } },
      required: ["name"],
      additionalProperties: false
    });
    expect(doc.components.securitySchemes.access).toEqual({
      type: "apiKey",
      name: "Api-Key",
      in: "header"
    });
  });
  it("rejects ambiguous operations and credentials as parameters", () => {
    const action = { method: "PATCH", path: "/contacts/{id}" };
    expect(() => serviceTemplate("crm", url, [action, action], "none")).toThrow();
    for (const body of ["title,title", "authorization", "api_key", "__proto__", "value:array"])
      expect(() => serviceTemplate("crm", url, [{ ...action, body }], "bearer")).toThrow();
    for (const path of ["/../admin", "/a/{id}/{id}", "//other.com", "/users?q=test"])
      expect(() => serviceTemplate("crm", url, [{ ...action, path }], "none")).toThrow();
    for (const invalid of [
      "http://example.com",
      "https://user@example.com",
      "https://example.com/?token=x"
    ])
      expect(() => serviceTemplate("crm", invalid, [action], "none")).toThrow();
    expect(() => serviceTemplate("crm", url, [action], "api_key", "Host")).toThrow();
  });
});
