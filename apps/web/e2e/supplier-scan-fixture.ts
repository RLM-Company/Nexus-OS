import { zipSync } from "fflate";
import { expect, type Page, type APIRequestContext } from "@playwright/test";

function rasterPdf(image: Buffer, withBlankPage: boolean) {
  const stream = "q 720 0 0 200 0 0 cm /Im0 Do Q";
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from(
      `<< /Type /Pages /Kids [3 0 R${withBlankPage ? " 6 0 R" : ""}] /Count ${withBlankPage ? 2 : 1} >>`
    ),
    Buffer.from(
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 200] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>"
    ),
    Buffer.concat([
      Buffer.from(
        "<< /Type /XObject /Subtype /Image /Width 1440 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
          image.length +
          " >>\nstream\n"
      ),
      image,
      Buffer.from("\nendstream")
    ]),
    Buffer.from("<< /Length " + stream.length + " >>\nstream\n" + stream + "\nendstream")
  ];
  if (withBlankPage)
    objects.push(
      Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 720 200] /Contents 7 0 R >>"),
      Buffer.from("<< /Length 0 >>\nstream\nendstream")
    );
  const pieces = [Buffer.from("%PDF-1.4\n")];
  let offset = pieces[0]!.length;
  const xref = ["0000000000 65535 f "];
  for (const [index, object] of objects.entries()) {
    xref.push(String(offset).padStart(10, "0") + " 00000 n ");
    const part = Buffer.concat([
      Buffer.from(index + 1 + " 0 obj\n"),
      object,
      Buffer.from("\nendobj\n")
    ]);
    pieces.push(part);
    offset += part.length;
  }
  pieces.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n${xref.join("\n")}\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`
    )
  );
  return Buffer.concat(pieces);
}

export async function indexSupplierScan(
  page: Page,
  request: APIRequestContext,
  projectId: string,
  withBlankPage = false
) {
  await page.goto("/?project=" + projectId + "&surface=files");
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1440;
    canvas.height = 400;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "white";
    context.fillRect(0, 0, 1440, 400);
    context.fillStyle = "black";
    context.font = "56px Arial";
    context.fillText("Поставщик: Альфа", 55, 110);
    context.fillText("Артикул: 00123", 55, 215);
    context.fillText("Условие: включая доставку", 55, 320);
    return canvas.toDataURL("image/jpeg", 0.95).split(",")[1]!;
  });
  const pdf = rasterPdf(Buffer.from(jpeg, "base64"), withBlankPage);
  const broken = "bad.txt";
  const inner = zipSync({ "скан.pdf": pdf });
  const zip = Buffer.from(
    zipSync({ [broken]: Buffer.from("corrupt selected member"), "пакет.zip": inner }, { level: 0 })
  );
  const flip = 30 + Buffer.byteLength(broken);
  zip[flip] = zip[flip]! ^ 1;
  const library = page.getByRole("region", { name: "Библиотека проекта", exact: true });
  await library.locator('input[type="file"]').setInputFiles({
    name: "Поставщики.zip",
    mimeType: "application/zip",
    buffer: zip
  });
  const queue = library.getByRole("region", { name: "Результаты загрузки" });
  await expect(queue.locator('li[data-upload-state="failed"]')).toContainText(broken);
  await expect(queue.locator('li[data-upload-state="ready"]')).toContainText(
    "пакет.zip › скан.pdf",
    { timeout: 60_000 }
  );
  const path = `/api/v1/projects/${projectId}/document-library`;
  const result = (await (await request.get(path)).json()) as {
    files: {
      id: string;
      name: string;
      updated_at: string;
      status: string;
      bytes: number;
      pdf_pages: number;
      chunks: number;
    }[];
  };
  expect(result.files).toHaveLength(1);
  const [saved] = result.files;
  expect(saved).toMatchObject({
    name: "пакет.zip › скан.pdf",
    status: "ready",
    bytes: pdf.length,
    pdf_pages: withBlankPage ? 2 : 1
  });
  expect(await (await request.get(path + "/" + saved!.id + "/download")).body()).toEqual(pdf);
  return { saved: saved!, pdf, zip, sourceUrl: path + "/" + saved!.id };
}
