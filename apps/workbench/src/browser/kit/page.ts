import type { SkillSceneSetRequest } from "@molis-ai/molis-work-contracts/services/skills";
import { markdownToggle } from "../settings/markdown.js";
import { assignmentBar, directoryEntries, sceneDirectory, stateFilters } from "./directory.js";
import { directoryKeys, selectionAction } from "./selection.js";
import { actionLibrary, actionReader, readAction } from "./library.js";
import { changeReading, prepareReading, rememberScroll } from "./reading.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { KitEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { KitCatalog } from "@molis-ai/molis-work-contracts/services/kit";
import type { PromptSyncBlock } from "@molis-ai/molis-work-contracts/services/prompts";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderAlert, renderEmpty, renderNote, type AttrValue } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, button, esc, kitOf, linkedKitEntry, post, readText, setSkillScenes, skillUi, type Kit } from "./common.js";
import { applyPicked, exportPack, handPackage, importPanel, directoryMarkup, itemMarkup, previewKit, readKitFile, type ExportPart, type View } from "./view.js";
import type { RetainedSettingsPage } from "../settings/elements.js";
import { confirmDiscard, skillWriting, type WritingFocus } from "./writing.js";

/** The sentence under an edit that stays on this device, as the 「提示词」 page says it. */
const SYNC_NOTE: Record<PromptSyncBlock, string> = {
  path: "workbench.settings-prompts.sync-note-path",
  secret: "workbench.settings-prompts.sync-note-secret",
  too_large: "workbench.settings-prompts.sync-note-too-large",
};

export interface PromptRecordResponse {
  prompt: {
    key: string;
    title: string;
    body: string;
    effective: "default" | "user";
    user?: { revision: number } | null;
    sync_blocked?: PromptSyncBlock;
  };
}

export interface PromptUndoState {
  effective: "default" | "user";
  body: string;
}

interface PromptDraft {
  text: HTMLTextAreaElement;
  writing?: Promise<PromptRecordResponse>;
  failure?: { cause: unknown };
}

interface PromptEditorHooks {
  current: () => boolean;
  onSaved: (next: PromptRecordResponse, lastUndo?: PromptUndoState) => void;
  say: (text: string, tone?: "success" | "danger") => void;
  drafts?: Map<string, PromptDraft>;
}

const pageHost = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * The prompt editor in All capabilities edits the whole prompt, as on 设置 › 提示词. Saving takes
 * effect from the next turn; 恢复默认 brings the default back. Only an empty text is held back, with the way to the default.
 */
