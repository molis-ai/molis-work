import type {
  CharacterDefaultSelection,
  CharacterRoleAvailability,
  CharacterRoleCatalog,
  CharacterRoleContent,
} from "@molis-ai/molis-work-contracts/modules/characters";
import { characterRefKey, type CharacterChoiceRef } from "@molis-ai/molis-work-contracts/modules/character-refs";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantCharacter } from "@molis-ai/molis-work-contracts/services/assistant";
import { escapeHtml as esc, listArg, renderAlert, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { requestTransfer } from "../shell/spatial-transfer.js";
import { characterActionClient, characterSkillClient } from "./action-client.js";
import { mountCharacters } from "./client.js";
import { missingTools, pageRequest, partsOf, roleRows, taskRoles, type CharacterRequest } from "./common.js";
import { RoleDrawer, type DrawerTarget } from "./drawer.js";

const ROLE_REASON = {
  disabled: "workbench.assistant-choosers.role-reason-disabled",
  original_disabled: "workbench.assistant-choosers.role-reason-original_disabled",
  plugin_stopped: "workbench.assistant-choosers.role-reason-plugin_stopped",
  plugin_duplicate: "workbench.assistant-choosers.role-reason-plugin_duplicate",
} as const;

type Ref = CharacterChoiceRef;
type Row = AssistantCharacter & Pick<CharacterRoleContent, "host_tools"> & { availability: CharacterRoleAvailability; plugin_title: string };
type PickerRequest = { target: string; project_id: string | null; selection?: Ref | null; required?: boolean; new_work?: boolean; work_id?: string; signal: AbortSignal };
type Mode = "task" | "project" | "personal";

const say = (key: string, values?: Record<string, string>): string => globalThis.t.text(key, values);
const keyOf: (ref: Ref) => string = characterRefKey;

function reason(row: Row, roleTools: readonly string[]): string {
  if (!row.availability.available) return say(ROLE_REASON[row.availability.reason]);
  const missing = missingTools(row, roleTools);
  return missing.length ? globalThis.t.text("workbench.characters.unsupported-tools", { tools: listArg(missing) }) : "";
}

function rowsOf(catalog: CharacterRoleCatalog, layer: "project" | "personal"): Row[] {
  return roleRows(catalog, layer);
}

const roleRoute = (projectId: string | null): string => "/projects/" + encodeURIComponent(projectId ?? PERSONAL_SPACE_PROJECT_ID) + "/api/platform/characters";
const roleRequest = (projectId: string | null): CharacterRequest => (method, path, body) =>
  pageRequest()(roleRoute(projectId) + path, { method, body, fallback: say("workbench.characters.request-failed") });

function storedDefault(catalog: CharacterRoleCatalog, mode: "project" | "personal"): string {
  const choice = catalog.defaults[mode];
  return choice === null ? "inherit" : choice.kind === "assistant" ? "assistant" : keyOf(choice);
}

/** A task's one directory read, three modes in the same chooser, and the same editor as Settings. */
class TaskRolePicker {
  private readonly dialog = document.createElement("dialog");
  private readonly scope: "project" | "personal";
  private readonly request: CharacterRequest;
  private readonly lifetime = new AbortController();
  private catalog: CharacterRoleCatalog | null = null;
  private roleTools: readonly string[] = [];
  private mode: Mode = "task";
  private taskValue: string;
  private busy = false;

  constructor(private readonly island: HTMLElement, private readonly input: PickerRequest) {
    this.scope = input.project_id ? "project" : "personal";
    this.request = roleRequest(input.project_id);
    this.taskValue = input.required ? "" : input.selection ? keyOf(input.selection) : input.new_work && input.selection === undefined ? "inherit" : "assistant";
    this.dialog.className = "mw-dialog mw-dialog--form";
    this.dialog.dataset.taskRolePicker = "";
    this.dialog.setAttribute("aria-labelledby", "task-role-picker-title");
    this.dialog.addEventListener("close", () => {
      this.lifetime.abort();
      this.dialog.remove();
      if (this.input.signal.aborted) return;
      const detail = this.island.querySelector<HTMLElement>("[data-assistant-role-picker]");
      (detail?.getClientRects().length ? detail : this.island.querySelector<HTMLElement>("[data-composer-add]"))?.focus({ preventScroll: true });
    });
    this.dialog.addEventListener("click", event => {
      const control = (event.target as Element | null)?.closest<HTMLButtonElement>("[data-task-role-act]");
      if (control) void this.act(control);
    });
  }

  async open(): Promise<void> {
    this.render();
    document.body.append(this.dialog);
    this.dialog.showModal();
    this.input.signal.addEventListener("abort", () => this.dialog.close(), { signal: this.lifetime.signal });
    await this.readChoices();
  }

  private async readChoices(): Promise<void> {
    try {
      await this.load();
      if (!this.dialog.open) return;
      this.render();
      this.select()?.focus();
    } catch (error) {
      if (!this.dialog.open) return;
      this.render(undefined, true);
      molisWorkRequest.show(this.dialog.querySelector("[data-task-role-notice]")!, error, say("workbench.characters.request-failed"));
      this.dialog.querySelector<HTMLButtonElement>("[data-task-role-act=retry]")?.focus();
    }
  }

  private async load(): Promise<void> {
    const { project_id, work_id } = this.input;
    const { catalog, role_tools } = await taskRoles(project_id ?? PERSONAL_SPACE_PROJECT_ID, work_id, this.lifetime.signal);
    if (!catalog) throw new Error(say("workbench.characters.request-failed"));
    this.catalog = catalog;
    this.roleTools = role_tools;
  }

  private note(text: string): void { this.dialog.querySelector("[data-task-role-notice]")!.textContent = text; }
  private select(): HTMLSelectElement | null { return this.dialog.querySelector("[data-task-role-select]"); }
  private rows(): Row[] {
    if (!this.catalog) return [];
    // The person's own default holds in every project, so it takes only a role of their own.
    if (this.mode === "personal") return rowsOf(this.catalog, "personal").filter(row => row.ref.kind === "personal");
    const rows = rowsOf(this.catalog, this.mode === "task" ? this.scope : this.mode);
    if (this.scope === "project" && this.mode === "task" && this.taskValue.startsWith("personal:")) {
      const current = rowsOf(this.catalog, "personal").find(row => keyOf(row.ref) === this.taskValue);
      if (current) rows.push(current);
    }
    return rows;
  }

  private paintSource(hint: Element, value: string, selected?: Row): void {
    const assistant = say("workbench.roles.assistant");
    hint.textContent = selected ? say("workbench.roles.layer-task") + " · " + selected.title : value === "assistant" ? assistant : "";
    if (value !== "inherit") return;
    const catalog = this.catalog!, resolved = catalog.effective;
    const stopped = resolved.kind === "assistant" && resolved.source === "assistant" && resolved.stopped_project_default;
    const ended = stopped && rowsOf(catalog, "project").find(entry => keyOf(entry.ref) === keyOf(stopped));
    if (ended) { hint.innerHTML = renderAlert({ tone: "warning", title: say("workbench.roles.default-off-title", { name: ended.title }) }); return; }
    if (stopped) { hint.innerHTML = renderAlert({ tone: "warning", title: say("workbench.roles.default-gone-title") }); return; }
    const row = resolved.kind === "role" ? rowsOf(catalog, resolved.role.kind === "personal" ? "personal" : "project").find(entry => keyOf(entry.ref) === keyOf(resolved.role)) : undefined;
    const source = resolved.source === "project" ? say("workbench.assistant-choosers.project-default") : resolved.source === "personal" ? say("workbench.assistant-choosers.my-default") : assistant;
    hint.textContent = [source, row?.title ?? (resolved.source === "project" ? assistant : ""), row && reason(row, this.roleTools)].filter(Boolean).join(" · ");
  }

  private render(value?: string, failed = false): void {
    const catalog = this.catalog, task = this.mode === "task";
    const current = value ?? (this.mode === "task" ? this.taskValue : catalog ? storedDefault(catalog, this.mode) : "");
    const title = task ? say("workbench.assistant-dock.which-character-carries") : say(this.mode === "project" ? "workbench.assistant-choosers.project-default" : "workbench.assistant-choosers.my-default");
    const button = (act: string, text: string, primary = false) => renderButton({ size: "sm", label: text, variant: primary ? "primary" : "secondary", attrs: { "data-task-role-act": act } });
    const option = (id: string, text: string, unavailable = false) => `<option value="${esc(id)}"${id === current ? " selected" : ""}${unavailable ? " disabled" : ""}>${esc(text)}</option>`;
    const rows = this.rows();
    const options = rows.map(row => {
      const id = keyOf(row.ref), why = reason(row, this.roleTools);
      const tag = id === storedDefault(catalog!, "project") ? say("workbench.assistant-choosers.project-default") : id === storedDefault(catalog!, "personal") ? say("workbench.assistant-choosers.my-default") : "";
      return option(id, [row.title, row.plugin_title, tag, why].filter(Boolean).join(" · "), Boolean(why));
    }).join("");
    const missing = !current || current.includes(":") && !rows.some(row => keyOf(row.ref) === current);
    const inherit = say(task ? "workbench.roles.default-new" : this.mode === "project" ? "workbench.roles.use-mine-again" : "workbench.roles.assistant");
    this.dialog.innerHTML = `<div class="mw-form mw-dialog__shell">
      <header class="mw-form__header"><h2 id="task-role-picker-title">${esc(title)}</h2></header>
      <div class="mw-form__body">
        ${failed ? "" : !catalog ? `<p class="mw-loading">${esc(say("workbench.characters.loading"))}</p>` : `${task ? '<div class="roles-hint" data-task-role-source></div>' : `<p class="roles-hint">${esc(say(this.mode === "project" ? "workbench.roles.default-new" : "workbench.roles.my-default-hint"))}</p>`}
          <select class="mw-select" aria-labelledby="task-role-picker-title" data-task-role-select>
            ${missing ? option(current, say("workbench.assistant-dock.which-character-carries"), true) : ""}
            ${!task || this.input.new_work ? option("inherit", inherit) : ""}
            ${task || this.mode === "project" ? option("assistant", say("workbench.roles.assistant")) : ""}${options}</select>
          ${task ? `<div class="roles-inline">${button("edit", say("workbench.roles.adjust"))}${button("new", say("workbench.roles.new-role"))}
            ${this.scope === "project" ? button("project", say("workbench.assistant-choosers.project-default")) : ""}${button("personal", say("workbench.assistant-choosers.my-default"))}</div>` : ""}
        `}<p class="roles-hint" data-task-role-notice role="status"></p>
      </div>
      <footer class="mw-form__footer">${button(task ? "close" : "back", say(task ? "common.control.close" : "common.control.back"))}
        ${failed ? button("retry", say("common.control.retry")) : catalog ? button("apply", task ? say("workbench.roles.layer-task-only") : say("common.control.save"), true) : ""}</footer>
    </div>`;
    const update = () => {
      const select = this.select(), row = rows.find(one => keyOf(one.ref) === select?.value);
      const source = this.dialog.querySelector("[data-task-role-source]");
      const apply = this.dialog.querySelector<HTMLButtonElement>('[data-task-role-act="apply"]');
      const edit = this.dialog.querySelector<HTMLButtonElement>('[data-task-role-act="edit"]');
      if (select && source) this.paintSource(source, select.value, row);
      if (apply) apply.disabled = !select?.value || Boolean(select.selectedOptions[0]?.disabled);
      if (edit) edit.disabled = !row || row.ref.kind === "plugin";
    };
    this.select()?.addEventListener("change", update);
    update();
  }

  private emit(result?: { character: AssistantCharacter | null } | { reset: true }): void {
    const chosen = result && "character" in result && result.character ? this.select() : null, box = chosen?.getBoundingClientRect();
    if (chosen && box?.width) requestTransfer({
      from: { rect: { x: box.left, y: box.top, width: box.width, height: box.height }, layout: "chip", title: chosen.selectedOptions[0]?.textContent ?? "" },
      to: { kind: "assistant-composer" },
    });
    this.island.dispatchEvent(new CustomEvent("molis-work:task-role-picked", { detail: { target: this.input.target, ...result } }));
  }

  private async act(control: HTMLButtonElement): Promise<void> {
    if (this.busy || control.disabled) return;
    const act = control.dataset.taskRoleAct, value = this.select()?.value ?? "";
    if (act === "retry") { this.render(); return this.readChoices(); }
    if (act === "close") { this.dialog.close(); return; }
    if (act === "back") { this.mode = "task"; this.render(); this.select()?.focus(); return; }
    if (!this.catalog) return;
    if (this.mode === "task") this.taskValue = value;
    const row = this.rows().find(one => keyOf(one.ref) === value);
    if (act === "project" || act === "personal") {
      this.mode = act;
      const candidate = row && rowsOf(this.catalog, act).find(entry => entry.character_id === row.character_id && (act === "project" || entry.ref.kind === "personal") && !reason(entry, this.roleTools));
      this.render(candidate ? keyOf(candidate.ref) : undefined);
      this.select()?.focus();
      return;
    }
    this.busy = true;
    try {
      if (act === "new") await this.editor({ kind: "new" });
      else if (act === "edit" && row && row.ref.kind !== "plugin") await this.editor(row.ref.kind === "personal" ? { kind: "original", id: row.ref.character_id } : { kind: "member", id: row.ref.member_id });
      else if (act === "apply") {
        if (this.mode === "task") {
          if (row) this.emit({ character: { ref: row.ref, title: row.title, character_id: row.character_id } });
          else if (value === "assistant") this.emit({ character: null });
          else if (value === "inherit") this.emit({ reset: true });
          this.dialog.close();
        } else {
          const selection: CharacterDefaultSelection = this.mode === "personal"
            ? { layer: "personal", selection: row?.ref.kind === "personal" ? row.ref : null }
            : { layer: "project", selection: row && row.ref.kind !== "personal" ? row.ref : value === "assistant" ? { kind: "assistant" } : null };
          const saved = await this.request<Pick<CharacterRoleCatalog, "defaults" | "effective">>("POST", "/roles/defaults", selection);
          this.catalog = { ...this.catalog, ...saved };
          const notice = say(this.mode === "personal" ? "workbench.roles.my-default-changed" : value === "inherit" ? "workbench.roles.project-inherits" : "workbench.roles.project-default-changed");
          this.emit(); this.mode = "task"; this.render(); this.note(notice); this.select()?.focus();
        }
      }
    } catch (error) { molisWorkRequest.show(this.dialog.querySelector("[data-task-role-notice]")!, error, say("workbench.characters.request-failed")); }
    finally { this.busy = false; }
  }

  private async editor(target: DrawerTarget): Promise<void> {
    const projectId = target.kind === "original" ? null : this.input.project_id;
    const prefix = projectId ? "/projects/" + encodeURIComponent(projectId) : "";
    const request = roleRequest(projectId);
    const html = await pageRequest()<string>(prefix + "/settings/characters", {
      as: "text", signal: this.lifetime.signal, headers: { Accept: "text/html" }, fallback: say("workbench.characters.request-failed"),
    });
    const section = new DOMParser().parseFromString(html, "text/html").querySelector("[data-characters]");
    const shell = section?.querySelector<HTMLElement>("[data-character-drawer]");
    const styles = section?.querySelector("style");
    if (!shell || !styles) throw new Error(say("workbench.characters.request-failed"));
    if (!this.dialog.open) return;
    const holder = document.createElement("div");
    holder.className = "roles-picker-editor";
    holder.append(styles, shell);
    const { q, find } = partsOf(holder), status = document.createElement("p");
    q("heading").id = "task-role-picker-title";
    shell.setAttribute("aria-labelledby", "task-role-picker-title");
    status.className = "roles-hint"; status.dataset.taskRoleNotice = ""; status.setAttribute("role", "status");
    q("drawer-foot").before(status);
    const actions = characterActionClient({ q: find, request, changed: () => drawer.changed() });
    const skills = characterSkillClient({ q: find, changed: () => drawer.changed() });
    const drawer = new RoleDrawer({
      q, scope: projectId ? "project" : "personal", request, actions, skills, catalog: () => this.catalog, storage: "molis.characters.drafts:" + roleRoute(projectId),
      reload: async () => { await this.load(); this.emit(); },
      landed: key => { this.taskValue = key.replace(/^original:/u, "personal:").replace(/^member:/u, "project:"); },
      returnToPicker: () => {
        release();
        if (this.dialog.open) { this.render(); this.select()?.focus(); }
      },
      note: message => { status.textContent = message; }, failure: error => molisWorkRequest.show(status, error, say("workbench.characters.failure-kept")), imported: () => {},
    });
    const cancel = (event: Event) => { event.preventDefault(); drawer.escape(); };
    const closeEditor = () => { drawer.dispose(); release(); };
    const release = () => {
      releaseTransition?.();
      this.dialog.removeEventListener("cancel", cancel);
      this.lifetime.signal.removeEventListener("abort", closeEditor);
    };
    this.dialog.replaceChildren(holder);
    this.dialog.addEventListener("cancel", cancel);
    this.lifetime.signal.addEventListener("abort", closeEditor, { once: true });
    const releaseTransition = globalThis.molisWorkAccountTransition?.page(
      holder,
      async () => drawer.flushDraft(),
      () => { drawer.dispose(); this.dialog.close(); },
      () => {},
    );
    void actions.refresh(); void skills.refresh();
    await drawer.open(target, null);
  }
}

function mountTaskRolePicker(): void {
  document.addEventListener("molis-work:task-role-picker", event => {
    if (!(event.target instanceof HTMLElement) || !(event instanceof CustomEvent) || !event.detail?.target) return;
    const open = document.querySelector<HTMLElement>("[data-task-role-picker]");
    if (open) { open.focus(); return; }
    void new TaskRolePicker(event.target, event.detail as PickerRequest).open();
  });
}

/** The factories the workbench's deferred loader finds by plugin bundle (`globalThis.molisWorkbenchPluginFactories`). */
type PluginFactories = Record<string, (host: object) => void>;
const page = globalThis as { molisWorkbenchPluginFactories?: PluginFactories };
page.molisWorkbenchPluginFactories ||= {};
page.molisWorkbenchPluginFactories.characters = () => mountCharacters();
mountCharacters();
mountTaskRolePicker();
document.addEventListener("molis-work:settings-embed", () => mountCharacters());
