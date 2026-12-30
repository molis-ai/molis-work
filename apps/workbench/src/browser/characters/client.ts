import type {
  CharacterRoleCatalog,
  CharacterRoleContent,
  CharacterRoleSection,
  CharacterTemplateAdoptionResult,
} from "@molis-ai/molis-work-contracts/modules/characters";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/character-refs";
import type { AssistantNamed } from "@molis-ai/molis-work-contracts/services/assistant";
import {
  escapeHtml as esc,
  icon,
  renderAlert,
  renderAvatar,
  renderBadge,
  renderButton,
  renderSettingRow,
  renderSettingsSection,
  renderSourceLadder,
  renderSwitch,
  type MwButtonOptions,
  type MwSourceLayer,
} from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentDisplayModel } from "../../settings-view.js";
import { characterActionClient, characterSkillClient, type ActionClient, type SkillClient } from "./action-client.js";
import {
  ROLE_SECTIONS as SECTIONS,
  chevron,
  el,
  memberKey,
  originalChanged,
  pageRequest,
  partsOf,
  sameRoleCapabilities,
  showRoleRetry,
  tag,
  type CharacterRecord,
  type Member,
  type Method,
  type Original,
  type Part,
} from "./common.js";
import { firstLines, portrait, RoleRoster } from "./portrait.js";
import { RoleDrawer } from "./drawer.js";
import { characterImportClient, startCharacterTerminal, type ImportClient } from "./import-client.js";

const say = (key: string, values?: Record<string, string | number>): string => globalThis.t.text(key, values);

/* ───────── Built-in system & plugin roles list ───────── */

interface BuiltinRole {
  key: string; owner_id: string; role_id: string; version: number; name: string; execution: string;
  subagent?: boolean; edited?: boolean; prompt_keys: string[]; source: { kind: string; title: string };
}

const EXECUTION: Readonly<Record<string, string>> = {
  "read-only": "workbench.characters.execution-read-only",
  "text-edit": "workbench.characters.execution-text-edit",
  operate: "workbench.characters.execution-operate",
};

const isSystemRole = (role: BuiltinRole): boolean => role.source.kind === "system";

function builtinRoleRow(section: HTMLElement, role: BuiltinRole, model: AgentDisplayModel): HTMLElement {
  const parts = location.pathname.split("/"), project = parts[1] === "projects" ? parts[2] : "";
  const item = el("div");
  item.setAttribute("role", "listitem");
  Object.assign(item.dataset, { agentDisplayOwner: role.owner_id, agentDisplayKind: "roles", agentDisplayId: role.role_id, agentDisplaySource: JSON.stringify(role.source) });
  const link = el("a", undefined, "characters-row characters-builtin-item");
  link.href = (section.dataset.characterBuiltinSettings ?? "") + "?role=" + encodeURIComponent(role.key) + (project ? "&project=" + project : "");
  const copy = el("span", undefined, "characters-row-copy");
  const owner = model[role.owner_id], words = owner?.roles[role.role_id];
  const name = el("strong", owner && words && JSON.stringify(owner.source) === JSON.stringify(role.source) ? words.name : role.name);
  name.translate = false; name.dataset.agentDisplayField = "name";
  copy.append(name, el("small", say("workbench.characters.builtin-prompt-count", { count: role.prompt_keys.length })));
  const meta = el("span", undefined, "characters-row-meta");
  meta.append(tag(EXECUTION[role.execution] ? say(EXECUTION[role.execution]!) : role.execution));
  if (role.subagent) meta.append(tag(say("workbench.characters.builtin-subagent"), "quiet"));
  if (role.edited) meta.append(tag(say("workbench.characters.builtin-edited"), "quiet"));
  link.append(copy, meta, chevron());
  item.append(link);
  return item;
}

export async function renderBuiltinRoles(q: Part): Promise<void> {
  const box = q("builtin-list"), section = q("builtin");
  try {
    const payload = await pageRequest()<{ roles: BuiltinRole[] }>(section.dataset.characterBuiltinApi ?? "", { fallback: say("workbench.characters.builtin-read-failed") });
    const model = JSON.parse(section.querySelector("script[data-agent-display-model]")?.textContent ?? "{}") as AgentDisplayModel;
    const roles = [...payload.roles].sort((a, b) => (isSystemRole(a) ? 0 : 1) - (isSystemRole(b) ? 0 : 1));
    box.replaceChildren();
    if (!roles.length) { box.textContent = say("workbench.characters.builtin-empty"); return; }
    const groups = new Map<string | null, BuiltinRole[]>();
    for (const role of roles) {
      const owner = isSystemRole(role) ? null : role.source.title;
      const list = groups.get(owner) ?? [];
      list.push(role);
      groups.set(owner, list);
    }
    for (const [owner, members] of groups) {
      const label = el("p", owner ?? say("workbench.characters.builtin-system"), "characters-group-label");
      if (owner !== null) label.translate = false;
      box.append(label);
      for (const role of members) box.append(builtinRoleRow(section, role, model));
    }
  } catch (error) {
    const original = el("span"); original.translate = false;
    molisWorkRequest.show(original, error, say("workbench.characters.try-later"));
    box.replaceChildren(el("span", say("workbench.characters.builtin-failed")), original);
    const retry = el("button", say("common.control.retry"), "mw-btn mw-btn--secondary mw-btn--sm");
    retry.type = "button";
    retry.addEventListener("click", () => { retry.disabled = true; void renderBuiltinRoles(q); });
    box.append(" ", retry);
  }
}

/* ───────── Role page HTML views ───────── */

export interface PageUi {
  add: boolean;
  menu: string | null;
  stopping?: string;
  diff: string | null;
  flash: string | null;
  diffText?: { ours: CharacterRoleContent; theirs: CharacterRoleContent };
}

const act = (name: string, arg = "", extra: Partial<MwButtonOptions> = {}): string => renderButton({
  size: "sm", variant: "secondary", label: "", ...extra, attrs: { "data-roles-act": name, "data-roles-arg": arg, ...extra.attrs },
} as MwButtonOptions);
const statePill = (tone: "neutral" | "warning", text: string): string => `<span class="settings-state settings-state--${tone}">${esc(text)}</span>`;
const sectionCard = (id: string, title: string, body: string, head = ""): string =>
  renderSettingsSection({ title, id, className: "settings-section", action: head, body });