export function mountKitPromptEditor(
  container: HTMLElement,
  promptKey: string,
  hooks: PromptEditorHooks,
  initialData?: PromptRecordResponse,
  initialUndo?: PromptUndoState,
): void {
  const token = String(Date.now()) + ":" + Math.random().toString(16).slice(2);
  container.dataset.kitPromptToken = token;
  const drafts = hooks.drafts ?? new Map<string, PromptDraft>();
  const current = () => hooks.current() && container.dataset.kitPromptToken === token;

  const request = (path: string, body?: object): Promise<PromptRecordResponse> =>
    pageHost.molisWorkRequest("/api/agent-definitions" + path, body ? { body } : {}) as Promise<PromptRecordResponse>;

  const render = (data: PromptRecordResponse, lastUndo?: PromptUndoState, continued?: HTMLTextAreaElement, failure?: PromptDraft["failure"]): void => {
    if (!current()) return;
    const { prompt } = data;
    const form = el("div", "kit-prompt-form");
    form.dataset.kitPromptKey = prompt.key;
    const text = continued ?? el("textarea", "mw-textarea");
    const focused = document.activeElement === text;
    text.rows = Math.min(18, Math.max(5, prompt.body.split("\n").length + 1));
    if (!continued) text.value = prompt.body;
    text.setAttribute("aria-label", readText("workbench.settings-prompts.edit-prompt-title", { title: prompt.title }));
    const errorEl = el("p", "settings-form-error");
    errorEl.setAttribute("role", "alert");
    errorEl.hidden = true;
    const actions = el("div", "kit-chips");
    const saveBtn = el("button", "mw-btn mw-btn--primary mw-btn--sm", readText("common.control.save"));
    saveBtn.type = "button";
    const resetBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", readText("workbench.settings-prompts.restore-default"));
    resetBtn.type = "button";
    resetBtn.hidden = prompt.effective !== "user";
    actions.append(saveBtn, resetBtn);
    const draft: PromptDraft = { text, failure };
    const keep = () => {
      if (draft.writing || text.value !== prompt.body) drafts.set(promptKey, draft);
      else drafts.delete(promptKey);
    };
    form.addEventListener("input", keep);
    keep();
    if (failure) {
      pageHost.molisWorkRequest.show(errorEl, failure.cause);
      errorEl.hidden = false;
    }

    const runAction = async (btn: HTMLButtonElement, work: () => Promise<PromptRecordResponse>, toastMessage: string, undo?: PromptUndoState): Promise<void> => {
      if (btn.disabled || !container.contains(form)) return;
      const submitted = text.value;
      const buttons = actions.querySelectorAll("button");
      buttons.forEach(control => { control.disabled = true; });
      errorEl.hidden = true;
      try {
        draft.failure = undefined;
        draft.writing = work();
        keep();
        const next = await draft.writing;
        const edited = text.value !== submitted;
        if (drafts.get(promptKey) === draft && (!edited || text.value === next.prompt.body)) drafts.delete(promptKey);
        if (!current() || !container.contains(form)) return;
        render(next, undo, edited || text.value === next.prompt.body ? text : undefined);
        hooks.say(edited ? readText("workbench.kit.prompt-saved-earlier", { result: toastMessage }) : toastMessage, "success");
        hooks.onSaved(next, undo);
      } catch (cause) {
        draft.failure = { cause };
        if (!current()) return;
        pageHost.molisWorkRequest.show(errorEl, cause);
        errorEl.hidden = false;
      } finally {
        draft.writing = undefined;
        if (draft.failure && drafts.get(promptKey) === draft) keep();
        buttons.forEach(control => { control.disabled = false; });
      }
    };

    if (lastUndo) {
      const undoBtn = el("button", "mw-btn mw-btn--ghost mw-btn--sm", readText("common.control.undo"));
      undoBtn.type = "button";
      undoBtn.dataset.kitPromptUndo = "";
      undoBtn.addEventListener("click", () => {
        void runAction(
          undoBtn,
          () => lastUndo.effective === "user"
            ? request("/prompt?key=" + encodeURIComponent(prompt.key), { body: lastUndo.body })
            : request("/prompt/reset?key=" + encodeURIComponent(prompt.key), {}),
          readText("common.control.undo"),
        );
      });
      actions.append(undoBtn);
    }
    form.append(text);
    const heading = container.parentElement?.querySelector(".kit-heading");
    const toggle = markdownToggle(text, saveBtn, heading?.querySelector("h3")?.textContent ?? undefined, !!continued);
    heading?.querySelector(".kit-edit")?.replaceChildren(toggle);
    const note = el("p", "kit-note", readText("workbench.settings-prompts.permission-unchanged-note"));
    note.hidden = text.value === prompt.body;
    form.addEventListener("input", () => { note.hidden = false; });
    form.append(note);
    if (prompt.sync_blocked) {
      const holder = el("div");
      holder.innerHTML = renderNote({ text: readText(SYNC_NOTE[prompt.sync_blocked]), tone: "warning", attrs: { "data-prompt-sync-blocked": prompt.sync_blocked } });
      form.append(holder.firstElementChild!);
    }
    form.append(errorEl, actions);

    saveBtn.addEventListener("click", () => {
      if (!text.value.trim()) {
        errorEl.textContent = readText("workbench.settings-prompts.prompt-cannot-be-empty-use-restore-default-go");
        errorEl.hidden = false;
        return;
      }
      const prev = { effective: prompt.effective, body: prompt.body };
      void runAction(saveBtn, () => request("/prompt?key=" + encodeURIComponent(prompt.key), { body: text.value }),
        readText("workbench.settings-prompts.saved-takes-effect-next-turn"), prev);
    });
    resetBtn.addEventListener("click", () => {
      const prev = { effective: prompt.effective, body: prompt.body };
      void runAction(resetBtn, () => request("/prompt/reset?key=" + encodeURIComponent(prompt.key), {}),
        readText("workbench.settings-prompts.restored-default-toast"), prev);
    });
    container.replaceChildren(form);
    if (focused) text.focus({ preventScroll: true });
  };

  if (initialData && !drafts.has(promptKey)) { render(initialData, initialUndo); return; }
  const load = async () => {
    container.replaceChildren(el("p", "kit-note mw-loading", readText("workbench.settings-prompts.loading")));
    // The previous form owns the write reply. Reopen against the current saved text.
    const writing = drafts.get(promptKey)?.writing;
    if (writing) await Promise.allSettled([writing]);
    if (!current()) return;
    try {
      const data = await request("/prompt?key=" + encodeURIComponent(promptKey));
      const draft = drafts.get(promptKey);
      render(data, undefined, draft?.text, draft?.failure);
    } catch (cause) {
      if (!current()) return;
      const err = el("p", "settings-form-error");
      pageHost.molisWorkRequest.show(err, cause, undefined, { retry: () => void load() });
      container.replaceChildren(err);
    }
  };
  void load();
}

