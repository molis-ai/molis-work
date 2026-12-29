import type { ActionSubject } from "./action-presentation.js";
import { UUID_PATTERN } from "./uuid.js";

/** A Manifest id or the key of a page owned by the workbench. */
export const WORK_SURFACE = new RegExp(String.raw`${UUID_PATTERN}|^[a-z][a-z0-9-]{0,100}$|^system\.[a-z][a-z0-9-]{0,93}$`, "u");

/** A place a workbench address may name: a surface, an item on it and its name, and what the surface itself reads from the address. */
export interface ObjectLinkPlace { surface: string; id?: string | null; title?: string; params?: Readonly<Record<string, string>>; fragment?: string }

/**
 * A page of the web as something in hand: its id is its address, and no plugin owns it. It is referred to and never read for whoever
 * refers to it; the way back to it is the address itself, which `objectLink` writes as it is.
 */
export const WEB_PAGE_KIND = "web_page";
/** The address of a page of the web, or null for an object somebody here owns. */
export const webPageAddress = ({ kind, id }: ActionSubject): string | null => kind === WEB_PAGE_KIND && /^https?:\/\/[^/]/iu.test(id) ? id : null;

/**
 * The one writer of a workbench address under `prefix` (a project's route, or none): nobody joins `?openPlugin=…&openItem=…` by
 * hand (specs/work-line/contract-design.md §7). An object known only by reference is written as the reference, and the page asks
 * `objects.open@1` where it opens. `template` keeps `{…}` placeholders as written (an action result's `href_template`).
 */
export function objectLinkAt(prefix: string, to: ActionSubject | ObjectLinkPlace, template = false): string {
  const part = (value: string) => template ? value.replace(/\{[^{}]+\}|[^{}]+/gu, piece => piece.startsWith("{") ? piece : encodeURIComponent(piece)) : encodeURIComponent(value);
  if (!("surface" in to)) return webPageAddress(to) ?? `${prefix}/?openObject=${part(to.kind)}&openItem=${part(to.id)}`;
  const extra = Object.entries(to.params ?? {}).map(([name, value]) => `&${part(name)}=${part(value)}`).join("");
  return `${prefix}/?openPlugin=${part(to.surface)}${to.id ? `&openItem=${part(to.id)}` : ""}${to.title ? `&openTitle=${part(to.title)}` : ""}${extra}${to.fragment ? `#${part(to.fragment)}` : ""}`;
}
/** A project's address for an object or a place. */
export const objectLink = (projectId: string, to: ActionSubject | ObjectLinkPlace): string => objectLinkAt(`/projects/${encodeURIComponent(projectId)}`, to);
/** The same address as an action result's `href_template`: `{project_id}` and `{/pointer}` placeholders stay as written. */
export const objectLinkTemplate = (to: ObjectLinkPlace): string => objectLinkAt("/projects/{project_id}", to, true);

/** Decode one link component, keeping the original spelling on malformed escapes. */
export function decodeLinkComponent(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}
