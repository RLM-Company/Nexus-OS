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
  expect(html).toContain("prefers-reduced-motion");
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

it("renders script-free Kosmora forms with working alternatives and labelled inputs", () => {
  for (const kind of ["login", "register"] as const) {
    const html = formPage(kind, "", true, true, true, false, false, true);
    expect(html).toContain('class="k-friend"');
    expect(html).not.toMatch(/<script|<iframe|<img|@import|<link|Сатурн/);
    expect(html).toContain('href="/auth/google"');
    expect(html).toContain('href="/auth/microsoft"');
    expect(html).toContain('type="submit"');
    expect(html).toContain('method="post"');
    for (const field of ["email", "password"]) {
      expect(html).toContain(`for="${field}"`);
      expect(html).toContain(`id="${field}" name="${field}"`);
    }
    expect(html.includes('name="remember"')).toBe(kind === "login");
    expect(html.includes('href="/forgot-password"')).toBe(kind === "login");
  }
});

it("does not suggest unusable alternatives on email-only or provider-only screens", () => {
  const local = formPage("login", "", false, true);
  expect(local).not.toContain('class="separator"');
  const external = formPage("login", "", true, false);
  expect(external).not.toContain('name="password"');
  expect(external).not.toContain("Вход по email пока не настроен");
  expect(external).toContain('href="/auth/google"');
});