const setRow = (name: string, hint: string, control: string): string => renderSettingRow({ name, hint, control });
const inset = (body: string, name: { readonly labelledBy?: string; readonly label?: string }, extra = ""): string =>
  `<div class="roles-inset${extra}" role="group"${name.labelledBy ? ` aria-labelledby="${esc(name.labelledBy)}"` : name.label ? ` aria-label="${esc(name.label)}"` : ""}>${body}</div>`;
const option = (value: string, label: string, selected: boolean): string => `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(label)}</option>`;
const overridden = (member: Member): CharacterRoleSection[] => SECTIONS.filter(name => member.role.sections[name].mode === "override");

const diffFields = {
  title: (content: CharacterRoleContent) => [content.title],
  work_style: (content: CharacterRoleContent) => [content.instructions],
  capabilities: (content: CharacterRoleContent) => [
    content.host_tools === null ? say("workbench.characters.inherit-caller") : globalThis.format.list.text(content.host_tools) || say("workbench.characters.no-builtins"),
    content.action_tools == null ? say("workbench.characters.actions-inherit-task")
      : content.action_tools.length ? say("workbench.characters.selected-actions-count", { count: content.action_tools.length })
      : say("workbench.characters.actions-none"),
    content.skills?.length ? say("workbench.characters.selected-skills-count", { count: content.skills.length })
      : say("workbench.characters.skills-none"),
  ],
};

export function renderRoleDiff(left: CharacterRoleContent, right: CharacterRoleContent, labels: [string, string], sections?: CharacterRoleSection[]): string {
  const changed = { title: left.title !== right.title, work_style: left.instructions !== right.instructions, capabilities: !sameRoleCapabilities(left, right) };
  const contentKeys = sections ?? (["title", ...SECTIONS] as const).filter(section => changed[section]);
  const render = (value: CharacterRoleContent, heading: string) => `<section><h4>${esc(heading)}</h4>${contentKeys.map(section => {
    const label = say(section === "work_style" ? "workbench.roles.way" : section === "capabilities" ? "workbench.roles.tools" : "workbench.characters.name");
    return `<p><strong>${esc(label)}</strong><br><span translate="no">${diffFields[section](value).map(esc).join("<br>")}</span></p>`;
  }).join("")}</section>`;
  return `<div class="roles-diff">${render(left, labels[0])}${render(right, labels[1])}</div>`;
}

type PluginRole = CharacterRoleCatalog["plugin_roles"][number];
const pluginRoleOf = (catalog: CharacterRoleCatalog, key: string): PluginRole | undefined => catalog.plugin_roles.find(entry => characterRefKey(entry.ref) === key);
/** A project default's name: a member's, or a plugin's role's while its plugin is installed here. */
const projectRoleTitle = (catalog: CharacterRoleCatalog, key: string): string | null =>
  (catalog.members.find(member => "project:" + memberKey(member) === key) ?? pluginRoleOf(catalog, key))?.title ?? null;
const personalTitle = (catalog: CharacterRoleCatalog): string | null => {
  const ref = catalog.defaults.personal;
  return ref ? catalog.originals.find(original => original.ref.character_id === ref.character_id)?.title ?? null : null;
};

export function ladder(catalog: CharacterRoleCatalog): string {
  const effective = catalog.effective, project = catalog.defaults.project, mine = personalTitle(catalog);
  const stopped = effective.kind === "assistant" && effective.source === "assistant" && effective.stopped_project_default;
  const projectValue = project === null ? null : project.kind === "assistant" ? say("workbench.roles.assistant") : projectRoleTitle(catalog, characterRefKey(project));
  const layers: MwSourceLayer[] = [
    { name: say("workbench.roles.layer-project"), value: stopped ? projectValue ? say("workbench.roles.off-named", { name: projectValue }) : say("workbench.roles.not-set") : projectValue ?? say("workbench.roles.not-set"),
      state: stopped ? "off" : effective.source === "project" ? "on" : project ? "under" : "empty" },
    { name: say("workbench.roles.layer-mine"), value: mine ?? say("workbench.roles.not-set"), state: effective.source === "personal" ? "on" : mine ? "under" : "empty" },
    { name: say("workbench.roles.layer-otherwise"), value: say("workbench.roles.assistant"), state: effective.source === "assistant" ? "on" : "under" },
  ];
  return `<div class="roles-ladder">${renderSourceLadder({ label: say("workbench.roles.ladder-label"), layers })}</div>`;
}

/** Why a plugin's role no longer carries new tasks, and what brings it back. */
function pluginDefaultOff(entry: PluginRole | undefined): string {
  if (!entry || entry.availability.available) return renderAlert({ tone: "warning", title: say("workbench.roles.default-gone-title"), body: say("workbench.roles.default-gone-body") });
  const why = entry.availability.reason, plugin = entry.plugin_title;
  return renderAlert({ tone: "warning", title: say("workbench.roles.default-off-title", { name: entry.title }),
    body: why === "plugin_stopped" ? say("workbench.roles.default-plugin-stopped-body", { plugin }) : why === "plugin_duplicate" ? say("workbench.roles.default-plugin-duplicate-body", { plugin })
      : say("workbench.roles.default-off-body"),
    ...(why === "disabled" ? { actions: [{ size: "sm" as const, label: say("workbench.roles.turn-back-on"), attrs: { "data-roles-act": "plugin-on", "data-roles-arg": characterRefKey(entry.ref) } }] } : {}) });
}

