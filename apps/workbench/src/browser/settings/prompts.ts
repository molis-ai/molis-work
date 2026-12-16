import type { AgentRoleView } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { PromptView } from "@molis-ai/molis-work-contracts/services/prompts";
import type { AgentDisplayModel } from "../../settings-view.js";
import { element as el } from "./elements.js";

export function mount(root: HTMLElement, context?: { search: string }) {
  if (!root || root.dataset.promptBound) return;
  root.dataset.promptBound = "1";
  // The settings cover passes the address it loaded; the page itself reads its own.
  const address = context || { search: location.search };
  const say = globalThis.t.text;
  const body = root.querySelector<HTMLElement>("[data-prompt-body]")!;
  const search = root.querySelector<HTMLInputElement>("[data-prompt-search]")!;
  let prompts: PromptView[] = [],
    roles: AgentRoleView[] = [],
    filter = "all",
    open: string | null = null;
  // A role is made of its prompts: “?role=” (from Settings › 角色) shows just the ones that make it up.
  let focusRole = new URLSearchParams(address.search || "").get("role");
  const focusedRole = () => (focusRole ? roles.find((role) => role.key === focusRole) : undefined);
  let displayJson = "",
    displayModel: AgentDisplayModel = {};
  type Definition = PromptView | AgentRoleView;
  const display = (record: Definition, field: "name" | "title" | "purpose") => {
    const json = root.querySelector("script[data-agent-display-model]")?.textContent || "{}";
    if (json !== displayJson) {
      displayJson = json;
      displayModel = JSON.parse(json);
    }
    const owner = displayModel[record.owner_id];
    const same = owner && JSON.stringify(owner.source) === JSON.stringify(record.source);
    if ("role_id" in record) {
      const row = owner?.roles[record.role_id];
      return same && row ? row.name : record.name;
    }
    const row = owner?.prompts[record.prompt_id];
    const key = field === "purpose" ? "purpose" : "title";
    return same && row && row.hash === record.default_hash ? row[key] : record[key];
  };
  const bindDisplay = (node: HTMLElement, record: Definition) => {
    Object.assign(node.dataset, {
      agentDisplayOwner: record.owner_id,
      ...("role_id" in record
        ? { agentDisplayKind: "roles", agentDisplayId: record.role_id }
        : { agentDisplayKind: "prompts", agentDisplayId: record.prompt_id, agentDisplayHash: record.default_hash }),
      agentDisplaySource: JSON.stringify(record.source),
    });
    return node;
  };
  const displayField = (
    tag: "span" | "strong",
    className: string,
    record: Definition,
    field: "name" | "title" | "purpose",
  ) => {
    const node = el(tag, className, display(record, field));
    node.translate = false;
    node.dataset.agentDisplayField = field;
    return node;
  };
  const api = <T = { prompt: PromptView }>(path: string, payload?: object) =>
    molisWorkRequest<T>("/api/agent-definitions" + path, payload ? { body: payload } : undefined);
  const board = () =>
    document.querySelector<HTMLElement>("[data-settings-toast]")! || document.querySelector<HTMLElement>(".toast")!;
  let toastTimer = 0;
  const toast = (text: string, onUndo?: (() => Promise<void>) | null) => {
    const node = board();
    if (!node) return;
    clearTimeout(toastTimer);
    node.replaceChildren(document.createTextNode(text));
    if (onUndo) {
      const undo = el("button", "mw-btn mw-btn--ghost mw-btn--sm", say("common.control.undo"));
      undo.type = "button";
      undo.dataset.promptUndo = "";
      undo.addEventListener("click", () => {
        clearTimeout(toastTimer);
        node.classList.remove("is-visible");
        void onUndo();
      });
      node.append(document.createTextNode(" "), undo);
    }
    node.classList.remove("is-error");
    node.classList.add("is-visible");
    toastTimer = window.setTimeout(() => node.classList.remove("is-visible"), onUndo ? 6000 : 2600);
  };
  // Rows and groups are the SDK's markup, drawn once by the page in templates; this script only fills in the words.
  const fromTemplate = (selector: string) =>
    root.querySelector<HTMLTemplateElement>(selector)!.content.firstElementChild!.cloneNode(true) as HTMLElement;
  const button = (label: string, variant: string) => {
    const node = el("button", "mw-btn mw-btn--" + variant + " mw-btn--sm", label);
    node.type = "button";
    return node;
  };
  // Why a saved edit stays on this device (prompt.sync_blocked): a few words on the row, the whole sentence in the editor.
  const syncMark = {
    path: "workbench.settings-prompts.sync-mark-path",
    secret: "workbench.settings-prompts.sync-mark-secret",
    too_large: "workbench.settings-prompts.sync-mark-too-large",
  };
  const syncNote = {
    path: "workbench.settings-prompts.sync-note-path",
    secret: "workbench.settings-prompts.sync-note-secret",
    too_large: "workbench.settings-prompts.sync-note-too-large",
  };
  const matches = (prompt: PromptView) => {
    const role = focusedRole();
    if (role && !role.prompt_keys.includes(prompt.key)) return false;
    if (filter === "edited" && prompt.effective !== "user") return false;
    const query = String(search.value || "")
      .trim()
      .toLowerCase();
    return (
      !query ||
      [display(prompt, "title"), display(prompt, "purpose"), prompt.prompt_id, prompt.body].some((text) =>
        String(text).toLowerCase().includes(query),
      )
    );
  };
  // One write: the prompt comes back as it now is; the page redraws around it.
  const write = async (
    trigger: HTMLButtonElement,
    path: string,
    payload: object,
    error: HTMLElement | null,
    done: (prompt: PromptView) => void,
  ) => {
    trigger.disabled = true;
    if (error) error.hidden = true;
    try {
      const result = await api(path, payload);
      const index = prompts.findIndex((row) => row.key === result.prompt.key);
      if (index >= 0) prompts[index] = result.prompt;
      done(result.prompt);
    } catch (failure) {
      if (error) {
        molisWorkRequest.show(error, failure);
        error.hidden = false;
      } else if (board()) molisWorkRequest.toast(board()!, failure, undefined, { ms: 5000 });
    } finally {
      trigger.disabled = false;
    }
  };
  const restorePrevious = (key: string, prevEffective: PromptView["effective"], prevBody: string) => async () => {
    try {
      const result =
        prevEffective === "user"
          ? await api("/prompt?key=" + encodeURIComponent(key), { body: prevBody })
          : await api("/prompt/reset?key=" + encodeURIComponent(key), {});
      const index = prompts.findIndex((row) => row.key === result.prompt.key);
      if (index >= 0) prompts[index] = result.prompt;
      open = null;
      paint(key);
      toast(say("common.control.undo"));
    } catch (failure) {
      if (board()) molisWorkRequest.toast(board()!, failure, undefined, { ms: 5000 });
    }
  };
  const drafts = new Map<string, string>();
  const resetOf = (prompt: PromptView, error: HTMLElement | null) => (trigger: HTMLButtonElement) => {
    const prevEffective = prompt.effective,
      prevBody = prompt.body;
    return write(trigger, "/prompt/reset?key=" + encodeURIComponent(prompt.key), {}, error, () => {
      drafts.delete(prompt.key);
      open = null;
      paint(prompt.key);
      toast(
        say("workbench.settings-prompts.restored-default-toast"),
        prevEffective === "user" ? restorePrevious(prompt.key, prevEffective, prevBody) : null,
      );
    });
  };
  const editor = (prompt: PromptView) => {
    const box = el("div", "mw-object-row__body prompt-editor");
    const area = el("textarea", "mw-textarea prompt-editor-text");
    area.value = drafts.get(prompt.key) ?? prompt.body;
    area.addEventListener("input", () => drafts.set(prompt.key, area.value));
    area.rows = Math.min(20, Math.max(8, prompt.body.split("\n").length + 1));
    area.setAttribute(
      "aria-label",
      say("workbench.settings-prompts.edit-prompt-title", { title: display(prompt, "title") }),
    );
    area.dataset.agentDisplayField = "title";
    area.dataset.agentDisplayAttribute = "edit-label";
    const error = el("p", "settings-form-error");
    error.setAttribute("role", "alert");
    error.hidden = true;
    const actions = el("div", "prompt-editor-actions");
    const reset = button(say("workbench.settings-prompts.restore-default"), "ghost");
    reset.hidden = prompt.effective !== "user";
    reset.dataset.promptReset = "";
    const cancel = button(say("common.control.cancel"), "secondary");
    const save = button(say("common.control.save"), "primary");
    reset.addEventListener("click", () => resetOf(prompt, error)(reset));
    cancel.addEventListener("click", () => {
      drafts.delete(prompt.key);
      open = null;
      paint(prompt.key);
    });
    save.addEventListener("click", () => {
      // Clearing a prompt is not a way back to the default: that is 恢复默认, so the empty text says so where it is.
      if (!area.value.trim()) {
        error.textContent = say("workbench.settings-prompts.prompt-cannot-be-empty-use-restore-default-go");
        error.hidden = false;
        area.focus();
        return;
      }
      const prevEffective = prompt.effective,
        prevBody = prompt.body;
      const submitted = area.value;
      void write(save, "/prompt?key=" + encodeURIComponent(prompt.key), { body: submitted }, error, () => {
        if (drafts.get(prompt.key) === submitted) drafts.delete(prompt.key);
        if (open === prompt.key && !drafts.has(prompt.key)) open = null;
        paint(prompt.key);
        toast(
          say("workbench.settings-prompts.saved-takes-effect-next-turn"),
          restorePrevious(prompt.key, prevEffective, prevBody),
        );
      });
    });
    actions.append(reset, cancel, save);
    box.append(area);
    if (prompt.sync_blocked) {
      const note = fromTemplate("template[data-prompt-sync-note]");
      note.dataset.promptSyncBlocked = prompt.sync_blocked;
      note.querySelector("span")!.textContent = say(syncNote[prompt.sync_blocked]);
      box.append(note);
    }
    // The default moved on after this edit: shown beside it, so the person can take what they want from it or restore it whole.
    if (prompt.default_updated) {
      const more = el("details", "mw-collapsible");
      more.dataset.slot = "collapsible";
      more.dataset.promptNewDefault = "";
      const latest = el("textarea", "mw-textarea prompt-editor-text");
      latest.value = prompt.default_body;
      latest.readOnly = true;
      latest.rows = area.rows;
      latest.setAttribute("aria-label", say("workbench.settings-prompts.new-default"));
      const inside = el("div", "mw-collapsible__body");
      inside.append(latest);
      more.append(el("summary", "", say("workbench.settings-prompts.new-default")), inside);
      box.append(more);
    }
    box.append(error, actions);
    return box;
  };
  const promptRow = (prompt: PromptView) => {
    const row = bindDisplay(fromTemplate("template[data-prompt-row-template]"), prompt);
    row.dataset.key = prompt.key;
    const copy = row.querySelector<HTMLElement>(".mw-object-row__copy")!;
    const hint = el("span", "prompt-row-hint");
    // Where it is used (a plugin's own name, or what the system prompt is for) · whether it is the default or the person's.
    const where =
      prompt.source.kind === "plugin"
        ? el("span", "prompt-row-where", prompt.source.title)
        : displayField("span", "prompt-row-where", prompt, "purpose");
    hint.append(
      where,
      el(
        "span",
        "prompt-row-state",
        " · " +
          say(
            prompt.effective === "user"
              ? "workbench.settings-prompts.edited-by-you"
              : "workbench.settings-prompts.default",
          ) +
          (prompt.default_updated ? " · " + say("workbench.settings-prompts.default-updated") : "") +
          (prompt.sync_blocked ? " · " + say(syncMark[prompt.sync_blocked]) : ""),
      ),
    );
    copy.replaceChildren(displayField("strong", "", prompt, "title"), hint);
    if (open === prompt.key) {
      row.append(editor(prompt));
      return row;
    }
    const action = el("span", "mw-object-row__action");
    if (prompt.effective === "user") {
      const reset = button(say("workbench.settings-prompts.restore-default"), "ghost");
      reset.addEventListener("click", () => resetOf(prompt, null)(reset));
      action.append(reset);
    }
    const edit = button(say("workbench.settings-prompts.edit"), "secondary");
    edit.dataset.promptEdit = "";
    edit.addEventListener("click", () => {
      open = prompt.key;
      paint();
      const area = root.querySelector<HTMLTextAreaElement>('[data-key="' + CSS.escape(prompt.key) + '"] textarea');
      if (area) {
        area.focus();
        area.setSelectionRange(0, 0);
        area.scrollTop = 0;
      }
    });
    action.append(edit);
    row.append(action);
    return row;
  };
  function paint(focusKey?: string) {
    const shown = prompts.filter(matches);
    body.replaceChildren();
    const role = focusedRole();
    if (role) {
      const banner = el("div", "prompt-role-focus");
      const copy = bindDisplay(el("div", "prompt-role-focus-copy"), role);
      copy.append(
        displayField("strong", "", role, "name"),
        el("p", "", say("workbench.settings-prompts.character-made-prompts-below-given-model-order-changes")),
      );
      banner.append(copy);
      // The way back to where the role was chosen: Settings › 角色.
      const back = el("a", "mw-btn mw-btn--secondary mw-btn--sm", say("workbench.settings-prompts.back-characters"));
      const project = new URLSearchParams(address.search || "").get("project");
      back.href = "/settings/characters" + (project ? "?project=" + encodeURIComponent(project) : "");
      const all = button(say("workbench.settings-prompts.show-all-prompts"), "ghost");
      all.addEventListener("click", () => {
        focusRole = null;
        if (!context) {
          const next = new URL(location.href);
          next.searchParams.delete("role");
          history.replaceState(history.state, "", next);
        }
        paint();
      });
      banner.append(back, all);
      body.append(banner);
    }
    if (!shown.length) {
      body.append(
        el(
          "p",
          "settings-muted",
          say(
            filter === "all"
              ? "workbench.settings-prompts.no-matching-prompts"
              : "workbench.settings-prompts.no-prompts-match-filter",
          ),
        ),
      );
      return;
    }
    // Two groups, the system's and the plugins'.
    ["system", "plugin"].forEach((kind) => {
      const rows = shown.filter((prompt) => (prompt.source.kind === "plugin" ? "plugin" : "system") === kind);
      if (!rows.length) return;
      const section = fromTemplate('template[data-prompt-group="' + kind + '"]');
      const list = section.querySelector<HTMLElement>(".mw-settings-section__rows")!;
      rows.forEach((prompt) => list.append(promptRow(prompt)));
      body.append(section);
    });
    if (focusKey)
      root.querySelector<HTMLElement>('[data-key="' + CSS.escape(focusKey) + '"] [data-prompt-edit]')?.focus();
  }
  root.querySelectorAll<HTMLElement>("[data-prompt-filter]").forEach((button) =>
    button.addEventListener("click", () => {
      filter = button.dataset.promptFilter!;
      root
        .querySelectorAll<HTMLElement>("[data-prompt-filter]")
        .forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
      paint();
    }),
  );
  search.addEventListener("input", () => paint());
  void Promise.all([api<{ prompts: PromptView[] }>("/prompts"), api<{ roles: AgentRoleView[] }>("/roles")])
    .then(([p, r]) => {
      prompts = p.prompts;
      roles = r.roles;
      // Arriving for one Character opens the prompt that is its own (the role layer), the one people mean to change.
      const role = focusedRole();
      if (role)
        open =
          prompts.find((prompt) => role.prompt_keys.includes(prompt.key) && prompt.layer === "role")?.key ??
          prompts.find((prompt) => role.prompt_keys.includes(prompt.key))?.key ??
          null;
      paint();
    })
    .catch((failure) => {
      const note = el("p", "settings-form-error");
      molisWorkRequest.show(note, failure);
      body.replaceChildren(note);
    });
}
