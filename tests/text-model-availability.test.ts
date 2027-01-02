import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, actionErrorFromAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import { platformSettingsAt } from "@molis-ai/molis-work-app-workbench";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { configuredModelChoices, textModelAvailability } from "@molis-ai/molis-work-service-models";
import { hostCompleteText } from "@molis-ai/molis-work-service-models/testing";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithLocale, localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { pageText } from "./fixtures/page-text.js";

/**
 * D4-b, D4-c: an action that needs the text model says why it cannot run. "No model" sends the person to set one up
 * (`actions.model_required`, saying where, in the reader's language at the exit); model settings that exist but cannot be read are another fact,
 * with the failure's own code, so nobody goes looking for a model they already have. The eight model-backed Host actions
 * (information, workflows, todo, dataset, pages, ppt, lingguang, plugin `services.model`) all answer through this one function.
 */
const SETTINGS_UNREADABLE = { reason: "Text model settings are unreadable", text_key: "common.error.unavailable" };
const NO_MODEL = { code: "actions.model_required", reason: "No usable text model", text_key: "common.error.model-required" };

test("no text model asks for one; model settings that cannot be read say so with their own code (D4-b, D4-c)", async t => {
  installHostUiText();
  const home = await mkdtemp(join(tmpdir(), "text-model-availability-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const key of ["MOLIS_WORK_TEXT_API_KEY", "MINIMAX_API_KEY", "MOLIS_WORK_TEXT_BASE_URL", "MOLIS_WORK_TEXT_MODEL", "MOLIS_WORK_TEXT_API_FORMAT"]) delete process.env[key];
  const model = () => hostCompleteText({ homeDirectory: home });

  assert.deepEqual(textModelAvailability(model),
    { available: false, ...NO_MODEL }, "nothing set up: the shared words, which a plugin passing it on may name too");
  assert.deepEqual(textModelAvailability(model, "继续对话"), { available: false, ...NO_MODEL,
    text_key: "workbench.host-complete-text.connect-text-model-settings-models-first-then-purpose", text_args: { purpose: "继续对话" } },
    "a caller adds only what it was for, without baking the settings page name at raise time");

  // A catalog this Host did not write: the model settings are there but cannot be read.
  await mkdir(join(home, "projects"), { recursive: true });
  const db = new DatabaseSync(join(home, "projects", "catalog.db"));
  db.exec("CREATE TABLE notes (id TEXT)"); db.close();
  assert.throws(model, (error: unknown) => error instanceof ActionError && error.code === "catalog.unknown_database");
  assert.deepEqual(textModelAvailability(model),
    { available: false, code: "catalog.unknown_database", ...SETTINGS_UNREADABLE }, "unreadable settings are not reported as no model");

  assert.deepEqual(textModelAvailability(() => { throw new Error("disk full"); }),
    { available: false, code: "actions.configuration_unavailable", ...SETTINGS_UNREADABLE }, "a failure without a code of its own");
  assert.deepEqual(textModelAvailability(() => async () => "ok"), { available: true });
});

test("a platform caller's reason names the model settings page exactly as the settings navigation shows it", () => {
  // The person looks for this name in 设置; if the page is renamed, the reason the Host writes for a purpose must follow.
  // The settings navigation reads its rows from the platform settings registry (44C-1).
  const labelKey = platformSettingsAt("/settings/models")?.section.row?.label;
  assert.ok(labelKey);
  const label = pageText("zh")(labelKey);
  assert.equal(label, "模型设置");
  installHostUiText();
  runWithLocale("zh", () => {
    // What the person reads at the exit, with the step to the model settings.
    const answer = (purpose?: string) => {
      const state = textModelAvailability(() => null, purpose);
      assert.equal(state.available, false);
      return localizeActionErrorResponse(actionErrorFromAvailability(state as Extract<typeof state, { available: false }>), "zh").body;
    };
    assert.deepEqual([answer("使用写作助手").error, answer("使用写作助手").recovery], [`请先在「设置 › ${label}」中连接文字模型。需要模型的操作：使用写作助手。`, "open_model_settings"]);
    // Without a purpose it is the shared sentence a plugin may pass on, with the same step.
    assert.deepEqual([answer().error, answer().recovery], [pageText("zh")("common.error.model-required"), "open_model_settings"]);
    // Decision 97: raising inside `zh` never bakes the Chinese page label into `text_args`; exiting in `en`/`ja` fills the viewer's locale.
    const state = textModelAvailability(() => null, "drafting");
    assert.equal(state.available, false);
    assert.equal("page" in (state.text_args ?? {}), false, "page name is not baked at raise time");
    const error = actionErrorFromAvailability(state as Extract<typeof state, { available: false }>);
    for (const locale of ["zh", "en", "ja"] as const) {
      const expectedPage = pageText(locale)(labelKey);
      const rendered = localizeActionErrorResponse(error, locale).body.error;
      assert.ok(rendered.includes(expectedPage), `${locale}: expected "${rendered}" to contain "${expectedPage}"`);
      if (locale !== "zh") assert.equal(rendered.includes("模型设置"), false, `${locale} must not leak raise-time zh label`);
    }
  });
});

test("configuredModelChoices includes auth_mode: none providers consistently with hostCompleteText availability", async t => {
  const home = await mkdtemp(join(tmpdir(), "configured-choices-keyless-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    catalog.models.upsert({
      provider_id: "ollama", display_name: "Ollama", base_url: "http://127.0.0.1:11434/v1",
      api_format: "openai-chat-completions", auth_mode: "none", enabled: true,
      models: [{ model_id: "qwen", enabled: true }, { model_id: "off", enabled: false }],
    });
  });
  // No connector store exists yet: keyless local provider must still be offered and selectable.
  assert.deepEqual(configuredModelChoices(home), [
    { provider_id: "ollama", model_id: "qwen", label: "Ollama · qwen", reasoning_effort: false },
  ]);
  assert.ok(hostCompleteText({ homeDirectory: home }));

  // With both connected and disconnected keyed providers alongside a keyless provider, only usable models appear.
  const active = withConnectorConnections(home, store => {
    const row = store.createToken({ serviceId: "model-api", displayName: "Active", token: "active-fixture-key" });
    store.assertTarget(row.connection_id, "model-api", "https://active.example");
    return row;
  });
  const revoked = withConnectorConnections(home, store => {
    const row = store.createToken({ serviceId: "model-api", displayName: "Revoked", token: "revoked-fixture-key" });
    store.assertTarget(row.connection_id, "model-api", "https://revoked.example");
    store.disconnect(row.connection_id);
    return row;
  });
  await withMolisWorkProjectCatalog({ homeDirectory: home }, catalog => {
    catalog.models.upsert({
      provider_id: "active", display_name: "Active", base_url: "https://active.example/v1",
      api_format: "openai-chat-completions", credential_ref: active.credential_ref!, enabled: true,
      models: [{ model_id: "m1", enabled: true, vision: true }],
    });
    catalog.models.upsert({
      provider_id: "revoked", display_name: "Revoked", base_url: "https://revoked.example/v1",
      api_format: "openai-chat-completions", credential_ref: revoked.credential_ref!, enabled: true,
      models: [{ model_id: "m2", enabled: true }],
    });
  });
  assert.deepEqual(configuredModelChoices(home), [
    { provider_id: "active", model_id: "m1", label: "Active · m1", vision: true, reasoning_effort: false },
    { provider_id: "ollama", model_id: "qwen", label: "Ollama · qwen", reasoning_effort: false },
  ]);
});
