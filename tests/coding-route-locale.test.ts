import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";

// specs/visual-ui-experience VUX-40 (user decision 2026-10-20): what a plugin's route sends back follows the page's language.
// The Host resolves the language from the request (the page's language cookie, else Accept-Language) and puts it on the
// call; Coding words its route errors and notes from its stable keys in that language. A language named in the body is
// not the page's and changes nothing.
test("VUX-40: a Coding route answers in the language of the page that called it", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "coding-route-locale-"));
  const token = "coding-route-locale-token-0123456789abcdef";
  const server = createMolisWorkWebServer({ homeDirectory: root, controlToken: token });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const request = async (url: string, method = "GET", body?: unknown, language: Record<string, string> = {}) => {
    const response = await fetch(origin + url, { method, headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(),
      "x-molis-work-control-token": token, ...language }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  try {
    // 113 asset ⑦: making a project is the person's own act in the app; it needs a name and no extra confirmation.
    assert.equal((await request("/api/settings/projects", "POST", { display_name: "  " })).status, 400);
    const created = await request("/api/settings/projects", "POST", { display_name: "Locale" });
    assert.equal(created.status, 201);
    const project = (created.body.project as { project_id: string }).project_id;
    assert.equal((await request(`/api/settings/projects/${project}/plugins`, "POST", { plugin_id: builtinPluginUuid("coding"), expected_revision: await projectPluginRevisionAt(origin, project) })).status, 200);
    const coding = `/projects/${project}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8`;
    const session = await request(coding + "/sessions", "POST", { title: "Locale" });
    assert.equal(session.status, 200, JSON.stringify(session.body));
    const id = (session.body.session as { session_id: string }).session_id;
    const budget = (language: Record<string, string>, extra: Record<string, unknown> = {}) =>
      request(`${coding}/sessions/${id}`, "PATCH", { budget: { tokens: 0 }, ...extra }, language);

    assert.equal((await budget({}, { budget: { tokens: 5 } })).status, 200);
    const english = await budget({ cookie: "molis_work_locale=en" });
    assert.equal(english.status, 400, JSON.stringify(english.body));
    assert.equal(english.body.error, "The token budget must be a positive whole number", "the page's language cookie says English");
    assert.equal((await budget({ "accept-language": "en-US,en;q=0.9" })).body.error, "The token budget must be a positive whole number", "without a cookie, Accept-Language decides");
    assert.equal((await budget({ cookie: "molis_work_locale=zh", "accept-language": "en" })).body.error, "预算须为正整数个 token", "the cookie wins over Accept-Language");
    assert.equal((await budget({ cookie: "molis_work_locale=zh" }, { locale: "en" })).body.error, "预算须为正整数个 token", "a language in the body is not the page's");
    assert.equal(english.body.code, (await budget({})).body.code, "the code is the same in every language");

    // A field's name is worded in the same language as the sentence that names it, and so is every route's check.
    const en = { cookie: "molis_work_locale=en" }, zh = { cookie: "molis_work_locale=zh" };
    const rename = (language: Record<string, string>, title = " ") => request(`${coding}/sessions/${id}`, "PATCH", { title }, language);
    assert.equal((await rename(en)).body.error, "Session name must be filled in");
    assert.equal((await rename(zh)).body.error, "会话名称不能为空");
    const title = "会话🟢".repeat(100) + "末尾";
    const renamed = await rename(en, title);
    assert.equal(renamed.status, 200);
    assert.equal((renamed.body.session as { title: string }).title, title);
    const delegation = (language: Record<string, string>) => request(`${coding}/sessions/${id}/delegations/missing`, "POST", { action: "accept" }, language);
    const missing = await delegation(en);
    assert.equal(missing.status, 400, JSON.stringify(missing.body));
    assert.equal(missing.body.error, "Can’t find this delegation");
    assert.equal((await delegation(zh)).body.error, "找不到这个委派");
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