type KitFocus = "detail" | "from" | "import" | WritingFocus;

export interface KitRuntime {
  undo?: SkillSceneSetRequest;
  scroll?: () => void;
  root: HTMLElement;
  body: HTMLElement;
  notice: HTMLElement;
  search: HTMLInputElement;
  project: string;
  pluginsHref: string;
  view: View;
  kit: Kit | undefined;
  failure: unknown;
  disposed: boolean;
  savedPrompt: { data: PromptRecordResponse; undo?: PromptUndoState } | undefined;
  drafts: Map<string, PromptDraft>;
  writing: ReturnType<typeof skillWriting>;
  say(text: string, tone?: "success" | "danger", next?: { label: string; attrs: Record<string, AttrValue> }): void;
  fail(cause: unknown, title?: string, retry?: () => void): void;
  show(entry: KitEntry): void;
  open(pack?: string, item?: string, from?: string): void;
  load(prompt?: HTMLElement): Promise<void>;
  reload(): Promise<void>;
  draw(focus?: KitFocus): void;
}

function drawKitBody(rt: KitRuntime, focus?: KitFocus): void {
  const { root, body, notice, project, view, writing } = rt;
  if (rt.disposed) return;
  const create = root.querySelector<HTMLButtonElement>('[data-kit-act="skill-new"]');
  if (create) create.disabled = Boolean(view.workshop?.saving);
  if (rt.failure) {
    body.innerHTML = renderEmpty({ icon: "alert", title: readText("workbench.kit.read-failed"), body: readText("workbench.kit.host-did-not-respond"), className: "mw-empty--error",
      action: stepOf(rt.failure) ? undefined : `<div class="kit-chips">${button(readText("common.control.retry"), { icon: "refresh", attrs: act("retry") })}</div>` });
    molisWorkRequest.show(body.querySelector(".mw-empty p")!, rt.failure, readText("workbench.kit.host-did-not-respond"), { retry: rt.reload });
    return;
  }
  if (!rt.kit) {
    if (view.library?.initial) { body.replaceChildren(); return; }
    body.innerHTML = `<p class="kit-summary mw-loading" role="status">${esc(readText("workbench.kit.reading"))}</p>`;
    return;
  }
  const library = view.library;
  const action = view.item ? library?.actions.get(view.item) : undefined;
  if (library) root.querySelector(".capability-index")?.remove();
  const entry = view.item ? rt.kit.byKey.get(view.item) : undefined;
  const pack = entry && rt.kit.catalog.packs.find(candidate => candidate.pack_id === entry.pack);
  const editing = Boolean(view.workshop || view.asking || view.importing);
  root.classList.toggle("kit-reading", editing || Boolean(action || entry && pack));
  if (view.workshop) {
    body.innerHTML = writing.workshop() ?? "";
    const area = body.querySelector<HTMLTextAreaElement>("textarea.au-body");
    if (area) markdownToggle(area);
    writing.focus(body, focus); return;
  }
  if (view.importing && !view.asking) {
    body.innerHTML = importPanel(rt.kit, project, view.importing);
    if (focus === "import") root.querySelector<HTMLElement>("#kit-import-title")?.focus();
    return;
  }
  const editor = body.querySelector<HTMLElement>("[data-kit-prompt-editor]");
  const toggle = editor?.parentElement?.querySelector<HTMLElement>(".kit-edit");
  const active = editor?.contains(document.activeElement) || toggle?.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
  const asking = writing.asking();
  const scenes = root.dataset.kitSection === "scenes";
  const tools = root.querySelector<HTMLElement>(".kit-tools");
  if (tools) tools.hidden = Boolean(action || entry || view.batch || scenes && !view.assignment);
  const batch = tools?.querySelector<HTMLButtonElement>('[data-kit-act="batch"]');
  if (batch) batch.hidden = view.kind !== "skill";
  const states = tools?.querySelector<HTMLElement>("[data-kit-group]");
  if (states && !tools?.hidden) states.innerHTML = stateFilters(view);
  const count = root.querySelector<HTMLElement>("[data-kit-count]");
  const assignment = root.querySelector<HTMLElement>("[data-kit-assignment]");
  if (assignment) {
    assignment.hidden = !view.assignment;
    assignment.innerHTML = view.assignment ? assignmentBar(rt.kit, view) : "";
  }
  if (count && (!scenes || view.assignment)) {
    const total = directoryEntries(rt.kit, view).length;
    count.textContent = scenes ? readText("workbench.kit.skill-results", { count: total }) : String(total);
  }
  root.classList.toggle("kit-batching", Boolean(view.batch));
  const detail = action ? actionReader(action) : asking || entry && pack ? `<section class="kit-detail"${!asking && entry?.kind === "skill" ? " data-kit-skill" : ""} aria-label="${esc(readText("workbench.kit.entry-detail"))}">${asking ?? itemMarkup(rt.kit, entry!, pack!, project, view.from)}</section>` : "";
  const oldRail = body.querySelector<HTMLElement>(".kit-rail");
  const retained = oldRail?.scrollTop ?? 0;
  if (oldRail && detail && !asking && view.item && oldRail.querySelector(`[data-kit-v="${CSS.escape(view.item)}"]`) && focus === "detail") {
    oldRail.querySelector("[aria-current]")?.removeAttribute("aria-current");
    oldRail.querySelector(`[data-kit-v="${CSS.escape(view.item)}"]`)!.setAttribute("aria-current", "true");
    body.querySelector(".kit-detail")!.outerHTML = detail;
  } else {
    body.innerHTML = asking ? detail : scenes && !view.assignment ? sceneDirectory(rt.kit, view) : directoryMarkup(rt.kit, view, !!library, detail);
    const rail = body.querySelector<HTMLElement>(".kit-rail");
    if (rail) rail.scrollTop = retained;
  }
  prepareReading(body);
  if (action && library) {
    readAction(body, action, action.key === library.selected ? library.initial : null);
    library.initial = null;
  }
  const skillBox = body.querySelector<HTMLElement>("[data-kit-skill]");
  if (skillBox && entry?.kind === "skill") {
    drawSkill(skillBox, entry, project, notice, () => {
      const active = document.activeElement;
      const kept = skillBox.contains(active) && !active?.closest(".mw-list-detail__trail, .kit-outer");
      const reading = active?.matches("[data-sk-body]");
      rt.draw();
      if (kept) {
        const read = reading ? body.querySelector<HTMLElement>("[data-kit-skill] [data-sk-body]") : null;
        (read ?? body.querySelector<HTMLElement>("[data-kit-skill] input:checked"))?.focus();
      }
    }, rt.reload, writing.decorate);
  }
  const promptBox = body.querySelector<HTMLElement>("[data-kit-prompt-editor]");
  if (promptBox && entry?.kind === "prompt" && promptBox.dataset.kitPromptEditor) {
    const promptKey = promptBox.dataset.kitPromptEditor;
    const cached = rt.savedPrompt?.data.prompt.key === promptKey ? rt.savedPrompt : undefined;
    if (rt.savedPrompt && rt.savedPrompt.data.prompt.key !== promptKey) rt.savedPrompt = undefined;
    if (editor?.dataset.kitPromptEditor === promptKey) {
      // The catalog updates labels and counts. It doesn't own the open editor or its selection.
      if (toggle) promptBox.parentElement?.querySelector(".kit-edit")?.replaceWith(toggle);
      promptBox.replaceWith(editor);
      active?.focus({ preventScroll: true });
    } else {
      mountKitPromptEditor(promptBox, promptKey, {
        current: () => !rt.disposed && body.contains(promptBox),
        drafts: rt.drafts,
        onSaved: (next, undo) => { rt.savedPrompt = { data: next, undo }; void rt.load(promptBox); },
        say: rt.say,
      }, cached?.data, cached?.undo);
    }
  }
  writing.focus(body, focus);
  if (focus === "detail") {
    const heading = body.querySelector<HTMLElement>(".kit-detail h3");
    heading?.focus({ preventScroll: true });
    body.querySelector(".kit-detail")?.scrollIntoView({ block: "start" });
  }
  if (focus === "from") (body.querySelector<HTMLElement>(`[data-kit-act="item"][data-kit-v="${CSS.escape(view.from ?? "")}"]`) ?? rt.search)?.focus();
}

