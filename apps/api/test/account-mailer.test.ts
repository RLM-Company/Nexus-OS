import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { sendWithLocalMta } from "../src/registration-routes.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({ ...(await original<object>()), spawn }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
const binary = "/usr/sbin/sendmail";
const from = "account@example.com";
const link = "https://kosmora.example/auth/confirm?token=fixture";
function mailer() {
  const child = Object.assign(new EventEmitter(), {
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() })
  });
  spawn.mockReturnValue(child);
  return child;
}
it.each(["verify", "reset", "email-change"] as const)(
  "isolates %s delivery from API secrets",
  async (purpose) => {
    vi.stubEnv("MODEL_API_KEY", "synthetic");
    const child = mailer();
    const sent = sendWithLocalMta(binary, from, purpose)("user+fixture@example.org", link);
    child.emit("close", 0);
    await sent;
    expect(spawn).toHaveBeenCalledWith(binary, ["-t", "-i"], {
      stdio: ["pipe", "ignore", "ignore"],
      env: { PATH: "/usr/sbin:/usr/bin:/sbin:/bin", LANG: "C.UTF-8" }
    });
    expect(child.stdin.end).toHaveBeenCalledWith(
      expect.stringContaining("To: user+fixture@example.org\r\n")
    );
    expect(child.stdin.end).toHaveBeenCalledWith(expect.stringContaining(link));
  }
);
it("refuses recipient lists and header syntax before launching delivery", async () => {
  for (const bad of [
    "alias,user@example.org",
    "<user@example.org>",
    "user@example.org\r\nCc: test",
    "user@example.org;"
  ]) {
    expect(() => sendWithLocalMta(binary, bad)).toThrow();
    await expect(sendWithLocalMta(binary, from)(bad, link)).rejects.toThrow("INVALID_RECIPIENT");
  }
  expect(spawn).not.toHaveBeenCalled();
});
it("reports a broken input pipe even if the delivery process exits successfully", async () => {
  const child = mailer();
  const sent = sendWithLocalMta(binary, from)("user@example.org", link);
  child.stdin.emit("error", Error("EPIPE"));
  child.emit("close", 0);
  await expect(sent).rejects.toThrow("MAIL_DELIVERY_FAILED");
  expect(spawn).toHaveBeenCalledTimes(1);
});
