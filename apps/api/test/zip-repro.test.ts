import { loadServerConfig } from "@cosmora/config";
import { DocumentLibraryStore, ProjectStore, openDatabase, runMigrations } from "@cosmora/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { zipSync, unzipSync } from "fflate";

describe("ZIP document library upload reproduction", () => {
  const config = loadServerConfig({ NODE_ENV: "test", MOCK_PROVIDER_MODE: "success" });
  let database: ReturnType<typeof openDatabase>;
  let app: ReturnType<typeof buildApp>;
  let path: string;
  let store: DocumentLibraryStore;
  let projectId: string;

  beforeEach(async () => {
    database = openDatabase(":memory:");
    await runMigrations(database);
    const projects = new ProjectStore(database.sqlite);
    const project = projects.createProject("Документы ZIP", "zip-test-project");
    projectId = project.project.id;
    path = `/api/v1/projects/${projectId}/document-library`;
    store = new DocumentLibraryStore(database.sqlite);
    app = buildApp({
      config,
      database,
      projectStore: projects,
      documentLibrary: store
    });
  });

  afterEach(async () => {
    await app.close();
    database.close();
  });

  it("HTTP POST accepts PDF from ZIP with name 'contract › scan.pdf'", async () => {
    const jpeg = Buffer.alloc(30_000);
    for (let i = 0; i < jpeg.length; i++) jpeg[i] = (i * 7 + 13) % 256;

    const pdfBytes = Buffer.concat([
      Buffer.from("%PDF-1.4\n"),
      Buffer.from("<< /Type /Catalog /Pages 2 0 R >>\n"),
      Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>\n"),
      Buffer.from(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 200] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\n"
      ),
      Buffer.concat([
        Buffer.from(
          "<< /Type /XObject /Subtype /Image /Width 1200 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
            jpeg.length +
            " >>\nstream\n"
        ),
        jpeg,
        Buffer.from("\nendstream\n")
      ]),
      Buffer.from("<< /Length 50 >>\nstream\nq 600 0 0 200 0 0 cm /Im0 Do Q\nendstream\n")
    ]);

    const zipBytes = zipSync({ "contract/scan.pdf": pdfBytes });
    const entries = unzipSync(zipBytes);
    const pdfRead = entries["contract/scan.pdf"];
    expect(pdfRead).toBeDefined();

    const payload = Buffer.from(pdfRead);
    const label = "contract › scan.pdf";
    const encoded = encodeURIComponent(label);

    const staged = await app.inject({
      method: "POST",
      url: path,
      headers: {
        "content-type": "application/octet-stream",
        "x-kosmora-file-name": encoded
      },
      payload
    });

    const body = staged.json<{ error: { code: string; message?: string } }>();
    console.log("HTTP status:", staged.statusCode, "body:", JSON.stringify(body));
    expect(staged.statusCode).toBe(201, "Expected 201 but got " + staged.statusCode + " body=" + JSON.stringify(body));
  });

  it("HTTP POST accepts simple name 'scan.pdf'", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\nfixture");
    const staged = await app.inject({
      method: "POST",
      url: path,
      headers: {
        "content-type": "application/octet-stream",
        "x-kosmora-file-name": encodeURIComponent("scan.pdf")
      },
      payload: pdfBytes
    });
    expect(staged.statusCode).toBe(201);
  });

  it("HTTP POST rejects invalid filename", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\nfixture");
    const staged = await app.inject({
      method: "POST",
      url: path,
      headers: {
        "content-type": "application/octet-stream",
        "x-kosmora-file-name": encodeURIComponent("bad/name.pdf")
      },
      payload: pdfBytes
    });
    expect(staged.statusCode).toBe(400);
  });
});
