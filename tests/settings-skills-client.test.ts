import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { setImmediate as flush } from "node:timers/promises";
import type { SkillImportCandidate, SkillImportPreview } from "@molis-ai/molis-work-contracts/services/skills";
import { pageRequest } from "./fixtures/page-request.js";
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

interface RequestRecord { url: string; body: Record<string, unknown> }

function skillPage(locale: string, reply: (call: RequestRecord) => unknown) {
  const root = new SkillElement("body"), requests: RequestRecord[] = [], packs = [shippedPagePack("workbench", locale)];
  const createElement = (tag: string) => new SkillElement(tag);
  const molisWorkRequest = pageRequest({
    origin: "https://example.test", token: () => "page", newKey: () => crypto.randomUUID(), readText: pageTextForPacks(locale, packs),
    async fetch(url, init) {
      const call = { url: new URL(url).pathname, body: JSON.parse(String(init.body)) };
      requests.push(call);
      const answer = await reply(call);
      return answer instanceof Response ? answer : Response.json(answer);
    },
  }, createElement, { documentElement: { dataset: {} }, addEventListener: (type, fn) => root.addEventListener(type, e => fn({ target: e.target })) });
  const context = {
    document: { documentElement: {}, createElement }, crypto, molisWorkRequest,
    molisSkillUI: undefined as {
      importPanel(panel: MiniElement, project: string, reload: () => Promise<void>): void;
      detail(box: MiniElement, value: object, project: string, hooks: { notice: MiniElement; redraw(): void; reload(): void }): void;
    } | undefined,
  };
  vm.runInNewContext(pageTextScriptForPacks(locale, packs) + "\n" + SKILL_SETTINGS_CLIENT_SCRIPT, context);
  assert.ok(context.molisSkillUI);
  return { root, requests, ui: context.molisSkillUI };
}

function reviewSkill(local?: "manual") {
  const ref = { source: { kind: "plugin", plugin_id: "39118601-276f-43fe-84ee-2dbb379fd92b" }, install_id: "shared", skill_id: "review" };
  return { name: "Review", description: "Review notes", applies_to: "both", ref,
    state: "manual", local_state: local, pack: { plugin_id: ref.source.plugin_id, title: "Methods", scope: "home" }, availability: { available: true }, tools: [], resources: [] };
}

const candidate = (skill_id: string, name: string, bytes: number, fields: Partial<SkillImportCandidate> = {}): SkillImportCandidate => ({
  skill_id, name, description: name, bytes, file_count: 1, importable: true,
  ...(fields.importable === false ? {} : { applies_to: "both", applies_to_from: "file" }),
  compatibility: "portable", runs_scripts: false, change: "new", ...fields,
});
const preview = (preview_id: string, candidates: SkillImportCandidate[], installed_skills: SkillImportPreview["installed_skills"] = []): SkillImportPreview => ({
  preview_id, candidates, installed_skills, applies_to: "both",
  package: { plugin_id: "39118601-276f-43fe-84ee-2dbb379fd92b", installed: installed_skills.length > 0 },
});
const notes = preview("pv-notes", [candidate("review", "Review", 200)], [{ skill_id: "old", name: "Old" }]);

