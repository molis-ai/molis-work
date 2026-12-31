import type { AgentCheckFolder, AgentCheckRow, AgentCheckRun, AgentChecksChange, AgentChecksView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createImeGuard, isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { blankForm, checkFromForm, checksAddButton, formOf, renderChecksList, renderChecksUnread, type CheckForm, type ChecksScreen } from "../../../checks-view.js";
import { toastFailure } from "../../browser-utils.js";

type Screen = { -readonly [Field in keyof ChecksScreen]: ChecksScreen[Field] };
const PATH = "/api/agent/checks";
const NEW = `[data-checks-act="new"]`, COMMAND = `[data-checks-field="command"]`;

/** 设置里的「检查与 Hooks」: one folder's list, changed where it stands. Every answer is the whole list as it now is, so nothing here guesses. */
export function mount(root: HTMLElement): void {
  if (root.hasAttribute("data-bound")) return;
  root.dataset.bound = "";
  const prefix = root.dataset.prefix ?? "", list = root.querySelector<HTMLElement>("[data-checks-list]")!, add = root.querySelector<HTMLElement>("[data-checks-new]")!;
  let screen: Screen | undefined, folders: readonly AgentCheckFolder[] = [], workspace: string | undefined = root.dataset.folder, asked = 0, stale = false;
  /** What is written and not kept yet, by the folder and the check it is for: closed, or left for another folder, it is there again when that is opened. */
  const drafts = new Map<string, CheckForm>();
  const draftOf = (editing: string) => `${workspace ?? ""}\0${editing}`;
  /** The folders that were left while a new one was being written: only there is it open again on the way back. */
  const leftWriting = new Set<string>();
  /** Where the keyboard was when what it was on could not be used for a moment: it goes back there. */
  let kept: string | undefined;
  let trying: AbortController | undefined;
  const ime = createImeGuard();
  ime.bind(root);
  /** What is being tried is kept, gone, or another command now: nobody waits for how it would have ended. */
  const dropTry = () => { trying?.abort(); trying = undefined; if (screen) screen.tried = undefined; };
  const route = (of = workspace) => prefix + PATH + (of === undefined ? "" : `?${new URLSearchParams({ workspace: of })}`);
  const refusal = (error: unknown) => { const box = document.createElement("p"); molisWorkRequest.show(box, error, uiText.text("common.request-client.can-t-do-that-right-now-try-again")); return box.textContent ?? ""; };

  const nameOf = (held: HTMLElement): string | undefined => {
    const name = ["data-checks-field", "data-checks-switch", "data-checks-pick", "data-checks-act", "data-checks-folder"].find(one => held.hasAttribute(one));
    if (!name) { const row = held.matches("summary") ? held.closest<HTMLElement>("[data-check]")?.dataset.check : undefined; return row === undefined ? undefined : rowOf(row); }
    return `[${name}="${CSS.escape(held.getAttribute(name)!)}"]${name === "data-checks-act" && held.dataset.checksOf ? `[data-checks-of="${CSS.escape(held.dataset.checksOf)}"]` : ""}`;
  };
  const place = (html: string, focus: string | undefined, busy: boolean) => {
    const held = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : undefined;
    const key = focus ?? (held ? nameOf(held) : document.activeElement === document.body ? kept : undefined);
    const caret = held instanceof HTMLTextAreaElement || held instanceof HTMLInputElement && held.type === "text" ? [held.selectionStart, held.selectionEnd] as const : undefined;
    list.innerHTML = html;
    add.innerHTML = checksAddButton(!screen || screen.editing === "new");
    kept = undefined;
    if (!key) return;
    const next = root.querySelector<HTMLElement>(key);
    if (next && !next.matches(":disabled")) {
      next.focus({ preventScroll: focus === undefined });
      if (caret && (next instanceof HTMLInputElement || next instanceof HTMLTextAreaElement)) next.setSelectionRange(caret[0], caret[1]);
    } else if (busy) kept = key;
    // What it was on is gone: its row, or the way to begin again.
    else (root.querySelector<HTMLElement>(NEW) ?? root.querySelector<HTMLElement>("summary,button:not(:disabled)"))?.focus({ preventScroll: true });
  };
  /** Drawn again whole; the control that had focus is found by what it does, and a field keeps its caret. */
  const draw = (focus?: string) => { if (screen) place(renderChecksList(screen), focus, screen.busy); };
  const show = (view: AgentChecksView) => {
    workspace = view.folder.workspace_id; folders = view.folders;
    const usable = new Set(view.importable?.flatMap(row => row.problem ? [] : [row.check_id]));
    // What is being written, looked at or tried is the person's, and stays; only the list is another.
    // One left half written for another folder is there again on the way back.
    const left = !screen && leftWriting.has(workspace) ? drafts.get(draftOf("new")) : undefined, { editing, form, open, scripts, tried, refused } = screen ?? (left ? { editing: "new", form: left } as Partial<Screen> : {}), here = (id: string | undefined) => id !== undefined && view.checks.some(row => row.check_id === id);
    const lost = tried !== undefined && tried.of !== "form" && !here(tried.of);
    if (lost) dropTry();
    screen = { view, busy: false, picked: screen?.view.importable && view.importable ? new Set([...screen.picked].filter(id => usable.has(id))) : usable, ...(open !== undefined && here(open) ? { open } : {}), ...(scripts === undefined ? {} : { scripts }),
      ...(editing !== undefined && form && (editing === "new" || here(editing)) ? { editing, form } : {}), ...(tried && !lost ? { tried } : {}), ...(refused ? { refused } : {}) };
  };
  const request = <T,>(path: string, body?: object, signal?: AbortSignal) => molisWorkRequest<T>(path, { ...(body ? { body } : {}), ...(signal ? { signal } : {}) });
  const read = async (focus?: string): Promise<void> => {
    if (screen?.busy) { stale = true; return; }
    const mine = ++asked;
    try { const view = await request<AgentChecksView>(route()); if (mine === asked) { delete root.dataset.folder; show(view); draw(focus); } }
    catch (error) {
      if (mine !== asked || screen) return;
      // The folder an address named may be gone from the project: then the list begins where it always does. One that only could not be read now is not.
      if (workspace !== undefined && workspace === root.dataset.folder && error instanceof Object && "status" in error && [403, 404, 409].includes(Number(error.status))) { delete root.dataset.folder; workspace = undefined; return read(focus); }
      place(renderChecksUnread(folders, workspace, refusal(error)), focus, false);
    }
  };
  type After = { readonly said?: string; readonly undo?: (view: AgentChecksView) => AgentChecksChange | undefined; readonly focus?: (view: AgentChecksView) => string | undefined };
  /** One change after another; what was refused is said where it was asked, and the list is read again: it was not what the person saw. */
  const change = async (body: AgentChecksChange, after: After = {}, of = workspace): Promise<boolean> => {
    if (!screen || screen.busy) return false;
    screen.busy = true; screen.refused = undefined; draw();
    const mine = ++asked;
    let view: AgentChecksView;
    try { view = await request<AgentChecksView>(route(of), body); }
    catch (error) {
      // Another folder is shown by now: what did not happen in this one is still said.
      if (mine !== asked) { toastFailure(error); return false; }
      screen.busy = false;
      if (screen.editing || screen.open) screen.refused = refusal(error); else toastFailure(error);
      draw();
      void read();
      return false;
    }
    const undo = after.undo?.(view);
    if (after.said) window.molisToast?.(after.said, undo ? { undo: () => { void takeBack(undo, of); } } : undefined);
    if (mine !== asked) return true;
    show(view); draw(after.focus?.(view));
    if (stale) { stale = false; void read(); }
    return true;
  };
  /** Taken back where it was done, whatever is shown or under way by now: what stands here stays as it is, and is read again where it is the same folder. */
  const takeBack = async (undo: AgentChecksChange, of: string | undefined) => {
    if (of === workspace && screen && !screen.busy) { await change(undo); return; }
    try { await request(route(of), undo); if (of === workspace) void read(); } catch (error) { toastFailure(error); }
  };
  const row = (id: string): AgentCheckRow | undefined => screen?.view.checks.find(one => one.check_id === id);
  const rowOf = (id: string) => `[data-check="${CSS.escape(id)}"] summary`;
  /** The row that was not there before, which is the one just added. */
  const added = (before: ReadonlySet<string>) => (view: AgentChecksView) => view.checks.find(one => !before.has(one.check_id) && !one.unseen)?.check_id;
  const ids = () => new Set(screen?.view.checks.map(one => one.check_id));

  const tryOne = async (of: string) => {
    if (!screen || screen.busy || trying || screen.view.folder.read_only) return;
    const check = of === "form" ? screen.form && checkFromForm(screen.form) : row(of);
    if (!check?.command) { screen.refused = uiText.text("workbench.checks.refusal.no-command"); draw(COMMAND); return; }
    const { display_name, when, command, pace, files, steps, edge, matcher, timeout_ms } = check, mine = trying = new AbortController(), at = workspace;
    screen.refused = undefined; screen.tried = { of, when }; draw(`[data-checks-act="stop-try"]`);
    // Nobody waits for it once its page is gone or put away, and a command that does not end by itself would run on for nobody.
    const gone = new MutationObserver(() => { if (!root.isConnected || root.closest("[hidden]")) mine.abort(); });
    gone.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    const on = `[data-checks-act="try"][data-checks-of="${CSS.escape(of)}"]`, here = () => screen && trying === mine && at === workspace && screen.tried?.of === of;
    // Only if the keyboard is still where the press left it does it go back to the button.
    const back = () => document.activeElement?.matches(`[data-checks-act="stop-try"]`) ? on : undefined;
    try {
      const run = await request<AgentCheckRun>(route(at), { try: JSON.parse(JSON.stringify({ display_name, when, command, pace, files, steps, edge, matcher, timeout_ms })) as object }, mine.signal);
      if (here()) { screen!.tried = { of, when, last: { ...run, files: run.files.length } }; draw(back()); }
    } catch (error) { if (here()) { screen!.tried = undefined; if (!isAbortError(error)) screen!.refused = refusal(error); draw(back()); } }
    finally { gone.disconnect(); if (trying === mine) trying = undefined; }
  };
  const save = async () => {
    if (!screen?.form || !screen.editing) return;
    const { editing, form } = screen, check = checkFromForm(form), before = ids(), draft = draftOf(editing);
    if (!check.command) { screen.refused = uiText.text("workbench.checks.refusal.no-command"); draw(COMMAND); return; }
    // One that was off stays off when it is changed.
    const off = editing !== "new" && row(editing)?.on === false;
    const said = off ? form.shared ? "workbench.checks.said.shared-off" : "workbench.checks.said.saved-off" : form.shared ? "workbench.checks.said.shared" : "workbench.checks.said.saved";
    const kept = await change({ save: check, shared: form.shared, ...(editing === "new" ? {} : { replaces: editing }) }, { said: uiText.text(said), focus: view => {
      if (screen?.editing === editing) screen.editing = screen.form = screen.open = undefined;
      if (screen?.tried?.of === "form") dropTry();
      const id = added(before)(view) ?? (editing === "new" ? undefined : editing);
      return id === undefined ? NEW : rowOf(id);
    } });
    if (kept) drafts.delete(draft);
    else if (screen) draw(COMMAND);
  };
  /** `keep`: closed by the way, not given up. */
  const close = (keep: boolean) => {
    if (!screen?.editing) return;
    const from = screen.editing;
    if (!keep) drafts.delete(draftOf(from));
    if (screen.tried?.of === "form") dropTry();
    screen.editing = screen.form = screen.refused = undefined;
    draw(from === "new" ? NEW : rowOf(from));
  };
  const write = (editing: string, blank: CheckForm) => {
    if (!screen) return;
    // The form stands where the row's own try was told.
    if (screen.tried?.of === "form" || screen.tried?.of === editing) dropTry();
    screen.editing = editing; screen.form = drafts.get(draftOf(editing)) ?? blank; screen.refused = undefined;
    if (editing === "new") screen.open = undefined;
    draw(COMMAND);
  };
  const written = (form: CheckForm) => {
    if (!screen?.editing) return;
    screen.form = form; drafts.set(draftOf(screen.editing), form);
    // What a try came to was said of the command as it was. Taken away by itself: drawn again, the field would lose what an input method is composing.
    if (screen.tried?.of === "form" && screen.tried.last) { screen.tried = undefined; for (const said of root.querySelectorAll("[data-checks-form] [data-checks-tried]")) said.remove(); }
  };

  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-checks-act]");
    if (!button) return;
    const of = button.dataset.checksOf ?? "";
    if (button.dataset.checksAct === "retry") { void read(); return; }
    if (!screen) return;
    switch (button.dataset.checksAct) {
      case "new": write("new", blankForm()); break;
      case "edit": { const check = row(of); if (check) write(of, formOf(check)); break; }
      case "cancel": close(false); break;
      case "choose": {
        const [name, value = ""] = of.split("=") as [keyof CheckForm, string?];
        if (screen.form) { const { edge: _edge, ...form } = screen.form; written(name === "edge" ? { ...form, ...(value ? { edge: value as "start" | "end" } : {}) } : { ...screen.form, [name]: name === "shared" ? value === "yes" : value } as CheckForm); draw(`[data-checks-act="choose"][data-checks-of="${CSS.escape(of)}"]`); }
        break;
      }
      case "scripts": screen.scripts = screen.scripts === of ? undefined : of; draw(); break;
      case "try": void tryOne(of); break;
      case "stop-try": trying?.abort(); break;
      case "remove": { const check = row(of); if (check) void change({ remove: of }, { said: uiText.text(check.origin === "own" ? "workbench.checks.said.removed" : "workbench.checks.said.removed-shared", { name: check.display_name }), undo: () => ({ restore: of }), focus: () => NEW }); break; }
      case "suggest": {
        const one = screen.view.suggested?.find(({ command }) => command === of), before = ids();
        // It goes by its command: a name of ours would stay in the language it was added in.
        if (one) void change({ save: { display_name: "", when: "after-changes", pace: "batch", command: one.command }, shared: false }, { said: uiText.text("workbench.checks.said.saved"), undo: view => { const id = added(before)(view); return id === undefined ? undefined : { remove: id }; }, focus: view => { const id = added(before)(view); return id === undefined ? undefined : rowOf(id); } });
        break;
      }
      case "decide": { const rows = screen.view.checks.filter(one => one.unseen), shown = rows.map(one => one.check_id), on = of === "all" ? shown : []; void change({ decide: on, shown }, { said: uiText.text(on.length ? "workbench.checks.said.on" : of === "some" ? "workbench.checks.said.pick" : "workbench.checks.said.left-off", { count: on.length }), focus: () => shown[0] === undefined ? undefined : of === "some" ? `[data-checks-switch="${CSS.escape(shown[0])}"]` : rowOf(shown[0]) }); break; }
      case "take": { const take = of === "picked" ? [...screen.picked] : [], before = ids(); void change({ take }, take.length ? { said: uiText.text("workbench.checks.said.taken", { count: take.length }), focus: view => { const id = added(before)(view); return id === undefined ? undefined : rowOf(id); } } : {}); break; }
    }
  });
  root.addEventListener("change", event => {
    const input = event.target as HTMLInputElement;
    if (input.dataset.checksFolder !== undefined) {
      if (workspace !== undefined) { if (screen?.editing === "new") leftWriting.add(workspace); else leftWriting.delete(workspace); }
      dropTry(); workspace = input.value; screen = undefined; void read("[data-checks-folder]"); return;
    }
    if (!screen) return;
    if (input.dataset.checksPick) { const picked = new Set(screen.picked); if (input.checked) picked.add(input.dataset.checksPick); else picked.delete(input.dataset.checksPick); screen.picked = picked; draw(); }
    else if (input.dataset.checksSwitch) {
      const id = input.dataset.checksSwitch, check = row(id), on = input.checked;
      if (check) void change({ turn: id, on }, on ? {} : { said: uiText.text("workbench.checks.said.turned-off", { name: check.display_name }), ...(check.unread ? {} : { undo: () => ({ turn: id, on: true }) }) });
    }
  });
  root.addEventListener("input", event => {
    const field = event.target as HTMLInputElement, name = field.dataset.checksField as "command" | "display_name" | "files" | undefined;
    // The words stay in the field; drawing them again would only move the caret.
    if (name && screen?.form) written({ ...screen.form, [name]: field.value });
  });
  root.addEventListener("submit", event => { event.preventDefault(); if (ime.active()) return; void save(); });
  root.addEventListener("keydown", event => {
    if (ime.isActive(event)) {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
      return;
    }
    if (!screen) return;
    if (event.key === "Escape" && screen.editing) { event.preventDefault(); event.stopPropagation(); close(true); return; }
    // A command is one line as a rule: Enter keeps it, and Shift+Enter begins another line.
    if (event.key === "Enter" && !event.shiftKey && (event.target as HTMLElement).matches(COMMAND)) { event.preventDefault(); void save(); return; }
    const choice = (event.target as Element).closest<HTMLElement>("[role=radio]"), step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!choice || !step) return;
    event.preventDefault();
    const all = [...choice.parentElement!.querySelectorAll<HTMLElement>("[role=radio]")];
    all[(all.indexOf(choice) + step + all.length) % all.length]?.click();
  });
  // A row opened or closed by its own summary is kept that way when the list is drawn again.
  list.addEventListener("toggle", event => {
    const details = event.target as HTMLDetailsElement, id = details.closest<HTMLElement>("[data-check]")?.dataset.check;
    // The one being changed is open for as long as it is: that says nothing of the others.
    if (!screen || !id || id === screen.editing) return;
    if (details.open) { if (screen.open !== id) { screen.open = id; screen.refused = undefined; for (const other of list.querySelectorAll<HTMLDetailsElement>("[data-check] details[open]")) if (other !== details && other.closest<HTMLElement>("[data-check]")?.dataset.check !== screen.editing) other.open = false; } }
    else if (screen.open === id) screen.open = undefined;
  }, true);
  // Turned off, or its allow taken back, somewhere else.
  window.addEventListener("molis:authorization-changed", () => { if (root.isConnected) void read(); });
  // Gone from the page, nobody waits for what is being tried any more.
  window.addEventListener("pagehide", () => { trying?.abort(); });
  void read().then(() => {
    // Come to from a result of one of them: it is open, and in view.
    const id = root.dataset.open;
    if (id === undefined || !screen || !row(id)) return;
    screen.open = id; draw(rowOf(id));
  });
}
