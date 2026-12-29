import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { setImmediate as flush } from "node:timers/promises";
import type { SkillImportPreview } from "@molis-ai/molis-work-contracts/services/skills";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";
import { SKILL_SETTINGS_CLIENT_SCRIPT } from "../apps/workbench/src/settings-capability-tabs.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { MiniElement } from "./fixtures/mini-element.js";

// The importer uses the selected option as the value of each added menu.
class SkillElement extends MiniElement {
  selected = false;
  onclick?: () => void;
  override append(...nodes: (MiniElement | string)[]) {
    super.append(...nodes);
    if (this.tagName === "SELECT") {
      this.value = (this.children.findLast(n => n instanceof SkillElement && n.selected) ?? this.children[0])?.value ?? "";
    }
  }
  override click() {
    if (!this.disabled) this.onclick?.();
    super.click();
  }
}

function click(button: MiniElement) {
  assert.equal(button.disabled, false);
  button.click();
  return flush();
}

function toggle(input: MiniElement, checked: boolean) {
  assert.equal(input.disabled, false);
  input.checked = checked;
  input.dispatchEvent({ type: "change" });
  return flush();
}

const skillDocument = () => ({ documentElement: {}, createElement: (tag: string) => new SkillElement(tag) });

interface RequestRecord {
  url: string;
  body: Record<string, unknown>;
}

function mountImportPanel(options: {
  locale?: "zh" | "en" | "ja";
  project?: string;
  preview: SkillImportPreview;
  confirmResult?: { plugin_id: string };
}) {
  const locale = options.locale ?? "en";
  const project = options.project ?? "proj-1";
  const requests: RequestRecord[] = [];
  let reloaded = 0;

  const root = new MiniElement("body");
  root.innerHTML = '<section data-kit-settings><template data-sk-import-sources></template><div></div></section>';
  Object.assign(root.querySelector("template")!, { content: { cloneNode() {
    const fragment = new MiniElement("#fragment");
    fragment.innerHTML = '<option value="claude-code" selected>Claude Code</option>';
    return fragment;
  } } });
  const panel = root.querySelector("div")!;
  const context = {
    document: skillDocument(),
    molisWorkRequest: async (url: string, init: { body?: Record<string, unknown> } = {}) => {
      const body = structuredClone(init.body ?? {});
      requests.push({ url, body });
      if (url.endsWith("/api/plugin-trust/skills/import/preview")) return structuredClone(options.preview);
      if (url.endsWith("/api/plugin-trust/skills/import/confirm")) return options.confirmResult ?? { plugin_id: options.preview.package.plugin_id };
      if (url.endsWith("/api/skills/list")) return { skills: [], scenes: [] };
      throw new Error(`unexpected request: ${url}`);
    },
    molisSkillUI: undefined as { importPanel(panel: MiniElement, project: string, reload: () => Promise<void>): void } | undefined,
  };

  const script = pageTextScriptForPacks(locale, [shippedPagePack("workbench", locale)]) + "\n" + SKILL_SETTINGS_CLIENT_SCRIPT;
  vm.runInNewContext(script, context);
  assert.ok(context.molisSkillUI, "molisSkillUI should register on globalThis");
  context.molisSkillUI!.importPanel(panel, project, async () => { reloaded += 1; });

  const findButton = () => panel.querySelectorAll("button")[0]!;
  const cancelButton = () => panel.querySelectorAll("button")[1]!;
  const confirmButton = () => panel.querySelector("[data-sk-import-confirm]")!;
  const removedBox = () => panel.querySelector("[data-sk-import-removed]")!;
  const removedIds = () => removedBox().querySelectorAll("[data-sk-import-removed-id]").map(n => n.dataset.skImportRemovedId);
  const removedNames = () => removedBox().querySelectorAll("[data-sk-import-removed-id]").map(n => n.textContent);
  const checkboxOf = (skillId: string) => {
    const found = panel.querySelectorAll("input").find(n => n.type === "checkbox" && n.value === skillId);
    assert.ok(found, `missing checkbox for ${skillId}`);
    return found;
  };
  const rows = () => panel.querySelectorAll(".skill-import-row");

  return { panel, requests, reloaded: () => reloaded, findButton, cancelButton, confirmButton, removedBox, removedIds, removedNames, checkboxOf, rows };
}