async function runKitAction(rt: KitRuntime, name: string, value: string | undefined, origin: HTMLElement) {
  const { root, search, project, pluginsHref, view } = rt;
  if (name === "resume-prompt" && value) {
    const entry = rt.kit?.byKey.get(value);
    if (entry?.kind !== "prompt" || view.workshop?.saving) return;
    rt.show(entry);
    return rt.draw("detail");
  }
  if (name === "state-filter" || name === "clear-g") {
    view.group = name === "clear-g" ? "all" : value as View["group"];
    view.page = 0;
    rt.draw();
    root.querySelector<HTMLElement>(".kit-states [aria-pressed=true]")?.focus({ preventScroll: true });
    return;
  }
  if (name === "page") {
    view.page = Number(value);
    rt.draw();
    rt.body.querySelector<HTMLElement>(".kit-row")?.focus();
    return;
  }
  if (name === "item") {
    const entry = value && (rt.kit?.byKey.get(value) ?? view.library?.actions.get(value));
    if (!entry || entry.key === view.item) return;
    const from = origin.closest(".kit-rail") || !view.item ? entry.key : view.from ?? view.item;
    if (!view.item) rt.scroll = rememberScroll(rt.body);
    view.library?.locate(entry.key);
    rt.open(entry.kind === "action" ? undefined : entry.pack, entry.key, from);
    return changeReading(rt.body, () => rt.draw("detail"), true, entry.key);
  }
  if (name === "up" || name === "overview") {
    if (name === "up" && view.from && view.from !== view.item) {
      const previous = rt.kit?.byKey.get(view.from);
      if (previous) {
        rt.open(previous.pack, previous.key, previous.key);
        return changeReading(rt.body, () => rt.draw("detail"), true);
      }
    }
    view.library?.locate();
    view.from ??= view.item; view.item = view.pack = undefined; rt.savedPrompt = undefined;
    changeReading(rt.body, () => { rt.draw("from"); rt.scroll?.(); }, false);
    view.from = undefined; rt.scroll = undefined;
    return;
  }
  if (["scene", "scene-save", "scene-cancel", "scene-undo", "inherit", "batch", "batch-export", "batch-state", "pick", "unpick"].includes(name))
    return selectionAction(rt, name, value);
  if (name === "clear-q") { view.query = ""; search.value = ""; search.focus(); return rt.draw(); }
  if (name === "retry") return rt.reload();
  if (name === "import") return root.querySelector<HTMLInputElement>("[data-kit-file]")!.click();
  if (name === "import-local") return skillUi()?.importPanel(root.querySelector<HTMLElement>("[data-kit-local-import]")!, project, rt.load);
  if (name === "import-close") { view.importing = undefined; return rt.draw(); }
  if (name === "export") {
    origin.closest<HTMLElement>("[popover]")?.hidePopover();
    const pack = rt.kit!.catalog.packs.find(candidate => candidate.pack_id === view.pack)!;
    const file = await exportPack(project, rt.kit!, pack, value as ExportPart);
    return rt.say(readText("workbench.kit.exported", { x: file }));
  }
  if ((name === "import-apply" || name === "import-preview") && view.importing) {
    const current = view.importing, btn = origin as HTMLButtonElement;
    btn.disabled = true;
    try {
      if (name === "import-apply") await applyPicked(project, current);
      else {
        const preview = await previewKit(project, current.file, current.name);
        if (view.importing !== current) return;
        view.importing = preview;
      }
      return rt.draw("import");
    } finally { btn.disabled = false; }
  }
  if (name === "import-package" && view.importing) {
    if (handPackage(view.importing)) { location.href = pluginsHref; return; }
    return rt.say(readText("workbench.kit.package-not-retained"), "danger");
  }
  return rt.writing.run(name, value, origin);
}

