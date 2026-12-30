import type { AgentCheckRow, AgentCheckRun, AgentChecksChange, AgentChecksView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blankForm, checkFromForm, checksAddButton, formOf, renderChecksList, type CheckForm, type ChecksScreen } from "../../../checks-view.js";
import { toastFailure } from "../../browser-utils.js";

type Screen = { -readonly [Field in keyof ChecksScreen]: ChecksScreen[Field] };
const PATH = "/api/agent/checks";

/** 设置里的「检查与 Hooks」: one folder's list, changed where it stands. Every answer is the whole list as it now is, so nothing here guesses. */
export function mount(root: HTMLElement): void {
  if (root.hasAttribute("data-bound")) return;
  root.dataset.bound = "";
  const prefix = root.dataset.prefix ?? "", list = root.querySelector<HTMLElement>("[data-checks-list]")!, add = root.querySelector<HTMLElement>("[data-checks-new]")!;
  let screen: Screen | undefined, workspace: string | undefined = root.dataset.folder, asked = 0;
  const route = () => prefix + PATH + (workspace === undefined ? "" : `?${new URLSearchParams({ workspace })}`);
  const refusal = (error: unknown) => { const box = document.createElement("p"); molisWorkRequest.show(box, error, uiText.text("common.request-client.can-t-do-that-right-now-try-again")); return box.textContent ?? ""; };

  /** Drawn again whole; the control that had focus is found by what it does, and a field keeps its caret. */
  const draw = (focus?: string) => {
    if (!screen) return;
    const held = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : undefined;
    const key = focus ?? (held ? ["data-checks-field", "data-checks-switch", "data-checks-pick", "data-checks-act"].flatMap(name => held.hasAttribute(name) ? [`[${name}="${CSS.escape(held.getAttribute(name)!)}"]${name === "data-checks-act" && held.dataset.checksOf ? `[data-checks-of="${CSS.escape(held.dataset.checksOf)}"]` : ""}`] : [])[0] : undefined);
    const caret = held instanceof HTMLInputElement && held.type === "text" ? [held.selectionStart, held.selectionEnd] as const : undefined;
    list.innerHTML = renderChecksList(screen);
    add.innerHTML = checksAddButton(screen.editing === "new");
    const next = key ? root.querySelector<HTMLElement>(key) : null;
    next?.focus({ preventScroll: focus === undefined });
    if (caret && next instanceof HTMLInputElement) next.setSelectionRange(caret[0], caret[1]);
  };
  const show = (view: AgentChecksView, more: Partial<Screen> = {}) => {
    workspace = view.folder.workspace_id;
    const usable = new Set(view.importable?.flatMap(row => row.problem ? [] : [row.check_id]));
    screen = { view, busy: false, picked: screen && view.importable && screen.view.importable ? new Set([...screen.picked].filter(id => usable.has(id))) : usable, ...(screen?.open ? { open: screen.open } : {}), ...more };
  };
  const read = async () => {
    const mine = ++asked;
    try { const view = await molisWorkRequest<AgentChecksView>(route()); if (mine === asked) { show(view); draw(); } }
    catch (error) {
      // The folder an address named may be gone from the project: then the list begins where it always does.
      if (mine === asked && !screen && workspace !== undefined && workspace === root.dataset.folder) { delete root.dataset.folder; workspace = undefined; return read(); }
      if (mine === asked && !screen) list.replaceChildren(Object.assign(document.createElement("p"), { role: "alert", textContent: refusal(error) }));
    }
  };
  /** One change after another; what was refused is said where it was asked, and the list stays as it was read. */
  const change = async (body: AgentChecksChange, after: { readonly said?: string; readonly undo?: AgentChecksChange; readonly focus?: string } = {}): Promise<boolean> => {
    if (!screen || screen.busy) return false;
    screen.busy = true; screen.refused = undefined; draw();
    const mine = ++asked;
    try {
      const view = await molisWorkRequest<AgentChecksView>(route(), { body });
      if (mine !== asked) return true;
      show(view); draw(after.focus);
      if (after.said) window.molisToast?.(after.said, after.undo ? { undo: () => { void change(after.undo!); } } : undefined);
      return true;
    } catch (error) {
      if (mine !== asked) return false;
      screen.busy = false;
      if (screen.editing || screen.open) screen.refused = refusal(error); else toastFailure(error);
      draw();
      return false;
    }
  };
  const row = (id: string): AgentCheckRow | undefined => screen?.view.checks.find(one => one.check_id === id);
  const rowOf = (id: string) => `[data-check="${CSS.escape(id)}"] summary`;

  const tryOne = async (of: string) => {
    if (!screen || screen.busy) return;
    const check = of === "form" ? screen.form && checkFromForm(screen.form) : row(of);
    if (!check?.command) { screen.refused = uiText.text("workbench.checks.refusal.no-command"); draw(`[data-checks-field="command"]`); return; }
    screen.busy = true; screen.refused = undefined; screen.tried = { of }; draw();
    const mine = ++asked, { display_name, when, command, pace, files, steps, edge, matcher, timeout_ms } = check;
    try {
      const run = await molisWorkRequest<AgentCheckRun>(route(), { body: { try: JSON.parse(JSON.stringify({ display_name, when, command, pace, files, steps, edge, matcher, timeout_ms })) as object } });
      if (mine !== asked) return;
      screen.tried = { of, last: { ...run, files: run.files.length } };
    } catch (error) { if (mine !== asked) return; screen.tried = undefined; screen.refused = refusal(error); }
    screen.busy = false; draw();
  };
  const save = async () => {
    if (!screen?.form) return;
    const { editing, form } = screen, check = checkFromForm(form);
    if (!check.command) { screen.refused = uiText.text("workbench.checks.refusal.no-command"); draw(`[data-checks-field="command"]`); return; }
    // One that was off stays off when it is changed.
    const off = editing !== "new" && row(editing!)?.on === false;
    const kept = await change({ save: check, shared: form.shared, ...(editing === "new" ? {} : { replaces: editing! }) }, { said: uiText.text(form.shared ? "workbench.checks.said.shared" : off ? "workbench.checks.said.saved-off" : "workbench.checks.said.saved") });
    if (kept && screen) { screen.editing = screen.form = screen.tried = screen.open = undefined; draw(`[data-checks-act="new"]`); }
  };

  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-checks-act]");
    if (!button || !screen) return;
    const of = button.dataset.checksOf ?? "";
    switch (button.dataset.checksAct) {
      case "new": Object.assign(screen, { editing: "new", form: blankForm(), open: undefined, tried: undefined, refused: undefined }); draw(`[data-checks-field="command"]`); break;
      case "edit": { const check = row(of); if (check) { Object.assign(screen, { editing: of, form: formOf(check), tried: undefined, refused: undefined }); draw(`[data-checks-field="command"]`); } break; }
      case "cancel": { const from = screen.editing; Object.assign(screen, { editing: undefined, form: undefined, tried: undefined, refused: undefined }); draw(from === "new" || !from ? `[data-checks-act="new"]` : rowOf(from)); break; }
      case "choose": {
        const [name, value = ""] = of.split("=") as [keyof CheckForm | "shared", string?];
        if (screen.form) { screen.form = { ...screen.form, [name]: name === "shared" ? value === "yes" : value } as CheckForm; draw(`[data-checks-act="choose"][data-checks-of="${CSS.escape(of)}"]`); }
        break;
      }
      case "scripts": screen.scripts = screen.scripts === of ? undefined : of; draw(); break;
      case "try": void tryOne(of); break;
      case "remove": { const check = row(of); if (check) { screen.open = undefined; void change({ remove: of }, { said: uiText.text(check.origin === "own" ? "workbench.checks.said.removed" : "workbench.checks.said.removed-shared", { name: check.display_name }), undo: { restore: of }, focus: `[data-checks-act="new"]` }); } break; }
      case "suggest": { const one = screen.view.suggested?.find(({ command }) => command === of); if (one) void change({ save: { display_name: button.closest(".mw-setting-row")?.querySelector("strong")?.textContent ?? "", when: "after-changes", pace: "batch", command: one.command }, shared: false }, { said: uiText.text("workbench.checks.said.saved") }); break; }
      case "decide": { const rows = screen.view.checks.filter(one => one.unseen), shown = rows.map(one => one.check_id), on = of === "all" ? shown : []; void change({ decide: on, shown }, { said: uiText.text(on.length ? "workbench.checks.said.on" : of === "some" ? "workbench.checks.said.pick" : "workbench.checks.said.left-off", { count: on.length }) }); break; }
      case "take": { const take = of === "picked" ? [...screen.picked] : []; void change({ take }, take.length ? { said: uiText.text("workbench.checks.said.taken", { count: take.length }) } : {}); break; }
    }
  });
  root.addEventListener("change", event => {
    const input = event.target as HTMLInputElement;
    if (!screen) return;
    if (input.dataset.checksFolder !== undefined) { workspace = input.value; screen = undefined; void read(); }
    else if (input.dataset.checksPick) { const picked = new Set(screen.picked); if (input.checked) picked.add(input.dataset.checksPick); else picked.delete(input.dataset.checksPick); screen.picked = picked; draw(); }
    else if (input.dataset.checksSwitch) {
      const id = input.dataset.checksSwitch, check = row(id), on = input.checked;
      if (check) void change({ turn: id, on }, on ? {} : { said: uiText.text("workbench.checks.said.turned-off", { name: check.display_name }), undo: { turn: id, on: true } });
    }
  });
  root.addEventListener("input", event => {
    const name = (event.target as HTMLInputElement).dataset.checksField as "command" | "display_name" | "files" | undefined;
    // The words stay in the field; drawing them again would only move the caret.
    if (name && screen?.form) screen.form = { ...screen.form, [name]: (event.target as HTMLInputElement).value };
  });
  root.addEventListener("submit", event => { event.preventDefault(); void save(); });
  root.addEventListener("keydown", event => {
    if (event.isComposing || !screen) return;
    if (event.key === "Escape" && screen.editing) { event.preventDefault(); event.stopPropagation(); root.querySelector<HTMLElement>(`[data-checks-act="cancel"]`)?.click(); return; }
    const choice = (event.target as Element).closest<HTMLElement>("[role=radio]"), step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!choice || !step) return;
    event.preventDefault();
    const all = [...choice.parentElement!.querySelectorAll<HTMLElement>("[role=radio]")];
    all[(all.indexOf(choice) + step + all.length) % all.length]?.click();
  });
  // A row opened or closed by its own summary is kept that way when the list is drawn again.
  list.addEventListener("toggle", event => {
    const details = event.target as HTMLDetailsElement, id = details.closest<HTMLElement>("[data-check]")?.dataset.check;
    if (!screen || !id) return;
    if (details.open) { if (screen.open !== id) { screen.open = id; screen.refused = undefined; for (const other of list.querySelectorAll<HTMLDetailsElement>("[data-check] details[open]")) if (other !== details) other.open = false; } }
    else if (screen.open === id) screen.open = undefined;
  }, true);
  // Turned off, or its allow taken back, somewhere else.
  window.addEventListener("molis:authorization-changed", () => { if (root.isConnected && !screen?.editing) void read(); });
  void read();
}
