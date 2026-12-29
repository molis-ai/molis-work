import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { KitEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { KitCatalog } from "@molis-ai/molis-work-contracts/services/kit";
import type { PromptSyncBlock } from "@molis-ai/molis-work-contracts/services/prompts";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderAlert, renderEmpty, renderNote, renderSkeleton, type AttrValue } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, button, esc, kitOf, linkedKitEntry, post, readText, setSkillScenes, skillUi, type Kit } from "./common.js";
import { applyPicked, exportPack, handPackage, importPanel, packViews, previewKit, readKitFile, type ExportPart, type View } from "./view.js";
import { skillWriting, type KitSettingsPage, type WritingFocus } from "./writing.js";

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
 * The prompt editor inside a Capability Pack entry: one textarea edits the whole prompt, as on 能力包 › 提示词. Saving takes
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
  const current = () => container.isConnected && container.dataset.kitPromptToken === token;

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

type KitFocus = "detail" | "list" | "from" | "import" | WritingFocus;

interface KitRuntime {
  root: HTMLElement;
  body: HTMLElement;
  notice: HTMLElement;
  search: HTMLInputElement;
  kindSelect: HTMLSelectElement;
  groupSelect: HTMLSelectElement;
  project: string;
  pluginsHref: string;
  view: View;
  kit: Kit | undefined;
  failure: unknown;
  entering: boolean;
  disposed: boolean;
  savedPrompt: { data: PromptRecordResponse; undo?: PromptUndoState } | undefined;
  drafts: Map<string, PromptDraft>;
  writing: ReturnType<typeof skillWriting>;
  say(text: string, tone?: "success" | "danger", next?: { label: string; attrs: Record<string, AttrValue> }): void;
  fail(cause: unknown, title?: string, retry?: () => void): void;
  open(pack?: string, item?: string, from?: string): void;
  load(prompt?: HTMLElement): Promise<void>;
  reload(): Promise<void>;
  draw(focus?: KitFocus): void;
}

function drawKitBody(rt: KitRuntime, focus?: KitFocus): void {
  const { root, body, notice, project, pluginsHref, view, writing } = rt;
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
    body.innerHTML = `<p class="kit-summary" role="status">${esc(readText("workbench.kit.reading"))}</p><div class="mw-list-detail"><div class="mw-list-detail__body"><section class="mw-list-detail__list"><ul class="mw-items">${
      Array.from({ length: 6 }, () => `<li class="mw-item">${renderSkeleton({ className: "mw-mark" })}${renderSkeleton()}</li>`).join("")}</ul></section></div></div>`;
    return;
  }
  if (view.workshop) { body.innerHTML = writing.workshop() ?? ""; writing.focus(body, focus); return; }
  if (view.importing && !view.asking) {
    body.innerHTML = importPanel(rt.kit, project, view.importing);
    if (focus === "import") root.querySelector<HTMLElement>("#kit-import-title")?.focus();
    return;
  }
  const packs = packViews(rt.kit, view, pluginsHref).shown();
  if (!view.missingSkill && packs.length && !packs.some(pack => pack.pack_id === view.pack)) { view.pack = packs[0]!.pack_id; view.item = undefined; }
  const { entry, html } = kitMarkup(rt.kit, view, pluginsHref, packs, rt.entering, writing.asking());
  const editor = body.querySelector<HTMLElement>("[data-kit-prompt-editor]");
  const active = editor?.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
  body.innerHTML = html;
  rt.entering = false;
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
      promptBox.replaceWith(editor);
      active?.focus({ preventScroll: true });
    } else {
      mountKitPromptEditor(promptBox, promptKey, {
        drafts: rt.drafts,
        onSaved: (next, undo) => { rt.savedPrompt = { data: next, undo }; void rt.load(promptBox); },
        say: rt.say,
      }, cached?.data, cached?.undo);
    }
  }
  writing.focus(body, focus);
  if (focus === "detail" || focus === "list") {
    const row = focus === "list" && body.querySelector<HTMLElement>(".mw-list-detail__list [aria-current='true']");
    (row && row.getClientRects().length ? row : body.querySelector<HTMLElement>(".kit-detail h3"))?.focus();
  }
  if (focus === "from") (body.querySelector<HTMLElement>(`.kit-detail [data-kit-act="item"][data-kit-v="${CSS.escape(view.from ?? "")}"]`) ?? body.querySelector<HTMLElement>(".kit-detail h3"))?.focus();
}