// One catalog powers the direct category pages and the cross-category index. Inspect an entry in the same surface.
export function mountKit(root: HTMLElement, page?: RetainedSettingsPage): void {
  const project = root.dataset.project ?? "";
  const $ = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-kit-${name}]`)!;
  const body = $("body"), notice = $("notice"), search = $<HTMLInputElement>("search"), kindSelect = root.querySelector<HTMLSelectElement>("[data-kit-kind]");
  const section = root.dataset.kitSection;
  const pluginsHref = `/projects/${encodeURIComponent(project || "personal")}/settings/plugins`;
  const view: View = { query: search.value, kind: section === "library" ? "all" : section === "tools" ? "tool" : section === "mcp" ? "mcp" : "skill",
    group: "all" };
  const link = (page ?? { address: () => new URL(location.href) }).address().searchParams;
  if (section === "library") {
    view.library = actionLibrary(root, page);
    view.kind = root.querySelector<HTMLElement>("[data-kit-category][aria-pressed=true]")!.dataset.kitCategory as View["kind"];
    view.item = view.library.selected;
  }
  if (kindSelect?.value) view.kind = kindSelect.value as View["kind"];
  let followLink = !search.value && (!kindSelect || view.kind === "skill") && Boolean(link.has("skill") || link.get("owner") && link.get("role"));
  // Only a one-time reference crosses the address, never the words a skill is to start from.
  let draft = link.get("draft_ref");
  let turn = 0;
  setSkillScenes([]);

  const say: KitRuntime["say"] = (text, tone = "success", next) => notify(notice, text, tone, next);
  const fail: KitRuntime["fail"] = (cause, title, retry) => {
    const fallback = readText("workbench.kit.host-did-not-respond");
    notice.hidden = false;
    notice.innerHTML = renderAlert({ title: title ?? fallback, body: title ? fallback : undefined, tone: "danger", role: "alert" });
    molisWorkRequest.show(notice.querySelector(title ? "p" : "strong")!, cause, fallback, { retry });
    if (retry) notice.scrollIntoView({ block: "nearest" });
  };

  const rt: KitRuntime = {
    root, body, notice, search, project, pluginsHref, view,
    kit: undefined, failure: undefined, disposed: false, savedPrompt: undefined,
    writing: null!, drafts: new Map(), say, fail,
    show(entry) {
      if (section === "kit") {
        view.query = search.value = ""; view.kind = entry.kind; view.group = "all"; view.page = 0;
        if (kindSelect) kindSelect.value = entry.kind;
      }
      rt.open(entry.pack, entry.key);
    },
    open(pack?: string, item?: string, from?: string) {
      const nextPack = pack ?? view.pack;
      if (nextPack !== view.pack || item !== view.item) rt.savedPrompt = undefined;
      view.pack = nextPack; view.item = item; view.from = from;
    },
    async load(prompt?: HTMLElement) {
      const mine = ++turn;
      rt.failure = undefined;
      try {
        const catalog = await post<KitCatalog>(project, "list");
        if (mine !== turn || rt.disposed) return;
        setSkillScenes(catalog.scenes ?? []);
        rt.kit = kitOf(catalog);
        if (prompt && !root.contains(prompt)) return;
        if (followLink) {
          followLink = false;
          const selected = linkedKitEntry(catalog, link, project);
          if (selected) rt.show(selected);
          else if (link.has("skill")) {
            say(readText("workbench.kit.skill-not-found"), "danger");
          }
          else say(readText("workbench.automation.item-changed"), "danger");
        }
        if (draft && project) {
          const reference = draft, address = new URL(location.href);
          draft = null;
          if (address.searchParams.has("draft_ref")) { address.searchParams.delete("draft_ref"); history.replaceState(null, "", address); }
          else delete root.closest<HTMLElement>("[data-settings-search]")?.dataset.settingsSearch;
          const { text } = await molisWorkRequest<{ text: string }>(`/projects/${encodeURIComponent(project)}/api/contextual/draft-reference/take`, { body: { purpose: "skill", reference } });
          if (!rt.disposed) { rt.draw(); await rt.writing.run("skill-new", text, root); return; }
        }
      } catch (cause) {
        if (mine !== turn || rt.disposed || (prompt && !root.contains(prompt))) return;
        if (prompt) {
          fail(cause, readText("workbench.kit.prompt-saved-refresh-failed"), () => {
            if (mine !== turn || rt.disposed || !root.contains(prompt)) return;
            notice.hidden = true;
            void rt.load(prompt);
          });
          return;
        }
        rt.failure = cause;
      }
      if (mine === turn) rt.draw();
    },
    reload() { rt.kit = undefined; rt.failure = undefined; rt.draw(); return rt.load(); },
    draw(focus?: KitFocus) { drawKitBody(rt, focus); },
  };
  rt.writing = skillWriting({
    root, project, view, fail, kit: () => rt.kit, load: () => rt.load(), draw: focus => rt.draw(focus), say,
    show: rt.show,
  });
  const release = directoryKeys(root, search, view);
  const selecting = () => view.busy || view.importing || view.assignment || view.batch;
  page?.retain({
    onShow() {
      // Other panels can change skills and bindings. Keep the current view and leave in-progress edits alone.
      if (rt.drafts.size || selecting() || view.workshop || view.asking || body.querySelector(".kit-prompt-editor textarea")) return;
      void rt.reload();
    },
    dispose() { rt.disposed = true; release(); rt.drafts.clear(); setSkillScenes([]); },
    async beforeReplace() {
      const { workshop } = view;
      if (selecting() || leaveInFlight || view.asking?.busy || workshop?.saving || workshop?.savingCase || workshop?.asking || workshop?.running) return false;
      const prompts = rt.kit?.catalog.entries.filter(entry =>
        entry.kind === "prompt" && rt.drafts.has(entry.ref.owner_id + "/" + entry.ref.prompt_id)) ?? [];
      // Only the one draft the person can see may be discarded. Keep pending writes and other drafts.
      const only = rt.drafts.size === 1 ? rt.drafts.values().next().value : undefined;
      const visible = only && !only.writing && only.text.isConnected && body.contains(only.text) && !rt.writing.editing() ? only.text : undefined;
      if ((visible || !(rt.kit ? prompts.length : rt.drafts.size)) && $("local-import").hidden) {
        const text = visible?.value;
        const proceed = visible ? confirmDiscard(readText("workbench.kit.discard-prompt")) : rt.writing.leaving("overview");
        if (proceed === true) return true;
        leaveInFlight = true;
        try { if (await proceed && visible?.value === text && !only?.writing) return true; } finally { leaveInFlight = false; }
      }
      if (notice.hidden) notice.replaceChildren();
      notice.hidden = false;
      if (!notice.querySelector("[data-kit-kept]")) {
        const kept = el("p", "settings-muted", readText("workbench.kit.finish-editing"));
        kept.dataset.kitKept = "";
        notice.append(kept);
      }
      for (const old of notice.querySelectorAll("[data-kit-act=resume-prompt]")) old.remove();
      if (!rt.writing.editing()) for (const entry of prompts) {
        if (entry.key === view.item && body.querySelector(".kit-prompt-form")) continue;
        const resume = el("button", "mw-btn mw-btn--link", readText("workbench.settings-prompts.edit-prompt-title", { title: entry.name }));
        resume.type = "button"; resume.dataset.kitAct = "resume-prompt"; resume.dataset.kitV = entry.key;
        notice.append(resume);
      }
      return false;
    },
  });

  let leaveInFlight = false;
  root.addEventListener("click", event => {
    const target = event.target as Element;
    if (view.busy) return;
    const remove = target.closest<HTMLElement>("[data-unpick]");
    if (remove) { void selectionAction(rt, "unpick", remove.dataset.unpick); return; }
    const origin = target.closest<HTMLElement>("[data-kit-act]");
    if (!origin || !root.contains(origin) || (origin as HTMLButtonElement).disabled || leaveInFlight) return;
    if (origin instanceof HTMLAnchorElement) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
    }
    const name = origin.dataset.kitAct!;
    origin.closest<HTMLElement>("[popover]")?.hidePopover();
    const go = () => {
      const keepRestore = name !== "au-undelete" && Boolean(notice.querySelector('[data-kit-act="au-undelete"]'));
      if (!keepRestore) notice.hidden = true;
      runKitAction(rt, name, origin.dataset.kitV, origin).catch(cause => fail(cause));
    };
    const proceed = rt.writing.leaving(name);
    if (proceed === true) { go(); return; }
    leaveInFlight = true;
    void proceed.then(ok => { leaveInFlight = false; if (ok && !rt.disposed && root.isConnected) go(); }, cause => { leaveInFlight = false; fail(cause); });
  });
  const filter = () => {
    followLink = false;
    view.item = view.from = view.pack = undefined;
    view.page = 0;
    rt.draw();
  };
  if (section === "library") {
    const type = root.querySelector<HTMLSelectElement>(".library-types select")!;
    const filteredActions = !!type.value;
    const categories = root.querySelectorAll<HTMLButtonElement>("[data-kit-category]");
    // The same GET form is used in a standalone window and in the settings cover.
    type.form!.addEventListener("formdata", event => {
      if (view.kind === "all") event.formData.delete("kind");
      else event.formData.set("kind", view.kind === "action" && type.value ? type.value : view.kind);
    });
    for (const button of categories) button.addEventListener("click", () => {
      const kind = button.dataset.kitCategory as View["kind"];
      view.kind = kind;
      if (filteredActions && kind === "all") {
        type.form!.requestSubmit();
        return;
      }
      for (const tab of categories) tab.setAttribute("aria-pressed", String(tab === button));
      type.closest<HTMLElement>(".library-types")!.hidden = kind !== "action";
      filter();
    });
  } else search.addEventListener("input", () => { view.query = search.value; filter(); });
  kindSelect?.addEventListener("change", () => {
    view.kind = kindSelect.value as View["kind"];
    view.batch = undefined;
    view.group = "all";
    filter();
  });
  listenForImports(root, project, view, () => !rt.disposed, focus => rt.draw(focus), fail);
  rt.draw();
  void rt.load();
}

/** A file chosen to import is read into the import panel; a picked part of it is kept for applying. */
function listenForImports(root: HTMLElement, project: string, view: View, active: () => boolean, draw: (focus?: "import") => void, fail: (cause: unknown) => void): void {
  let importSeq = 0;
  root.addEventListener("change", event => {
    const target = event.target as HTMLInputElement;
    if (target.dataset.kitPick !== undefined && view.importing) {
      if (target.checked) view.importing.picked.set(target.dataset.kitPick, target.value); else view.importing.picked.delete(target.dataset.kitPick);
      return draw();
    }
    if (target.matches("[data-kit-file]") && target.files?.[0]) {
      const chosen = target.files[0], seq = ++importSeq;
      target.value = "";
      void readKitFile(project, chosen).then(
        importing => { if (seq !== importSeq || !active()) return; view.importing = importing; draw("import"); },
        cause => { if (seq === importSeq && active()) fail(cause); },
      );
    }
  });
}

function notify(notice: HTMLElement, text: string, tone: "success" | "danger", next?: { label: string; attrs: Record<string, AttrValue> }): void {
  notice.hidden = false;
  notice.innerHTML = renderAlert({ title: text, tone, role: tone === "danger" ? "alert" : "status", ...(next ? { actions: [{ label: next.label, variant: "secondary" as const, size: "sm" as const, attrs: next.attrs }] } : {}) });
  if (next) notice.scrollIntoView({ block: "nearest" });
}

function drawSkill(box: HTMLElement, entry: Extract<KitEntry, { kind: "skill" }>, project: string, notice: HTMLElement, redraw: () => void,
  reload: () => void, decorate: (box: HTMLElement, entry: Extract<KitEntry, { kind: "skill" }>) => void): void {
  const outer = box.querySelector(".kit-outer");
  skillUi()?.detail(box, entry.skill, project, { notice, redraw, reload });
  if (outer) {
    const facts = box.querySelector(".kit-facts")!;
    const records = document.createElement("div");
    records.className = "mw-section-well kit-records";
    facts.before(box.querySelector(".kit-related")!, records);
    records.append(facts, outer);
  }
  decorate(box, entry);
}
