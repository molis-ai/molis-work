import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { EffectiveSetting } from "@molis-ai/molis-work-contracts/platform/settings";
import type { UiProjectedLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  blueprintActions,
  type BlueprintAdoptionApplyResult,
  type BlueprintAdoptionPreviewResult,
  type BlueprintAdoptionReadResult,
  type BlueprintAdoptionUndoResult,
  type BlueprintApplyStep,
  type UndoStep,
} from "@molis-ai/molis-work-contracts/services/blueprints";
import { assertJsonMatches } from "@molis-ai/molis-work-plugin-sdk";
import { say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blueprintProvider, type DiscoveredSetting, type AdoptionAccess, type SettingBinding } from "@molis-ai/molis-work-service-blueprints";
import { renderSceneReview, sceneReviewPage } from "../apps/workbench/src/browser/scene-onboarding.js";
import { shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const PLUGIN_OWNER = "com.example.notes";

function pluginLocalePacks(): UiProjectedLocalePack[] {
  return [
    {
      owner: PLUGIN_OWNER,
      prefix: "notes",
      locale: "zh",
      messages: {
        "notes.setting.sync_title": "笔记同步",
        "notes.error.quota": "最多只能同步 {max} 条笔记。",
      },
    },
    {
      owner: PLUGIN_OWNER,
      prefix: "notes",
      locale: "en",
      messages: {
        "notes.setting.sync_title": "Notes sync",
        "notes.error.quota": "You can sync at most {max} notes.",
      },
    },
    {
      owner: PLUGIN_OWNER,
      prefix: "notes",
      locale: "ja",
      messages: {
        "notes.setting.sync_title": "ノート同期",
        "notes.error.quota": "同期できるノートは最大 {max} 件です。",
      },
    },
  ];
}

function makeCaller(locale: "zh" | "en" | "ja" = "zh"): ActionExecutionContext {
  return {
    actor_id: LOCAL_PERSON_ACTOR_ID,
    audience: "user",
    principal: { kind: "human", actor_id: LOCAL_PERSON_ACTOR_ID },
    project_id: "proj-scene",
    locale,
    permissions: [],
    async beforeEffect() {},
    assert_authority_current() {},
  } as never;
}

class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  hidden = false;
  open = false;
  disabled = false;
  checked = false;
  tabIndex = 0;
  value = "";
  href = "";
  type = "";
  dataset: Record<string, string> = {};
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parent: FakeElement | null = null;
  isConnected = true;

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  append(...nodes: Array<FakeElement | { textContent: string }>) {
    for (const item of nodes) {
      if (item instanceof FakeElement) {
        item.parent = this;
        item.isConnected = true;
        this.children.push(item);
      } else {
        const textNode = new FakeElement("#text");
        textNode.textContent = item.textContent;
        textNode.parent = this;
        this.children.push(textNode);
      }
    }
  }

  before(...nodes: FakeElement[]) {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx < 0) return;
    for (const item of nodes) item.parent = this.parent;
    this.parent.children.splice(idx, 0, ...nodes);
  }

  replaceChildren(...nodes: FakeElement[]) {
    for (const child of this.children) {
      child.parent = null;
      child.isConnected = false;
    }
    this.children = [];
    this.textContent = "";
    this.append(...nodes);
  }

  setAttribute(name: string, val: string) {
    this.attrs.set(name, val);
  }

  addEventListener() {}
  focus() {}
  matches() { return false; }
  contains(target: unknown): boolean {
    return target === this || this.children.some(child => child.contains(target));
  }

  querySelector<T = FakeElement>(selector: string): T | null {
    return (this.querySelectorAll(selector)[0] as T | undefined) ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const matchesOne = (el: FakeElement, sel: string): boolean => {
      if (sel === "[data-scene-workspace]") return Object.hasOwn(el.dataset, "sceneWorkspace");
      if (sel === "[data-scene-main]") return Object.hasOwn(el.dataset, "sceneMain");
      if (sel === "[data-scene-aside]") return Object.hasOwn(el.dataset, "sceneAside");
      if (sel === "[data-scene-error]") return Object.hasOwn(el.dataset, "sceneError");
      if (sel === "[data-scene-context]") return Object.hasOwn(el.dataset, "sceneContext");
      if (sel === "[data-scene-purpose]") return Object.hasOwn(el.dataset, "scenePurpose");
      if (sel === ".arrival-bar .bar-end") return el.className.split(/\s+/).includes("bar-end");
      if (sel.includes("[data-focus]")) return Object.hasOwn(el.dataset, "focus");
      return el.tagName === sel.toUpperCase();
    };
    const parts = selector.split(",").map(s => s.trim());
    const walk = (node: FakeElement) => {
      for (const child of node.children) {
        if (parts.some(sel => matchesOne(child, sel))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function collectText(el: FakeElement): string {
  return el.textContent + el.children.map(collectText).join("");
}

function renderResultsInLocale(
  locale: "zh" | "en" | "ja",
  preview: BlueprintAdoptionPreviewResult,
  applySteps: readonly BlueprintApplyStep[],
  undoSteps?: readonly UndoStep[],
  includePluginPacks = true,
): { rows: Array<{ summary: string; paragraphs: string[] }>; fullText: string } {
  const packs: UiProjectedLocalePack[] = [
    shippedPagePack("workbench", "zh"),
    ...(locale === "zh" ? [] : [shippedPagePack("workbench", locale)]),
    ...(includePluginPacks ? pluginLocalePacks() : []),
  ];
  return withPagePacks(locale, packs, () => {
    const root = new FakeElement("body");
    const frame = new FakeElement("main");
    frame.dataset.sceneWorkspace = "";
    frame.dataset.project = "proj-scene";
    const context = new FakeElement("p"); context.dataset.sceneContext = "";
    const purpose = new FakeElement("p"); purpose.dataset.scenePurpose = "";
    const main = new FakeElement("div"); main.dataset.sceneMain = "";
    const err = new FakeElement("p"); err.dataset.sceneError = "";
    const aside = new FakeElement("aside"); aside.dataset.sceneAside = "";
    frame.append(context, purpose, main, err, aside);
    const barEnd = new FakeElement("div"); barEnd.className = "bar-end";
    root.append(frame, barEnd);

    const fakeDoc = {
      activeElement: null,
      createElement: (tag: string) => new FakeElement(tag),
      createTextNode: (text: string) => ({ textContent: text }),
      querySelector: (sel: string) => (sel === "[data-scene-workspace]" ? frame : root.querySelector(sel)),
      querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    };
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const prevHtmlEl = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
    Object.defineProperty(globalThis, "document", { value: fakeDoc, configurable: true });
    Object.defineProperty(globalThis, "HTMLElement", { value: FakeElement, configurable: true });
    try {
      const page = sceneReviewPage(
        (key, args) => uiText.text(key, args),
        ref => say.text(ref),
        async run => { await run(); },
        {
          describe: (_k: string, val: unknown) => JSON.stringify(val),
          options: () => ({ field: new FakeElement("fieldset"), value: () => "personal" }),
        } as never,
      );
      renderSceneReview(
        page,
        {
          parts: preview.parts,
          cursor: 0,
          selection: new Set(preview.parts.map(p => p.part_id)),
          editing: false,
          accepted: true,
          adopted: "adopt-1",
          targetCreated: false,
          ...(undoSteps ? { undo: "revert" as const } : {}),
          applied: new Map(applySteps.map(s => [s.part_id, s])),
          undone: new Map((undoSteps ?? []).map(s => [s.part_id, s])),
          all: false,
          results: true,
        },
        {
          select() {},
          move() {},
          expand() {},
          async edit() {},
          async submit() {},
          async reverse() {},
        },
      );
      const detailsRows = main.children.filter(c => c.tagName === "DETAILS").map(d => ({
        summary: collectText(d.children.find(c => c.tagName === "SUMMARY")!),
        paragraphs: d.children.filter(c => c.tagName === "P").map(collectText),
      }));
      return { rows: detailsRows, fullText: collectText(main) };
    } finally {
      if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc);
      else Reflect.deleteProperty(globalThis, "document");
      if (prevHtmlEl) Object.defineProperty(globalThis, "HTMLElement", prevHtmlEl);
      else Reflect.deleteProperty(globalThis, "HTMLElement");
    }
  });
}

for (const literal of [false, true]) test(`scene adoption and undo resolve refusal words in zh/en/ja for ${literal ? "literal" : "localized"} setting titles`, async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "molis-scene-step-errors-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  // Confirm retired `sandbox_unsupported` is not resurrected in Blueprint contracts.
  assert.equal(JSON.stringify(blueprintActions).includes("sandbox_unsupported"), false);

  const systemBinding: SettingBinding = {
    provider_id: "system.settings",
    project_scoped: true,
    read: { provider_id: "system.settings", capability_id: "settings.read" },
    write: { provider_id: "system.settings", capability_id: "settings.write" },
  };
  const provider = literal ? "plugin:notes-settings" : PLUGIN_OWNER;
  const pluginBinding: SettingBinding = {
    provider_id: provider,
    project_scoped: true,
    install_id: "inst-notes",
    generation: "gen-1",
    read: { provider_id: provider, capability_id: "notes.settings.read" },
    write: { provider_id: provider, capability_id: "notes.settings.write" },
  };

  const discovered: DiscoveredSetting[] = [
    {
      text_owner: "workbench",
      binding: systemBinding,
      entry: {
        key: "sys.endpoint",
        title: { literal: "Endpoint" },
        layers: ["project"],
        schema: { type: "string" },
      },
    },
    {
      text_owner: PLUGIN_OWNER,
      binding: pluginBinding,
      entry: {
        key: "notes.sync_limit",
        title: literal ? { literal: "Sync limit" } : { key: "notes.setting.sync_title" },
        layers: ["project"],
        schema: { type: "number" },
      },
    },
    {
      text_owner: PLUGIN_OWNER,
      binding: pluginBinding,
      entry: {
        key: "notes.unknown_lock",
        title: { literal: "Lock mode" },
        layers: ["project"],
        schema: { type: "boolean" },
      },
    },
    {
      text_owner: PLUGIN_OWNER,
      binding: pluginBinding,
      entry: {
        key: "notes.spoof_key",
        title: { literal: "Spoof guard" },
        layers: ["project"],
        schema: { type: "string" },
      },
    },
    {
      text_owner: "workbench",
      binding: systemBinding,
      entry: {
        key: "sys.undo_conflict",
        title: { literal: "Undo conflict" },
        layers: ["project"],
        schema: { type: "boolean" },
      },
    },
    {
      text_owner: PLUGIN_OWNER,
      binding: pluginBinding,
      entry: {
        key: "notes.undo_unknown",
        title: { literal: "Undo unknown" },
        layers: ["project"],
        schema: { type: "boolean" },
      },
    },
  ];

  const state = new Map<string, EffectiveSetting>([
    ["sys.endpoint", { key: "sys.endpoint", state: "ok", value: "https://old.example", source: "provider_default", revision: "r1", layers: {}, layer_revisions: { project: "lr1" } }],
    ["notes.sync_limit", { key: "notes.sync_limit", state: "ok", value: 1, source: "provider_default", revision: "r1", layers: {}, layer_revisions: { project: "lr1" } }],
    ["notes.unknown_lock", { key: "notes.unknown_lock", state: "ok", value: false, source: "provider_default", revision: "r1", layers: {}, layer_revisions: { project: "lr1" } }],
    ["notes.spoof_key", { key: "notes.spoof_key", state: "ok", value: "a", source: "provider_default", revision: "r1", layers: {}, layer_revisions: { project: "lr1" } }],
    ["sys.undo_conflict", { key: "sys.undo_conflict", state: "ok", value: false, source: "provider_default", revision: "r1", layers: {}, layer_revisions: { project: "lr1" } }],
    ["notes.undo_unknown", { key: "notes.undo_unknown", state: "ok", value: false, source: "provider_default", revision: "r1", layers: {}, layer_revisions: { project: "lr1" } }],
  ]);

  let mode: "apply" | "undo" = "apply";
  const access: AdoptionAccess = {
    installedPlugins: () => new Map(), contentOwners: () => [], offeringOwners: () => [], connected: async () => false,
    invoke: async () => assert.fail("only settings are adopted here"),
    async discover() { return discovered; },
    async read(_binding, keys) {
      return keys.map(k => state.get(k)!);
    },
    async write(_binding, input) {
      if (mode === "apply") {
        if (input.key === "sys.endpoint") {
          throw new ActionError("actions.input_invalid", "RAW_DEBUG_ENDPOINT_TOO_LONG_INTERNAL", {
            kind: "invalid",
            text_key: "common.input-mismatch.too_long",
            text_args: { field: "endpoint", limit: 64 },
          });
        }
        if (input.key === "notes.sync_limit") {
          throw new ActionError("notes.quota_exceeded", "RAW_DEBUG_PLUGIN_QUOTA_INTERNAL", {
            kind: "forbidden",
            text_key: "notes.error.quota",
            text_args: { max: 3 },
          });
        }
        if (input.key === "notes.unknown_lock") {
          throw new ActionError("notes.sqlite_lock_0x99", "RAW_DEBUG_SQLITE_LOCK_0x99", { text_key: "",
            kind: "conflict",
          });
        }
        if (input.key === "notes.spoof_key") {
          throw new ActionError(literal ? "actions.input_invalid" : "notes.spoof_attempt", "RAW_DEBUG_SPOOF_WORKBENCH_KEY", {
            kind: "invalid",
            text_key: "workbench.scene.title",
          });
        }
        const updated: EffectiveSetting = {
          key: input.key,
          state: "ok",
          value: "set" in input.change ? input.change.set : false,
          source: "project",
          revision: "r2",
          layers: { project: "set" in input.change ? input.change.set : false },
          layer_revisions: { project: "lr2" },
        };
        state.set(input.key, updated);
        return updated;
      }
      // mode === "undo"
      if (input.key === "sys.undo_conflict") {
        throw new ActionError("actions.conflict", "RAW_DEBUG_UNDO_LAYER_MOVED", {
          kind: "conflict",
          details: { revision: "r9" },
          text_key: "common.error.conflict",
        });
      }
      if (input.key === "notes.undo_unknown") {
        throw new ActionError("notes.revert_denied_raw", "RAW_DEBUG_UNDO_OWNER_REFUSED", { text_key: "",
          kind: "forbidden",
        });
      }
      throw new Error("unexpected write in undo");
    },
  };

  const registration = blueprintProvider({
    home,
    locale: () => "zh",
    access: async () => access,
    packs: () => [],
    projectExists: async () => true,
    ensureProject: async () => {},
    notify: () => {},
  });
  const callHandler = async <Out>(capId: string, caller: ActionExecutionContext, input: unknown): Promise<Out> => {
    const handler = registration.handlers.find(h => h.capability_id === capId)!;
    return (await handler.handle(caller, input)) as Out;
  };

  // Run adoption while active UI dictionary is zh!
  const zhPacks = [shippedPagePack("workbench", "zh"), ...pluginLocalePacks()];
  const { preview, applied } = await withPagePacks("zh", zhPacks, async () => {
    const caller = makeCaller("zh");
    const draftRes = await callHandler<{ draft: { source: { kind: "draft"; draft_id: string; revision: number } } }>(
      "blueprints.drafts.save",
      caller,
      {
        blueprint: {
          title: { literal: "测试场景" },
          purpose: {
            audience: { literal: "团队成员" },
            work: { literal: "验证多语言步骤错误" },
            inputs: { literal: "项目设置" },
            outputs: { literal: "采用结果" },
            first_result: { literal: "完成设置核对" },
          },
          parts: [
            { part_id: "p-content", required: true, layer: "project", proposal: { kind: "content", type: "notes.doc.v1", body: { title: "示例" } } },
            { part_id: "p-known", required: true, layer: "project", proposal: { kind: "setting", key: "sys.endpoint", value: "https://new.example/very-long" } },
            { part_id: "p-plugin", required: false, layer: "project", proposal: { kind: "setting", key: "notes.sync_limit", value: 10 } },
            { part_id: "p-unknown", required: false, layer: "project", proposal: { kind: "setting", key: "notes.unknown_lock", value: true } },
            { part_id: "p-spoof", required: false, layer: "project", proposal: { kind: "setting", key: "notes.spoof_key", value: "b" } },
            { part_id: "p-undo-conflict", required: false, layer: "project", proposal: { kind: "setting", key: "sys.undo_conflict", value: true } },
            { part_id: "p-undo-unknown", required: false, layer: "project", proposal: { kind: "setting", key: "notes.undo_unknown", value: true } },
          ],
          steps: [
            { step_id: "s-1", title: { literal: "配置项目" }, part_ids: ["p-content", "p-known", "p-plugin", "p-unknown", "p-spoof", "p-undo-conflict", "p-undo-unknown"] },
          ],
          example_task: {
            title: { literal: "试用" },
            input: { literal: "检查设置" },
            step_ids: ["s-1"],
            result: { part_id: "p-content", location: { literal: "项目设置页" } },
          },
        },
      },
    );
    const partIds = ["p-known", "p-plugin", "p-unknown", "p-spoof", "p-undo-conflict", "p-undo-unknown"];
    const previewRes = await callHandler<BlueprintAdoptionPreviewResult>("blueprints.adoption.preview", caller, {
      source: draftRes.draft.source,
      target: { kind: "current_project" },
      part_ids: partIds,
    });
    const applyRes = await callHandler<BlueprintAdoptionApplyResult>("blueprints.adoption.apply", caller, {
      preview_id: previewRes.preview_id,
      part_ids: partIds,
      request_id: "req-apply-1",
    });
    assertJsonMatches(blueprintActions.apply.action.output_schema as never, applyRes, (_k, m) => assert.fail(`apply output schema mismatch: ${m}`));
    return { preview: previewRes, applied: applyRes };
  });

  // Stored errors retain only the refusal code and its words. No diagnostic or adoption-time translation is saved.
  const stepKnown = applied.steps.find(s => s.part_id === "p-known")!;
  assert.equal(stepKnown.state, "failed");
  assert.deepEqual(stepKnown.error, {
    code: "actions.input_invalid",
    message: "actions.input_invalid",
    text_key: "common.input-mismatch.too_long",
    text_args: { field: "endpoint", limit: 64 },
  });

  const stepPlugin = applied.steps.find(s => s.part_id === "p-plugin")!;
  assert.equal(stepPlugin.state, "failed");
  assert.deepEqual(stepPlugin.error, {
    code: "notes.quota_exceeded",
    message: "notes.quota_exceeded",
    text_key: "notes.error.quota",
    text_owner: PLUGIN_OWNER,
    text_args: { max: 3 },
  });

  const stepUnknown = applied.steps.find(s => s.part_id === "p-unknown")!;
  assert.equal(stepUnknown.state, "failed");
  assert.deepEqual(stepUnknown.error, {
    code: "notes.sqlite_lock_0x99",
    message: "notes.sqlite_lock_0x99",
  });

  // Switch language zh -> en -> ja, re-read adoption each time, and verify rendered DOM shows active language without stale text or raw debug message!
  for (const locale of ["zh", "en", "ja"] as const) {
    const reread = await callHandler<BlueprintAdoptionReadResult>("blueprints.adoption.read", makeCaller(locale), {
      adoption_id: applied.adoption_id,
    });
    assertJsonMatches(blueprintActions.read.action.output_schema as never, reread, (_k, m) => assert.fail(`read output schema mismatch: ${m}`));

    const expected = withPagePacks(locale, [shippedPagePack("workbench", "zh"), ...(locale === "zh" ? [] : [shippedPagePack("workbench", locale)]), ...pluginLocalePacks()], () => ({
      known: uiText.text("common.input-mismatch.too_long", { field: "endpoint", limit: 64 }),
      plugin: say.text({ owner: PLUGIN_OWNER, key: "notes.error.quota", args: [{ name: "max", kind: "number", number: 3 }] }),
      generic: uiText.text("workbench.scene.step-failed"),
      sceneTitle: uiText.text("workbench.scene.title"),
    }));

    const rendered = renderResultsInLocale(locale, preview, reread.apply_steps);
    assert.equal(rendered.rows[0]?.paragraphs[0], expected.known, `known text_key in ${locale}`);
    assert.equal(rendered.rows[1]?.paragraphs[0], expected.plugin, `plugin text_key in ${locale}`);
    assert.equal(rendered.rows[2]?.paragraphs[0], expected.generic, `unknown owner error fallback in ${locale}`);
    assert.equal(rendered.rows[3]?.paragraphs[0], expected.generic, `spoofed workbench.* key blocked in ${locale}`);
    assert.notEqual(rendered.rows[3]?.paragraphs[0], expected.sceneTitle, `third-party plugin must not render workbench.scene.title in ${locale}`);
    assert.equal(rendered.fullText.includes("RAW_DEBUG_"), false, `raw debug message must never leak in ${locale}`);

    // If the plugin's refusal key is not loaded in page packs, it cleanly falls back to generic scene step failure in the active language.
    const withoutPluginPack = renderResultsInLocale(locale, preview, reread.apply_steps, undefined, false);
    assert.equal(withoutPluginPack.rows[1]?.paragraphs[0], expected.generic, `unloaded plugin key falls back cleanly in ${locale}`);
    assert.equal(withoutPluginPack.fullText.includes("RAW_DEBUG_"), false);
  }

  // Now trigger undo (`revert`) while in `zh`, then switch across `zh` -> `en` -> `ja` and re-read!
  mode = "undo";
  const undone = await withPagePacks("zh", zhPacks, async () => {
    const res = await callHandler<BlueprintAdoptionUndoResult<"revert">>("blueprints.adoption.revert", makeCaller("zh"), {
      adoption_id: applied.adoption_id,
      request_id: "req-undo-1",
    });
    assertJsonMatches(blueprintActions.revert.action.output_schema as never, res, (_k, m) => assert.fail(`revert output schema mismatch: ${m}`));
    return res;
  });

  const undoConflict = undone.undo.steps.find(s => s.part_id === "p-undo-conflict")!;
  assert.equal(undoConflict.state, "failed");
  assert.deepEqual(undoConflict.error, {
    code: "actions.conflict",
    message: "actions.conflict",
    text_key: "common.error.conflict",
  });

  const undoUnknown = undone.undo.steps.find(s => s.part_id === "p-undo-unknown")!;
  assert.equal(undoUnknown.state, "failed");
  assert.deepEqual(undoUnknown.error, {
    code: "notes.revert_denied_raw",
    message: "notes.revert_denied_raw",
  });

  const zhConflictWord = withPagePacks("zh", zhPacks, () => uiText.text("common.error.conflict"));
  const zhGenericWord = withPagePacks("zh", zhPacks, () => uiText.text("workbench.scene.step-failed"));

  for (const locale of ["zh", "en", "ja"] as const) {
    const reread = await callHandler<BlueprintAdoptionReadResult>("blueprints.adoption.read", makeCaller(locale), {
      adoption_id: applied.adoption_id,
    });
    assert.ok(reread.latest_undo);
    const expected = withPagePacks(locale, [shippedPagePack("workbench", "zh"), ...(locale === "zh" ? [] : [shippedPagePack("workbench", locale)])], () => ({
      changed: uiText.text("workbench.scene.revision_changed"),
      shared: uiText.text("workbench.scene.shared"),
      conflict: uiText.text("common.error.conflict"),
      generic: uiText.text("workbench.scene.step-failed"),
    }));
    const kept = renderResultsInLocale(locale, preview, reread.apply_steps, [
      { part_id: "p-undo-conflict", state: "skipped", reason: "revision_changed" },
      { part_id: "p-undo-unknown", state: "skipped", reason: "shared" },
    ]);
    for (const [row, reason] of [[kept.rows[4]!, expected.changed], [kept.rows[5]!, expected.shared]] as const) {
      assert.ok(row.summary.includes(reason), `kept setting explained before expanding the row in ${locale}`);
      assert.ok(!row.paragraphs.includes(reason));
    }
    const rendered = renderResultsInLocale(locale, preview, reread.apply_steps, reread.latest_undo.steps);
    assert.equal(rendered.rows[4]?.paragraphs[0], expected.conflict, `undo conflict text_key in ${locale}`);
    assert.equal(rendered.rows[5]?.paragraphs[0], expected.generic, `undo unknown owner fallback in ${locale}`);
    assert.equal(rendered.fullText.includes("RAW_DEBUG_"), false, `undo raw debug message never leaks in ${locale}`);
    if (locale !== "zh") {
      assert.equal(rendered.fullText.includes(zhConflictWord), false, `no stale zh conflict string after switching to ${locale}`);
      assert.equal(rendered.fullText.includes(zhGenericWord), false, `no stale zh generic string after switching to ${locale}`);
    }
  }
});
