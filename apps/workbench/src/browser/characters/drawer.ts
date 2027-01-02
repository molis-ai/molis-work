import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/character-refs";
import type { AssistantNamed } from "@molis-ai/molis-work-contracts/services/assistant";
import type {
  CharacterMemberEntry,
  CharacterRole,
  CharacterRoleCatalog,
  CharacterRoleContent,
  CharacterRoleSection,
  CharacterSectionPatch,
} from "@molis-ai/molis-work-contracts/modules/characters";
import { createImeGuard, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml as esc, icon, renderButton, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
import { RoleEditor } from "./creation.js";
import type { ActionClient, SkillClient } from "./action-client.js";
import {
  ROLE_SECTIONS as SECTIONS,
  memberKey,
  originalOf,
  sameRoleCapabilities,
  type ActionRef,
  type CharacterRecord,
  type CharacterRequest,
  type Part,
} from "./common.js";

const say = (key: string, values?: Record<string, string | number>): string => globalThis.t.text(key, values);

/* ───────── Session-scoped unsaved role drafts (RAC-1607) ───────── */

interface Creation { request_id: string; content: CharacterRoleContent; id?: string }
interface StoredDraft { content: CharacterRoleContent; creation?: Creation }

function isDraftContent(draft: unknown): draft is CharacterRoleContent {
  return isRecord(draft) && typeof draft.title === "string" && typeof draft.instructions === "string"
    && (draft.host_tools === null || Array.isArray(draft.host_tools) && draft.host_tools.every(tool => typeof tool === "string"));
}
function isStoredDraft(value: unknown): value is StoredDraft {
  if (!isRecord(value) || !isDraftContent(value.content)) return false;
  const sent = value.creation;
  return sent === undefined || isRecord(sent) && isUuid(sent.request_id) && isDraftContent(sent.content) && (sent.id === undefined || isUuid(sent.id));
}

function createWindowDrafts(key: string) {
  const all = (): Record<string, StoredDraft> => {
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(key) || "{}");
      if (!isRecord(stored)) return {};
      return Object.fromEntries(Object.entries(stored).filter(([, value]) => isStoredDraft(value))) as Record<string, StoredDraft>;
    } catch {
      return {};
    }
  };
  return {
    get: (role: string): StoredDraft | undefined => all()[role],
    set: (role: string, draft: StoredDraft | null): boolean => {
      const next = all();
      if (draft) next[role] = draft; else delete next[role];
      try { sessionStorage.setItem(key, JSON.stringify(next)); return true; }
      catch { return false; }
    },
  };
}
type WindowDrafts = ReturnType<typeof createWindowDrafts>;

/** What the drawer edits: one of the person's originals, a member of this project, or a role not written yet (maybe copied). */
export type DrawerTarget = { kind: "original"; id: string } | { kind: "member"; id: string } | { kind: "new"; from?: CharacterRoleContent; sourceId?: string };
type Phase = "clean" | "dirty" | "saved";
type Ask = { kind: "close" };
type Member = CharacterMemberEntry;
type MemberRole = Extract<CharacterRole, { layer: "project" }>;

/** What the page lends the drawer. */
export interface DrawerHost {
  q: Part;
  scope: "project" | "personal";
  api: string;
  request: CharacterRequest;
  actions: ActionClient;
  skills: SkillClient;
  catalog(): CharacterRoleCatalog | null;
  reload(): Promise<void>;
  note(text: string): void;
  failure(error: unknown): void;
  landed(rowKey: string): void;
  /** `name`: what @ calls it here. */
  imported(record: CharacterRecord | null, runnable: boolean, name?: AssistantNamed & { personal?: true }): void;
}

const button = (options: MwButtonOptions): string => renderButton({ size: "sm", variant: "secondary", ...options });
const state = (tone: "neutral" | "warning", text: string): string => `<span class="settings-state settings-state--${tone}">${esc(text)}</span>`;

/**
 * Draws `html` into `part` only when it differs from what is there: the footer is redrawn on every edit, and an edit that ends with
 * the field losing focus (`change`, on the press of a footer button) would otherwise swap the button out between press and release,
 * so the click would never land.
 */
const painted = /* @__PURE__ */ new WeakMap<HTMLElement, string>();
function paint(part: HTMLElement, html: string): void {
  if (painted.get(part) === html) return;
  part.innerHTML = html;
  painted.set(part, html);
}