function projectDefault(catalog: CharacterRoleCatalog): string {
  const project = catalog.defaults.project, mine = personalTitle(catalog), effective = catalog.effective;
  const stopped = effective.kind === "assistant" && effective.source === "assistant" ? effective.stopped_project_default : undefined;
  const current = project === null ? "inherit" : project.kind === "assistant" ? "assistant" : characterRefKey(project);
  const options = [
    option("inherit", say("workbench.roles.use-my-default", { name: mine ?? say("workbench.roles.assistant") }), current === "inherit"),
    option("assistant", say("workbench.roles.assistant"), current === "assistant"),
    ...catalog.members.filter(member => member.availability.available || current === "project:" + memberKey(member))
      .map(member => option("project:" + memberKey(member), member.availability.available ? member.title : say("workbench.roles.off-named", { name: member.title }), current === "project:" + memberKey(member))),
    ...catalog.plugin_roles.filter(entry => entry.availability.available || current === characterRefKey(entry.ref)).map(entry => {
      const key = characterRefKey(entry.ref), label = entry.title + " · " + entry.plugin_title;
      return option(key, entry.availability.available ? label : say("workbench.roles.off-named", { name: label }), current === key);
    }),
  ];
  const select = `<select class="mw-select" data-slot="select" data-roles-default="project" aria-label="${esc(say("workbench.roles.default-new"))}">${options.join("")}</select>`;
  const back = project ? act("default-inherit", "", { variant: "ghost", label: say("workbench.roles.use-mine-again") }) : "";
  const member = stopped?.kind === "project" ? catalog.members.find(entry => memberKey(entry) === stopped.member_id) : undefined;
  const off = member ? renderAlert({ tone: "warning", title: say("workbench.roles.default-off-title", { name: member.title }), body: say("workbench.roles.default-off-body"),
    actions: [{ size: "sm", label: say("workbench.roles.turn-back-on"), attrs: {
      "data-roles-act": member.availability.available === false && member.availability.reason === "original_disabled" ? "original-on" : "member-on",
      "data-roles-arg": member.availability.available === false && member.availability.reason === "original_disabled" ? member.role.current.original.character_id : memberKey(member),
    } }] }) : stopped?.kind === "plugin" ? pluginDefaultOff(pluginRoleOf(catalog, characterRefKey(stopped))) : "";
  return sectionCard("roles-default-title", say("workbench.roles.default-title"), setRow(say("workbench.roles.default-new"), say("workbench.roles.default-new-hint"), select + back) + ladder(catalog) + off);
}

/** What else a role can do. One choice is its own button; a menu is for two or more. */
function moreMenu(ui: PageUi, id: string, title: string, items: readonly [string, string, string][]): string {
  if (items.length === 1) {
    const [action, , label] = items[0]!;
    return act(action, id, { variant: "ghost", label, attrs: { "aria-label": title + " · " + label } });
  }
  const open = ui.menu === id;
  const button = renderButton({ variant: "ghost", size: "sm", iconOnly: true, icon: "more", label: say("workbench.roles.more-named", { name: title }),
    attrs: { "data-roles-act": "more", "data-roles-arg": id, "aria-haspopup": "menu", "aria-expanded": String(open), ...(open ? { "aria-controls": "roles-menu-" + id } : {}) } });
  const menu = open ? `<div class="mw-menu" data-slot="menu" role="menu" id="roles-menu-${esc(id)}" aria-label="${esc(say("workbench.roles.more-for", { name: title }))}">${items.map(([action, glyph, label]) =>
    `<button type="button" class="mw-menu__item" role="menuitem" data-roles-act="${action}" data-roles-arg="${esc(id)}">${icon(glyph as Parameters<typeof icon>[0])}<span data-slot="menu-item-label">${esc(label)}</span></button>`).join("")}</div>` : "";
  return `<div class="roles-more">${button}${menu}</div>`;
}

function stopPrompt(ui: PageUi, scope: "member" | "original", id: string, name: string): string {
  const key = scope + ":" + id;
  if (ui.stopping !== key) return "";
  return renderAlert({
    tone: "warning", role: "alert",
    title: say("workbench.roles.stop-title", { name }),
    body: say(scope === "member" ? "workbench.roles.stop-member" : "workbench.roles.stop-original"),
    actions: [
      { size: "sm", label: say("common.control.cancel"), attrs: { "data-roles-act": "stop-cancel", "data-roles-arg": key } },
      { size: "sm", variant: "primary", label: say("workbench.roles.turn-off"), attrs: { "data-roles-act": "stop-do", "data-roles-arg": key } },
    ],
  });
}

/** One focus target for the name, its portrait and the edit glyph. The menu is a separate control. */
function roleName(key: string, name: string): string {
  return `<button class="roles-name" type="button" data-roles-act="open" data-roles-arg="${esc(key)}"
    aria-label="${esc(say("workbench.roles.adjust-named", { name }))}"><span translate="no">${esc(name)}</span>${icon("edit")}</button>`;
}

function memberRow(catalog: CharacterRoleCatalog, ui: PageUi, member: Member): string {
  const id = memberKey(member), title = member.title, changed = overridden(member);
  const off = member.role.state === "disabled", originalOff = !member.availability.available && member.availability.reason === "original_disabled";
  const status = off ? statePill("warning", say("workbench.roles.turned-off")) + act("member-on", id, { variant: "ghost", label: say("workbench.roles.turn-back-on"), attrs: { "aria-label": say("workbench.roles.turn-back-on-named", { name: title }) } })
    : originalOff ? statePill("warning", say("workbench.roles.original-off"))
    : changed.length ? statePill("warning", say(changed.length === 2 ? "workbench.roles.two-changed" : "workbench.roles.one-changed")) + act("refollow", id, { variant: "ghost", label: say("workbench.roles.follow-again"), attrs: { "aria-label": say("workbench.roles.follow-again-named", { name: title }) } })
    : statePill("neutral", say("workbench.roles.following"));
  const caption = !changed.length ? say("workbench.roles.follows-all") : changed.length === 2 ? say("workbench.roles.changed-both") : say(changed[0] === "work_style" ? "workbench.roles.changed-way" : "workbench.roles.changed-tools");
  const more = moreMenu(ui, "member:" + id, title, off ? [["member-remove", "x", say("workbench.roles.remove")]] : [["stop", "pause", say("workbench.roles.turn-off")], ["member-remove", "x", say("workbench.roles.remove")]]);
  const isDefault = catalog.defaults.project?.kind === "project" && catalog.defaults.project.member_id === id;
  return `<div class="roles-row${ui.flash === "member:" + id ? " is-flash" : ""}"${isDefault ? " data-role-default" : ""} id="roles-row-member-${esc(id)}" tabindex="-1" aria-labelledby="roles-name-member-${esc(id)}">
    <div class="settings-record-title">${portrait(title)}<div><h3 id="roles-name-member-${esc(id)}">${roleName("member:" + id, title)}${isDefault ? renderBadge({ label: say("workbench.roles.project-default") }) : ""}</h3><p>${esc(caption)}</p></div></div>
    <div class="roles-row__acts">${status}${more}</div></div>${off ? "" : stopPrompt(ui, "member", id, title)}`;
}

