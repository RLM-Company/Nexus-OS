import { describe, expect, it } from "vitest";
import { GAME_MODEL_MAX_BYTES } from "@cosmora/contracts/game-project-v2";
import { importObjModel } from "./game-model-import";
import { parseObjLite } from "./game-3d-renderer";

const encoder = (text: string) => new TextEncoder().encode(text);

describe("bounded obj import into obj-lite", () => {
  it("converts a triangle model and passes the production parser", () => {
    const model = importObjModel("rover.obj", encoder("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"));
    expect(model.format).toBe("obj-lite");
    expect(model.name).toBe("rover.obj");
    const faces = parseObjLite(model.data);
    expect(faces).toHaveLength(1);
  });

  it("triangulates a quad as a fan and drops metadata lines", () => {
    const source = [
      "# comment",
      "o Rover",
      "usemtl body",
      "mtllib rover.mtl",
      "vn 0 0 1",
      "v 0 0 0",
      "v 1 0 0",
      "v 1 1 0",
      "v 0 1 0",
      "f 1/1 2/2 3/3 4/4"
    ].join("\n");
    const model = importObjModel("rover.obj", encoder(source));
    const faces = parseObjLite(model.data);
    expect(faces).toHaveLength(2);
    expect(model.data).not.toContain("usemtl");
    expect(model.data).not.toContain("vn");
  });

  it("rejects wrong names, oversized and binary payloads before parsing", () => {
    expect(() => importObjModel("rover.gltf", encoder("v 0 0 0"))).toThrow("MODEL_NAME_REJECTED");
    expect(() => importObjModel("../rover.obj", encoder("v 0 0 0"))).toThrow("MODEL_NAME_REJECTED");
    expect(() => importObjModel("rover.obj", new Uint8Array())).toThrow("MODEL_SIZE_REJECTED");
    expect(() => importObjModel("rover.obj", new Uint8Array(GAME_MODEL_MAX_BYTES + 1))).toThrow(
      "MODEL_SIZE_REJECTED"
    );
    expect(() => importObjModel("rover.obj", encoder("v 0 0 \u0000"))).toThrow(
      "MODEL_ENCODING_REJECTED"
    );
  });

  it("rejects malformed geometry: bad indices, relative indices, no faces", () => {
    expect(() => importObjModel("m.obj", encoder("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 9\n"))).toThrow(
      "MODEL_CONTENT_REJECTED"
    );
    expect(() =>
      importObjModel("m.obj", encoder("v 0 0 0\nv 1 0 0\nv 0 1 0\nf -1 -2 -3\n"))
    ).toThrow("MODEL_CONTENT_REJECTED");
    expect(() => importObjModel("m.obj", encoder("v 0 0 0\nv 1 0 0\n"))).toThrow(
      "MODEL_CONTENT_REJECTED"
    );
    expect(() =>
      importObjModel("m.obj", encoder("v 0 0 0\nv 0 0 0\nv 0 0 0\nf 1 2 3\n"))
    ).not.toThrow();
  });

  it("enforces the face limit before any project is touched", () => {
    const lines: string[] = ["v 0 0 0", "v 1 0 0", "v 0 1 0"];
    // 4097 distinct triangles would need 4097 faces; a single repeated face
    // pattern is enough because the limit counts faces, not uniqueness.
    lines.push("f 1 2 3");
    expect(() => importObjModel("m.obj", encoder(lines.join("\n")))).not.toThrow();
    const many: string[] = [];
    for (let i = 0; i < 4097; i += 1) many.push(`f 1 2 3`);
    expect(() =>
      importObjModel("m.obj", encoder(["v 0 0 0", "v 1 0 0", "v 0 1 0", ...many].join("\n")))
    ).toThrow("MODEL_LIMIT_REJECTED");
  });
});
