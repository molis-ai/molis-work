import type {
  CharacterMemberEntry,
  CharacterOriginalEntry,
  CharacterRoleCatalog,
  CharacterRoleContent,
  CharacterRoleSection,
} from "@molis-ai/molis-work-contracts/modules/characters";
import { characterIdOf, stableRefOf } from "@molis-ai/molis-work-contracts/modules/character-refs";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk";

/** The page's one request helper (packages/ui-host request-client): control headers, one origin, plain Errors with `code`. */
export const pageRequest = (): UiRequest => molisWorkRequest;

/** Both task pickers read the role's actual ceiling with this scope's live catalog. */
export function taskRoles(projectId: string, workId: string | undefined, signal: AbortSignal) {
  const route = "/projects/" + encodeURIComponent(projectId) + "/api/assistant/characters" + (workId ? "?work=" + encodeURIComponent(workId) : "");
  return pageRequest()<{ catalog: CharacterRoleCatalog | null; role_tools: readonly string[] }>(route, {
    signal, fallback: globalThis.t.text("workbench.characters.request-failed"),
  });
}

/**
 * What a task can choose from: this project's members (the person's originals in personal work), then the roles its plugins bring.
 * A plugin's role carries its plugin's name, which tells it apart from a copy of the same name.
 */
export function roleRows(catalog: CharacterRoleCatalog, layer: "project" | "personal") {
  const own = layer === "project" ? catalog.members.map(entry => ({ ...entry, ref: entry.role.current })) : catalog.originals;
  return [...own, ...catalog.plugin_roles].map(entry => ({ ref: stableRefOf(entry.ref), character_id: characterIdOf(entry.ref), title: entry.title,
    plugin_title: "plugin_title" in entry ? entry.plugin_title : "", availability: entry.availability, host_tools: entry.host_tools }));
}

/** The tools a role asks for that this work has not, which it is refused for. A plugin's role is not: it holds here what of its tools this work has too. */
export const missingTools = ({ ref, host_tools }: Pick<ReturnType<typeof roleRows>[number], "ref" | "host_tools">, roleTools: readonly string[]): string[] =>
  ref.kind === "plugin" ? [] : host_tools?.filter(tool => !roleTools.includes(tool)) ?? [];

export type Method = "GET" | "POST" | "PUT";
/** One Characters request: the page's API prefix is already applied; a failure says `角色请求失败` unless the answer explains itself. */
export type CharacterRequest = <T>(method: Method, path: string, body?: unknown) => Promise<T>;
/** `[data-character-<name>]` in the page, or null when the markup lacks it. */
export type FindPart = <T extends HTMLElement = HTMLElement>(name: string) => T | null;
/** The same, for a part the page cannot work without. */
export type Part = <T extends HTMLElement = HTMLElement>(name: string) => T;

/** What the page's server markup gives: the parts of one Characters page. */
export function partsOf(root: HTMLElement): { find: FindPart; q: Part } {
  const find: FindPart = <T extends HTMLElement = HTMLElement>(name: string) => root.querySelector<T>("[data-character-" + name + "]");
  const q: Part = <T extends HTMLElement = HTMLElement>(name: string): T => {
    const node = find<T>(name);
    if (!node) throw new Error("Characters page part missing: data-character-" + name);
    return node;
  };
  return { find, q };
}

/** An exact action reference, as a Character keeps it. */
export interface ActionRef { capability_id: string; provider_id: string }
export interface SnapshotFile { path: string; bytes?: number | null }
export interface SnapshotRule { path: string; scope: string; content: string; condition?: string | null }
export interface SnapshotSkill {
  id: string; name: string; description: string; path: string; files: SnapshotFile[];
  compatibility: string; reason?: string | null;
}
export interface ImportSnapshot {
  runtime_id: string; config_root: string; project_root?: string | null; captured_at: string;
  rules: SnapshotRule[]; skills: SnapshotSkill[];
}

export type CharacterState = "active" | "disabled" | "tombstoned";
/** What the person edits: the draft's content. `action_tools` null or absent inherits the run's choice. */
export interface CharacterContent {
  title: string; instructions: string; host_tools: string[] | null; action_tools?: ActionRef[] | null;
}
/** A saved personal draft. */
export interface CharacterRecord extends CharacterContent {
  character_id: string; state: CharacterState; import_snapshot?: ImportSnapshot;
}

export type Member = CharacterMemberEntry;
export type Original = CharacterOriginalEntry;
export const ROLE_SECTIONS: readonly CharacterRoleSection[] = ["work_style", "capabilities"];

export const memberKey = (member: Member): string => member.role.current.member_id;
export const originalOf = (catalog: CharacterRoleCatalog, member: Member): Original | undefined =>
  catalog.originals.find(original => original.ref.character_id === member.role.current.original.character_id);
export const originalChanged = (member: Member): CharacterRoleSection[] =>
  ROLE_SECTIONS.filter(name => { const status = member.role.sections[name]; return status.mode === "override" && status.original_changed; });
export const sameRoleCapabilities = (left: CharacterRoleContent, right: CharacterRoleContent): boolean =>
  JSON.stringify([left.host_tools, left.action_tools ?? null, left.skills ?? []]) === JSON.stringify([right.host_tools, right.action_tools ?? null, right.skills ?? []]);

/** An element with its text and class name, when given. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

export function tag(text: string, tone?: string): HTMLSpanElement {
  return el("span", text, "characters-tag" + (tone ? " characters-tag--" + tone : ""));
}

export function chevron(): SVGSVGElement {
  const mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  mark.setAttribute("class", "characters-row-chevron");
  mark.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "#icon-chevron-right");
  mark.append(use);
  return mark;
}

/** The same recovery point before and after the role bundle mounts. */
export function showRoleRetry(body: HTMLElement, retry: () => void, failure?: unknown): void {
  body.removeAttribute("aria-busy");
  const message = document.createElement("p");
  message.role = "alert";
  const fallback = globalThis.t.text("workbench.characters.request-failed");
  if (failure === undefined) message.textContent = fallback;
  else molisWorkRequest.show(message, failure, fallback);
  const button = document.createElement("button");
  button.className = "mw-btn mw-btn--secondary mw-btn--sm";
  button.type = "button";
  button.textContent = globalThis.t.text("common.control.retry");
  button.onclick = () => {
    button.disabled = true;
    body.setAttribute("aria-busy", "true");
    retry();
  };
  body.replaceChildren(message, button);
}