function upstream(ui: PageUi, member: Member): string {
  const changed = originalChanged(member);
  if (!changed.length) return "";
  const id = memberKey(member), both = changed.length === 2;
  const title = both ? [member.title, say("workbench.roles.original-label"), say("workbench.roles.way"), say("workbench.roles.tools")].join(" · ")
    : say(changed[0] === "work_style" ? "workbench.roles.upstream-way" : "workbench.roles.upstream-tools", { name: member.title });
  const open = ui.diff === id ? ui.diffText : undefined;
  const diff = open ? inset(renderRoleDiff(open.ours, open.theirs, [say("workbench.roles.this-project"), say("workbench.roles.original-label")], changed), { label: title }) : "";
  const alert = renderAlert({ tone: "warning", title, ...(both ? {} : { body: say("workbench.roles.upstream-body") }), actions: [
    { size: "sm", label: say(open ? "workbench.roles.hide-difference" : "workbench.roles.see-difference"), attrs: { "data-roles-act": "diff", "data-roles-arg": id, "aria-expanded": String(Boolean(open)) } },
    { size: "sm", label: say("workbench.roles.follow-original"), attrs: { "data-roles-act": "refollow-changed", "data-roles-arg": id } },
    { size: "sm", variant: "ghost", label: say("workbench.roles.keep-this-project"), attrs: { "data-roles-act": "keep-own", "data-roles-arg": id } },
  ] });
  return alert.replace(/<\/div>$/u, diff + "</div>");
}

/** One role a plugin brings: ready to choose, with a switch for this project. Its words are the plugin's; a copy is the person's to edit. */
function pluginRow(catalog: CharacterRoleCatalog, ui: PageUi, entry: PluginRole): string {
  const key = characterRefKey(entry.ref), { title, plugin_title, purpose, availability } = entry, project = catalog.defaults.project;
  const why = availability.available ? null : availability.reason;
  const control = why === "plugin_stopped" ? statePill("neutral", say("workbench.roles.plugin-stopped"))
    : why === "plugin_duplicate" ? statePill("warning", say("workbench.roles.plugin-duplicate"))
    : moreMenu(ui, key, title, [["copy-plugin", "copy", say("workbench.roles.duplicate")]])
      + renderSwitch({ checked: entry.state === "active", attrs: { "aria-label": say("workbench.roles.plugin-switch", { name: title }), "data-roles-plugin": key } });
  const isDefault = project !== null && project.kind === "plugin" && characterRefKey(project) === key;
  return `<div class="roles-row"${why ? " data-dimmed" : ""} data-roles-plugin-row="${esc(key)}">
    <div class="settings-record-title">${renderAvatar({ label: title })}<div><h3><span translate="no">${esc(title)}</span>${isDefault ? renderBadge({ label: say("workbench.roles.project-default") }) : ""}</h3><p><span translate="no">${esc(plugin_title)}</span>${purpose ? ` · ${esc(purpose)}` : ""}</p></div></div>
    <div class="roles-row__acts">${control}</div></div>`;
}

const pluginSection = (catalog: CharacterRoleCatalog, ui: PageUi, hint: string): string => catalog.plugin_roles.length
  ? sectionCard("roles-plugins-title", say("workbench.roles.plugins-title"), `<p class="roles-hint">${esc(hint)}</p>${catalog.plugin_roles.map(entry => pluginRow(catalog, ui, entry)).join("")}`) : "";

function roster(rows: string): string {
  return `<div class="roles-roster">
    <div class="roles-study" aria-hidden="true"></div>
    <div class="roles-index">${rows}</div>
  </div>`;
}

function projectsCaption(original: Original): string {
  return original.use.projects ? say("workbench.roles.original-caption", { count: original.use.projects }) : say("workbench.roles.no-projects");
}

function addPanel(catalog: CharacterRoleCatalog): string {
  const here = new Set(catalog.members.map(member => member.role.current.original.character_id));
  const candidates = catalog.originals.filter(original => !here.has(original.ref.character_id) && original.state === "active");
  const rows = candidates.map(original => `<div class="roles-row"><div class="settings-record-title">${portrait(original.title)}<div><h3><span translate="no">${esc(original.title)}</span></h3><p>${esc(projectsCaption(original))}</p></div></div>
    <div class="roles-row__acts">${act("member-add", original.ref.character_id, { variant: "secondary", label: say("workbench.roles.add"), attrs: { "aria-label": say("workbench.roles.add-named", { name: original.title }) } })}</div></div>`).join("");
  return inset(`<p class="roles-inset__title" id="roles-add-title">${esc(say("workbench.roles.add-about"))}</p>${rows || `<p class="roles-hint">${esc(say("workbench.roles.all-here"))}</p>`}
    <div class="roles-inline">${act("open", "new", { variant: "primary", icon: "plus", label: say("workbench.roles.write-new") })}</div>`, { labelledBy: "roles-add-title" }, " roles-inset--add");
}

export function projectBody(catalog: CharacterRoleCatalog, ui: PageUi): string {
  const add = act("add", "", { icon: ui.add ? "x" : "plus", label: say(ui.add ? "workbench.roles.close" : "workbench.roles.add-role"), attrs: { "aria-expanded": String(ui.add) } });
  const rows = catalog.members.map(member => upstream(ui, member) + memberRow(catalog, ui, member)).join("");
  return projectDefault(catalog) + sectionCard("roles-members-title", say("workbench.roles.members-title"),
    `<p class="roles-hint">${esc(say("workbench.roles.members-hint"))}</p>${ui.add ? addPanel(catalog) : ""}${rows ? roster(rows) : `<p class="roles-hint">${esc(say("workbench.roles.no-members"))}</p>`}`, add)
    + pluginSection(catalog, ui, say("workbench.roles.plugins-hint"));
}