/** The role drawer in three layers: what it is editing (here), how it is drawn (`RoleDrawerView`) and what it does (`RoleDrawer`). */
class RoleDrawerState {
  protected readonly panel: HTMLElement;
  protected target: DrawerTarget | null = null;
  protected original: CharacterRoleContent | null = null;
  protected baseline: CharacterRoleContent = { title: "", instructions: "", host_tools: null };
  protected phase: Phase = "clean";
  protected where: "project" | "mine" = "project";
  protected ask: Ask | null = null;
  protected busy = false;
  protected readSeq = 0;
  protected loadingSeq = 0;
  protected loadFailed = false;
  protected refreshPending = false;
  protected opener: HTMLElement | null = null;
  protected focusRow: string | null = null;
  protected undoSave: (() => Promise<void>) | null = null;
  protected readonly editor: RoleEditor;
  protected readonly drafts: WindowDrafts;
  protected creation?: Creation;
  constructor(protected readonly host: DrawerHost) {
    this.panel = host.q("drawer");
    this.drafts = createWindowDrafts("molis.characters.drafts:" + host.api);
    this.editor = new RoleEditor(host.q);
  }

  protected part<T extends HTMLElement = HTMLElement>(name: string): T { return this.host.q<T>(name); }
  protected member(): Member | undefined {
    const target = this.target;
    return target?.kind === "member" ? this.host.catalog()?.members.find(entry => memberKey(entry) === target.id) : undefined;
  }
  protected originalEntry() {
    const target = this.target, catalog = this.host.catalog();
    if (!catalog || !target || target.kind === "new") return undefined;
    if (target.kind === "original") return catalog.originals.find(entry => entry.ref.character_id === target.id);
    const member = this.member();
    return member ? originalOf(catalog, member) : undefined;
  }
  protected title(): string {
    return this.member()?.title ?? this.originalEntry()?.title ?? "";
  }
  protected values(): CharacterRoleContent {
    const inherit = this.part<HTMLInputElement>("inherit").checked;
    return {
      title: this.part<HTMLTextAreaElement>("title").value,
      instructions: this.part<HTMLTextAreaElement>("instructions").value,
      host_tools: this.editor.none("tools") ? [] : inherit ? null : this.part<HTMLInputElement>("tools").value.split(",").map(tool => tool.trim()).filter(Boolean),
      action_tools: this.editor.none("actions") ? [] : this.host.actions.value() as CharacterRoleContent["action_tools"],
      skills: this.host.skills.value(),
    };
  }
  protected fill(content: CharacterRoleContent): void {
    this.part<HTMLTextAreaElement>("title").value = content.title;
    this.part<HTMLTextAreaElement>("instructions").value = content.instructions;
    this.part<HTMLInputElement>("inherit").checked = content.host_tools === null;
    this.part<HTMLInputElement>("tools").value = (content.host_tools ?? []).join(", ");
    this.part("tools-field").hidden = content.host_tools === null;
    this.host.actions.render((content.action_tools ?? null) as ActionRef[] | null);
    this.host.skills.render(content.skills);
    this.editor.fill(content);
    this.summarize();
  }
  protected summarize(): void {
    const skills = this.host.skills.value();
    this.editor.summarize(skills.length, skills.length === 1 ? this.host.skills.describe(skills) : undefined);
  }
  protected edited(): { way: boolean; tools: boolean; title: boolean } {
    const now = this.values(), base = this.baseline;
    return { way: now.instructions !== base.instructions, title: now.title !== base.title, tools: !sameRoleCapabilities(now, base) };
  }
  protected dirty(): boolean { return this.phase === "dirty"; }
  protected isReading(): boolean { return this.loadingSeq !== 0 && this.loadingSeq === this.readSeq; }
  protected roleKey(): string | null {
    const target = this.target;
    if (!target) return null;
    if (target.kind === "new") return target.from ? (target.sourceId ? "new:" + target.sourceId : "new:copy") : "new";
    return target.kind + ":" + target.id;
  }
  protected drawerNotice(): HTMLElement | null { return this.panel.querySelector<HTMLElement>("[data-character-drawer-notice]"); }
  protected clearNotice(): void { this.drawerNotice()?.replaceChildren(); }
  protected showNote(text: string): void {
    const box = this.drawerNotice();
    if (box && !this.panel.hidden) { box.dataset.tone = "info"; box.setAttribute("role", "status"); box.textContent = text; return; }
    this.host.note(text);
  }
  protected showFailure(error: unknown): void {
    const box = this.drawerNotice();
    if (box && !this.panel.hidden) { delete box.dataset.tone; box.setAttribute("role", "alert"); molisWorkRequest.show(box, error, say("workbench.characters.failure-kept")); return; }
    this.host.failure(error);
  }
  protected keep(): void {
    const key = this.roleKey();
    if (!key) return;
    const draft = this.dirty() ? { content: this.values(), creation: this.creation } : null;
    if (!this.drafts.set(key, draft)) this.showNote(say("workbench.characters.draft-cache-unavailable"));
  }
}