function mountImportPanel({ locale = "en", project = "proj-1", found = notes, skills = [], before }: {
  locale?: "zh" | "en" | "ja"; project?: string; found?: SkillImportPreview; skills?: ReturnType<typeof reviewSkill>[]; before?(url: string): void | Promise<void>;
} = {}) {
  let reloaded = 0;
  const { root, requests, ui } = skillPage(locale, async ({ url }) => {
    await before?.(url);
    if (url.endsWith("/skills/import/directory")) return { status: "selected", directory_id: "chosen" };
    if (url.endsWith("/skills/import/preview")) return found;
    if (url.endsWith("/skills/import/confirm")) return { plugin_id: found.package.plugin_id };
    if (url.endsWith("/api/skills/list")) return { skills, scenes: [] };
    throw new Error("unexpected request: " + url);
  });
  root.innerHTML = '<section data-kit-settings><template data-sk-import-sources></template><div></div></section>';
  Object.assign(root.querySelector("template")!, { content: { cloneNode() {
    const fragment = new MiniElement("#fragment");
    fragment.innerHTML = '<option value="claude-code" selected>Claude Code</option><option value="codex">Codex</option>';
    return fragment;
  } } });
  const panel = root.querySelector("div")!;
  const open = () => ui.importPanel(panel, project, async () => { reloaded++; });
  open();
  const change = (value: string) => {
    const select = panel.querySelector("select")!;
    select.value = value;
    select.dispatchEvent({ type: "change" });
  };
  const removedBox = () => panel.querySelector("[data-sk-import-removed]")!;
  const removed = () => removedBox().querySelectorAll("[data-sk-import-removed-id]");
  return { panel, open, requests, reloaded: () => reloaded, change, removedBox,
    removedIds: () => removed().map(n => n.dataset.skImportRemovedId), removedNames: () => removed().map(n => n.textContent),
    scan: () => click(panel.querySelector("button")!), cancel: () => click(panel.querySelectorAll("button")[1]!),
    confirm: () => panel.querySelector("[data-sk-import-confirm]")!, rows: () => panel.querySelectorAll(".skill-import-row"),
    choose: (id: string, on: boolean) => toggle(panel.querySelectorAll("input").find(n => n.type === "checkbox" && n.value === id)!, on),
    confirmed: () => requests.find(r => r.url.endsWith("/skills/import/confirm")),
  };
}

test("BL-skill-import-followups ① fresh import displays new status, file count and formatted byte size, with no removal warning", async () => {
  const ui = mountImportPanel({ found: preview("pv-fresh", [
    candidate("small", "Small Skill", 512), candidate("medium", "Medium Skill", 14_336, { file_count: 3, applies_to_from: "suggested" }),
    candidate("large", "Large Skill", 1_572_864, { file_count: 5, runs_scripts: true }),
  ]) });
  await ui.scan();
  assert.deepEqual(ui.requests[0]?.body, { source: { kind: "runtime", runtime_id: "claude-code" } });
  assert.deepEqual(ui.rows().map(row => row.querySelector("[data-sk-import-change]")!.textContent), ["New", "New", "New"]);
  assert.deepEqual(ui.rows().map(row => row.querySelector("[data-sk-import-meta]")!.textContent), ["1 file · 512 B", "3 files · 14 KB", "5 files · 1.5 MB"]);
  assert.equal(ui.removedBox().hidden, true);
  assert.equal(ui.confirm().disabled, false);
  for (const id of ["small", "medium", "large"]) await ui.choose(id, false);
  assert.equal(ui.removedBox().hidden, true);
  assert.equal(ui.confirm().disabled, true);
  await ui.choose("medium", true);
  await click(ui.confirm());
  assert.deepEqual(ui.confirmed(), {
    url: "/projects/proj-1/api/plugin-trust/skills/import/confirm",
    body: { preview_id: "pv-fresh", skill_ids: ["medium"], scope: "project", applies_to: [{ skill_id: "medium", applies_to: "both" }] },
  });
  assert.equal(ui.reloaded(), 1);
});

