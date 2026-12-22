import { describe, expect, it } from "vitest";
import { chatMaterials, website, localMaterial } from "./chat-tab-materials";
const answer = { id: "answer", role: "assistant", content: "", status: "completed" };
describe("chat side tabs", () => {
  it("only lists completed responses, extracts code and deduplicates source links", () => {
    const content = [
      "```ts",
      "const example = '[example](https://ignore.example)'",
      "```",
      "1. [Article](<https://news.example/>)",
      "[Duplicate](https://news.example)",
      "![tracker](https://tracker.example/)"
    ].join("\n");
    const result = chatMaterials(
      [
        { ...answer, content },
        { ...answer, id: "partial", status: "streaming", content: "partial" }
      ],
      []
    );
    expect(result.map((r) => r.kind)).toEqual(["text", "page", "text"]);
    expect(result[0]).toMatchObject({
      name: "Код 1.ts",
      text: content.split("\n")[1]
    });
    expect(result[1]).toMatchObject({ name: "Article", url: "https://news.example/" });
  });
  it("never treats extracted documents as editable originals", () => {
    const docs = chatMaterials([], [{ name: "sample.pdf", source_type: "pdf", content: "text" }]);
    expect(docs[0]).toMatchObject({ kind: "text", name: "sample.pdf.txt" });
    expect(docs[0]).not.toHaveProperty("draft");
  });
  it("does not confuse same-name replacements", () => {
    const file = { name: "sample.txt", content: "text" };
    const key = chatMaterials([], [file])[0]!.id;
    expect(chatMaterials([], [file])[0]?.id).toBe(key);
    expect(chatMaterials([], [{ ...file }])[0]?.id).not.toBe(key);
  });
  it("omits credentials, local addresses and active content", () => {
    for (const input of [
      "file:///tmp/hello",
      "javascript:alert(1)",
      "https://user:pass@example.org",
      "http://example.org",
      "https://localhost",
      "https://127.0.0.1",
      "https://server.local",
      "https://[::1]"
    ])
      expect(website(input)).toBeUndefined();
  });
  it("does not read oversized text into the editor", async () => {
    await expect(localMaterial(new File(["x".repeat(1000001)], "sample.txt"))).rejects.toThrow(
      "1 МБ"
    );
  });
});