/** How the drawer is drawn from its state. */
class RoleDrawerView extends RoleDrawerState {
  protected controls(): void {
    const locked = this.busy || this.isReading();
    this.part("drawer-body").inert = !!this.ask || locked || this.loadFailed;
    this.host.actions.controls(locked);
    this.host.skills.controls(locked);
    // Following a section reloads the entire member. Keep other unsaved changes intact.
    this.panel.querySelectorAll<HTMLButtonElement>("[data-roles-drawer=follow]").forEach(button => { button.disabled = locked || this.dirty() || this.refreshPending; });
    this.panel.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>("[data-character-title], [data-character-instructions], [data-character-inherit], [data-character-tools], [data-character-drawer-foot] button")
      .forEach(control => { control.disabled = locked || control.dataset.rolesDisabled === "true"; });
  }
  protected syncImported(): void {
    if (!this.target) return;
    if (this.refreshPending) { this.host.imported(null, false); return; }
    const entry = this.originalEntry(), member = this.member();
    const content = this.target.kind === "original" ? this.baseline
      : member && SECTIONS.every(name => member.role.sections[name].mode === "follow") ? this.original ?? undefined : undefined;
    const record: CharacterRecord | null = entry && content?.import_snapshot
      ? { ...content, action_tools: (content.action_tools ?? null) as ActionRef[] | null, character_id: entry.ref.character_id, state: entry.state,
        import_snapshot: content.import_snapshot as CharacterRecord["import_snapshot"] } : null;
    const runnable = Boolean(record && this.host.scope === "project" && entry?.state === "active" && !(this.target.kind === "member" && this.dirty()));
    this.host.imported(record, runnable, record ? member ? { id: characterRefKey(member.role.current), title: member.title } : { id: characterRefKey(entry!.ref), title: record.title, personal: true } : undefined);
  }
  protected render(): void {
    if (!this.target) return;
    this.renderHead(); this.renderSections(); this.renderFoot(); this.controls(); this.syncImported();
  }
  protected caption(): string {
    const target = this.target!, entry = this.originalEntry();
    if (target.kind === "original") return entry?.use.projects
      ? say("workbench.roles.original-caption", { count: entry.use.projects }) : say("workbench.roles.no-projects");
    const member = this.member();
    if (!member) return "";
    const changed = SECTIONS.filter(name => member.role.sections[name].mode === "override");
    return say(!changed.length ? "workbench.roles.member-caption-follow" : changed.length === 2 ? "workbench.roles.member-caption-both" : changed[0] === "work_style" ? "workbench.roles.member-caption-way" : "workbench.roles.member-caption-tools");
  }
  protected renderHead(): void {
    const creating = this.target?.kind === "new" || this.editor.receipt;
    const title = say(creating ? "workbench.roles.new-role" : "workbench.roles.edit-role");
    const caption = this.dirty() ? say(this.host.scope === "project" ? "workbench.roles.new-caption-project" : "workbench.roles.new-caption")
      : creating ? "" : this.caption();
    this.part("heading").textContent = title;
    this.part("caption").textContent = caption;
  }
  protected sectionState(name: CharacterRoleSection): string {
    const member = this.member();
    if (!member) return "";
    const label = say(name === "work_style" ? "workbench.roles.way" : "workbench.roles.tools");
    return `<span>${esc(label)}</span>` + (member.role.sections[name].mode === "override"
      ? state("warning", say("workbench.roles.changed-here")) + button({ variant: "ghost", label: say("workbench.roles.follow-again"),
        attrs: { "aria-label": say("workbench.roles.follow-again-named", { name: label }), "data-roles-drawer": "follow", "data-roles-section": name } })
      : state("neutral", say("workbench.roles.follows-all")));
  }
  protected renderSections(): void {
    this.part<HTMLTextAreaElement>("title").readOnly = this.target?.kind === "member";
    paint(this.part("way-state"), this.sectionState("work_style"));
    paint(this.part("tools-state"), this.sectionState("capabilities"));
  }
  protected personalWarning(): string {
    if (this.target?.kind !== "member" || this.where !== "mine" || !this.dirty() || !this.edited().tools) return "";
    return this.host.skills.personalWarning(this.original?.skills);
  }
  protected impact(): string {
    const target = this.target!;
    if (target.kind === "new") return say(this.host.scope === "project" ? "workbench.roles.impact-new-project" : "workbench.roles.impact-new");
    if (target.kind === "member" && this.where === "project") return say("workbench.roles.impact-project");
    return this.personalWarning() || say("workbench.roles.impact-original");
  }
  protected canSave(): boolean {
    if (this.loadFailed || this.isReading() || this.personalWarning()) return false;
    const now = this.values();
    if (this.target?.kind === "new") return Boolean(now.title.trim());
    return this.phase === "dirty" && (this.target?.kind !== "original" || Boolean(now.title.trim()));
  }
  protected renderFoot(): void {
    const foot = this.part("drawer-foot");
    foot.classList.toggle("is-asking", Boolean(this.ask));
    if (this.ask) {
      paint(foot, `<div class="roles-ask" role="group" aria-labelledby="roles-ask-title" aria-describedby="roles-ask-body"><p class="roles-ask__title" id="roles-ask-title" tabindex="-1">${icon("circle-alert")}<span>${esc(say("workbench.roles.ask-unsaved"))}</span></p>
        <p class="roles-ask__body" id="roles-ask-body">${esc(say("workbench.roles.ask-unsaved-body"))}</p>
        <div class="roles-btns">${button({ label: say("workbench.roles.keep-editing"), attrs: { "data-roles-drawer": "ask-keep" } })}${button({ variant: "danger", label: say("workbench.roles.drop-edits"), attrs: { "data-roles-drawer": "ask-drop" } })}</div></div>`);
      return;
    }
    const saved = this.phase === "saved", creating = this.target?.kind === "new";
    const label = creating ? say(this.host.scope === "project" ? "workbench.roles.save-and-join" : "workbench.roles.save-new") : say("workbench.roles.save-use");
    const receipt = this.editor.receipt ? say(this.host.scope === "project" ? "workbench.roles.saved-project" : "workbench.roles.saved-personal")
      : say("workbench.roles.saved");
    const where = this.target?.kind === "member" && this.dirty() ? `<div class="roles-where"><span class="roles-where__k">${esc(say("workbench.roles.save-to"))}</span><span class="mw-toggle-group settings-segmented" data-slot="toggle-group" role="group" aria-label="${esc(say("workbench.roles.save-to-label"))}">${(["project", "mine"] as const).map(value =>
      `<button type="button" class="mw-toggle${this.where === value ? " is-current" : ""}" aria-pressed="${this.where === value}" data-roles-drawer="where" data-roles-where="${value}">${esc(say(value === "project" ? "workbench.roles.save-project" : "workbench.roles.save-mine"))}</button>`).join("")}</span></div>` : "";
    const action = saved ? `<div class="roles-btns">${this.undoSave ? button({ variant: "ghost", label: say("common.control.undo"), attrs: { "data-roles-drawer": "undo" } }) : ""}${button({ variant: "primary", label: say("workbench.roles.done"), attrs: { "data-roles-drawer": "close" } })}</div>`
      : `<button type="button" class="mw-btn mw-btn--primary" data-roles-drawer="save" data-roles-disabled="${!this.canSave()}" aria-keyshortcuts="Meta+Enter Control+Enter">${esc(label)}<kbd aria-hidden="true">${globalThis.navigator?.platform?.startsWith("Mac") ? "⌘" : "Ctrl"} ↵</kbd></button>`;
    paint(foot, `<div class="roles-impact">${where}<span role="status">${esc(saved ? receipt : this.impact())}</span></div>${action}`);
  }
}