test("BL-skill-import-followups ① re-import dynamically updates the will-be-removed list live as checkboxes change before confirm", async () => {
  const ui = mountImportPanel({ found: preview("pv-reimport", [
    candidate("notes", "Notes", 2_560, { file_count: 2, change: "upgrade" }),
    candidate("broken", "Broken Skill", 300, { importable: false, change: "upgrade", reason: "Invalid frontmatter" }),
    candidate("fresh", "Fresh Skill", 800),
  ], [{ skill_id: "notes", name: "Notes" }, { skill_id: "broken", name: "Broken Skill" }, { skill_id: "legacy", name: "Legacy Skill" }]) });
  await ui.scan();
  assert.deepEqual(ui.rows().map(row => row.querySelector("[data-sk-import-change]")!.textContent), ["Update", "Update", "New"]);
  assert.deepEqual(ui.rows().map(row => row.querySelector("[data-sk-import-meta]")!.textContent), ["2 files · 2.5 KB", "1 file · 300 B", "1 file · 800 B"]);
  const missing = ["broken", "legacy"], all = ["notes", ...missing];
  const expectRemoved = (ids: string[], disabled = false) => {
    assert.equal(ui.removedBox().hidden, false);
    assert.deepEqual(ui.removedIds(), ids);
    assert.ok(ui.removedBox().textContent.includes("Confirming will remove " + ids.length + " installed Skills"));
    assert.equal(ui.confirm().disabled, disabled);
  };
  expectRemoved(missing);
  assert.deepEqual(ui.removedNames(), ["Broken Skill", "Legacy Skill"]);
  await ui.choose("notes", false);
  expectRemoved(all);
  await ui.choose("notes", true);
  expectRemoved(missing);
  await ui.choose("fresh", false);
  expectRemoved(missing);
  await ui.choose("notes", false);
  expectRemoved(all, true);
  await ui.choose("fresh", true);
  expectRemoved(all);
  await click(ui.confirm());
  assert.deepEqual(ui.confirmed()?.body, { preview_id: "pv-reimport", skill_ids: ["fresh"], scope: "project", applies_to: [] });
});

test("BL-skill-import-followups ① re-import hides removal box when all installed skills remain checked and shows it immediately when one is unchecked", async () => {
  const ui = mountImportPanel({ locale: "zh", project: "", found: preview("pv-home-reimport", [
    candidate("alpha", "周报整理", 420, { change: "upgrade" }), candidate("beta", "会议纪要", 1_536, { file_count: 2, change: "upgrade" }),
  ], [{ skill_id: "alpha", name: "周报整理" }, { skill_id: "beta", name: "会议纪要" }]) });
  await ui.scan();
  assert.equal(ui.removedBox().hidden, true);
  await ui.choose("beta", false);
  assert.equal(ui.removedBox().hidden, false);
  assert.deepEqual(ui.removedNames(), ["会议纪要"]);
  assert.ok(ui.removedBox().textContent.includes("确认后将移除 1 个已安装的技能"));
  await ui.choose("beta", true);
  assert.equal(ui.removedBox().hidden, true);
  await click(ui.confirm());
  assert.deepEqual(ui.confirmed(), {
    url: "/projects/personal/api/plugin-trust/skills/import/confirm",
    body: { preview_id: "pv-home-reimport", skill_ids: ["alpha", "beta"], scope: "home", applies_to: [] },
  });
});

test("BL-skill-import-followups ① cancel closes preview without confirming or reloading, and personal project id submits home scope", async () => {
  const ui = mountImportPanel({ locale: "ja", project: "personal" });
  await ui.scan();
  assert.equal(ui.rows()[0]!.querySelector("[data-sk-import-change]")!.textContent, "新規");
  assert.equal(ui.rows()[0]!.querySelector("[data-sk-import-meta]")!.textContent, "1 件のファイル · 200 B");
  assert.ok(ui.removedBox().textContent.includes("確定すると 1 件のインストール済みスキルが取り外されます"));
  await ui.cancel();
  assert.equal(ui.panel.hidden, true);
  assert.equal(ui.confirmed(), undefined);
  assert.equal(ui.reloaded(), 0);
  ui.open();
  await ui.scan();
  await click(ui.confirm());
  assert.equal(ui.confirmed()?.body.scope, "home");
  assert.equal(ui.requests.at(-1)?.url, "/api/skills/list", "personal post-import enable lists Home skills");
});

