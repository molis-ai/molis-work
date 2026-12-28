import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { KitEntry } from "@molis-ai/molis-work-contracts/platform/kit-report";
import type { KitCatalog } from "@molis-ai/molis-work-contracts/services/kit";
import type { PromptSyncBlock } from "@molis-ai/molis-work-contracts/services/prompts";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { renderAlert, renderEmpty, renderNote, renderSkeleton, type AttrValue } from "@molis-ai/molis-work-plugin-sdk/ui";
import { act, button, esc, kitOf, linkedKitEntry, post, readText, setSkillScenes, skillUi, type Kit } from "./common.js";
import { applyPicked, exportPack, handPackage, importPanel, directoryMarkup, itemMarkup, previewKit, readKitFile, type ExportPart, type View } from "./view.js";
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

interface PromptEditorHooks {
  onSaved: (next: PromptRecordResponse, lastUndo?: PromptUndoState) => void;
  say: (text: string, tone?: "success" | "danger") => void;
}

const pageHost = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

/**
 * The prompt editor inside a Capability Pack entry: one textarea edits the whole prompt, as on 设置 › 提示词. Saving takes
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
  if (!initialData) container.replaceChildren(el("p", "kit-note mw-loading", readText("workbench.settings-prompts.loading")));

  const request = (path: string, body?: object): Promise<PromptRecordResponse> =>
    pageHost.molisWorkRequest("/api/agent-definitions" + path, body ? { body } : {}) as Promise<PromptRecordResponse>;

  const render = (data: PromptRecordResponse, lastUndo?: PromptUndoState): void => {
    if (!container.isConnected || container.dataset.kitPromptToken !== token) return;
    const { prompt } = data;
    const form = el("div", "kit-prompt-form");
    form.dataset.kitPromptKey = prompt.key;
    const text = el("textarea", "mw-textarea");
    text.rows = Math.min(18, Math.max(5, prompt.body.split("\n").length + 1));
    text.value = prompt.body;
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

    const runAction = async (btn: HTMLButtonElement, work: () => Promise<PromptRecordResponse>, toastMessage: string, undo?: PromptUndoState): Promise<void> => {
      btn.disabled = true;
      errorEl.hidden = true;
      try {
        const next = await work();
        render(next, undo);
        hooks.say(toastMessage, "success");
        hooks.onSaved(next, undo);
      } catch (cause) {
        pageHost.molisWorkRequest.show(errorEl, cause);
        errorEl.hidden = false;
      } finally { btn.disabled = false; }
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
  };

  if (initialData) { render(initialData, initialUndo); return; }
  void request("/prompt?key=" + encodeURIComponent(promptKey))
    .then(render)
    .catch((cause) => {
      if (!container.isConnected || container.dataset.kitPromptToken !== token) return;
      const err = el("p", "settings-form-error");
      pageHost.molisWorkRequest.show(err, cause);
      container.replaceChildren(err);
    });
}

type KitFocus = "detail" | "from" | "import" | WritingFocus;

interface KitRuntime {
  root: HTMLElement;
  body: HTMLElement;
  notice: HTMLElement;
  search: HTMLInputElement;
  groupSelect: HTMLSelectElement | null;
  project: string;
  pluginsHref: string;
  view: View;
  kit: Kit | undefined;
  failure: unknown;
  entering: boolean;
  disposed: boolean;
  savedPrompt: { data: PromptRecordResponse; undo?: PromptUndoState } | undefined;
  writing: ReturnType<typeof skillWriting>;
  say(text: string, tone?: "success" | "danger", next?: { label: string; attrs: Record<string, AttrValue> }): void;
  fail(cause: unknown, title?: string, retry?: () => void): void;
  open(pack?: string, item?: string, from?: string): void;
  load(): Promise<void>;
  reload(): Promise<void>;
  draw(focus?: KitFocus): void;
}

function drawKitBody(rt: KitRuntime, focus?: KitFocus): void {
  const { root, body, notice, project, pluginsHref, view, writing } = rt;
  if (rt.disposed) return;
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
  const library = root.dataset.kitSection === "library";
  const entry = view.item ? rt.kit.byKey.get(view.item) : undefined;
  const pack = entry && rt.kit.catalog.packs.find(candidate => candidate.pack_id === entry.pack);
  const editing = Boolean(view.workshop || view.asking || view.importing);
  root.classList.toggle("kit-reading", editing || Boolean(entry && pack));
  root.closest(".capability-index")?.classList.toggle("kit-only", Boolean(entry || editing) || view.kind !== "all" && view.kind !== "action");
  if (view.workshop) { body.innerHTML = writing.workshop() ?? ""; writing.focus(body, focus); return; }
  if (view.importing && !view.asking) {
    body.innerHTML = importPanel(rt.kit, project, view.importing);
    if (focus === "import") root.querySelector<HTMLElement>("#kit-import-title")?.focus();
    return;
  }
  const asking = writing.asking();
  if (asking || entry && pack) {
    body.innerHTML = `<section class="kit-detail${rt.entering ? " is-entering" : ""}"${!asking && entry?.kind === "skill" ? " data-kit-skill" : ""} aria-label="${esc(readText("workbench.kit.entry-detail"))}">${asking ?? itemMarkup(rt.kit, entry!, pack!, project)}</section>`;
  } else {
    body.innerHTML = directoryMarkup(rt.kit, view, library, pluginsHref);
  }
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
    }, writing.decorate);
  }
  const promptBox = body.querySelector<HTMLElement>("[data-kit-prompt-editor]");
  if (promptBox && entry?.kind === "prompt" && promptBox.dataset.kitPromptEditor) {
    const promptKey = promptBox.dataset.kitPromptEditor;
    const cached = rt.savedPrompt?.data.prompt.key === promptKey ? rt.savedPrompt : undefined;
    if (rt.savedPrompt && rt.savedPrompt.data.prompt.key !== promptKey) rt.savedPrompt = undefined;
    mountKitPromptEditor(promptBox, promptKey, {
      onSaved: (next, undo) => { rt.savedPrompt = { data: next, undo }; void rt.load(); },
      say: rt.say,
    }, cached?.data, cached?.undo);
  }
  writing.focus(body, focus);
  if (focus === "detail") body.querySelector<HTMLElement>(".kit-detail h3")?.focus();
  if (focus === "from") (body.querySelector<HTMLElement>(`[data-kit-act="item"][data-kit-v="${CSS.escape(view.from ?? "")}"]`) ?? rt.search)?.focus();
}

async function runKitAction(rt: KitRuntime, name: string, value: string | undefined, origin: HTMLElement) {
  const { root, search, groupSelect, project, pluginsHref, view } = rt;
  if (name === "expand") { view.expanded = !view.expanded; return rt.draw(); }
  if (name === "item") {
    const entry = value && rt.kit?.byKey.get(value);
    if (!entry) return;
    rt.open(entry.pack, entry.key, view.from ?? entry.key);
    return rt.draw("detail");
  }
  if (name === "up") {
    view.from ??= view.item; view.item = view.pack = undefined; view.detail = false; rt.savedPrompt = undefined;
    rt.draw("from"); view.from = undefined; return;
  }
  if (name === "clear-q") { view.query = ""; search.value = ""; search.focus(); return rt.draw(); }
  if (name === "clear-g") { view.group = "all"; if (groupSelect) groupSelect.value = "all"; return rt.draw(); }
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

// One catalog powers the direct category pages and the cross-category index. Inspect an entry in the same surface.
export function mountKit(root: HTMLElement, page?: KitSettingsPage): void {
  const project = root.dataset.project ?? "";
  const $ = <T extends HTMLElement>(name: string) => root.querySelector<T>(`[data-kit-${name}]`)!;
  const body = $("body"), notice = $("notice"), search = $<HTMLInputElement>("search"), kindSelect = root.querySelector<HTMLSelectElement>("[data-kit-kind]"), groupSelect = root.querySelector<HTMLSelectElement>("[data-kit-group]");
  const sceneSelect = root.querySelector<HTMLSelectElement>("[data-kit-scene]");
  const section = root.dataset.kitSection;
  const pluginsHref = `/projects/${encodeURIComponent(project || "personal")}/settings/plugins`;
  const view: View = { query: search.value, kind: section === "library" ? "all" : section === "tools" ? "tool" : section === "mcp" ? "mcp" : "skill",
    group: "all", detail: false, scene: sceneSelect ? "assistant" : undefined };
  const link = (page ?? { address: () => new URL(location.href) }).address().searchParams;
  let followLink = Boolean(link.get("install") && link.get("skill") || link.get("owner") && link.get("role"));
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
    root, body, notice, search, groupSelect, project, pluginsHref, view,
    kit: undefined, failure: undefined, entering: false, disposed: false, savedPrompt: undefined,
    writing: null!, say, fail,
    open(pack?: string, item?: string, from?: string) {
      const nextPack = pack ?? view.pack;
      if (nextPack !== view.pack || item !== view.item) rt.savedPrompt = undefined;
      view.pack = nextPack; view.item = item; view.from = from; view.detail = true; rt.entering = true;
    },
    async load() {
      const mine = ++turn;
      rt.failure = undefined;
      try {
        const catalog = await post<KitCatalog>(project, "list");
        if (mine !== turn || rt.disposed) return;
        setSkillScenes(catalog.scenes ?? []);
        rt.kit = kitOf(catalog);
        if (sceneSelect) {
          sceneSelect.replaceChildren(new Option(readText("workbench.common.assistant"), "assistant"),
            ...(catalog.scenes ?? []).map(scene => new Option(scene.name, scene.scene)));
          if (!Array.from(sceneSelect.options).some(option => option.value === view.scene)) view.scene = "assistant";
          sceneSelect.value = view.scene ?? "assistant";
        }
        if (followLink) {
          followLink = false;
          const selected = linkedKitEntry(catalog, link);
          if (selected) rt.open(selected.pack, selected.key);
          else say(readText("workbench.automation.item-changed"), "danger");
        }
      } catch (cause) {
        if (mine !== turn || rt.disposed) return;
        rt.failure = cause;
      }
      if (mine === turn) rt.draw();
    },
    reload() { rt.kit = undefined; rt.failure = undefined; rt.draw(); return rt.load(); },
    draw(focus?: KitFocus) { drawKitBody(rt, focus); },
  };
  rt.writing = skillWriting({
    root, project, view, fail, kit: () => rt.kit, load: () => rt.load(), draw: focus => rt.draw(focus), say,
    show(entry) {
      if (section === "kit") {
        view.query = search.value = ""; view.kind = "skill"; view.group = "all";
        if (kindSelect) kindSelect.value = "skill";
        if (groupSelect) groupSelect.value = "all";
      }
      rt.open(entry.pack, entry.key);
    },
  });
  page?.retain({ dispose() { rt.disposed = true; setSkillScenes([]); } });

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
  sceneSelect?.addEventListener("change", () => { view.scene = sceneSelect.value; rt.draw(); });
  kindSelect?.addEventListener("change", () => { view.kind = kindSelect.value as View["kind"]; view.item = undefined; rt.draw(); });
  groupSelect?.addEventListener("change", () => { view.group = groupSelect.value as View["group"]; rt.draw(); });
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
  decorate: (box: HTMLElement, entry: Extract<KitEntry, { kind: "skill" }>) => void): void {
  const outer = box.querySelector(".kit-outer");
  skillUi()?.detail(box, entry.skill, project, { notice, redraw });
  if (outer) box.append(outer);
  decorate(box, entry);
}