/** The editor replaces the roster in Settings. */
export class RoleDrawer extends RoleDrawerView {
  private listScroll = 0;
  constructor(host: DrawerHost) {
    super(host);
    this.bind();
  }

  async open(target: DrawerTarget, opener: HTMLElement | null): Promise<void> {
    const seq = ++this.readSeq;
    this.loadingSeq = 0; this.loadFailed = false; this.refreshPending = false;
    this.target = target; this.opener = opener; this.undoSave = null;
    const row = target.kind === "new" ? null : opener?.closest<HTMLElement>(".roles-row");
    this.focusRow = row?.id || null;
    this.phase = "clean"; this.ask = null; this.where = "project"; this.original = null;
    this.clearNotice();
    const blank: CharacterRoleContent = { title: "", instructions: "", host_tools: null };
    this.baseline = target.kind === "new" ? target.from ? { ...target.from, title: say("workbench.roles.copy-title", { name: target.from.title }) } : blank : blank;
    const kept = target.kind === "new" ? this.drafts.get(this.roleKey() ?? "") : undefined;
    this.creation = kept?.creation;
    const initial = target.kind === "new" ? (kept?.content ?? this.baseline) : { ...blank, title: this.title() };
    this.editor.start(target.kind === "new" && !initial.instructions);
    // A new role starts as a personal original even when it will also join this project.
    void this.host.skills.refresh(target.kind === "member");
    this.fill(initial);
    if (target.kind === "new") this.phase = kept || target.from ? "dirty" : "clean";
    this.render();
    const scroller = this.panel.closest(".settings-content");
    this.listScroll = scroller?.scrollTop ?? 0;
    this.editor.reveal(row);
    if (scroller) scroller.scrollTop = 0;
    if (kept) this.showNote(say("workbench.characters.draft-restored"));
    // Copy and import can finish after focus has left the role page.
    const surface = this.panel.closest("[data-characters]");
    const back = this.part("back");
    if (this.canRestoreFocus(surface ?? this.panel)) back.focus({ preventScroll: true });
    if (target.kind !== "new") await this.loadContent(seq, true);
    requestAnimationFrame(() => {
      if (this.readSeq === seq && !this.loadFailed && document.activeElement === back) {
        this.part(target.kind === "new" ? "title" : "instructions").focus();
      }
    });
  }

