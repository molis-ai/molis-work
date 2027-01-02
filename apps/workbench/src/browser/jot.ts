import { readLocalItem } from "./local-storage.js";
import { PERSONAL_SPACE_PROJECT_ID as PERSONAL } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import { createImeGuard, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readClientPluginDirectory, readClientPluginTitles } from "../client-directory.js";
import { enablePlugin, readBase64, spacePlugins } from "./browser-utils.js";
import { createContextApi, pendingRequest } from "./contextual/api.js";
import { importTeamFile, teamDestination, teamSaveNotice } from "./team-workbench.js";
import type { BarMenus } from "./shell/bar-menus.js";
import type { createPlacement } from "./shell/placement.js";

/**
 * 「记一句」 (src/jot.ts draws it): a sentence into the personal space, from its home or from a project without leaving it.
 * What the person typed is sent and kept exactly (decision 91): a sentence that was not saved stays in the field across close/reopen.
 */
interface Place { plugin: string; intake: string; name: string; on: boolean }
interface Draft { text: string; sent?: { id: string; plugin: string; words: string } }

const LAST = "molis.home-action:jot-to", DRAFT = "molis.jot-draft";
const store = (key: string, value: string) => {
  try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); return true; }
  catch { return false; } // Storage may be blocked. This page still holds the words.
};
const storedDraft = (raw: string | null): Draft => {
  try { return JSON.parse(raw ?? "null") ?? { text: "" }; } catch { return { text: "" }; }
};
const fields = /* @__PURE__ */ new Set<() => void>();
const pending = /* @__PURE__ */ new Map<string, string>();
const keyOf = (plugin: string, words: string) => JSON.stringify([plugin, words]);
let draft: Draft | undefined, shared: string | null;
const readShared = () => {
  const raw = readLocalItem(DRAFT);
  if (!draft || shared !== raw) {
    shared = raw;
    draft = storedDraft(raw);
    pending.clear();
    const { sent } = draft;
    if (sent) pending.set(keyOf(sent.plugin, sent.words), sent.id);
    for (const show of fields) show();
  }
  return draft;
};
const unsaved = () => {
  if (draft) return draft;
  addEventListener("storage", event => {
    if (event.key !== DRAFT) return;
    readShared();
  });
  return readShared();
};
const keep = (next: Draft) => {
  const hasText = next.text.trim();
  if (!hasText) pending.clear();
  draft = hasText ? next : { text: next.text };
  const raw = hasText ? JSON.stringify(next) : "";
  if (store(DRAFT, raw)) shared = raw || null;
  for (const show of fields) show();
};

const api = /* @__PURE__ */ createContextApi(path => "/projects/" + encodeURIComponent(PERSONAL) + path);
const card: ReturnType<typeof createPlacement>["card"] = (...args) =>
  (globalThis as unknown as { molisPlacement: ReturnType<typeof createPlacement> }).molisPlacement.card(...args);

const focusOf = (text: string): SurfaceFocus => {
  const lines = text.split("\n");
  return { context_id: "jot", plugin_id: "home", activity: "editing", granularity: lines.length > 1 ? "blocks" : "block",
    object: { kind: "project", id: PERSONAL }, targets: lines.map(line => ({ kind: "block", role: "paragraph", text: line })) };
};

function jotPlaces(mine: ReadonlySet<string> | undefined): Place[] {
  const names = readClientPluginTitles(document);
  return readClientPluginDirectory(document).flatMap(({ id, sentence_intake: intake }) => intake ? [{ plugin: id, intake, name: names[id] ?? id, on: mine?.has(id) ?? true }] : []);
}

function paintJotPlaces(to: HTMLSelectElement, list: readonly Place[], submittingTo?: string, picked?: string): void {
  const off = list.filter(place => !place.on);
  const option = (place: Place) => new Option(place.name, place.plugin);
  const group = document.createElement("optgroup");
  group.label = t.text("workbench.jot.off-group");
  group.append(...off.map(option));
  to.replaceChildren(...list.filter(place => place.on).map(option), ...(off.length ? [group] : []));
  const last = readLocalItem(LAST), known = (plugin?: string | null) => list.find(place => place.plugin === plugin);
  to.value = (known(submittingTo) ?? known(picked) ?? known(last) ?? list.find(place => place.on) ?? list[0])?.plugin ?? "";
}

function failJot(form: HTMLFormElement, note: HTMLElement, lead: string, ...errors: unknown[]): void {
  note.dataset.tone = "error";
  note.textContent = lead;
  const reasons = new Set<string>();
  for (const error of errors) {
    const why = document.createElement("span");
    molisWorkRequest.show(why, error);
    if (reasons.has(why.textContent)) continue;
    reasons.add(why.textContent);
    note.append(" ", why);
  }
  // The panel was closed while it was being saved, or the Shelf covers the line: the person is told where they are now.
  if (!form.checkVisibility()) card(lead, errors[0], [], "error");
}