test("BL-skill-import-followups ① fresh import displays new status, file count and formatted byte size, with no removal warning", async () => {
  const ui = mountImportPanel({
    locale: "en",
    project: "proj-1",
    preview: {
      preview_id: "pv-fresh",
      package: { plugin_id: "11111111-1111-8111-8111-111111111111", installed: false },
      applies_to: "both",
      installed_skills: [],
      candidates: [
        { skill_id: "small", name: "Small Skill", description: "Compact", file_count: 1, bytes: 512, importable: true, applies_to: "both", applies_to_from: "file", compatibility: "portable", runs_scripts: false, change: "new" },
        { skill_id: "medium", name: "Medium Skill", description: "With refs", file_count: 3, bytes: 14_336, importable: true, applies_to: "both", applies_to_from: "suggested", compatibility: "portable", runs_scripts: false, change: "new" },
        { skill_id: "large", name: "Large Skill", description: "Heavy", file_count: 5, bytes: 1_572_864, importable: true, applies_to: "both", applies_to_from: "file", compatibility: "portable", runs_scripts: true, change: "new" },
      ],
    },
  });

  await click(ui.findButton());
  assert.deepEqual(ui.requests[0]?.body, { source: { kind: "runtime", runtime_id: "claude-code" } });
  const rows = ui.rows();
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(row => row.querySelector("[data-sk-import-change]")!.textContent), ["New", "New", "New"]);
  assert.deepEqual(rows.map(row => row.querySelector("[data-sk-import-meta]")!.textContent), [
    "1 file · 512 B",
    "3 files · 14 KB",
    "5 files · 1.5 MB",
  ]);
  assert.equal(ui.removedBox().hidden, true, "fresh import must not show a removal warning");
  assert.equal(ui.confirmButton().disabled, false);

  // Unchecking all new skills disables confirm without showing a removal warning.
  await toggle(ui.checkboxOf("small"), false);
  await toggle(ui.checkboxOf("medium"), false);
  await toggle(ui.checkboxOf("large"), false);
  assert.equal(ui.removedBox().hidden, true);
  assert.equal(ui.confirmButton().disabled, true);

  // Re-checking one re-enables confirm and submits only the selected skill.
  await toggle(ui.checkboxOf("medium"), true);
  assert.equal(ui.confirmButton().disabled, false);
  await click(ui.confirmButton());
  const confirmReq = ui.requests.find(r => r.url.endsWith("/skills/import/confirm"));
  assert.deepEqual(confirmReq, {
    url: "/projects/proj-1/api/plugin-trust/skills/import/confirm",
    body: { preview_id: "pv-fresh", skill_ids: ["medium"], scope: "project", applies_to: [{ skill_id: "medium", applies_to: "both" }] },
  });
  assert.equal(ui.reloaded(), 1);
});