function showEntry(rt: KitRuntime, entry: KitEntry): void {
  rt.view.query = rt.search.value = "";
  rt.view.kind = rt.kindSelect.value = "all";
  rt.view.group = rt.groupSelect.value = "all";
  rt.open(entry.pack, entry.key);
}

async function runKitAction(rt: KitRuntime, name: string, value: string | undefined, origin: HTMLElement): Promise<void> {
  const { root, search, kindSelect, groupSelect, project, pluginsHref, view } = rt;
  if (name === "resume-prompt" && value) {
    const entry = rt.kit?.byKey.get(value);
    if (entry?.kind !== "prompt" || view.workshop?.saving) return;
    showEntry(rt, entry);
    return rt.draw("detail");
  }
  if (name === "pack") { rt.open(value); return rt.draw(origin.closest(".mw-list-detail__list") ? "list" : "detail"); }
  if (name === "item") { rt.open(view.pack, value); return rt.draw("detail"); }
  if (name === "up") { const from = view.item; rt.open(view.pack, undefined, from); return rt.draw("from"); }
  if (name === "unsel") { view.detail = false; return rt.draw("list"); }
  if (name === "only-na") { view.group = "na"; groupSelect.value = "na"; return rt.draw(); }
  if (name === "clear-q") { view.query = ""; search.value = ""; search.focus(); return rt.draw(); }
  if (name === "clear-k") { view.kind = "all"; kindSelect.value = "all"; return rt.draw(); }
  if (name === "clear-g") { view.group = "all"; groupSelect.value = "all"; return rt.draw(); }
  if (name === "retry") return rt.reload();
  if (name === "import") return root.querySelector<HTMLInputElement>("[data-kit-file]")!.click();
  if (name === "import-local") return skillUi()?.importPanel(root.querySelector<HTMLElement>("[data-kit-local-import]")!, project, rt.load);
  if (name === "install") { location.href = `${pluginsHref}#plugin-trust-install-title`; return; }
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

// The 「能力包」 page (decided scheme A, docs/design/capability-pack/README.md): the pack list beside one pack; an entry of the pack opens
// in the pack's place under a way back. One read of `kit.catalog.list` draws it all; the toolbar stays, everything under it is redrawn.
export function mountKit(root: HTMLElement, page?: KitSettingsPage): void {
  const project = root.dataset.project ?? "";
  const $ = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-kit-${name}]`)!;
  const body = $("body"), notice = $("notice"), search = $<HTMLInputElement>("search"), kindSelect = $<HTMLSelectElement>("kind"), groupSelect = $<HTMLSelectElement>("group");
  const pluginsHref = `/projects/${encodeURIComponent(project || "personal")}/settings/plugins`;
  const view: View = { query: "", kind: "all", group: "all", detail: false };
  const link = (page ?? { address: () => new URL(location.href) }).address().searchParams;
  let followLink = Boolean(link.has("skill") || link.get("owner") && link.get("role"));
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
    root, body, notice, search, kindSelect, groupSelect, project, pluginsHref, view,
    kit: undefined, failure: undefined, entering: false, disposed: false, savedPrompt: undefined,
    writing: null!, drafts: new Map(), say, fail,
    open(pack?: string, item?: string, from?: string) {
      const nextPack = pack ?? view.pack;
      view.missingSkill = false;
      if (nextPack !== view.pack || item !== view.item) rt.savedPrompt = undefined;
      view.pack = nextPack; view.item = item; view.from = from; view.detail = true; rt.entering = true;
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
          if (selected) rt.open(selected.pack, selected.key);
          else if (link.has("skill")) {
            view.missingSkill = true;
            say(readText("workbench.kit.skill-not-found"), "danger");
          }
          else say(readText("workbench.automation.item-changed"), "danger");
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
    show: entry => showEntry(rt, entry),
  });
  page?.retain({
    dispose() { rt.disposed = true; rt.drafts.clear(); setSkillScenes([]); },
    async beforeReplace() {
      const prompts = rt.kit?.catalog.entries.filter(entry =>
        entry.kind === "prompt" && rt.drafts.has(entry.ref.owner_id + "/" + entry.ref.prompt_id)) ?? [];
      if (!rt.writing.editing() && !prompts.length && !view.importing && $("local-import").hidden) return true;
      if (notice.hidden) notice.replaceChildren();
      notice.hidden = false;
      if (!notice.querySelector("[data-kit-kept]")) {
        const kept = el("p", "settings-muted", readText("workbench.kit.finish-editing"));
        kept.dataset.kitKept = "";
        notice.append(kept);
      }
      for (const old of notice.querySelectorAll("[data-kit-act=resume-prompt]")) old.remove();
      if (!rt.writing.editing() && !view.importing) for (const entry of prompts) {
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
    const origin = (event.target as Element).closest<HTMLElement>("[data-kit-act]");
    if (!origin || !root.contains(origin) || (origin as HTMLButtonElement).disabled || leaveInFlight) return;
    const name = origin.dataset.kitAct!;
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
  search.addEventListener("input", () => { view.query = search.value; rt.draw(); });
  kindSelect.addEventListener("change", () => { view.kind = kindSelect.value as View["kind"]; view.item = undefined; rt.draw(); });
  groupSelect.addEventListener("change", () => { view.group = groupSelect.value as View["group"]; rt.draw(); });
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
  if (outer) box.append(outer);
  decorate(box, entry);
}

function kitMarkup(kit: Kit, view: View, pluginsHref: string, packs: KitCatalog["packs"], entering: boolean, writing?: string) {
  const { packRow, packDetail, itemDetail, summary, onlyBuiltin } = packViews(kit, view, pluginsHref);
  const pack = packs.find(candidate => candidate.pack_id === view.pack);
  const entry = pack && view.item && !writing ? kit.byKey.get(view.item) : undefined;
  const clear = view.query ? button(readText("workbench.chooser.clear-search"), { icon: "x", attrs: act("clear-q") }) : view.kind !== "all" ? button(readText("workbench.kit.show-all-kinds"), { attrs: act("clear-k") }) : view.group !== "all" ? button(readText("workbench.kit.show-all-states"), { attrs: act("clear-g") }) : "";
  const list = packs.length ? `<ul class="mw-items">${packs.map(packRow).join("")}</ul>` : `<p class="kit-inline-empty">${esc(readText("workbench.kit.no-matches"))}${clear}</p>`;
  const right = writing ?? (pack ? (entry ? itemDetail(pack, entry) : packDetail(pack)) : view.missingSkill && packs.length ? ""
    : renderEmpty({ icon: "search", title: readText("workbench.kit.no-matches"), body: readText("workbench.kit.try-other-search"), action: clear ? `<div class="kit-chips">${clear}</div>` : "" }));
  return { entry, html: `${summary(packs)}${onlyBuiltin()}<div class="mw-list-detail" data-sticky-detail${view.detail && (pack || writing) ? " data-detail" : ""}><div class="mw-list-detail__body"><section class="mw-list-detail__list" aria-label="${esc(readText("workbench.kit.title"))}">${list}</section><section class="mw-list-detail__detail kit-detail${entering ? " is-entering" : ""}"${entry?.kind === "skill" ? " data-kit-skill" : ""} aria-label="${esc(readText(entry ? "workbench.kit.entry-detail" : "workbench.kit.title"))}">${right}</section></div></div>` };
}