function originalRow(catalog: CharacterRoleCatalog, ui: PageUi, original: Original): string {
  const id = original.ref.character_id, title = original.title, off = original.state === "disabled";
  const isDefault = catalog.defaults.personal?.character_id === id;
  const status = off ? statePill("warning", say("workbench.roles.turned-off")) + act("original-on", id, { variant: "ghost", label: say("workbench.roles.turn-back-on"), attrs: { "aria-label": say("workbench.roles.turn-back-on-named", { name: title }) } }) : "";
  const more = moreMenu(ui, "original:" + id, title, off ? [["copy", "copy", say("workbench.roles.duplicate")]] : [["copy", "copy", say("workbench.roles.duplicate")], ["stop", "pause", say("workbench.roles.turn-off")]]);
  return `<div class="roles-row${ui.flash === "original:" + id ? " is-flash" : ""}"${isDefault ? " data-role-default" : ""} id="roles-row-original-${esc(id)}" data-character-id="${esc(id)}" tabindex="-1" aria-labelledby="roles-name-original-${esc(id)}">
    <div class="settings-record-title">${portrait(title)}<div><h3 id="roles-name-original-${esc(id)}">${roleName("original:" + id, title)}${isDefault ? renderBadge({ label: say("workbench.roles.my-default") }) : ""}${original.origin ? renderBadge({ label: say("workbench.roles.from-template") }) : ""}</h3><p>${esc(projectsCaption(original))}</p></div></div>
    <div class="roles-row__acts">${status}${more}</div></div>${off ? "" : stopPrompt(ui, "original", id, title)}`;
}

export function personalBody(catalog: CharacterRoleCatalog, ui: PageUi): string {
  const mine = catalog.defaults.personal?.character_id ?? "";
  const choosable = catalog.originals.filter(original => original.availability.available || original.ref.character_id === mine);
  const select = `<select class="mw-select" data-slot="select" data-roles-default="personal" aria-label="${esc(say("workbench.roles.my-default"))}">${[option("", say("workbench.roles.assistant"), !mine),
    ...choosable.map(original => option(original.ref.character_id, original.availability.available ? original.title : say("workbench.roles.off-named", { name: original.title }), original.ref.character_id === mine))].join("")}</select>`;
  const rows = catalog.originals.map(original => originalRow(catalog, ui, original)).join("");
  const create = act("open", "new", { variant: "primary", icon: "plus", label: say("workbench.characters.new") });
  const bring = act("import", "", { variant: "ghost", icon: "upload", label: say("workbench.characters.import-local") });
  const mineView = rows ? sectionCard("roles-mine-title", say("workbench.roles.mine-title"), roster(rows), `<span>${bring}${create}</span>`)
    : `<section class="roles-first" aria-labelledby="roles-mine-title">${firstLines()}<h2 id="roles-mine-title">${esc(say("workbench.roles.empty-title"))}</h2>
        <p>${esc(say("workbench.roles.empty-body"))}</p><div class="roles-inline">${create}${bring}</div></section>`;
  return mineView
    + `<div class="roles-preference">${setRow(say("workbench.roles.my-default"), say("workbench.roles.my-default-hint"), select)}</div>`
    + pluginSection(catalog, ui, say("workbench.roles.plugins-hint-personal"));
}

/* ───────── Roles page controller ───────── */

const outsideMenuClosers = /* @__PURE__ */ new WeakMap<HTMLElement, (event: PointerEvent) => void>();
let outsidePointerBound = false;

function watchOutsideMenuClick(): void {
  if (outsidePointerBound) return;
  outsidePointerBound = true;
  document.addEventListener("pointerdown", event => {
    for (const root of document.querySelectorAll<HTMLElement>("[data-characters][data-characters-mounted]")) {
      outsideMenuClosers.get(root)?.(event);
    }
  });
}

function defaultSelectionOf(catalog: CharacterRoleCatalog | null, layer: "personal" | "project", value: string) {
  const prevValue = layer === "personal"
    ? (catalog?.defaults.personal?.character_id ?? "")
    : catalog?.defaults.project === null || catalog?.defaults.project === undefined
      ? "inherit"
      : catalog.defaults.project.kind === "assistant" ? "assistant" : characterRefKey(catalog.defaults.project);
  const selection = layer === "personal"
    ? (value ? { kind: "personal", character_id: value } : null)
    : value === "inherit" ? null : value === "assistant" ? { kind: "assistant" }
      : value.startsWith("project:") ? { kind: "project", member_id: value.slice("project:".length) } : catalog?.plugin_roles.find(entry => characterRefKey(entry.ref) === value)?.ref ?? catalog?.defaults.project ?? null;
  return { prevValue, selection };
}

function renderNoticeBox(box: HTMLElement, inDrawer: boolean, text: string, onUndo?: () => void): void {
  if (inDrawer) { box.dataset.tone = "info"; box.setAttribute("role", "status"); }
  box.replaceChildren();
  if (!text) return;
  box.append(document.createTextNode(text));
  if (onUndo) {
    const btn = document.createElement("button");
    btn.type = "button"; btn.className = "mw-btn mw-btn--ghost mw-btn--sm"; btn.dataset.rolesUndo = "";
    btn.textContent = say("common.control.undo");
    btn.addEventListener("click", onUndo);
    box.append(document.createTextNode(" "), btn);
  }
}

class RolesPage {
  private readonly root: HTMLElement;
  private readonly q: Part;
  private readonly api: string;
  private readonly scope: "project" | "personal";
  private readonly body: HTMLElement;
  private readonly roster: RoleRoster;
  private readonly actions: ActionClient;
  private readonly skills: SkillClient;
  private readonly drawer: RoleDrawer;
  private readonly imports: ImportClient;
  private catalog: CharacterRoleCatalog | null = null;
  private rosterStale = false;
  private readonly adoptionRequests = new Map<string, string>();
  private ui: PageUi = { add: false, menu: null, diff: null, flash: null };
  private busy = false;
  private pendingNotice = false;
  private importing: CharacterRecord | null = null;
  private importedAs: AssistantNamed & { personal?: true } = { id: "", title: "" };
  private disposed = false;
  private releaseTransition?: () => void;