for (const when of ["directory", "preview", "ready"]) test("Skill import discards the previous source on change: " + when, async () => {
  const pending = Promise.withResolvers<void>();
  const ui = mountImportPanel({ before: url => url.endsWith("/" + when) ? pending.promise : undefined });
  if (when === "directory") ui.change("project_directory");
  await ui.scan();
  const stale = ui.confirm();
  ui.change("codex");
  pending.resolve();
  await flush();
  assert.equal(ui.confirm(), null);
  stale?.click();
  await flush();
  assert.equal(ui.confirmed(), undefined);
  assert.equal(ui.requests.length, 1);
  await ui.scan();
  assert.deepEqual(ui.requests.at(-1)?.body, { source: { kind: "runtime", runtime_id: "codex" } });
  assert.equal(ui.confirm().disabled, false);
});

test("Skill import retries the enable list without rescanning or reinstalling", async () => {
  let offline = true;
  const ui = mountImportPanel({ project: "personal", skills: [reviewSkill()], before(url) {
    if (url.endsWith("/list") && offline) throw new Error("offline");
  } });
  await ui.scan();
  await click(ui.confirm());
  assert.ok(ui.panel.textContent.includes("Imported"));
  assert.ok(ui.panel.textContent.includes("Can’t reach the Molis Work service"));
  assert.equal(ui.confirm(), null);
  offline = false;
  await click(ui.panel.querySelector("[data-molis-failure-step=retry]")!);
  assert.deepEqual(ui.requests.map(r => r.url), [
    "/projects/personal/api/plugin-trust/skills/import/preview", "/projects/personal/api/plugin-trust/skills/import/confirm",
    "/api/skills/list", "/api/skills/list",
  ]);
  assert.equal(ui.reloaded(), 1);
  assert.equal(ui.panel.querySelector(".skill-enable-row strong")!.textContent, "Review");
  assert.equal(ui.panel.querySelector("input:checked")!.value, "manual");
  await click(ui.panel.querySelectorAll("button").at(-1)!);
  assert.equal(ui.panel.hidden, true);
});

for (const during of ["confirm", "list"]) test("An old Skill import cannot take over the next panel during " + during, async () => {
  const pending = Promise.withResolvers<void>();
  const ui = mountImportPanel({ skills: during === "list" ? [reviewSkill()] : [], before: url => url.endsWith("/" + during) ? pending.promise : undefined });
  await ui.scan();
  await click(ui.confirm());
  const close = ui.panel.querySelectorAll("button").find(n => n.textContent === "Close" || n.textContent === "Cancel")!;
  await click(close);
  ui.open();
  ui.change("codex");
  await ui.scan();
  const now = ui.confirm();
  pending.resolve();
  await flush();
  assert.equal(ui.panel.hidden, false);
  assert.equal(ui.confirm(), now);
  assert.equal(ui.panel.querySelector("select")!.value, "codex");
  assert.equal(ui.requests.filter(r => r.url.endsWith("/confirm")).length, 1);
});

async function skillDetail(project: string, local?: "manual", fail?: "body" | "retry" | "check_result") {
  const box = new MiniElement("section"), notice = new MiniElement("div");
  const skill = reviewSkill(local), { ref } = skill;
  let checks = 0;
  const { root, requests, ui } = skillPage("en", ({ url, body }) => {
    if (fail === "body" && requests.length === 1) return Response.json({ error: "Read failed", recovery: "retry" }, { status: 503 });
    if (fail && body.state === "manual") return Response.json({ error: "Could not confirm undo", recovery: fail }, { status: 503 });
    if (url.endsWith("/api/skills/body")) return { results: [{ ok: true, body: "Read  notes\nfirst" }] };
    if (url.endsWith("/api/skills/set")) return { ...skill, state: body.state === "inherit" ? "manual" : body.state };
    throw new Error(url);
  });
  root.append(box, notice);
  const draw = () => { box.replaceChildren(); ui.detail(box, skill, project, { notice, redraw: draw,
    reload() { checks++; skill.state = "off"; draw(); } }); };
  draw();
  await flush();
  const read = { url: (project ? "/projects/" + project : "") + "/api/skills/body", body: { refs: [ref] } };
  return { requests, box, notice, read, checks: () => checks };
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
  await click(retry);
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