function jotReceipt(place: Place, words: string, token?: string): void {
  card(t.text("workbench.jot.saved", { plugin: place.name }), "", token ? [{
    label: t.text("common.control.undo"),
    async run() {
      const spent = token!;
      token = undefined;
      try {
        await api.undo(spent);
        if (!readShared().text) keep({ text: words });
        card(t.text("workbench.context-bus.undone"), "", [], "done");
      } catch (error) { card(t.text("workbench.context-bus.could-not-undo"), error, [], "error"); }
    },
  }] : [], "done", () => { if (token) void api.dismissUndo(token); });
}

function bindJot(form: HTMLFormElement, saved?: () => void) {
  const text = form.querySelector<HTMLTextAreaElement>("[data-jot-text]")!, to = form.querySelector<HTMLSelectElement>("[data-jot-to]")!;
  const note = form.querySelector<HTMLElement>("[data-jot-note]")!;
  const lifetime = new AbortController(), { signal } = lifetime;
  if (document.body.dataset.workbenchSpace==="team" && form.classList.contains("jot--panel")) {
    const heading=form.querySelector("strong")!, hint=form.querySelector<HTMLElement>(".jot__hint")!;
    hint.hidden=true;
    void teamDestination(signal).then(({name,status})=>{
      if(signal.aborted)return;
      heading.textContent=t.text("workbench.desk.destination",{name});
      hint.textContent=teamSaveNotice(status);
      hint.hidden=!hint.textContent;
    }).catch(()=>{
      if (signal.aborted) return;
      hint.textContent=t.text("workbench.desk.failed");
      hint.hidden=false;
    });
  }
  let mine: Set<string> | undefined, reading: Promise<void> | undefined, turning: Promise<void> | undefined, saving = false;
  let sentAs = unsaved().sent?.id, picked: string | undefined, submittingTo: string | undefined;

  const tell = (words = "") => { delete note.dataset.tone; note.textContent = words; };
  const fail = (lead: string, ...errors: unknown[]) => failJot(form, note, lead, ...errors);
  const chosen = () => jotPlaces(mine).find(place => place.plugin === to.value);
  const paint = () => paintJotPlaces(to, jotPlaces(mine), submittingTo, picked);
  const hint = () => {
    const place = chosen();
    if (!place || place.on) { tell(); return; }
    tell(t.text("workbench.jot.turns-on", { plugin: place.name }));
    note.dataset.tone = "off";
  };
  const load = () => reading ??= spacePlugins(PERSONAL, signal).then(space => {
    mine = new Set(space?.plugins); paint();
    if (!turning && (!note.textContent || note.dataset.tone === "off")) hint();
  }).catch(error => { reading = undefined; throw error; });
  const use = () => void load().catch(() => undefined);
  const turnOn = (place: Place) => turning ??= (async () => {
    tell(t.text("workbench.jot.turning-on", { plugin: place.name }));
    try { await enablePlugin(PERSONAL, place.plugin); mine?.add(place.plugin); paint(); tell(t.text("workbench.jot.turned-on", { plugin: place.name })); }
    finally { turning = undefined; }
  })();
  const unsay = () => { if (note.textContent && note.dataset.tone !== "off") hint(); };
  const show = () => {
    if (saving) return;
    const { text: words, sent } = unsaved();
    if (text.value !== words) { text.value = words; window.molisFit?.(text); unsay(); }
    if (!sent || sent.id === sentAs) return;
    sentAs = sent.id; picked = sent.plugin;
    if (picked !== to.value) paint();
  };
  const save = async () => {
    const words = text.value.trim();
    if (saving || !words) return;
    const original = unsaved();
    const current = () => readShared() === original && original.text.trim() === words;
    saving = true; text.readOnly = to.disabled = true; form.setAttribute("aria-busy", "true"); submittingTo = to.value || undefined;
    try {
      await load(); await turning;
      if (!current()) { tell(); return; }
      const place = chosen();
      if (!place) { fail(t.text("workbench.jot.nowhere")); return; }
      if (!place.on) {
        await turnOn(place);
        if (!current()) { tell(); return; }
      }
      const sent = { id: pendingRequest(pending, keyOf(place.plugin, words)), plugin: place.plugin, words };
      picked = place.plugin; store(LAST, place.plugin); keep({ text: original.text, sent });
      const made = await api.create({ focus: focusOf(words), intake_id: place.intake, plugin_id: place.plugin, request_id: sent.id });
      if (!made.created) { fail(t.text("workbench.jot.needs-more", { plugin: place.name })); return; }
      // The receipt can arrive before another window's storage event, even for identical words.
      const latest = readShared();
      if (latest.sent?.id === sent.id) {
        pending.clear();
        keep({ text: latest.text.trim() === words ? "" : latest.text });
      }
      tell(); jotReceipt(place, words, made.undo_token); saved?.();
    } catch (error) {
      if (signal.aborted) return;
      if (stepOf(error) === "check_result") fail(t.text("workbench.jot.unsure"));
      else fail(t.text("workbench.jot.kept"), error);
    } finally {
      submittingTo = undefined; saving = text.readOnly = to.disabled = false; form.removeAttribute("aria-busy"); show();
    }
  };

  form.addEventListener("submit", event => event.preventDefault(), { signal });
  form.addEventListener("focusin", use, { signal });
  text.addEventListener("input", () => { if (text.value !== unsaved().text) keep({ ...unsaved(), text: text.value }); unsay(); }, { signal });
  const imeTail = createImeGuard();
  imeTail.bind(text, signal);
  text.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || imeTail.isActive(event)) return;
    event.preventDefault(); void save();
  }, { signal });
  to.addEventListener("change", async () => {
    picked = to.value; store(LAST, picked);
    // The picker returns focus to its trigger as it closes. Continue this note before waiting for the plugin.
    queueMicrotask(() => { if (form.querySelector("[data-mw-select-trigger]:focus")) text.focus({ preventScroll: true }); });
    try { await turning; const place = chosen(); if (place && !place.on) await turnOn(place); else hint(); }
    catch (error) { if (!signal.aborted) fail("", error); }
  }, { signal });
  paint(); text.value = unsaved().text; fields.add(show);
  signal.addEventListener("abort", () => fields.delete(show));
  const refresh = () => { reading = undefined; use(); };
  return { signal, fail, refresh, changed: () => { if (mine) refresh(); }, dispose: () => lifetime.abort() };
}