test("BL-skill-import-followups ① re-import dynamically updates the will-be-removed list live as checkboxes change before confirm", async () => {
  const ui = mountImportPanel({
    locale: "en",
    project: "proj-1",
    preview: {
      preview_id: "pv-reimport",
      package: { plugin_id: "22222222-2222-8222-8222-222222222222", installed: true },
      applies_to: "both",
      installed_skills: [
        { skill_id: "notes", name: "Notes" },
        { skill_id: "broken", name: "Broken Skill" },
        { skill_id: "legacy", name: "Legacy Skill" },
      ],
      candidates: [
        { skill_id: "notes", name: "Notes", description: "Updated notes", file_count: 2, bytes: 2_560, importable: true, applies_to: "both", applies_to_from: "file", compatibility: "portable", runs_scripts: false, change: "upgrade" },
        { skill_id: "broken", name: "Broken Skill", description: "Bad frontmatter", file_count: 1, bytes: 300, importable: false, compatibility: "portable", reason: "Invalid frontmatter", runs_scripts: false, change: "upgrade" },
        { skill_id: "fresh", name: "Fresh Skill", description: "Brand new", file_count: 1, bytes: 800, importable: true, applies_to: "both", applies_to_from: "file", compatibility: "portable", runs_scripts: false, change: "new" },
      ],
    },
  });

  await click(ui.findButton());
  const rows = ui.rows();
  assert.deepEqual(rows.map(row => row.querySelector("[data-sk-import-change]")!.textContent), ["Update", "Update", "New"]);
  assert.deepEqual(rows.map(row => row.querySelector("[data-sk-import-meta]")!.textContent), [
    "2 files · 2.5 KB",
    "1 file · 300 B",
    "1 file · 800 B",
  ]);

  // Initially before confirm: `broken` (non-importable, unchecked) and `legacy` (missing from source) are listed as will-be-removed.
  assert.equal(ui.removedBox().hidden, false);
  assert.deepEqual(ui.removedIds(), ["broken", "legacy"]);
  assert.deepEqual(ui.removedNames(), ["Broken Skill", "Legacy Skill"]);
  assert.match(ui.removedBox().textContent, /Confirming will remove 2 installed Skills/);

  // Unchecking `notes` IMMEDIATELY adds `notes` to the removal list before confirm is clicked.
  await toggle(ui.checkboxOf("notes"), false);
  assert.equal(ui.removedBox().hidden, false);
  assert.deepEqual(ui.removedIds(), ["notes", "broken", "legacy"]);
  assert.match(ui.removedBox().textContent, /Confirming will remove 3 installed Skills/);

  // Re-checking `notes` IMMEDIATELY removes it from the removal list.
  await toggle(ui.checkboxOf("notes"), true);
  assert.deepEqual(ui.removedIds(), ["broken", "legacy"]);
  assert.match(ui.removedBox().textContent, /Confirming will remove 2 installed Skills/);

  // Unchecking `fresh` (a `new` candidate) does NOT add it to the removal list.
  await toggle(ui.checkboxOf("fresh"), false);
  assert.deepEqual(ui.removedIds(), ["broken", "legacy"]);
  assert.equal(ui.confirmButton().disabled, false);

  // Unchecking `notes` too disables confirm (0 chosen) while keeping all 3 installed skills in the removal list.
  await toggle(ui.checkboxOf("notes"), false);
  assert.deepEqual(ui.removedIds(), ["notes", "broken", "legacy"]);
  assert.equal(ui.confirmButton().disabled, true);

  // Re-checking `fresh` only (leaving `notes` unchecked) re-enables confirm and submits only `fresh`.
  await toggle(ui.checkboxOf("fresh"), true);
  assert.deepEqual(ui.removedIds(), ["notes", "broken", "legacy"]);
  assert.equal(ui.confirmButton().disabled, false);
  await click(ui.confirmButton());
  const confirmReq = ui.requests.find(r => r.url.endsWith("/skills/import/confirm"));
  assert.deepEqual(confirmReq?.body, { preview_id: "pv-reimport", skill_ids: ["fresh"], scope: "project", applies_to: [] });
});

test("BL-skill-import-followups ① re-import hides removal box when all installed skills remain checked and shows it immediately when one is unchecked", async () => {
  const ui = mountImportPanel({
    locale: "zh",
    project: "",
    preview: {
      preview_id: "pv-home-reimport",
      package: { plugin_id: "33333333-3333-8333-8333-333333333333", installed: true },
      applies_to: "both",
      installed_skills: [
        { skill_id: "alpha", name: "周报整理" },
        { skill_id: "beta", name: "会议纪要" },
      ],
      candidates: [
        { skill_id: "alpha", name: "周报整理", description: "整理周报", file_count: 1, bytes: 420, importable: true, applies_to: "both", applies_to_from: "file", compatibility: "portable", runs_scripts: false, change: "upgrade" },
        { skill_id: "beta", name: "会议纪要", description: "整理纪要", file_count: 2, bytes: 1_536, importable: true, applies_to: "both", applies_to_from: "file", compatibility: "portable", runs_scripts: false, change: "upgrade" },
      ],
    },
  });

  await click(ui.findButton());
  assert.equal(ui.removedBox().hidden, true, "nothing removed while all installed skills are checked");
  await toggle(ui.checkboxOf("beta"), false);
  assert.equal(ui.removedBox().hidden, false);
  assert.deepEqual(ui.removedNames(), ["会议纪要"]);
  assert.match(ui.removedBox().textContent, /确认后将移除 1 个已安装的技能/);

  await toggle(ui.checkboxOf("beta"), true);
  assert.equal(ui.removedBox().hidden, true, "re-checking hides removal box again");

  // Confirming in personal space (`project: ""`) submits `scope: "home"`.
  await click(ui.confirmButton());
  const confirmReq = ui.requests.find(r => r.url.endsWith("/skills/import/confirm"));
  assert.deepEqual(confirmReq, {
    url: "/projects/personal/api/plugin-trust/skills/import/confirm",
    body: { preview_id: "pv-home-reimport", skill_ids: ["alpha", "beta"], scope: "home", applies_to: [] },
  });
});

