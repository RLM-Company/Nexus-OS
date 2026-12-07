import { describe, expect, it } from "vitest";
import {
  classifyProfileSaveFailure,
  profileSaveIntent,
  retryProfilePayload,
  shouldRetryProfileSave,
  type ProfileSettingsShape
} from "./profile-save-conflict";

type Prefs = ProfileSettingsShape & { version: number; display_name: string; user_gender: string };

const local: Prefs = {
  version: 3,
  display_name: "Анна",
  user_gender: "feminine"
};
const server: Prefs = {
  version: 4,
  display_name: "Анна",
  user_gender: "masculine"
};

describe("profile save conflict recovery", () => {
  it("replays a name change without reverting another session's gender change", () => {
    const intent = profileSaveIntent(local, { ...local, display_name: "Новое имя" });
    expect(intent).toEqual({ display_name: "Новое имя" });
    const saved = retryProfilePayload(server, intent);
    expect(saved).toEqual({ ...server, display_name: "Новое имя" });
  });
  it("treats 409 as a version conflict with one fresh-version retry", () => {
    const decision = classifyProfileSaveFailure(409, "Settings were updated elsewhere");
    expect(decision.retryWithFreshVersion).toBe(true);
    expect(decision.notice).toContain("актуальная версия");
  });

  it("does not retry other HTTP errors and keeps their notice", () => {
    expect(classifyProfileSaveFailure(400, "Only verified routes").retryWithFreshVersion).toBe(
      false
    );
    expect(classifyProfileSaveFailure(503, "").retryWithFreshVersion).toBe(false);
    expect(classifyProfileSaveFailure(503, "").notice).toContain("Не удалось сохранить");
  });

  it("preserves the intended change over the fresh server snapshot", () => {
    const retry = retryProfilePayload(server, { display_name: "Анна Петрова" });
    expect(retry.version).toBe(4);
    expect(retry.display_name).toBe("Анна Петрова");
    expect(retry.user_gender).toBe("masculine");
  });

  it("allows one retry only when the intended field is still different", () => {
    expect(shouldRetryProfileSave(0, server, { display_name: "Анна Петрова" })).toBe(true);
    expect(shouldRetryProfileSave(0, server, { display_name: server.display_name })).toBe(false);
    expect(shouldRetryProfileSave(1, server, { display_name: "Анна Петрова" })).toBe(false);
  });

  it("never reuses the stale expected_version from the failed attempt", () => {
    const decision = classifyProfileSaveFailure(409, "ignored");
    const retry = decision.retryWithFreshVersion
      ? retryProfilePayload(server, { display_name: local.display_name })
      : local;
    expect(retry.version).toBe(server.version);
    expect(retry.version).not.toBe(local.version);
  });
});