  // Disabling a control or replacing Retry can leave focus on the document.
  // A response must not move it back from the composer or another workbench control.
  private canRestoreFocus(region: Element = this.panel): boolean {
    return !this.panel.hidden && (document.activeElement === document.body || region.contains(document.activeElement));
  }

  private async loadContent(seq: number, restoreDraft: boolean): Promise<void> {
    this.loadingSeq = seq; this.loadFailed = false; this.clearNotice(); this.controls();
    try { await this.read(restoreDraft, seq); }
    catch (error) {
      if (seq !== this.readSeq) return;
      this.loadFailed = true;
      this.showFailure(error);
      const retry = document.createElement("button");
      retry.type = "button"; retry.className = "mw-btn mw-btn--secondary mw-btn--sm";
      retry.textContent = say("common.control.retry");
      retry.onclick = async () => {
        await this.loadContent(seq, restoreDraft);
        if (this.readSeq === seq && !this.loadFailed && this.canRestoreFocus()) this.part("instructions").focus();
      };
      this.drawerNotice()?.append(" ", retry);
      if (this.canRestoreFocus()) retry.focus();
    } finally {
      if (this.loadingSeq === seq) { this.loadingSeq = 0; this.renderFoot(); this.controls(); }
    }
  }

  private async read(restore = false, expectedSeq?: number): Promise<void> {
    const target = this.target, seq = expectedSeq ?? ++this.readSeq;
    if (!target || target.kind === "new") return;
    const role = target.kind === "original" ? { kind: "personal", character_id: target.id } : { kind: "project", member_id: target.id };
    const original = this.member()?.role.current.original;
    const [current, source] = await Promise.all([
      this.host.request<CharacterRoleContent>("POST", "/roles/content", { role }),
      original ? this.host.request<CharacterRoleContent>("POST", "/roles/content", { role: original }) : null,
    ]);
    if (this.target !== target || this.readSeq !== seq) return;
    this.original = source; this.baseline = current;
    const kept = restore ? this.drafts.get(this.roleKey() ?? "") : undefined;
    // A retry can refresh the underlying role while the person has already continued editing.
    if (!this.dirty()) this.fill(kept?.content ?? current);
    if (kept) { this.phase = "dirty"; this.showNote(say("workbench.characters.draft-restored")); }
    this.render();
  }

  private async refreshSaved(): Promise<boolean> {
    const seq = ++this.readSeq;
    try {
      await this.host.reload();
      if (seq !== this.readSeq) return false;
      this.refreshPending = false;
      if (!this.editor.receipt) await this.read(false, seq);
      return seq === this.readSeq;
    } catch {
      if (seq !== this.readSeq) return false;
      this.refreshPending = true;
      this.syncImported();
      this.showNote(say("workbench.roles.saved-refresh-failed"));
      const retry = document.createElement("button");
      retry.type = "button"; retry.className = "mw-btn mw-btn--secondary mw-btn--sm";
      retry.textContent = say("common.control.retry");
      retry.onclick = () => this.guard(async () => { if (seq === this.readSeq) await this.refreshSaved(); });
      this.drawerNotice()?.append(" ", retry);
      return false;
    }
  }