test("BL-skill-import-followups ① cancel closes preview without confirming or reloading, and personal project id submits home scope", async () => {
  const preview: SkillImportPreview = {
    preview_id: "pv-cancel",
    package: { plugin_id: "44444444-4444-8444-8444-444444444444", installed: true },
    applies_to: "both",
    installed_skills: [{ skill_id: "old", name: "Old" }],
    candidates: [
      { skill_id: "next", name: "Next", description: "New skill", file_count: 1, bytes: 200, importable: true, applies_to: "both", applies_to_from: "file", compatibility: "portable", runs_scripts: false, change: "new" },
    ],
  };

  // Cancel flow never invokes confirm or reload.
  const cancelled = mountImportPanel({ locale: "ja", project: "personal", preview });
  await click(cancelled.findButton());
  assert.equal(cancelled.rows()[0]!.querySelector("[data-sk-import-change]")!.textContent, "新規");
  assert.equal(cancelled.rows()[0]!.querySelector("[data-sk-import-meta]")!.textContent, "1 件のファイル · 200 B");
  assert.match(cancelled.removedBox().textContent, /確定すると 1 件のインストール済みスキルが取り外されます/);
  await click(cancelled.cancelButton());
  assert.equal(cancelled.panel.hidden, true);
  assert.equal(cancelled.requests.some(r => r.url.endsWith("/skills/import/confirm")), false);
  assert.equal(cancelled.reloaded(), 0);

  // Confirming when `project` is `"personal"` sends `scope: "home"` for both confirm and post-import enable.
  const confirmed = mountImportPanel({ locale: "ja", project: "personal", preview });
  await click(confirmed.findButton());
  await click(confirmed.confirmButton());
  const confirmReq = confirmed.requests.find(r => r.url.endsWith("/skills/import/confirm"));
  assert.equal(confirmReq?.body.scope, "home");
  const listReq = confirmed.requests.find(r => r.url.endsWith("/api/skills/list"));
  assert.equal(listReq?.url, "/api/skills/list", "personal post-import enable lists Home skills, not /projects/personal");
});

async function skillDetail(project: string, local?: "manual", fail?: "body" | "retry" | "check_result") {
  const root = new MiniElement("body"), box = new MiniElement("section"), notice = new MiniElement("div");
  root.append(box, notice);
  const ref = { source: { kind: "plugin", plugin_id: "39118601-276f-43fe-84ee-2dbb379fd92b" }, install_id: "shared", skill_id: "review" };
  const skill = { name: "Review", description: "Review notes", applies_to: "both", ref,
    state: "manual", local_state: local, pack: { title: "Methods", scope: "home" }, availability: { available: true }, tools: [], resources: [] };
  const requests: RequestRecord[] = [];
  const packs = [shippedPagePack("workbench", "en")];
  const view = createUiFailureView({
    createElement: tag => new SkillElement(tag), readText: pageTextForPacks("en", packs),
    setTimeout, clearTimeout: () => {}, copy: async () => {},
  });
  let clickStep: (event: { target: MiniElement }) => void = () => assert.fail("No recovery handler");
  view.install({ documentElement: { dataset: {} }, addEventListener: (_, fn) => { clickStep = fn; } });
  let checks = 0;
  const context = {
    document: skillDocument(), crypto,
    molisWorkRequest: Object.assign(async (url: string, init: { body: Record<string, unknown> }) => {
      const body = structuredClone(init.body);
      requests.push({ url, body });
      if (fail === "body" && requests.length === 1) throw Object.assign(new Error("Read failed"), { recovery: "retry" });
      if (fail && body.state === "manual") throw Object.assign(new Error("Could not confirm undo"), { recovery: fail });
      if (url.endsWith("/api/skills/body")) return { results: [{ ok: true, body: "Read  notes\nfirst" }] };
      if (url.endsWith("/api/skills/set")) return { ...skill, state: body.state === "inherit" ? "manual" : body.state };
      throw new Error(url);
    }, { show: view.show }),
    molisSkillUI: undefined as { detail(box: MiniElement, value: object, project: string, hooks: { notice: MiniElement; redraw(): void; reload(): void }): void } | undefined,
  };
  vm.runInNewContext(pageTextScriptForPacks("en", packs) + "\n" + SKILL_SETTINGS_CLIENT_SCRIPT, context);
  const draw = () => { box.replaceChildren(); context.molisSkillUI!.detail(box, skill, project, { notice, redraw: draw,
    reload() { checks++; skill.state = "off"; draw(); } }); };
  draw();
  await flush();
  const read = { url: (project ? "/projects/" + project : "") + "/api/skills/body", body: { refs: [ref] } };
  return { requests, box, notice, read, checks: () => checks, clickStep };
}

