import { describe, expect, it } from "vitest";
import { githubTemplate, serviceTemplate } from "./quick-api";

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
      name: "X-API-Key",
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
