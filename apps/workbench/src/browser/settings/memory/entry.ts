import type { SettingLayer, SettingSource } from "@molis-ai/molis-work-contracts/platform/settings";
import type { MemoryExportPackage, MemoryImportResult, MemoryPrefs, MemoryPrefsChange, MemoryReaderCards, MemoryReadersView } from "@molis-ai/molis-work-contracts/services/memory";
import { escapeHtml, localDate, renderButton, renderSettingRow, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { spacesPicker } from "../../memory/places.js";

interface PreferenceSetting { key: string; revision: string; source: SettingSource; value: MemoryPrefs; layers: Partial<Record<SettingSource, MemoryPrefs>> }
/** 每晚最多调用模型几次, on the person's own page alone. Null: no limit. */
type NightlySetting = Omit<PreferenceSetting, "value" | "layers"> & { value: number | null };
interface Choices { preference_setting: PreferenceSetting; nightly?: NightlySetting; prefs: MemoryPrefs; readers: MemoryReadersView; who: MemoryReaderCards[]; unfinished: number }

const NIGHTLY = [5, 10, 20, 50];
const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
/** 自己记 is one switch: noticing things in the person's work, and keeping them. Off, what they ask to have remembered still is. */
const SWITCHES: Record<string, { on(prefs: MemoryPrefs): boolean; set(on: boolean): MemoryPrefsChange }> = {
  auto: { on: prefs => prefs.form && prefs.auto && prefs.learn_from_work, set: on => on ? { form: true, auto: true, learn_from_work: true } : { auto: false, learn_from_work: false } },
  learn_from_ui: { on: prefs => prefs.learn_from_ui, set: on => ({ learn_from_ui: on }) },
  auto_merge: { on: prefs => prefs.auto_merge, set: on => ({ auto_merge: on }) },
};

export function mount(root: HTMLElement): void {
  const project = root.dataset.project || "",  scope: SettingLayer = root.dataset.memoryScope === "project" ? "project" : "personal";
  const projects = JSON.parse(root.dataset.memoryProjects ?? "[]") as { project_id: string; display_name: string }[];
  const base = (project ? "/projects/" + encodeURIComponent(project) : "") + "/api/memory";
  const at = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>(`[data-memory-${name}]`)!;
  const get = <T>(path: string) => molisWorkRequest<T>(base + path);
  const post = <T>(path: string, body: object) => molisWorkRequest<T>(base + path, { body });
  let choices: Choices | undefined, busy = false, late = false, failed = false;
  /** The switch the keyboard was on when it was pressed: held back while it is saved, it loses it. */
  let on: { memoryPref?: string; memoryReader?: string } | undefined;

  const fail = (error: unknown) => { molisWorkRequest.show(at("error"), error); at("error").hidden = false; };
  function paint(): void {
    if (!choices) {
      if (failed) at("who").innerHTML = `<p class="settings-muted">${escapeHtml(say("workbench.settings-memory.unread"))}</p>${renderButton({ label: say("workbench.memory-page.read-again"), size: "sm", variant: "secondary", attrs: { "data-memory-read-again": "" } })}`;
      return;
    }
    const { prefs, preference_setting: setting, nightly, readers, who, unfinished } = choices;
    for (const box of root.querySelectorAll<HTMLInputElement>("[data-memory-pref]")) { box.checked = SWITCHES[box.dataset.memoryPref!].on(prefs); box.disabled = busy; }
    const most = root.querySelector<HTMLSelectElement>("[data-memory-nightly]");
    if (most && nightly) {
      const { value } = nightly, option = (calls: number | null) => new Option(calls === null ? say("workbench.settings-memory.nightly-any") : say("workbench.settings-memory.nightly-n", { count: calls }), String(calls ?? ""), false, calls === value);
      most.replaceChildren(...[null, ...[...new Set([...NIGHTLY, ...value === null ? [] : [value]])].sort((a, b) => a - b)].map(option));
      most.disabled = busy;
    }
    const follow = root.querySelector<HTMLElement>("[data-memory-follow]");
    if (follow) {
      follow.hidden = !Object.hasOwn(setting.layers, "project");
      at("source").textContent = say("workbench.settings-memory.follow-hint");
    }
    const opens = (one: MemoryReaderCards) => !one.opens.length ? say("workbench.settings-memory.opens-none") : one.only ? say("workbench.settings-memory.opens-only", { cards: globalThis.listArg(one.only) }) : one.closed.length ? globalThis.format.list.text(one.opens) : say("workbench.settings-memory.opens-all");
    const row = (reader: string, name: string, hint: string, allowed: boolean) =>
      renderSettingRow({ name, hint, label: true, control: renderSwitch({ checked: allowed, disabled: busy, attrs: { "data-memory-reader": reader, "aria-label": name } }) });
    at("who").innerHTML = who.map(one => row(one.reader, one.name, opens(one), one.reader === "assistant" ? readers.assistant : readers.plugin[one.reader] ?? readers.plugins)).join("")
      + row("plugins", say("workbench.settings-memory.later-plugins"), say("workbench.settings-memory.later-plugins-hint"), readers.plugins)
      + row("mcp_clients", say("workbench.settings-memory.outside-tools"), say(scope === "project" ? "workbench.settings-memory.outside-tools-project-hint" : "workbench.settings-memory.outside-tools-hint"), readers.mcp_clients);
    if (on && !busy && document.activeElement === document.body)
      root.querySelector<HTMLElement>(on.memoryReader ? `[data-memory-reader="${CSS.escape(on.memoryReader)}"]` : `[data-memory-pref="${on.memoryPref}"]`)?.focus({ preventScroll: true });
    if (!busy) on = undefined;
    at("unfinished").hidden = !unfinished;
    at("unfinished-count").textContent = say("workbench.settings-memory.unfinished-hint", { count: unfinished });
  }
  async function load(): Promise<void> {
    late = false;
    try { choices = await get<Choices>("/choices?scope=" + scope); at("error").hidden = true; failed = false; } catch (error) { failed = true; fail(error); }
    paint();
  }
  /** What was asked for is done one after the other, each from what the page says by then; afterwards it says what is so now, whichever way it went. */
  let last: Promise<unknown> = Promise.resolve(), exporting: Promise<unknown> | undefined;
  const run = (work: () => Promise<string | void>): Promise<boolean> => { const mine = last.then(() => doing(work)); last = mine; return mine; };
  async function doing(work: () => Promise<string | void>): Promise<boolean> {
    busy = true;
    at("error").hidden = true;
    paint();
    let failure: unknown, done = true;
    try { const words = await work(); if (words) window.molisToast?.(words); } catch (error) { failure = error; done = false; }
    busy = false;
    await load();
    if (!done) fail(failure);
    return done;
  }
  const saveNightly = (calls: number | null) => run(async () => {
    const { key, revision } = choices!.nightly!;
    await post("/prefs", { key, layer: "personal", expected_revision: revision, request_id: crypto.randomUUID(), change: calls === null ? { inherit: true } : { set: calls } });
  });
  const savePrefs = (change: MemoryPrefsChange | null) => run(async () => {
    const { preference_setting: setting } = choices!;
    await post("/prefs", { key: setting.key, layer: scope, expected_revision: setting.revision, request_id: crypto.randomUUID(), change: change ? { set: { ...(setting.layers[scope] ?? setting.value), ...change } } : { inherit: true } });
  });
  const sure = (open: boolean) => { at("forget-sure").hidden = !open; at("forget").setAttribute("aria-expanded", String(open)); at(open ? "forget-no" : "forget").focus(); };
  const spaces = scope === "project" ? { spaces: [project] } : {};

  root.addEventListener("change", event => {
    const box = event.target as HTMLInputElement, { memoryPref, memoryReader } = box.dataset;
    if (memoryPref || memoryReader) on = { memoryPref, memoryReader };
    if (memoryPref) void savePrefs(SWITCHES[memoryPref].set(box.checked));
    if (memoryReader) { const allowed = box.checked; void run(async () => { await post("/readers", { scope, reader: memoryReader, allowed }); }); }
    if (box.matches("[data-memory-nightly]")) void saveNightly(box.value ? Number(box.value) : null);
    if (box.matches("[data-memory-import]")) void importFrom(box);
  });
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (!button) return;
    if (button.matches("[data-memory-read-again]")) void load();
    if (button.matches("[data-memory-inherit]")) void savePrefs(null);
    if (button.matches("[data-memory-import-choose]")) at<HTMLInputElement>("import").click();
    if (button.matches("[data-memory-go-on]")) void run(async () => { await post("/upkeep", {}); });
    if (button.matches("[data-memory-forget]")) sure(at("forget-sure").hidden);
    if (button.matches("[data-memory-forget-no]")) sure(false);
    if (button.matches("[data-memory-forget-yes]")) { sure(false); void run(async () => { await post("/clear", { ...spaces, operation_id: crypto.randomUUID() }); changedElsewhere(); return say("workbench.settings-memory.forgotten"); }); }
    // Pressed again before the file is there: it is the same one they are waiting for.
    if (button.matches("[data-memory-export]")) exporting ??= run(async () => {
      const { package: pack } = await post<{ package: MemoryExportPackage }>("/export", spaces), link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([JSON.stringify(pack, null, 2)], { type: "application/json" }));
      link.download = `molis-memory-${scope}-${localDate()}.json`;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      return say("workbench.settings-memory.exported");
    }).finally(() => { exporting = undefined; });
  });
  /** The 「记忆」 page and the block beside a conversation read again what is so now. */
  const changedElsewhere = () => document.dispatchEvent(new CustomEvent("molis-work:memory-changed", { detail: { from: "settings" } }));
  async function importFrom(box: HTMLInputElement): Promise<void> {
    const file = box.files?.[0], place = at("import-to");
    box.value = "";
    if (!file) return;
    let pack: unknown;
    try { pack = JSON.parse(await file.text()); } catch { fail(new Error(say("workbench.settings-memory.not-a-package"))); return; }
    // A package does not say where its memories are used: the person does.
    const about = document.createElement("p"), leave = document.createElement("div");
    about.textContent = say("workbench.settings-memory.import-where", { file: file.name });
    leave.innerHTML = `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm"></button>`;
    leave.firstElementChild!.textContent = say("workbench.settings-memory.import-not");
    leave.firstElementChild!.addEventListener("click", () => { place.hidden = true; at("import-choose").focus(); });
    place.replaceChildren(about, spacesPicker({ value: [], projects, confirm: say("workbench.settings-memory.import-here"), choose: chosen => {
      place.hidden = true;
      void run(async () => {
        const { written, skipped, refused } = await post<MemoryImportResult>("/import", { spaces: chosen, package: pack, operation_id: crypto.randomUUID() });
        changedElsewhere();
        // Nothing went in without a word: what was here already, and what waits for the person or was not taken.
        return globalThis.format.list.text([say("workbench.settings-memory.imported-n", { count: written }), ...skipped ? [say("workbench.settings-memory.imported-skipped", { count: skipped })] : [],
          ...refused ? [say("workbench.settings-memory.imported-refused", { count: refused })] : []]);
      });
    } }), leave);
    place.hidden = false;
    place.querySelector<HTMLElement>("button")?.focus();
  }

  const listening = new AbortController(), { signal } = listening;
  const again = () => { if (!root.isConnected) { listening.abort(); return; } if (busy || root.contains(document.activeElement)) { late = true; return; } void load(); };
  document.addEventListener("molis-work:memory-changed", again, { signal });
  root.addEventListener("focusout", () => { if (late) queueMicrotask(again); }, { signal });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") again(); }, { signal });
  void load();
}