  private async guard(action: () => Promise<void>): Promise<void> {
    if (this.busy || this.isReading()) return;
    this.busy = true; this.clearNotice(); this.controls();
    try { await action(); } catch (error) { this.showFailure(error); } finally { this.busy = false; this.controls(); }
  }

  private bind(): void {
    const onEdit = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-character-title], [data-character-instructions], [data-character-inherit], [data-character-tools]")) return;
      if (this.editor.active && event.type === "input") {
        this.editor.align();
        if (event.target === this.part("title") && !(event as InputEvent).isComposing) this.editor.typeName();
      }
      this.part("tools-field").hidden = this.part<HTMLInputElement>("inherit").checked;
      this.changed();
    };
    this.panel.addEventListener("focusin", event => {
      if (event.target === this.part("instructions")) this.editor.write();
    });
    this.panel.addEventListener("input", onEdit);
    this.panel.addEventListener("change", onEdit);
    this.part("editor").addEventListener("submit", event => event.preventDefault());
    const ime = createImeGuard();
    ime.bind(this.panel);
    this.panel.addEventListener("compositionend", event => {
      if (this.editor.active && event.target === this.part("title")) this.editor.typeName();
    });
    this.panel.addEventListener("keydown", event => {
      if (event.defaultPrevented || ime.isActive(event)) return;
      if (event.key === "Escape") {
        if (event.target === this.part("skill-search") && this.part<HTMLInputElement>("skill-search").value) return;
        event.preventDefault();
        if (!event.repeat) this.escape();
      } else if (!this.ask && !this.busy && event.key === "Enter" && !this.editor.receipt) {
        if (this.editor.active && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (event.repeat) return;
          if (this.canSave()) void this.saveNow();
          else if (!this.values().title.trim()) { this.editor.back(); this.part("title").focus(); }
        } else if (event.target === this.part("title")) {
          event.preventDefault(); this.part("instructions").focus();
        }
      }
    });
    this.panel.addEventListener("click", event => {
      if (this.busy) return;
      const mode = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-role-mode]") : null;
      if (mode && this.editor.active && !this.ask && !this.editor.receipt) {
        const source = mode.closest<HTMLElement>("[data-role-source]")?.dataset.roleSource, value = mode.dataset.roleMode;
        if ((source === "tools" || source === "actions") && (value === "follow" || value === "choose" || value === "none")) {
          this.editor.select(source, value);
          this.changed();
        }
        return;
      }
      const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-roles-drawer]") : null;
      if (!control || (control as HTMLButtonElement).disabled) return;
      void this.act(control.dataset.rolesDrawer ?? "", control);
    });
  }

  skillsListed(): void {
    if (!this.target || this.editor.receipt) return;
    this.summarize(); this.renderFoot(); this.controls();
  }

  changed(): void {
    if (!this.target || this.busy || this.isReading() || this.loadFailed || this.editor.receipt) return;
    const edits = this.edited();
    const hasNew = this.target.kind === "new"
      && (Boolean(this.target.from) || Boolean(this.values().title.trim() || this.values().instructions.trim()) || edits.tools);
    const moved = this.target.kind === "new" ? hasNew : (edits.way || edits.tools || edits.title);
    this.phase = moved ? "dirty" : this.phase === "saved" ? "saved" : "clean";
    this.keep();
    this.renderHead(); this.summarize();
    this.renderFoot(); this.controls(); this.syncImported();
  }

  private resume(): void {
    this.ask = null; this.render();
    this.editor.resume();
  }

  escape(): void {
    if (this.busy) return;
    if (this.ask) this.resume();
    else if (!this.editor.back()) this.askOrClose();
  }

  private askOrClose(): void {
    if (this.dirty() && !(this.target?.kind === "new" && !this.values().title.trim() && !this.values().instructions.trim() && !this.edited().tools)) {
      this.ask = { kind: "close" }; this.render();
      requestAnimationFrame(() => {
        if (this.canRestoreFocus()) this.panel.querySelector<HTMLElement>("#roles-ask-title")?.focus();
      });
      return;
    }
    this.close();
  }

  private close(): void {
    const restoreFocus = this.canRestoreFocus();
    this.readSeq++; this.loadingSeq = 0; this.creation = undefined;
    this.target = null; this.ask = null; this.clearNotice();
    this.host.imported(null, false);
    const created = this.editor.receipt;
    this.editor.stop();
    const scroller = this.panel.closest(".settings-content");
    if (scroller) scroller.scrollTop = this.listScroll;
    if (!restoreFocus) return;
    const row = this.focusRow ? document.getElementById(this.focusRow) : null;
    const focus = created ? row : row?.querySelector<HTMLElement>(".roles-name") ?? row;
    // Undoing a creation refreshes the roster and replaces the original button.
    const opener = this.opener?.isConnected ? this.opener
      : this.part("body").querySelector<HTMLElement>("[data-roles-act=open][data-roles-arg=new], [data-roles-act=add]");
    (focus ?? opener)?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest" });
    if (created) row?.classList.add("is-created");
  }

  private async act(name: string, control: HTMLElement): Promise<void> {
    switch (name) {
      case "close": this.askOrClose(); return;
      case "skills": case "tools": this.editor.detail(name); return;
      case "back": this.escape(); return;
      case "ask-keep": this.resume(); return;
      case "ask-drop": this.ask = null; this.phase = "clean"; this.fill(this.baseline); this.keep(); this.close(); return;
      case "where": this.where = control.dataset.rolesWhere === "mine" ? "mine" : "project"; this.renderFoot(); this.controls(); return;
      case "save": await this.saveNow(); return;
      case "undo":
        if (this.undoSave) await this.guard(this.undoSave);
        if (this.phase === "clean" && !this.loadFailed && this.canRestoreFocus()) this.editor.resume();
        return;
      case "follow": await this.guard(() => this.follow(control.dataset.rolesSection as CharacterRoleSection)); return;
    }
  }

  private async follow(section: CharacterRoleSection): Promise<void> {
    const role = this.member()?.role;
    if (!role || this.dirty()) return;
    await this.host.request("POST", "/members/" + encodeURIComponent(role.current.member_id) + "/section", { section, to: "follow" });
    await this.host.reload(); this.phase = "clean"; await this.read();
    this.showNote(say("workbench.roles.followed"));
  }

  private async save(): Promise<void> {
    const target = this.target!, values = this.values(), previous = this.baseline;
    if (target.kind === "new") return this.create(values);
    if (target.kind === "original") {
      const path = "/originals/" + encodeURIComponent(target.id);
      const editable = ({ title, instructions, host_tools, action_tools, skills }: CharacterRoleContent) => ({ title, instructions, host_tools, action_tools, skills: skills ?? [] });
      await this.host.request("PUT", path, editable(values));
      this.done(() => this.host.request("PUT", path, editable(previous)));
    } else {
      const member = this.member();
      if (!member) return;
      const path = "/members/" + encodeURIComponent(target.id), edited = this.edited();
      const touched = SECTIONS.filter(section => section === "work_style" ? edited.way : edited.tools);
      const patch = (content: CharacterRoleContent, sections: readonly CharacterRoleSection[]): CharacterSectionPatch => ({
        ...(sections.includes("work_style") ? { work_style: { instructions: content.instructions } } : {}),
        ...(sections.includes("capabilities") ? { capabilities: { host_tools: content.host_tools, action_tools: content.action_tools, skills: content.skills ?? [] } } : {}),
      });
      const changeOriginal = this.where === "mine", original = this.original;
      const undo = { ...patch(previous, touched.filter(section => member.role.sections[section].mode === "override")),
        follow: touched.filter(section => member.role.sections[section].mode === "follow"),
        ...(changeOriginal && original ? { original: patch(original, touched) } : {}) };
      await this.host.request("PUT", path, changeOriginal ? { original: patch(values, touched), follow: touched } : patch(values, touched));
      this.done(() => this.host.request("PUT", path, undo));
    }
    this.baseline = { ...previous, ...values };
    this.editor.back(false);
    this.render();
    await this.refreshSaved();
  }

  private async create(values: CharacterRoleContent): Promise<void> {
    const creating = this.target, draftKey = this.roleKey();
    const data = { title: values.title.trim(), instructions: values.instructions, host_tools: values.host_tools,
      ...(values.action_tools === undefined ? {} : { action_tools: values.action_tools }), skills: values.skills ?? [] };
    // A lost creation reply can only be recovered with the exact first submission. Apply later edits to that original.
    const prior = this.creation, sent: Creation = prior ?? { request_id: crypto.randomUUID(), content: data };
    if (!prior) { this.creation = sent; this.keep(); }
    const { request_id } = sent;
    if (!sent.id) {
      try {
        const { character } = await this.host.request<{ character: { character_id: string } }>("POST", "/originals", { ...sent.content, request_id });
        if (this.target !== creating) return;
        sent.id = character.character_id;
        if (prior) this.keep();
      } catch (error) {
        if (!prior && this.target === creating && stepOf(error) !== "check_result") { this.creation = undefined; this.keep(); }
        throw error;
      }
    }
    const id = sent.id;
    if (prior) {
      const current = await this.host.request<CharacterRoleContent>("POST", "/roles/content", { role: { kind: "personal", character_id: id } });
      if (this.target !== creating) return;
      const matches = (value: CharacterRoleContent) => current.title === value.title && current.instructions === value.instructions && sameRoleCapabilities(current, value);
      if (!matches(data)) {
        if (!matches(prior.content)) throw new Error(say("common.error.conflict"));
        await this.host.request("PUT", "/originals/" + encodeURIComponent(id), data);
        if (this.target !== creating) return;
      }
    }
    let memberId: string | null = null;
    if (this.host.scope === "project") {
      sent.content = data;
      this.keep();
      const added = await this.host.request<{ role: MemberRole }>("POST", "/members", { character_id: id, request_id });
      if (this.target !== creating) return;
      memberId = added.role.current.member_id;
      this.target = { kind: "member", id: memberId };
      this.focusRow = "roles-row-member-" + memberId;
      this.host.landed("member:" + memberId);
    } else {
      this.target = { kind: "original", id };
      this.focusRow = "roles-row-original-" + id;
      this.host.landed("original:" + id);
    }
    this.creation = undefined;
    if (draftKey) this.drafts.set(draftKey, null);
    this.done(async () => {
      if (memberId) {
        await this.host.request("POST", "/members/" + encodeURIComponent(memberId) + "/state", { state: "removed" });
        memberId = null; // A removed member cannot be removed again if disabling the original fails.
      }
      await this.host.request("POST", "/originals/" + encodeURIComponent(id) + "/state", { state: "disabled" });
    }, true);
    this.editor.saved(data, data.skills.length ? this.host.skills.describe(data.skills) : "");
    this.render();
    await this.refreshSaved();
  }

  private done(undo: () => Promise<unknown>, created = false): void {
    this.phase = "saved"; this.keep();
    const target = this.target, message = say("workbench.roles.saved");
    // The page toast can expire behind a modal. Its action and the receipt share one undo.
    let claimed = false, undone = false;
    const reverse = async () => {
      if (claimed) return;
      claimed = true;
      try {
        // If the catalog fails after a successful undo, retry only the read.
        if (!undone) { await undo(); undone = true; }
        await this.host.reload();
        if (target === this.target) {
          if (created) { this.focusRow = null; this.close(); }
          else if (!this.dirty()) {
            this.phase = "clean"; this.undoSave = null; this.refreshPending = false;
            await this.loadContent(++this.readSeq, false);
          }
        }
        if (created) window.molisToast?.(say("workbench.roles.creation-undone"), { tone: "success" });
      } catch (error) {
        claimed = false;
        if (!this.panel.hidden && target === this.target) this.showFailure(error); else this.host.failure(error);
      }
    };
    this.undoSave = reverse;
    if (window.molisToast) window.molisToast(message, { tone: "success", undo: reverse });
  }

  isDirty(): boolean { return this.dirty(); }
  flushDraft(): boolean {
    if (this.panel.hidden || !this.dirty()) return false;
    this.keep();
    return true;
  }
  dispose(): void {
    this.readSeq++;
    this.loadingSeq = 0;
    this.creation = undefined;
    this.target = null;
    this.ask = null;
    this.phase = "clean";
    this.undoSave = null;
    this.clearNotice();
    this.host.imported(null, false);
    this.editor.stop();
  }
  async saveNow(): Promise<boolean> {
    if (this.ask || this.editor.receipt || !this.canSave()) return false;
    let ok = false;
    await this.guard(async () => {
      if (this.refreshPending && (!await this.refreshSaved() || !this.canSave())) return;
      await this.save(); ok = true;
    });
    if (this.canRestoreFocus()) {
      if (ok && this.phase === "saved") this.part("drawer-foot").querySelector<HTMLElement>("[data-roles-drawer=close]")?.focus();
      else if (!ok && document.activeElement === document.body) this.editor.resume();
    }
    return ok;
  }
}
