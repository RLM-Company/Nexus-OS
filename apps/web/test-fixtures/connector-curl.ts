// Synthetic cURL inputs for parser tests only. Never import these from client components.
export const curlSamples = {
  bearer: "-H 'Authorization: Bearer private-fixture'",
  jsonPost:
    'curl.exe --url "https://service.example.com/items" --header "X-API-Key: secret123" --json "{\\"customer\\":\\"Alice\\"}"',
  apiKeyHeader: "X-API-Key",
  basic: "curl -H 'Authorization: Basic private-fixture' https://service.example.com/items",
  multiple:
    "curl -H 'X-API-Key: one' -H 'Authorization: Bearer two' https://service.example.com/items",
  unclosed: "curl -H 'Authorization: Bearer private-fixture https://service.example.com/items"
};
