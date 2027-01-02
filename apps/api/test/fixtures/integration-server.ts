import { IdentityStore, openDatabase, runMigrations } from "@cosmora/db";
import { createHash } from "node:crypto";
import { MediaFileStore } from "../../src/media/media-store.js";
import { pcmWav } from "./media.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Keep inherited local credentials and provider registries out of this fixture.
for (const key of Object.keys(process.env))
  if (key.startsWith("KOSMORA_INTEGRATION_")) delete process.env[key];
for (const key of [
  "MODEL_API_KEY",
  "MODEL_BASE_URL",
  "MODEL_REGISTRY_PATH",
  "KOSMORA_SEMANTIC_MODEL_DIR",
  "DOCUMENT_READER_URL",
  "DOCUMENT_READER_TOKEN_FILE",
  "DOCUMENT_READER_IMAGE",
  "GITHUB_TOKEN",
  "GITHUB_API_TOKEN",
  "KOSMORA_SERVICE_CONNECTIONS_JSON",
  "KOSMORA_MCP_TOOLS_JSON",
  "KOSMORA_MEDIA_OPENAI_API_KEY",
  "KOSMORA_MEDIA_USE_CHAT_CREDENTIAL",
  "KOSMORA_MEDIA_ELEVENLABS_API_KEY",
  "KOSMORA_MEDIA_GOOGLE_VIDEO_ACCESS_TOKEN"
]) {
  delete process.env[key];
}
const media = mkdtempSync(join(tmpdir(), "nexus-e2e-media-"));
process.on("exit", () => rmSync(media, { recursive: true, force: true }));
process.env.KOSMORA_MEDIA_DIR = media;
process.env.KOSMORA_MEDIA_PAID_ENABLED = "false";
if (process.env.KOSMORA_STUDIO_HTTP_IMAGE_FIXTURE === "1") {
  const { installStudioImageTransport } = await import("./studio-image-transport.js");
  installStudioImageTransport();
  delete process.env.KOSMORA_MEDIA_BASE_URL;
  process.env.KOSMORA_MEDIA_OPENAI_API_KEY = "local-image-transport-fixture";
  process.env.KOSMORA_MEDIA_PAID_ENABLED = "true";
}
process.env.MODEL_PROVIDER = "mock";
process.env.MODEL_PROVIDER_ID = "mock";
process.env.MODEL_NAME = "manager";
// Documents acceptance uses only the local mock transport and TXT extraction.
process.env.KOSMORA_DOCUMENTS_V2_ENABLED = "true";
process.env.KOSMORA_DOCUMENTS_V2_GENERATION_ENABLED = "true";
// A separate synthetic owner may import a completed recording through the real HTTP route.
const fixtureOwner = "e2e-chat-owner-b";
const testDatabase = process.env.DATABASE_URL;
if (testDatabase && /^file:\.\/data\/e2e-b0\.1-\d+-\d+\.db$/u.test(testDatabase)) {
  // Organization invitations require a registered account in addition to the
  // separate request identity provided by the browser test server.
  const database = openDatabase(testDatabase);
  try {
    await runMigrations(database);
    new IdentityStore(database.sqlite).registerActor(fixtureOwner, fixtureOwner, "owner");
  } finally {
    database.close();
  }
}
const recordings = new MediaFileStore(media);
const recording = recordings.create(fixtureOwner, "transcription", {
  parameters: { audio_sha256: createHash("sha256").update(pcmWav()).digest("hex") }
});
recordings.transition(recording.id, fixtureOwner, "running");
recordings.completeTranscript(
  recording.id,
  fixtureOwner,
  "Фикстура записи: согласовано сверить смету.",
  "reconciled"
);
await import("./e2e-server.js");
