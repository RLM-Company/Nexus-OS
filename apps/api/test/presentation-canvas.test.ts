import { describe, expect, it } from "vitest";
import { loadServerConfig } from "@cosmora/config";
import { presentationSlideOverflow } from "@cosmora/contracts/presentation-package";
import {
  CanvasArtifactStore,
  IdentityStore,
  openDatabase,
  PresentationStore,
  runMigrations
} from "@cosmora/db";
import { buildApp } from "../src/app.js";
import { BearerSessionIdentityResolver } from "../src/identity.js";
import { canvasSlides } from "../src/presentation-canvas.js";

describe("Canvas to slides", () => {
  it("keeps Unicode, source links and document sections inside PPTX bounds", () => {
    const long = "а".repeat(1259) + "🌌" + "б".repeat(1200);
    const citation = "Вывод [S1:E1](https://example.org/source)";
    const { slides } = canvasSlides({
      title: "Отчёт",
      format: "markdown",
      content: "# Данные\n" + long + "\n## Источники\n" + citation + "\nстрока".repeat(28)
    });
    expect(
      slides
        .slice(0, 2)
        .map((s) => s.body)
        .join("")
    ).toBe(long);
    expect(slides[2]!.title).toBe("Источники");
    expect(slides[2]!.body).toContain(citation);
    expect(
      slides.every((s) => presentationSlideOverflow(s).length === 0 && !s.body.includes("�"))
    ).toBe(true);
    expect(slides.flatMap((s) => s.body.split("\n")).filter((s) => s === "строка")).toHaveLength(
      28
    );
  });

  it("keeps a citation on the next slide and shortens the title only at a Unicode boundary", () => {
    const title = "т".repeat(159) + "🌌z";
    const link = "[S1:E1](https://example.org/" + "a".repeat(550) + ")";
    const { title: visible, slides } = canvasSlides({
      title,
      format: "markdown",
      content: "а".repeat(700) + " " + link
    });
    expect(visible).toBe("т".repeat(159));
    expect(slides[1]?.body).toEqual(link);
    expect(
      canvasSlides({ title: "Длинный\n\n\n\nотчёт", format: "text", content: "Строка" }).title
    ).toBe("Длинный отчёт");
  });

  it("rejects unsupported or oversized content instead of silently cutting the report", () => {
    const input = { title: "Текст", format: "text" as const, content: "строка\n".repeat(701) };
    expect(() => canvasSlides(input)).toThrow("LIMIT_EXCEEDED");
    expect(() => canvasSlides({ ...input, format: "html" })).toThrow("INVALID_DECK");
    expect(() => canvasSlides({ ...input, content: " \n" })).toThrow("INVALID_DECK");
  });

  it("uses an owner-scoped immutable receipt, preserves edits and never resurrects deleted decks", async () => {
    const db = openDatabase(":memory:");
    await runMigrations(db);
    const identity = new IdentityStore(db.sqlite);
    const session = (ownerId: string, actorId = ownerId) => {
      identity.registerActor(ownerId, actorId, ownerId === actorId ? "owner" : "agent");
      return (
        "Bearer " +
        identity.issueSession({ ownerId, actorId, assurance: "single_factor", ttlMs: 60_000 }).token
      );
    };
    const a = session("owner-a"),
      b = session("owner-b"),
      agent = session("owner-a", "agent-a");
    db.sqlite
      .prepare(
        "INSERT INTO projects(id,owner_id,title,status,created_at,updated_at) VALUES ('project','owner-a','T','ACTIVE','now','now')"
      )
      .run();
    const canvas = new CanvasArtifactStore(db.sqlite);
    const presentations = new PresentationStore(db.sqlite);
    const app = buildApp({
      config: loadServerConfig({ NODE_ENV: "test" }),
      database: db,
      identityStore: identity,
      identityResolver: new BearerSessionIdentityResolver(identity),
      canvasStore: canvas,
      presentationStore: presentations
    });
    try {
      const data = {
        title: "Отчёт",
        format: "markdown" as const,
        content: "# Первый\nТочная цифра 42\n## Второй\nИсточник & ссылка"
      };
      const { artifact, revision } = canvas.create("project", "owner-a", data)!;
      const ref = {
        project_id: "project",
        artifact_id: artifact.id,
        version: 1,
        sha256: revision.sha256
      };
      const send = (authorization = a, payload = ref) =>
        app.inject({
          url: "/api/v1/presentations/from-canvas",
          method: "POST",
          headers: { authorization, origin: "http://localhost:3000" },
          payload
        });
      expect((await send(b)).statusCode).toBe(404);
      expect((await send(agent)).statusCode).toBe(403);
      expect((await send(a, { ...ref, project_id: "outside" })).statusCode).toBe(404);
      expect((await send(a, { ...ref, sha256: "0".repeat(64) })).statusCode).toBe(409);
      expect(presentations.list("owner-a")).toHaveLength(0);
      const result = await send();
      expect(result.statusCode, result.body).toBe(200);
      const { id } = result.json<{ id: string }>();
      const deck = presentations.get("owner-a", id);
      expect(deck.work_source).toBeNull();
      expect(deck.canvas_source).toMatchObject({ ...ref, kind: "canvas", title: data.title });
      expect(deck.slides.map((s) => s.body)).toEqual(["Точная цифра 42", "Источник & ссылка"]);
      presentations.save("owner-a", id, 1, { ...deck, title: "Правка" });
      expect((await send()).json()).toMatchObject({ id, version: 2 });
      expect(presentations.get("owner-a", id).title).toBe("Правка");
      expect(presentations.list("owner-a")).toHaveLength(1);
      presentations.delete("owner-a", id, 2);
      expect((await send()).statusCode).toBe(410);
      const next = canvas.update("project", "owner-a", artifact.id, {
        ...data,
        baseVersion: 1,
        content: "Новый вывод"
      })!;
      expect((await send()).statusCode).toBe(409);
      expect((await send(a, { ...ref, version: 2, sha256: next.revision.sha256 })).statusCode).toBe(
        200
      );
      expect(presentations.list("owner-a")).toHaveLength(1);
      expect(presentations.list("owner-b")).toHaveLength(0);
    } finally {
      await app.close();
      db.close();
    }
  });
});
