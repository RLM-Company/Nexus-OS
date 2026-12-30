import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import {
  executeCustomHttpsRequest,
  usableVersion
} from "../src/integrations/custom-connector-https.js";

const wire = vi.hoisted(() => ({ request: vi.fn(), lookup: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup: wire.lookup }));
vi.mock("node:https", () => ({ request: wire.request }));

function respond(status: number, etag?: string, additional: string[] = []) {
  wire.lookup.mockResolvedValueOnce([{ address: "93.184.216.34", family: 4 }]);
  wire.request.mockImplementationOnce((_options: unknown, reply: (response: Readable) => void) =>
    Object.assign(new EventEmitter(), {
      end: () => {
        const source = Readable.from([Buffer.from('{"id":123}')]);
        reply(
          Object.assign(source, {
            statusCode: status,
            headersDistinct: etag ? { etag: [etag, ...additional] } : {},
            headers: {
              "content-type": status === 412 ? "text/plain" : "application/json",
              etag
            }
          })
        );
      }
    })
  );
}
const input = {
  plan: {
    url: "https://api.example.com/orders/123",
    method: "GET" as const,
    operation_id: "op_test",
    confirmation_required: true as const
  },
  approvedBaseUrl: "https://api.example.com",
  credential: { kind: "none" as const },
  signal: new AbortController().signal,
  assertActive: () => {}
};

it("uses the strong server ETag on a conditional update and never retries a 412", async () => {
  vi.clearAllMocks();
  respond(200, '"rev-42"');
  const record = await executeCustomHttpsRequest(input);
  expect(record.etag).toBe('"rev-42"');
  if (!record.etag) throw Error("Missing strong record version");
  expect(wire.request.mock.calls[0]![0]).not.toHaveProperty("headers.if-match");
  respond(412);
  const rejected = await executeCustomHttpsRequest({
    ...input,
    plan: { ...input.plan, method: "PATCH", body: '{"count":3}' },
    ifMatch: record.etag
  });
  expect(wire.request.mock.calls[1]![0]).toMatchObject({
    method: "PATCH",
    headers: { "if-match": '"rev-42"' }
  });
  expect(rejected).toEqual({ status: 412, body: null });
  expect(wire.request).toHaveBeenCalledTimes(2);
});

it("never relies on a normalized first header when multiple validators were sent", async () => {
  respond(200, '"first"', ['"second"']);
  const record = await executeCustomHttpsRequest(input);
  expect(record.status).toBe(200);
  expect(record).not.toHaveProperty("etag");
});

it("ignores weak versions, pending responses and credential echoes in version headers", async () => {
  for (const [status, tag] of [
    [200, 'W/"v2"'],
    [200, '"review-fixture"'],
    [202, '"v2"']
  ] as const) {
    respond(status, tag);
    const result = await executeCustomHttpsRequest({
      ...input,
      credential: { kind: "bearer", value: "review-fixture" }
    });
    expect(result).not.toHaveProperty("etag");
  }
});

it("rejects ambiguous validators and rejects conditions on non-update methods before DNS", async () => {
  vi.clearAllMocks();
  for (const value of [
    undefined,
    "*",
    '"a", "b"',
    'W/"a"',
    '"a"\r\n',
    '"' + "x".repeat(257) + '"'
  ]) {
    expect(usableVersion(value)).toBe(false);
    if (value !== undefined)
      await expect(
        executeCustomHttpsRequest({
          ...input,
          plan: { ...input.plan, method: "PUT" },
          ifMatch: value
        })
      ).rejects.toThrow("CUSTOM_VERSION_INVALID");
  }
  for (const method of ["GET", "POST", "DELETE"] as const) {
    await expect(
      executeCustomHttpsRequest({ ...input, plan: { ...input.plan, method }, ifMatch: '"v1"' })
    ).rejects.toThrow("CUSTOM_VERSION_INVALID");
  }
  expect(wire.lookup).not.toHaveBeenCalled();
  expect(wire.request).not.toHaveBeenCalled();
});