for (const [project, base, scope, previous, label] of [
  ["personal", "/projects/personal", "project", "manual", "Global Skill · Changes apply only to your Personal Space"],
  ["p", "/projects/p", "project", undefined, "Global Skill · Changes apply only to this project"],
  ["", "", "home", "manual", "Global Skill · Changes apply to global settings"],
] as const) test("Skill details read, change and restore in the selected settings layer " + (project || "global"), async () => {
  const ui = await skillDetail(project, previous);
  assert.equal(ui.box.querySelector("article")!.textContent, "Read  notes\nfirst");
  await click(ui.box.querySelector("[data-sk-body]")!);
  assert.equal(ui.box.querySelector("pre")!.textContent, "Read  notes\nfirst");
  await toggle(ui.box.querySelectorAll("input").find(n => n.value === "auto")!, true);
  assert.equal(ui.box.querySelector("input:checked")!.value, "auto");
  await click(ui.notice.querySelector("button")!);
  const setting = (state: string) => ({ url: base + "/api/skills/set", body: { scope, install_id: "shared", skill_id: "review", state } });
  assert.deepEqual(ui.requests, [ui.read, setting("auto"), ui.read, setting(previous ?? "inherit"), ui.read]);
  assert.equal(ui.box.querySelector("input:checked")!.value, "manual");
  assert.ok(ui.box.querySelector("header")!.textContent.includes(label));
});

test("Retry on a failed Skill body reads that same text and clears the old error", async () => {
  const ui = await skillDetail("personal", "manual", "body");
  await click(ui.box.querySelector("[data-sk-body]")!);
  const retry = ui.box.querySelector("[data-molis-failure-step=retry]")!;
  assert.ok(retry);
  ui.clickStep({ target: retry });
  await flush();
  assert.deepEqual(ui.requests, [ui.read, ui.read]);
  const result = ui.box.querySelector("pre")!;
  assert.equal(result.textContent, "Read  notes\nfirst");
  assert.equal(result.closest("[role=alert]"), null);
  assert.equal(ui.box.textContent.includes("Read failed"), false);
});

for (const recovery of ["retry", "check_result"] as const) test("A failed Skill undo offers only a fresh read, " + recovery, async () => {
  const ui = await skillDetail("p", "manual", recovery);
  await toggle(ui.box.querySelectorAll("input").find(n => n.value === "auto")!, true);
  await click(ui.notice.querySelector("button")!);
  assert.ok(ui.notice.textContent.includes("Could not confirm undo"));
  const check = ui.notice.querySelector("button");
  assert.equal(check?.textContent, "Check the result first");
  await click(check!);
  assert.equal(ui.checks(), 1);
  assert.equal(ui.box.querySelector("input:checked")!.value, "off");
  assert.deepEqual(ui.requests.map(r => r.body.state ?? r), [ui.read, "auto", ui.read, "manual"]);
  assert.equal(ui.notice.hidden, true);
});
