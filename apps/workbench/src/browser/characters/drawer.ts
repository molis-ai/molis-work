import type {
  CharacterMemberEntry,
  CharacterRole,
  CharacterRoleCatalog,
  CharacterRoleContent,
  CharacterRoleSection,
  CharacterSectionPatch,
} from "@molis-ai/molis-work-contracts/modules/characters";
import { escapeHtml as esc, icon, renderAvatar, renderButton, type MwButtonOptions } from "@molis-ai/molis-work-plugin-sdk/ui";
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

interface StoredDraft { content: CharacterRoleContent }

function isStoredDraft(value: unknown): value is StoredDraft {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const content = (value as Record<string, unknown>).content;
  if (typeof content !== "object" || content === null || Array.isArray(content)) return false;
  const draft = content as Record<string, unknown>;
  return typeof draft.title === "string" && typeof draft.instructions === "string"
    && (draft.host_tools === null || Array.isArray(draft.host_tools) && draft.host_tools.every(tool => typeof tool === "string"));
}

function createWindowDrafts(key: string) {
  const all = (): Record<string, StoredDraft> => {
    try {
      const stored: unknown = JSON.parse(sessionStorage.getItem(key) || "{}");
      if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return {};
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
export type DrawerTarget = { kind: "original"; id: string } | { kind: "member"; id: string } | { kind: "new"; from?: CharacterRoleContent };
type Phase = "clean" | "dirty" | "saved";
type Ask = { kind: "close" };
type Member = CharacterMemberEntry;
type MemberRole = Extract<CharacterRole, { layer: "project" }>;

/** What the page lends the drawer. */
export interface DrawerHost {
  q: Part;
  scope: "project" | "personal";
  storage: string;
  request: CharacterRequest;
  actions: ActionClient;
  skills: SkillClient;
  catalog(): CharacterRoleCatalog | null;
  reload(): Promise<void>;
  note(text: string): void;
  failure(error: unknown): void;
  landed(rowKey: string): void;
  imported(record: CharacterRecord | null, runnable: boolean): void;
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
  protected readonly dialog: HTMLDialogElement;
  protected target: DrawerTarget | null = null;
  protected original: CharacterRoleContent | null = null;
  protected baseline: CharacterRoleContent = { title: "", instructions: "", host_tools: null };
  protected phase: Phase = "clean";
  protected where: "project" | "mine" = "project";
  protected ask: Ask | null = null;
  protected busy = false;
  protected readSeq = 0;
  protected loadingSeq = 0;
  protected opener: HTMLElement | null = null;
  protected focusRow: string | null = null;
  protected readonly drafts: WindowDrafts;
  constructor(protected readonly host: DrawerHost) {
    this.dialog = host.q<HTMLDialogElement>("drawer");
    this.drafts = createWindowDrafts(host.storage);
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
    if (this.target?.kind === "new") return this.values().title.trim() || say("workbench.roles.new-role");
    return this.member()?.title ?? this.originalEntry()?.title ?? "";
  }
  protected values(): CharacterRoleContent {
    const inherit = this.part<HTMLInputElement>("inherit").checked;
    return {
      title: this.part<HTMLInputElement>("title").value,
      instructions: this.part<HTMLTextAreaElement>("instructions").value,
      host_tools: inherit ? null : this.part<HTMLInputElement>("tools").value.split(",").map(tool => tool.trim()).filter(Boolean),
      action_tools: this.host.actions.value() as CharacterRoleContent["action_tools"],
      skills: this.host.skills.value(),
    };
  }
  protected fill(content: CharacterRoleContent): void {
    this.part<HTMLInputElement>("title").value = content.title;
    this.part<HTMLTextAreaElement>("instructions").value = content.instructions;
    this.part<HTMLInputElement>("inherit").checked = content.host_tools === null;
    this.part<HTMLInputElement>("tools").value = (content.host_tools ?? []).join(", ");
    this.part("tools-field").hidden = content.host_tools === null;
    this.host.actions.render((content.action_tools ?? null) as ActionRef[] | null);
    this.host.skills.render(content.skills);
  }
  protected edited(): { way: boolean; tools: boolean; title: boolean } {
    const now = this.values(), base = this.baseline;
    return { way: now.instructions !== base.instructions, title: now.title !== base.title, tools: !sameRoleCapabilities(now, base) };
  }
  protected dirty(): boolean { return this.phase === "dirty"; }
  protected isReading(): boolean { return this.loadingSeq !== 0 && this.loadingSeq === this.readSeq; }
  protected roleKey(): string | null { const target = this.target; return !target || target.kind === "new" ? null : target.kind + ":" + target.id; }
  protected drawerNotice(): HTMLElement | null { return this.dialog.querySelector<HTMLElement>("[data-character-drawer-notice]"); }
  protected clearNotice(): void { this.drawerNotice()?.replaceChildren(); }
  protected showNote(text: string): void {
    const box = this.drawerNotice();
    if (box && this.dialog.open) { box.dataset.tone = "info"; box.setAttribute("role", "status"); box.textContent = text; return; }
    this.host.note(text);
  }
  protected showFailure(error: unknown): void {
    const box = this.drawerNotice();
    if (box && this.dialog.open) { delete box.dataset.tone; box.setAttribute("role", "alert"); molisWorkRequest.show(box, error, say("workbench.characters.failure-kept")); return; }
    this.host.failure(error);
  }
  protected keep(): void {
    const key = this.roleKey();
    if (!key) return;
    if (!this.drafts.set(key, this.dirty() ? { content: this.values() } : null)) this.showNote(say("workbench.characters.draft-cache-unavailable"));
  }
}

/** How the drawer is drawn from its state. */
class RoleDrawerView extends RoleDrawerState {
  protected controls(): void {
    const locked = this.busy || this.isReading();
    this.host.actions.controls(locked);
    this.host.skills.controls(locked);
    this.dialog.querySelectorAll<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>("[data-character-title], [data-character-instructions], [data-character-inherit], [data-character-tools], [data-character-drawer-foot] button")
      .forEach(control => { control.disabled = locked || control.dataset.rolesDisabled === "true"; });
  }
  protected syncImported(): void {
    if (!this.target) return;
    const entry = this.originalEntry(), member = this.member();
    const content = this.target.kind === "original" ? this.baseline
      : member && SECTIONS.every(name => member.role.sections[name].mode === "follow") ? this.original ?? undefined : undefined;
    const record: CharacterRecord | null = entry && content?.import_snapshot
      ? { ...content, action_tools: (content.action_tools ?? null) as ActionRef[] | null, character_id: entry.ref.character_id, state: entry.state,
        import_snapshot: content.import_snapshot as CharacterRecord["import_snapshot"] } : null;
    const runnable = Boolean(record && this.host.scope === "project" && entry?.state === "active" && !(this.target.kind === "member" && this.dirty()));
    this.host.imported(record, runnable);
  }
  protected render(): void {
    if (!this.target) return;
    this.renderHead(); this.renderSections(); this.renderFoot(); this.controls(); this.syncImported();
  }
  protected caption(): string {
    const target = this.target!, entry = this.originalEntry();
    if (target.kind === "new") return say(this.host.scope === "project" ? "workbench.roles.new-caption-project" : "workbench.roles.new-caption");
    if (target.kind === "original") return entry ? say("workbench.roles.original-caption", { count: entry.use.projects }) : "";
    const member = this.member();
    if (!member) return "";
    const changed = SECTIONS.filter(name => member.role.sections[name].mode === "override");
    return say(!changed.length ? "workbench.roles.member-caption-follow" : changed.length === 2 ? "workbench.roles.member-caption-both" : changed[0] === "work_style" ? "workbench.roles.member-caption-way" : "workbench.roles.member-caption-tools");
  }
  protected renderHead(): void {
    const title = this.title();
    paint(this.part("drawer-head"), `<div class="roles-drawer__title">${renderAvatar({ label: title })}<div><h2 id="roles-drawer-title" translate="no">${esc(title)}</h2><p>${esc(this.caption())}</p></div></div>`
      + renderButton({ variant: "ghost", size: "sm", iconOnly: true, icon: "x", label: say("common.control.close"), className: "mw-dialog__close", attrs: { "data-roles-drawer": "close" } }));
  }
  protected sectionState(name: CharacterRoleSection): string {
    const member = this.member();
    if (!member) return "";
    return member.role.sections[name].mode === "override"
      ? state("warning", say("workbench.roles.changed-here")) + button({ variant: "ghost", label: say("workbench.roles.follow-again"), attrs: { "data-roles-drawer": "follow", "data-roles-section": name } })
      : state("neutral", say("workbench.roles.follows-all"));
  }
  protected renderSections(): void {
    this.part("title-field").hidden = this.target?.kind === "member";
    paint(this.part("way-state"), this.sectionState("work_style"));
    paint(this.part("tools-state"), this.sectionState("capabilities"));
  }
  protected impact(): string {
    const target = this.target!;
    if (target.kind === "new") return say(this.host.scope === "project" ? "workbench.roles.impact-new-project" : "workbench.roles.impact-new");
    if (target.kind === "member" && this.where === "project") return say("workbench.roles.impact-project");
    return say("workbench.roles.impact-original");
  }
  protected canSave(): boolean {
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
    const saved = this.phase === "saved", showImpact = (this.dirty() || this.target?.kind === "new") && !saved;
    const where = this.target?.kind === "member" && this.dirty() ? `<div class="roles-where"><span class="roles-where__k">${esc(say("workbench.roles.save-to"))}</span><span class="mw-toggle-group settings-segmented" data-slot="toggle-group" role="group" aria-label="${esc(say("workbench.roles.save-to-label"))}">${(["project", "mine"] as const).map(value =>
      `<button type="button" class="mw-toggle${this.where === value ? " is-current" : ""}" aria-pressed="${this.where === value}" data-roles-drawer="where" data-roles-where="${value}">${esc(say(value === "project" ? "workbench.roles.save-project" : "workbench.roles.save-mine"))}</button>`).join("")}</span></div>` : "";
    paint(foot, `${showImpact ? `<p class="roles-impact">${icon("info")}<span>${esc(this.impact())}</span></p>` : ""}${where}<div class="roles-btns">${button({ variant: "ghost", label: say(saved ? "workbench.roles.done" : "common.control.close"), attrs: { "data-roles-drawer": "close" } })}${saved ? ""
      : button({ variant: "primary", label: say("workbench.roles.save-use"), attrs: { "data-roles-drawer": "save", "data-roles-disabled": String(!this.canSave()) } })}</div>`);
  }
}

/** The drawer opened over the roles page: reads a role, edits it and saves, restores or follows as the person asks. */
export class RoleDrawer extends RoleDrawerView {
  private pendingOriginal: { id: string; content: string } | null = null;
  constructor(host: DrawerHost) {
    super(host);
    this.bind();
  }

  async open(target: DrawerTarget, opener: HTMLElement | null): Promise<void> {
    const seq = ++this.readSeq;
    this.loadingSeq = 0; this.pendingOriginal = null;
    this.target = target; this.opener = opener; this.focusRow = null;
    this.phase = "clean"; this.ask = null; this.where = "project"; this.original = null;
    this.clearNotice();
    const blank: CharacterRoleContent = { title: "", instructions: "", host_tools: null };
    this.baseline = target.kind === "new" ? target.from ? { ...target.from, title: say("workbench.roles.copy-title", { name: target.from.title }) } : blank : blank;
    this.fill(this.baseline);
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
    if (target.kind !== "new") await this.loadOpen(seq);
    else { this.phase = target.from ? "dirty" : "clean"; this.render(); }
    if (this.readSeq === seq) requestAnimationFrame(() => (target.kind === "new" ? this.part<HTMLInputElement>("title") : this.part<HTMLTextAreaElement>("instructions")).focus());
  }

  private async loadOpen(seq: number): Promise<void> {
    this.loadingSeq = seq; this.controls();
    try { await this.read(true, true, seq); }
    catch (error) { if (seq === this.readSeq) this.showFailure(error); }
    finally { if (this.loadingSeq === seq) { this.loadingSeq = 0; this.controls(); } }
  }

  private async read(refill: boolean, restore = false, expectedSeq?: number): Promise<void> {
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
    if (refill) this.fill(current);
    const kept = restore ? this.drafts.get(this.roleKey() ?? "") : undefined;
    if (kept) { this.fill(kept.content); this.phase = "dirty"; this.showNote(say("workbench.characters.draft-restored")); }
    this.render();
  }

  private async guard(action: () => Promise<void>): Promise<void> {
    if (this.busy || this.isReading()) return;
    this.busy = true; this.clearNotice(); this.controls();
    try { await action(); } catch (error) { this.showFailure(error); } finally { this.busy = false; this.controls(); }
  }

  private bind(): void {
    const onEdit = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-character-title], [data-character-instructions], [data-character-inherit], [data-character-tools]")) return;
      this.part("tools-field").hidden = this.part<HTMLInputElement>("inherit").checked;
      this.changed();
    };
    this.dialog.addEventListener("input", onEdit);
    this.dialog.addEventListener("change", onEdit);
    this.part("editor").addEventListener("submit", event => event.preventDefault());
    this.dialog.addEventListener("cancel", event => {
      event.preventDefault();
      if (this.ask) { this.ask = null; this.render(); this.part("instructions").focus(); } else this.askOrClose();
    });
    this.dialog.addEventListener("click", event => {
      const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-roles-drawer]") : null;
      if (!control || (control as HTMLButtonElement).disabled) return;
      void this.act(control.dataset.rolesDrawer ?? "", control);
    });
  }

  changed(): void {
    if (!this.target || this.busy || this.isReading()) return;
    const moved = this.target.kind === "new" ? true : this.edited().way || this.edited().tools || this.edited().title;
    this.phase = moved ? "dirty" : this.phase === "saved" ? "saved" : "clean";
    this.keep();
    if (this.target.kind === "new") this.renderHead();
    this.renderFoot(); this.controls(); this.syncImported();
  }

  private askOrClose(): void {
    if (this.dirty() && !(this.target?.kind === "new" && !this.values().title.trim() && !this.values().instructions.trim())) {
      this.ask = { kind: "close" }; this.render();
      requestAnimationFrame(() => this.dialog.querySelector<HTMLElement>("#roles-ask-title")?.focus());
      return;
    }
    this.close();
  }

  private close(): void {
    this.readSeq++; this.loadingSeq = 0; this.pendingOriginal = null;
    this.target = null; this.ask = null; this.clearNotice();
    this.host.imported(null, false);
    this.dialog.close();
    const row = this.focusRow ? document.getElementById(this.focusRow) : null;
    (row ?? this.opener)?.focus();
  }

  private async act(name: string, control: HTMLElement): Promise<void> {
    switch (name) {
      case "close": this.askOrClose(); return;
      case "ask-keep": this.ask = null; this.render(); this.part("instructions").focus(); return;
      case "ask-drop": this.ask = null; this.phase = "clean"; this.fill(this.baseline); this.keep(); this.close(); return;
      case "where": this.where = control.dataset.rolesWhere === "mine" ? "mine" : "project"; this.renderFoot(); this.controls(); return;
      case "save": await this.guard(() => this.save()); return;
      case "follow": await this.guard(() => this.follow(control.dataset.rolesSection as CharacterRoleSection)); return;
    }
  }

  private async follow(section: CharacterRoleSection): Promise<void> {
    const role = this.member()?.role;
    if (!role) return;
    await this.host.request("POST", "/members/" + encodeURIComponent(role.current.member_id) + "/section", { section, to: "follow" });
    await this.host.reload(); this.phase = "clean"; await this.read(true);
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
    await this.host.reload(); await this.read(true);
  }

  private async create(values: CharacterRoleContent): Promise<void> {
    const creating = this.target;
    const data = { title: values.title.trim(), instructions: values.instructions, host_tools: values.host_tools,
      ...(values.action_tools === undefined ? {} : { action_tools: values.action_tools }), ...(values.skills?.length ? { skills: values.skills } : {}) };
    const content = JSON.stringify(data);
    const id = this.pendingOriginal?.id ?? (await this.host.request<{ character: { character_id: string } }>("POST", "/originals", data)).character.character_id;
    if (this.target !== creating) return;
    if (this.pendingOriginal && this.pendingOriginal.content !== content) {
      await this.host.request("PUT", "/originals/" + encodeURIComponent(id), data);
      if (this.target !== creating) return;
    }
    let memberId: string | null = null;
    if (this.host.scope === "project") {
      this.pendingOriginal = { id, content };
      const added = await this.host.request<{ role: MemberRole }>("POST", "/members", { character_id: id });
      if (this.target !== creating) return;
      this.pendingOriginal = null;
      memberId = added.role.current.member_id;
      this.target = { kind: "member", id: memberId };
      this.focusRow = "roles-row-member-" + memberId;
      this.host.landed("member:" + memberId);
    } else {
      this.target = { kind: "original", id };
      this.focusRow = "roles-row-original-" + id;
      this.host.landed("original:" + id);
    }
    this.done(async () => {
      if (memberId) await this.host.request("POST", "/members/" + encodeURIComponent(memberId) + "/state", { state: "removed" });
      await this.host.request("POST", "/originals/" + encodeURIComponent(id) + "/state", { state: "disabled" });
    }, true);
    await this.host.reload(); await this.read(true);
  }

  private done(undo: () => Promise<unknown>, created = false): void {
    this.phase = "saved"; this.keep();
    const target = this.target, message = say("workbench.roles.saved");
    if (!window.molisToast) { this.showNote(message); return; }
    window.molisToast(message, { tone: "success", undo: async () => {
      try {
        await undo(); await this.host.reload();
        if (target === this.target) { if (created) this.close(); else await this.read(true); }
      } catch (error) {
        if (this.dialog.open && target === this.target) this.showFailure(error); else this.host.failure(error);
      }
    } });
  }

  isDirty(): boolean { return this.dirty(); }
  async saveNow(): Promise<boolean> {
    let ok = false;
    await this.guard(async () => { await this.save(); ok = true; });
    return ok;
  }
}
