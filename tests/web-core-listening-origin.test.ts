import assert from "node:assert/strict";
import test from "node:test";
import { accountRefreshFixture } from "./fixtures/account-refresh.js";
import { createSingleHomeTestWebServer } from "./fixtures/local-web-core.js";

// 62-4B-2d: a Home's web core does not listen; the installation's one server does. What the core says about its own address
// (the discussion page's host check, the plugin terminal's page address, the studio preview) is the address that server listens on.
test("62-4B-2d a Home's discussion page answers on the port the installation listens on", async t => {
  const fixture = await accountRefreshFixture(t, (home, options) => createSingleHomeTestWebServer({ ...options, homeDirectory: home }));
  t.after(() => fixture.close());
  await fixture.login("alice");
  const response = await fixture.request("/im/api/session");
  assert.equal(response.status, 200, await response.clone().text());
});
