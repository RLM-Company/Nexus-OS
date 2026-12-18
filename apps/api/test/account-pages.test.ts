import { it, expect } from "vitest";
import { formPage, challengePage } from "../src/account-pages.js";

it("keeps unavailable account actions inert in private mode", () => {
  const html = formPage("login", "", true, true, true, true, true, true);
  expect(html).toContain('action="/auth/login"');
  expect(html).toContain('type="button" disabled');
  expect(html).toContain("Как получить доступ");
  expect(html).not.toMatch(
    /href="\/(?:auth|register|forgot-password)|<script|<img|<iframe|@import/
  );
  expect(html).not.toMatch(/<svg|@keyframes|animation:|transition:/);
  expect(html).toContain('name="viewport"');
});

it("only offers account recovery with a reset sender and keeps registration fields", () => {
  expect(formPage("login", "", false, true)).not.toContain('href="/forgot-password"');
  expect(formPage("login", "", false, true, false, false, false, true)).toContain(
    'href="/forgot-password"'
  );
  const html = formPage("register", "", true, true);
  for (const value of [
    'name="name"',
    'autocomplete="new-password"',
    'action="/auth/register"',
    'href="/auth/google"',
    'href="/resend-verification"'
  ])
    expect(html).toContain(value);
});

it("preserves alphanumeric recovery codes and shows a retry without echoing a code", () => {
  expect(challengePage()).not.toContain('role="alert"');
  const html = challengePage(true);
  expect(html).toContain('role="alert"');
  expect(html).toContain('action="/auth/mfa"');
  expect(html).toContain('maxlength="32" autocomplete="one-time-code"');
  expect(html).not.toContain('inputmode="numeric"');
});
