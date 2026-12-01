import { expect, it, vi } from "vitest";
import { requestPublicMcp } from "../src/mcp-transport.js";

const dns = vi.hoisted(() => ({
  lookup: vi.fn<() => Promise<{ address: string; family: number }[]>>()
}));
vi.mock("node:dns/promises", () => dns);

it("refuses a public MCP name when the DNS answer includes a private address", async () => {
  dns.lookup.mockResolvedValueOnce([
    { address: "93.184.215.14", family: 4 },
    { address: "127.0.0.1", family: 4 }
  ]);
  await expect(
    requestPublicMcp(new URL("https://mcp.example.org/mcp"), {
      method: "POST",
      redirect: "error",
      body: "{}"
    })
  ).rejects.toThrow("NETWORK_DENIED");
});

it("requires redirect refusal before MCP DNS lookup", async () => {
  dns.lookup.mockClear();
  await expect(
    requestPublicMcp(new URL("https://mcp.example.org/mcp"), {
      method: "POST",
      redirect: "follow",
      body: "{}"
    })
  ).rejects.toThrow("MCP_NETWORK_DENIED");
  expect(dns.lookup).not.toHaveBeenCalled();
});
