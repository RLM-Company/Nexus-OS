import { describe, expect, it } from "vitest";
import { parseMediaJobListResponse } from "./media-job-response";

const job = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  kind: "image",
  status: "running",
  created_at: "2026-11-11T07:00:00.000Z",
  error_code: null,
  asset: null
};
describe("owner-scoped media history response validation", () => {
  it("accepts owned empty history and normal jobs", () => {
    expect(parseMediaJobListResponse({ items: [] })).toEqual([]);
    const items = [
      job,
      { ...job, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", kind: "video" },
      { ...job, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", kind: "sfx" },
      { ...job, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", kind: "music" }
    ];
    expect(parseMediaJobListResponse({ items })).toEqual(items);
  });

  it("accepts a completed image with valid metadata", () => {
    const done = {
      ...job,
      status: "done",
      asset: {
        mime: "image/png",
        extension: "png",
        bytes: 2000,
        width: 32,
        height: 32,
        sha256: "a".repeat(64)
      }
    };
    expect(parseMediaJobListResponse({ items: [done] })).toEqual([done]);
    const legacy = {
      ...done,
      asset: {
        mime: done.asset.mime,
        bytes: done.asset.bytes,
        width: done.asset.width,
        height: done.asset.height,
        sha256: done.asset.sha256
      }
    };
    expect(parseMediaJobListResponse({ items: [legacy] })).toEqual([legacy]);
  });

  it("rejects malformed HTTP 200 results rather than treating paid work as absent", () => {
    for (const response of [
      null,
      {},
      { items: null },
      { items: "not an array" },
      { items: [null] },
      { items: [{ ...job, id: "foreign-invalid-id" }] },
      { items: [job, { ...job, kind: "unsupported-kind" }] },
      { items: [{ ...job, status: "hidden" }] },
      { items: [{ ...job, client_request_id: 12 }] },
      { items: [job, job] },
      { items: [{ ...job, asset: "broken" }] },
      { items: [{ ...job, asset: { mime: "image/png", extension: "png", bytes: -1 } }] },
      { items: [{ ...job, asset: { mime: "image/png", extension: "../png", bytes: 42 } }] },
      {
        items: [
          { ...job, asset: { mime: "image/png", extension: "png", bytes: 42, sha256: "wrong" } }
        ]
      }
    ]) {
      expect(() => parseMediaJobListResponse(response)).toThrow();
    }
  });
});