  constructor(root: HTMLElement) {
    this.root = root;
    const { find, q } = partsOf(root);
    this.q = q;
    this.api = root.dataset.characterApi ?? "";
    this.scope = root.dataset.characterScope === "personal" ? "personal" : "project";
    this.body = q("body");
    this.roster = new RoleRoster(this.body);
    this.actions = characterActionClient({ q: find, request: this.request, changed: () => this.drawer.changed() });
    this.skills = characterSkillClient({ q: find, projectApi: root.dataset.characterSkillsApi!,
      changed: () => this.drawer.changed(), listed: () => this.drawer.skillsListed() });
    this.drawer = new RoleDrawer({ q, scope: this.scope, api: this.api, request: this.request, actions: this.actions, skills: this.skills, catalog: () => this.catalog,
      reload: () => this.load(), note: text => this.note(text), failure: error => this.failure(error), landed: key => { this.ui.add = false; this.flash(key); },
      imported: (record, runnable, name) => { this.importing = record; if (name) this.importedAs = name; this.imports.render(record); q("use-section").hidden = !runnable; } });
    this.imports = characterImportClient({ q, runtimeNames: JSON.parse(root.dataset.characterRuntimeNames ?? "{}") as Record<string, string>, request: this.request,
      current: () => this.importing ?? undefined, named: () => this.importedAs,
      load: async afterWrite => { await this.load(afterWrite); return !this.rosterStale; },
      select: id => { if (id) void this.drawer.open({ kind: "original", id }, null); }, act: action => this.act(action),
      save: async () => (await this.drawer.saveNow()) ? this.importing : null, dirty: () => this.drawer.isDirty(), note: text => this.note(text), failure: error => this.failure(error) });
  }

  start(): void {
    this.bind();
    this.attach();
    if (this.scope === "personal") void renderBuiltinRoles(this.q);
    void this.actions.refresh(); void this.act(() => this.load());
  }

