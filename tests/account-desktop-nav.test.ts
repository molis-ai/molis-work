import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { accountReloadHref, syncDetailsHref } from "../apps/workbench/src/browser/account-desktop-nav.js";

const browserSource = (file: string) => readFileSync(new URL(`../apps/workbench/src/browser/${file}`, import.meta.url), "utf8");

test("a native window's sync row carries the desktop recovery flag; a browser's does not (D6-01)", () => {
  assert.equal(syncDetailsHref("http://localhost:7788", true), "/settings/sync?desktop=1");
  assert.equal(syncDetailsHref("http://localhost:7788", false), "/settings/sync");
});

test("a finished login reloads a native window with its flag and a browser without one", () => {
  assert.equal(accountReloadHref("http://localhost:7788", "", true), "/?desktop=1");
  assert.equal(accountReloadHref("http://localhost:7788", "", false), "/");
  // A leftover desktop address keeps its flag: D6-01 only keeps it out of the HTML the page renders.
  assert.equal(accountReloadHref("http://localhost:7788", "?desktop=1", false), "/?desktop=1");
});

test("both consumers read the native mark from <html>, never from <body>", () => {
  for (const file of ["team-space-switcher.ts", "account-login-controller.ts"]) {
    const source = browserSource(file);
    assert.doesNotMatch(source, /document\.body\.dataset\.nativeDesktop/, `${file} must not read the mark from <body>`);
    assert.match(source, /document\.documentElement\.dataset\.nativeDesktop/, `${file} reads the mark the native window sets`);
  }
  assert.match(browserSource("team-space-switcher.ts"),
    /syncDetailsHref\(location\.origin, document\.documentElement\.dataset\.nativeDesktop === "true"\)/);
  assert.match(browserSource("account-login-controller.ts"),
    /accountReloadHref\(location\.origin, location\.search, document\.documentElement\.dataset\.nativeDesktop === "true"\)/);
});
