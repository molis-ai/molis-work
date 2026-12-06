import type { ProjectDirectories, ProjectDirectory, ProjectDirectoryPage } from "@molis-ai/molis-work-contracts/modules/projects";

/** `page` is the route's drawing half, one shape with the Host (`ProjectDirectoryPage`). */
export type Answer = ProjectDirectories & { page: ProjectDirectoryPage & { tool_brought_ids?: readonly string[] } };
export type Say = Record<"loading" | "failed" | "stale" | "added" | "removed" | "read_write" | "read_only" | "default_now" | "repaired" | "mapped" | "unmapped"
  | "remove_named" | "access_named" | "default_named" | "change_named" | "unmap_named" | "default_name" | "source_folder" | "source_former_default" | "stands"
  | "instructions_on" | "instructions_off" | "instructions_default" | "instructions_unconfirmed" | "confirmed" | "confirm_named" | "undo", string>;
/** A change the page posts, by the name `project-workspace-http.ts` maps to its `projects.directories.*` action; the revision is added there. */
export type Change = { change: "add" | "remove" | "set_access" | "set_default" | "repair" | "map_source" | "unmap_source" | "set_instructions"; input: Record<string, unknown> };
/** How a change ended: made, refused because the page was behind (it read again), or refused for its own reason. */
export type Outcome = "done" | "stale" | "refused";

export const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/gu, (whole, key: string) => values[key] ?? whole);

/** How the page names folders: the default location by that name, another device's folder by what it was, a picked path by its last part. */
export interface Names {
  nameOf(directory: ProjectDirectory): string;
  sourceName(sourceId: string): string;
  /** The folder `workspace_id` in `answer`, or the last part of a path. */
  folderNamed(answer: Answer, target: { workspace_id: string } | { workspace_path: string }, fallback: string): string;
}

export function directoryNames(say: Say, current: () => Answer | null): Names {
  return {
    nameOf: directory => directory.workspace_id === current()?.page.default_output_id ? say.default_name : directory.display_name,
    sourceName: sourceId => sourceId === current()?.page.default_output_id ? say.source_former_default : say.source_folder,
    folderNamed: (answer, target, fallback) => {
      if ("workspace_path" in target) return target.workspace_path.split(/[\\/]/u).filter(Boolean).pop() ?? target.workspace_path;
      const directory = answer.directories.find(item => item.workspace_id === target.workspace_id);
      return directory ? (directory.workspace_id === answer.page.default_output_id ? say.default_name : directory.display_name) : fallback;
    },
  };
}

/** The parts a row is drawn from: the host's templates (`[data-pd=…]`), its words, and the answer being drawn. */
export interface RowParts {
  clone(name: string): HTMLElement;
  say: Say;
  names: Names;
  state: Answer;
}

/**
 * A folder's row, and under it the folders of another device read here. The default working directory is always read-write and is
 * not removed until another is chosen; a folder the person set read-only cannot be made the default until it is read-write again.
 */
export function directoryRows(parts: RowParts, directory: ProjectDirectory): HTMLElement[] {
  const { clone, say, names, state } = parts;
  const element = clone("row"), page = state.page, writable = directory.access === "read_write";
  const isToolBrought = Boolean(page.tool_brought_ids?.includes(directory.workspace_id));
  const name = names.nameOf(directory);
  const shown: Record<string, boolean> = {
    default: directory.default, "read-only": !writable, missing: directory.state === "missing",
    "tool-brought": isToolBrought, "tool-brought-note": isToolBrought,
    "confirm-input": isToolBrought && directory.state === "ok",
    unmade: directory.workspace_id === page.default_output_id && !page.default_output_made,
    repair: directory.state === "missing",
    "set-default": !directory.default && writable && directory.state === "ok", remove: !directory.default,
  };
  element.querySelectorAll<HTMLElement>("[data-if]").forEach(node => { if (!shown[node.dataset.if as string]) node.remove(); });
  element.dataset.directoryRow = directory.workspace_id;
  if (isToolBrought) element.dataset.toolBrought = "true";
  (element.querySelector("[data-text=name]") as HTMLElement).textContent = name;
  const path = element.querySelector("[data-text=path]") as HTMLElement;
  path.textContent = path.title = directory.canonical_path;
  const access = element.querySelector<HTMLInputElement>("input[data-act=access]")!;
  access.checked = writable;
  access.disabled = directory.default;
  const label = (act: string, text: string) => element.querySelector(`[data-act=${act}]`)?.setAttribute("aria-label", fill(text, { name }));
  label("confirm-input", say.confirm_named);
  label("remove", say.remove_named);
  label("set-default", say.default_named);
  label("access", say.access_named);
  element.querySelectorAll<HTMLElement>("[data-act]").forEach(button => { button.dataset.workspace = directory.workspace_id; });
  const links = state.source_links.filter(item => item.workspace_id === directory.workspace_id);
  return [element, ...links.map(link => linkRow(parts, link.source_workspace_id))];
}

function linkRow({ clone, say, names }: RowParts, sourceId: string): HTMLElement {
  const element = clone("link"), source = names.sourceName(sourceId);
  (element.querySelector("[data-text=stands]") as HTMLElement).textContent = fill(say.stands, { source });
  element.querySelectorAll<HTMLElement>("[data-act]").forEach(button => {
    button.dataset.source = sourceId;
    button.setAttribute("aria-label", fill(button.dataset.act === "map" ? say.change_named : say.unmap_named, { name: source }));
  });
  return element;
}