  attach(): void {
    if (this.disposed || this.releaseTransition || !this.root.isConnected) return;
    const release = globalThis.molisWorkAccountTransition?.page(
      this.root,
      async () => this.drawer.flushDraft(),
      () => this.dispose(),
      () => {},
    );
    if (!release) return;
    const observer = new MutationObserver(() => {
      if (this.root.isConnected) return;
      observer.disconnect();
      this.releaseTransition = undefined;
      release();
    });
    for (let parent = this.root.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent, { childList: true });
    }
    this.releaseTransition = () => {
      observer.disconnect();
      this.releaseTransition = undefined;
      release();
    };
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.releaseTransition?.();
    outsideMenuClosers.delete(this.root);
    this.drawer.dispose();
  }

  private request = <T>(method: Method, path: string, body?: unknown): Promise<T> =>
    pageRequest()<T>(this.api + path, { method, body, readOnly: method === "POST" && path === "/roles/content",
      fallback: say("workbench.characters.request-failed") });

  private noticeTarget(): { box: HTMLElement; inDrawer: boolean } {
    const inner = this.root.querySelector<HTMLElement>("[data-character-drawer]:not([hidden]) [data-character-drawer-notice]");
    return inner ? { box: inner, inDrawer: true } : { box: this.q("notice"), inDrawer: false };
  }

  private failure(error: unknown): void {
    this.pendingNotice = false;
    const { box, inDrawer } = this.noticeTarget();
    if (inDrawer) { delete box.dataset.tone; box.setAttribute("role", "alert"); }
    molisWorkRequest.show(box, error, say("workbench.characters.failure-kept"));
  }

  private note(text: string, undo?: () => Promise<void>): void {
    this.pendingNotice = false;
    const { box, inDrawer } = this.noticeTarget();
    renderNoticeBox(box, inDrawer, text, undo ? () => { void this.act(undo); } : undefined);
  }

  private async load(afterWrite?: "after-write"): Promise<void> {
    try {
      this.catalog = await this.request<CharacterRoleCatalog>("GET", "/roles");
    } catch (error) {
      if (!this.catalog) throw error;
      // Keep the last catalog for the receipt's undo, never as a list of current choices.
      this.rosterStale = true;
      showRoleRetry(this.body, () => void this.act(() => this.load("after-write")), error);
      this.body.prepend(el("p", say("workbench.roles.roster-refresh-failed")));
      if (!afterWrite) throw error;
      return;
    }
    this.rosterStale = false;
    delete this.ui.stopping;
    this.render();
  }

  private render(focus?: string): void {
    if (this.disposed || !this.catalog) return;
    if (this.rosterStale) {
      this.body.querySelectorAll("button").forEach(button => { button.disabled = this.busy; });
      return;
    }
    const active = document.activeElement instanceof HTMLElement && this.body.contains(document.activeElement) ? document.activeElement : null;
    const key = active?.dataset.rolesAct ? `[data-roles-act="${active.dataset.rolesAct}"][data-roles-arg="${CSS.escape(active.dataset.rolesArg ?? "")}"]`
      : active?.dataset.rolesDefault ? `[data-roles-default="${active.dataset.rolesDefault}"]` : null;
    this.body.innerHTML = this.scope === "project" ? projectBody(this.catalog, this.ui) : personalBody(this.catalog, this.ui);
    this.roster.refresh();
    this.body.removeAttribute("aria-busy");
    const target = focus ?? key;
    if (target) this.body.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
    this.body.querySelectorAll<HTMLButtonElement | HTMLSelectElement | HTMLInputElement>("button, select, input").forEach(control => { control.disabled = this.busy; });
  }

  private flash(key: string): void {
    this.ui.flash = key;
    setTimeout(() => { if (this.ui.flash === key) { this.ui.flash = null; this.body.querySelector(".roles-row.is-flash")?.classList.remove("is-flash"); } }, 900);
  }

  private async act(action: () => Promise<unknown>, focus?: string): Promise<void> {
    if (this.busy) return;
    this.busy = true; this.render();
    const pending = say("workbench.roles.working"), slow = this.catalog && !this.rosterStale ? setTimeout(() => { this.note(pending); this.pendingNotice = true; }, 400) : undefined;
    try { await action(); } catch (error) {
      if (!this.catalog) showRoleRetry(this.body, () => void this.act(() => this.load()), error);
      else this.failure(error);
    } finally {
      clearTimeout(slow);
      if (this.pendingNotice) this.note("");
      this.busy = false; this.render(focus);
    }
  }

  private bind(): void {
    this.body.addEventListener("change", event => {
      const toggle = event.target instanceof HTMLInputElement ? event.target : null, plugin = toggle?.dataset.rolesPlugin;
      if (toggle && plugin) { void this.act(() => this.pluginState(plugin, toggle.checked ? "active" : "disabled"), `[data-roles-plugin="${CSS.escape(plugin)}"]`); return; }
      const select = event.target instanceof HTMLSelectElement ? event.target : null;
      if (!select?.dataset.rolesDefault) return;
      void this.act(() => this.setDefault(select.dataset.rolesDefault === "personal" ? "personal" : "project", select.value), `[data-roles-default="${select.dataset.rolesDefault}"]`);
    });
    this.body.addEventListener("click", event => {
      const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-roles-act]") : null;
      if (!control || (control as HTMLButtonElement).disabled) return;
      this.click(control.dataset.rolesAct ?? "", control.dataset.rolesArg ?? "", control);
    });
    this.body.addEventListener("keydown", event => {
      if (event.defaultPrevented || event.isComposing || this.busy) return;
      if (event.key === "Escape" && this.ui.stopping) {
        event.preventDefault();
        this.cancelStop(this.ui.stopping);
        return;
      }
      if (event.key === "Escape" && !this.ui.menu && this.ui.add && event.target instanceof Element
        && event.target.closest('[aria-labelledby="roles-add-title"], [data-roles-act="add"]')) {
        event.preventDefault(); this.ui.add = false; this.render('[data-roles-act="add"]'); return;
      }
      if (!this.ui.menu) return;
      const items = [...this.body.querySelectorAll<HTMLElement>(".roles-more [role=menuitem]")];
      if (event.key === "Escape") { event.preventDefault(); const id = this.ui.menu; this.ui.menu = null; this.render(`[data-roles-act="more"][data-roles-arg="${CSS.escape(id)}"]`); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        items[(items.indexOf(document.activeElement as HTMLElement) + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      } else if (event.key === "Tab") { this.ui.menu = null; this.render(); }
    });
    outsideMenuClosers.set(this.root, event => {
      if (this.ui.menu && !(event.target instanceof Element && event.target.closest(".roles-more"))) { this.ui.menu = null; this.render(); }
    });
    watchOutsideMenuClick();
  }

  private cancelStop(key: string): void {
    delete this.ui.stopping;
    this.render(`[data-roles-act="more"][data-roles-arg="${CSS.escape(key)}"]`);
  }

  private click(name: string, arg: string, control: HTMLElement): void {
    const ui = this.ui, kind = arg.split(":")[0], id = arg.slice(kind.length + 1);
    switch (name) {
      case "open": void this.drawer.open(arg === "new" ? { kind: "new" } : { kind: kind === "member" ? "member" : "original", id }, control); return;
      case "import": this.imports.open(false); return;
      case "add": void this.act(async () => { ui.add = !ui.add; }, '[data-roles-act="add"]'); return;
      case "copy-plugin": void this.act(() => this.copyPluginRole(arg)); return;
      case "plugin-on": void this.act(() => this.pluginState(arg, "active"), '[data-roles-default="project"]'); return;
      case "more": delete ui.stopping; ui.menu = ui.menu === arg ? null : arg; this.render(ui.menu ? `#roles-menu-${CSS.escape(arg)} [role=menuitem]` : undefined); return;
      case "stop":
        ui.menu = null; ui.stopping = arg;
        this.render();
        this.body.querySelector<HTMLElement>('[data-roles-act="stop-cancel"]')?.focus();
        return;
      case "stop-cancel": this.cancelStop(arg); return;
      case "stop-do":
        if (ui.stopping !== arg) return;
        delete ui.stopping;
        void this.act(() => kind === "member" ? this.memberState(id, "disabled") : this.originalState(id, "disabled"), `#roles-row-${kind}-${CSS.escape(id)}`);
        return;
      case "member-on": void this.act(() => this.memberState(arg, "active"), `[data-roles-act="more"][data-roles-arg="member:${CSS.escape(arg)}"]`); return;
      case "original-on": void this.act(() => this.originalState(arg, "active"), `[data-roles-act="more"][data-roles-arg="original:${CSS.escape(arg)}"]`); return;
      case "member-remove": ui.menu = null; void this.act(() => this.memberState(id, "removed")); return;
      case "member-add": void this.act(() => this.addMember(arg)); return;
      case "default-inherit": void this.act(() => this.setDefault("project", "inherit"), `[data-roles-default="project"]`); return;
      case "refollow": void this.act(() => this.refollow(arg), `#roles-row-member-${CSS.escape(arg)}`); return;
      case "refollow-changed": void this.act(() => this.refollow(arg, true), `#roles-row-member-${CSS.escape(arg)}`); return;
      case "keep-own": void this.act(() => this.keepOwn(arg)); return;
      case "diff": void this.act(() => this.toggleDiff(arg), `[data-roles-act="diff"][data-roles-arg="${CSS.escape(arg)}"]`); return;
      case "copy": ui.menu = null; void this.act(() => this.copy(id, control)); return;
    }
  }

  private async setDefault(layer: "personal" | "project", value: string, allowUndo = true): Promise<void> {
    const { prevValue, selection } = defaultSelectionOf(this.catalog, layer, value);
    await this.request("POST", "/roles/defaults", { layer, selection });
    await this.load("after-write");
    this.note(say(layer === "personal" ? "workbench.roles.my-default-changed" : value === "inherit" ? "workbench.roles.project-inherits" : "workbench.roles.project-default-changed"),
      allowUndo && prevValue !== value ? () => this.setDefault(layer, prevValue, false) : undefined);
  }

  private async memberState(id: string, state: "active" | "disabled" | "removed", allowUndo = true): Promise<void> {
    const member = this.catalog?.members.find(entry => memberKey(entry) === id);
    if (!member) return;
    const prevState = member.role.state;
    await this.request("POST", "/members/" + encodeURIComponent(id) + "/state", { state });
    await this.load("after-write");
    const undo = !allowUndo ? undefined
      : state === "removed" ? async () => {
        await this.request("POST", "/members/" + encodeURIComponent(id) + "/state", { state: prevState, restore: true });
        await this.load("after-write"); this.note(say("workbench.roles.member-restored", { name: member.title }));
      }
      : prevState === "active" || prevState === "disabled" ? () => this.memberState(id, prevState, false) : undefined;
    this.note(say(state === "active" ? "workbench.roles.turned-on" : state === "removed" ? "workbench.roles.removed" : "workbench.roles.turned-off-done", { name: member.title }), undo);
  }

  private async pluginState(key: string, state: "active" | "disabled", allowUndo = true): Promise<void> {
    const entry = this.catalog && pluginRoleOf(this.catalog, key);
    if (!entry) return;
    const { plugin_id, role_id } = entry.ref, previous = entry.state;
    await this.request("POST", "/roles/plugins/state", { plugin_id, role_id, state });
    await this.load("after-write");
    this.note(say(state === "active" ? "workbench.roles.turned-on" : "workbench.roles.turned-off-done", { name: entry.title }),
      allowUndo && previous !== state ? () => this.pluginState(key, previous, false) : undefined);
  }

  private async adopt<T>(key: string, path: string, input: Record<string, string>): Promise<T> {
    const request_id = this.adoptionRequests.get(key) ?? crypto.randomUUID();
    this.adoptionRequests.set(key, request_id);
    const result = await this.request<T>("POST", path, { ...input, request_id });
    this.adoptionRequests.delete(key);
    return result;
  }

  /** Copies a plugin's role into one of the person's own; asking again after a lost reply makes no second copy. */
  private async copyPluginRole(key: string): Promise<void> {
    const entry = this.catalog && pluginRoleOf(this.catalog, key);
    if (!entry) return;
    const { plugin_id, role_id } = entry.ref;
    const { role: { current } } = await this.adopt<CharacterTemplateAdoptionResult>(key, "/roles/templates/adopt", { plugin_id, role_id });
    if (current.kind === "project") this.flash(this.scope === "project" ? "member:" + current.member_id : "original:" + current.original.character_id);
    await this.load("after-write");
    this.note(say("workbench.roles.plugin-copied", { name: entry.title }));
  }

  private async originalState(id: string, state: "active" | "disabled", allowUndo = true): Promise<void> {
    const original = this.catalog?.originals.find(entry => entry.ref.character_id === id);
    if (!original) return;
    const prevState = original.state;
    await this.request("POST", "/originals/" + encodeURIComponent(id) + "/state", { state });
    await this.load("after-write");
    this.note(say(state === "active" ? "workbench.roles.turned-on" : "workbench.roles.turned-off-done", { name: original.title }),
      allowUndo && (prevState === "active" || prevState === "disabled") ? () => this.originalState(id, prevState, false) : undefined);
  }

  private async addMember(characterId: string): Promise<void> {
    const title = this.catalog?.originals.find(entry => entry.ref.character_id === characterId)?.title ?? "";
    const memberId = (await this.adopt<{ role: { current: { member_id: string } } }>("member:" + characterId, "/members", { character_id: characterId })).role.current.member_id;
    this.ui.add = false; this.flash("member:" + memberId);
    await this.load("after-write");
    this.note(say("workbench.roles.joined", { name: title }), async () => {
      await this.request("POST", "/members/" + encodeURIComponent(memberId) + "/state", { state: "removed" });
      await this.load("after-write");
      this.note(say("workbench.roles.removed", { name: title }));
    });
  }

  private async refollow(id: string, changedOnly = false): Promise<void> {
    const member = this.catalog?.members.find(entry => memberKey(entry) === id);
    if (!member) return;
    let role = member.role;
    for (const section of changedOnly ? originalChanged(member) : SECTIONS) {
      if (role.sections[section].mode !== "override") continue;
      role = (await this.request<{ role: typeof role }>("POST", "/members/" + encodeURIComponent(id) + "/section", { section, to: "follow" })).role;
    }
    this.ui.diff = null; this.flash("member:" + id); await this.load("after-write"); this.note(say("workbench.roles.followed"));
  }

  private async keepOwn(id: string): Promise<void> {
    let role = this.catalog?.members.find(entry => memberKey(entry) === id)?.role;
    if (!role) return;
    for (const section of SECTIONS) {
      const status = role.sections[section];
      if (status.mode !== "override" || !status.original_changed) continue;
      role = (await this.request<{ role: typeof role }>("POST", "/members/" + encodeURIComponent(id) + "/section", { section, to: "keep" })).role;
    }
    this.ui.diff = null; await this.load("after-write"); this.note(say("workbench.roles.kept-own"));
  }

  private async toggleDiff(id: string): Promise<void> {
    if (this.ui.diff === id) { this.ui.diff = null; delete this.ui.diffText; return; }
    const member = this.catalog?.members.find(entry => memberKey(entry) === id);
    if (!member) return;
    const [ours, theirs] = await Promise.all([
      this.request<CharacterRoleContent>("POST", "/roles/content", { role: { kind: "project", member_id: id } }),
      this.request<CharacterRoleContent>("POST", "/roles/content", { role: { kind: "personal", character_id: member.role.current.original.character_id } }),
    ]);
    this.ui.diff = id; this.ui.diffText = { ours, theirs };
  }

  private async copy(id: string, control: HTMLElement): Promise<void> {
    const entry = await this.request<CharacterRoleContent>("POST", "/roles/content", { role: { kind: "personal", character_id: id } });
    if (entry) await this.drawer.open({ kind: "new", from: entry, sourceId: id }, control.closest(".roles-row")?.querySelector<HTMLElement>("[data-roles-act=more]") ?? null);
  }
}

const mountedPages = /* @__PURE__ */ new WeakMap<HTMLElement, RolesPage>();

/** Brings every role page in the document to life once; the settings cover may place one after the page loaded. */
export function mountCharacters(): void {
  for (const root of document.querySelectorAll<HTMLElement>("[data-characters]")) {
    const existing = mountedPages.get(root);
    if (existing) { existing.attach(); continue; }
    if ("charactersMounted" in root.dataset) continue;
    root.dataset.charactersMounted = "";
    const page = new RolesPage(root);
    mountedPages.set(root, page);
    page.start();
  }
  startCharacterTerminal();
}