/** The line on the personal space's home. Its files go to the Shelf, which opens with them. */
export function bindJotLine(root: HTMLElement): () => void {
  const form = root.querySelector<HTMLFormElement>("[data-jot]");
  if (!form) return () => {};
  const files = form.querySelector<HTMLButtonElement>("[data-jot-files]")!, pick = form.querySelector<HTMLInputElement>("[data-jot-pick]")!;
  const jot = bindJot(form), { signal } = jot;
  const team = document.body.dataset.workbenchSpace==="team";
  if(team) {
    files.title=t.text("workbench.desk.import");
    files.setAttribute("aria-label",files.title);
    pick.accept="text/plain,text/markdown,text/csv,image/jpeg,image/png,image/webp";
  }
  files.addEventListener("click", () => pick.click(), { signal });
  pick.addEventListener("change", () => void window.molisBusy!(files, async () => {
    const chosen = [...pick.files ?? []];
    pick.value = "";
    if(team){
      for (const file of chosen) {
        try {
          const message=await importTeamFile(file,signal);
          if(message&&!signal.aborted)form.querySelector<HTMLElement>("[data-jot-note]")!.textContent=message;
        } catch(error){ if(!signal.aborted)jot.fail(t.text("workbench.desk.failed"),error); }
      }
      return;
    }
    const failed: { name: string; error: unknown }[] = [];
    for (const file of chosen) {
      try { await molisWorkRequest("/api/platform/shelf/items", { body: { filename: file.name, mime: file.type, bytes_base64: await readBase64(file) } }); }
      catch (error) { failed.push({ name: file.name, error }); }
    }
    if (failed.length < chosen.length) {
      globalThis.molisWorkOpenPlugin?.(PLATFORM_RECEIVE_STATION);
      card(t.text("workbench.jot.shelved"), "", [], "done");
    }
    if (failed.length) jot.fail(t.text("workbench.jot.not-shelved", { files: globalThis.listArg(failed.map(file => file.name)) }), ...failed.map(file => file.error));
  }), { signal });
  document.addEventListener("molis-work:plugins-changed", jot.changed, { signal });
  return jot.dispose;
}

/** In a project: the panel over the 项目 circle. Nothing is read before it opens. */
export function mountJotPanel(menus: BarMenus): void {
  const form = document.querySelector<HTMLFormElement>('[data-bar-panel="jot"] [data-jot]');
  let jot: ReturnType<typeof bindJot> | undefined;
  if (form) menus.on("jot", { opened: () => (jot ??= bindJot(form, () => { if (menus.isOpen("jot")) menus.close(true); })).refresh() });
}
