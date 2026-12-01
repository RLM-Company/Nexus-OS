"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EVENTS, classifyDeviceFailure } = require("../computer-recovery-events.cjs");

test("classifies window change and user input as retryable events", () => {
  assert.deepEqual(classifyDeviceFailure(Error("COMPUTER_WINDOW_CHANGED")), {
    kind: "window_changed",
    reason: "COMPUTER_WINDOW_CHANGED",
    retryable: true
  });
  assert.equal(
    classifyDeviceFailure({ code: "COMPUTER_USER_INPUT_ACTIVE" }).kind,
    "user_input_active"
  );
});

test("classifies missing app/file and unavailable desktop", () => {
  assert.deepEqual(classifyDeviceFailure(Error("COMPUTER_APP_NOT_FOUND")), {
    kind: "app_missing",
    reason: "COMPUTER_APP_NOT_FOUND",
    retryable: true
  });
  assert.equal(classifyDeviceFailure(Error("COMPUTER_FILE_NOT_FOUND")).kind, "file_missing");
  assert.equal(
    classifyDeviceFailure(Error("COMPUTER_DESKTOP_UNAVAILABLE")).kind,
    "device_unavailable"
  );
  assert.equal(
    classifyDeviceFailure(Error("COMPUTER_SCREEN_UNAVAILABLE")).kind,
    "device_unavailable"
  );
});

test("device disconnection is non-retryable so no blind replay occurs", () => {
  const event = classifyDeviceFailure(Error("COMPUTER_NATIVE_INTERRUPTED"));
  assert.equal(event.kind, "device_disconnected");
  assert.equal(event.retryable, false);
});

test("device lease takeover/disconnect become typed recovery events", () => {
  assert.deepEqual(classifyDeviceFailure(Error("DEVICE_LEASE_TAKEN_OVER")), {
    kind: "user_input_active",
    reason: "DEVICE_LEASE_TAKEN_OVER",
    retryable: true
  });
  assert.equal(classifyDeviceFailure(Error("DEVICE_LEASE_LOST")).kind, "user_input_active");
  assert.deepEqual(classifyDeviceFailure({ code: "DEVICE_STOPPED" }), {
    kind: "device_disconnected",
    reason: "DEVICE_STOPPED",
    retryable: false
  });
  assert.equal(classifyDeviceFailure(Error("DEVICE_LEASE_ABORTED")).retryable, false);
});

test("unknown errors are not classified and remain fail-closed", () => {
  assert.equal(classifyDeviceFailure(Error("COMPUTER_INPUT_REJECTED")), null);
  assert.equal(classifyDeviceFailure(null), null);
  assert.equal(EVENTS.COMPUTER_WINDOW_CHANGED, "window_changed");
});

test("a closed target window replans like a window change, not a fatal stop", () => {
  // Raised by the helper before any input: IsWindow/IsWindowVisible gate on focus.
  assert.deepEqual(classifyDeviceFailure(Error("COMPUTER_WINDOW_NOT_FOUND")), {
    kind: "window_changed",
    reason: "COMPUTER_WINDOW_NOT_FOUND",
    retryable: true
  });
});

test("focus and pointer refusals are typed pre-input events", () => {
  // Both come from the helper before SendInput (SetForegroundWindow check,
  // SetCursorPos), so replanning from a fresh observation is always safe.
  assert.deepEqual(classifyDeviceFailure(Error("COMPUTER_FOCUS_REJECTED")), {
    kind: "focus_unavailable",
    reason: "COMPUTER_FOCUS_REJECTED",
    retryable: true
  });
  assert.deepEqual(classifyDeviceFailure({ code: "COMPUTER_POINTER_REJECTED" }), {
    kind: "pointer_unavailable",
    reason: "COMPUTER_POINTER_REJECTED",
    retryable: true
  });
  // The genuinely uncertain partial-input error stays fail-closed.
  assert.equal(classifyDeviceFailure(Error("COMPUTER_INPUT_REJECTED")), null);
});
