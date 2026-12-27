import { expect, it } from "vitest";
import { importCurl } from "./curl-import";

it("keeps structure and required parameter names, discards example values, bearer and numeric ID", () => {
  const parsed = importCurl(
    "crm",
    [
      "curl 'https://service.example.com/v1/orders/651716?name=Alice&city=London'",
      "-H 'Authorization: Bearer private-fixture'",
      "-H 'Content-Type: application/json; charset=utf-8'",
      '-X PATCH --data-raw \'{"rows":[{"text":"Bob","qty":1729}],"done":true}\''
    ].join(" \\\r\n")
  );
  expect(parsed).toMatchObject({ method: "PATCH", path: "/v1/orders/{id}", auth: "bearer" });
  expect(JSON.stringify(parsed)).not.toMatch(/651716|Alice|London|private-fixture|Bob|1729/);
  expect(JSON.parse(parsed.template.document)).toMatchObject({
    components: { securitySchemes: { access: { type: "http", scheme: "bearer" } } },
    paths: {
      "/v1/orders/{id}": {
        patch: {
          parameters: [
            { name: "id", in: "path", required: true },
            { name: "name", in: "query", required: true },
            { name: "city", in: "query", required: true }
          ],
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  properties: {
                    rows: {
                      type: "array",
                      items: { properties: { text: { type: "string" }, qty: { type: "integer" } } }
                    },
                    done: { type: "boolean" }
                  }
                }
              }
            }
          }
        }
      }
    }
  });
});
it("recognizes the API key header and infers POST from inline JSON", () => {
  const parsed = importCurl(
    "items",
    'curl.exe --url "https://service.example.com/items" --header "X-API-Key: secret123" --json "{\\"customer\\":\\"Alice\\"}"'
  );
  expect(parsed).toMatchObject({ auth: "api_key", method: "POST" });
  expect(parsed.template.document).toContain("X-API-Key");
  expect(parsed.template.document).not.toMatch(/secret123|Alice/);
});
it("does not require authentication for a simple public query", () => {
  const result = importCurl("news", "curl https://service.example.com/posts");
  expect(result).toMatchObject({ auth: "none", method: "GET", path: "/posts" });
  expect(result.template.document).not.toContain("securitySchemes");
});
it("replaces nested identifiers while preserving explicit path parameters", () => {
  const parsed = importCurl(
    "store",
    "curl https://service.example.com/accounts/8843/teams/{id}/orders/123e4567-e89b-12d3-a456-426614174000"
  );
  expect(parsed.path).toBe("/accounts/{id2}/teams/{id}/orders/{id3}");
  expect(parsed.template.document).not.toMatch(/8843|123e4567/);
});
it.each([
  "curl https://service.example.com/items?private-fixture",
  "curl 'https://service.example.com/items?name=Alice&private-fixture'",
  "curl https://service.example.com/items/0123456789abcdef0123456789abcdef",
  "curl 'https://service.example.com/items?key=x\u0000'",
  "curl https://user:private-fixture@service.example.com/orders",
  "curl http://service.example.com/items",
  "curl https://service.example.com/../items",
  "curl https://service.example.com/sk-private-fixture",
  "curl https://service.example.com/items?api_key=private-fixture",
  "curl https://service.example.com/items?%74oken=private-fixture",
  "curl https://service.example.com/items?q=one&q=two",
  "curl -H 'Authorization: Basic private-fixture' https://service.example.com/items",
  "curl -H 'X-API-Key: one' -H 'Authorization: Bearer two' https://service.example.com/items",
  "curl -H 'Cookie: private-fixture' https://service.example.com/items",
  "curl -H 'Authorization: Bearer private-fixture https://service.example.com/items",
  "curl https://service.example.com/items --json @file",
  'curl https://service.example.com/items --json \'{"password":"private-fixture"}\'',
  "curl https://service.example.com/items --json '{\"items\":[]}'",
  "curl https://service.example.com/items --data-raw '{\"a\":3}'",
  "curl https://service.example.com/items --json '{\"x\":1}' --json '{\"y\":2}'",
  "curl https://service.example.com/items --request GET --json '{\"x\":1}'",
  "curl https://service.example.com/items --location",
  "curl --config @file https://service.example.com/items",
  "curl https://service.example.com/items && echo never",
  "curl https://service.example.com/items\ncurl https://other.example.com/items",
  'curl "https://service.example.com/items/$(echo never)"',
  "curl https://service.example.com/items https://other.example.com/items"
])("rejects unsupported syntax without echoing user content (%#)", (command) => {
  expect(() => importCurl("orders", command)).toThrow();
  expect(() => importCurl("orders", command)).not.toThrow(/private-fixture/);
});
