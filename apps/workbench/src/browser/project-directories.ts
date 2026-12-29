import type { ProjectDirectories, ProjectDirectory, ProjectDirectoryPage } from "@molis-ai/molis-work-contracts/modules/projects";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { WriteCheckersHost } from "./write-checkers.js";

declare const molisWorkWriteCheckers: ((host: WriteCheckersHost) => void) | undefined;

/** `page` is the route's drawing half, one shape with the Host (`ProjectDirectoryPage`). */
type Answer = ProjectDirectories & { page: ProjectDirectoryPage & { tool_brought_ids?: readonly string[] } };
type Say = Record<"loading" | "read_failed" | "retry" | "failed" | "stale" | "path_changed" | "added" | "removed" | "read_write" | "read_only" | "default_now" | "repaired" | "mapped" | "unmapped"
  | "remove_named" | "access_named" | "default_named" | "change_named" | "unmap_named" | "default_name" | "source_folder" | "source_former_default" | "stands"
  | "instructions_on" | "instructions_off" | "instructions_default" | "instructions_unconfirmed" | "confirmed" | "confirm_named" | "undo", string>;
type Change = { change: "add" | "remove" | "set_access" | "set_default" | "repair" | "map_source" | "unmap_source" | "set_instructions"; input: Record<string, unknown> };
type Outcome = "done" | "stale" | "refused";

interface Names {
  nameOf(directory: ProjectDirectory): string;
  sourceName(sourceId: string): string;
  folderNamed(answer: Answer, target: { workspace_id: string } | { workspace_path: string }, fallback: string): string;
}

const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/gu, (whole, key: string) => values[key] ?? whole);

function directoryNames(say: Say, current: () => Answer | null): Names {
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

function linkRow(clone: (name: string) => HTMLElement, say: Say, names: Names, sourceId: string): HTMLElement {
  const element = clone("link"), source = names.sourceName(sourceId);
  (element.querySelector("[data-text=stands]") as HTMLElement).textContent = fill(say.stands, { source });
  element.querySelectorAll<HTMLElement>("[data-act]").forEach(button => {
    button.dataset.source = sourceId;
    button.setAttribute("aria-label", fill(button.dataset.act === "map" ? say.change_named : say.unmap_named, { name: source }));
  });
  return element;
}

function directoryRows(clone: (name: string) => HTMLElement, say: Say, names: Names, state: Answer, directory: ProjectDirectory): HTMLElement[] {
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
  return [element, ...links.map(link => linkRow(clone, say, names, link.source_workspace_id))];
}

/**
 * 「读取说明文件」 (batch12-design §3.4): on when the default working directory's instruction files are read. The default location's are
 * never read, so the switch waits for a folder of the person's own; a default directory not confirmed yet shows off, and turning it on
 * confirms it.
 */
function drawInstructions(reading: HTMLInputElement, readingNote: HTMLElement, say: Say, instructions: Answer["instructions"]): void {
  reading.checked = !instructions.off && instructions.why_not !== "not_chosen";
  reading.disabled = instructions.why_not === "default_output";
  const note = instructions.why_not === "default_output" ? say.instructions_default : instructions.why_not === "not_chosen" ? say.instructions_unconfirmed : "";
  (readingNote.querySelector("[data-text=note]") as HTMLElement).textContent = note;
  readingNote.hidden = !note;
}

/** Which folder is the default working directory, and 「设回默认位置」 when it is not the default location. */
function drawDefaultDirectory(defaultRow: HTMLElement, names: Names, current: Answer): void {
  const chosen = current.directories.find(item => item.default);
  const path = defaultRow.querySelector("[data-text=default]") as HTMLElement;
  path.textContent = path.title = chosen ? `${names.nameOf(chosen)} · ${chosen.canonical_path}` : "";
  const back = defaultRow.querySelector<HTMLElement>("[data-act=use-default-location]");
  if (back) back.hidden = !chosen || chosen.workspace_id === current.page.default_output_id;
}

/** 「撤销」 beside the line that says a folder was added: removes it again, the files untouched. */
function undoAddButton(label: string, workspaceId: string): HTMLButtonElement {
  const undo = document.createElement("button");
  undo.type = "button"; undo.className = "mw-btn mw-btn--ghost mw-btn--sm"; undo.textContent = label;
  undo.dataset.act = "undo-add"; undo.dataset.workspace = workspaceId;
  return undo;
}

async function handleDirectoryAction(
  act: string, workspace: string, source: string, state: Answer | null, names: Names, say: Say,
  pathField: HTMLInputElement, form: HTMLFormElement,
  pick: (adding?: boolean) => Promise<string | null>, change: (body: Change, done: (answer: Answer) => string) => Promise<Outcome>,
): Promise<void> {
  const nameOf = (id: string) => { const dir = state?.directories.find(item => item.workspace_id === id); return dir ? names.nameOf(dir) : ""; };
  switch (act) {
    case "pick": {
      const path = await pick(true);
      if (path) { pathField.value = path; form.requestSubmit(); }
      return;
    }
    case "confirm-input": {
      const directory = state?.directories.find(item => item.workspace_id === workspace);
      if (!directory) return;
      const name = names.nameOf(directory);
      await change({ change: "add", input: { workspace_path: directory.canonical_path } }, () => fill(say.confirmed, { name }));
      return;
    }
    case "remove":
    case "undo-add":
      await change({ change: "remove", input: { workspace_id: workspace } }, () => fill(say.removed, { name: nameOf(workspace) }));
      return;
    case "set-default":
      await change({ change: "set_default", input: { workspace_id: workspace } }, answer => fill(say.default_now, { name: names.folderNamed(answer, { workspace_id: workspace }, "") }));
      return;
    case "use-default-location":
      await change({ change: "set_default", input: { default_output: true } }, () => fill(say.default_now, { name: say.default_name }));
      return;
    case "repair": {
      const path = await pick();
      if (path) await change({ change: "repair", input: { workspace_id: workspace, workspace_path: path } }, answer => fill(say.repaired, { name: names.folderNamed(answer, { workspace_id: workspace }, "") }));
      return;
    }
    case "map": {
      const path = await pick();
      if (path) await change({ change: "map_source", input: { source_workspace_id: source, workspace_path: path } }, answer => fill(say.mapped, { name: names.folderNamed(answer, { workspace_path: path }, path) }));
      return;
    }
    case "unmap": {
      const target = state?.source_links.find(item => item.source_workspace_id === source)?.workspace_id ?? "";
      await change({ change: "unmap_source", input: { source_workspace_id: source } }, () => fill(say.unmapped, { name: nameOf(target) }));
      return;
    }
  }
}

/**
 * The project's 「目录」 (the host draws its words: src/project-settings-folds.ts). Every change carries the revision the page read.
 * This observation is informational. If the service reports a conflict, the page reads again. Nothing a folder is
 * called is put in as markup: the templates' `[data-text]` parts are filled with `textContent`. A folder is picked in the system window
 * of the computer running the Host, or its path is typed in.
 */
export function bindProjectDirectories(root: HTMLElement): void {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const say = JSON.parse(root.dataset.say as string) as Say;
  const prefix = root.dataset.directoriesPrefix as string;
  const part = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector(selector) as T;
  const list = part("[data-directories-list]"), status = part("[data-directories-status]"), defaultRow = part("[data-directories-default]");
  const form = part<HTMLFormElement>("[data-directories-add]"), pathField = form.elements.namedItem("path") as HTMLInputElement;
  const submit = form.querySelector<HTMLButtonElement>("[type=submit]")!, choose = form.querySelector<HTMLButtonElement>("[data-act=pick]")!;
  const reading = part<HTMLInputElement>("[data-directories-read-instructions]"), readingNote = part("[data-instructions-note]");
  const clone = (name: string) => (part<HTMLTemplateElement>(`template[data-pd=${name}]`).content.firstElementChild as HTMLElement).cloneNode(true) as HTMLElement;
  const route = prefix + "/api/project-settings/directories";
  const checkers: WriteCheckersHost = { section: root.querySelector<HTMLElement>("[data-write-checkers]"), prefix, load: null };
  if (typeof molisWorkWriteCheckers === "function") molisWorkWriteCheckers(checkers);
  let state: Answer | null = null, busy = false;
  let edits = 0, picker = 0;
  pathField.addEventListener("input", () => { edits++; });
  const names = directoryNames(say, () => state);
  const tell = (text: string, tone: "done" | "error" | "" = "") => { status.textContent = text; status.dataset.tone = tone; };
  const fail = (error: unknown, where: HTMLElement = status) => { molisWorkRequest.show(where, error, say.failed); where.dataset.tone = "error"; };

  function draw(): void {
    if (!state) return;
    const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
    const again = focused?.dataset.act ? `[data-act="${focused.dataset.act}"][data-${focused.dataset.source ? "source" : "workspace"}="${CSS.escape(focused.dataset.source ?? focused.dataset.workspace ?? "")}"]` : "";
    // The default working directory first, then the rest as the library lists them.
    const ordered = [...state.directories].sort((a, b) => Number(b.default) - Number(a.default));
    list.replaceChildren(...ordered.flatMap(directory => directoryRows(clone, say, names, state!, directory)));
    if (again) root.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
    drawDefaultDirectory(defaultRow, names, state);
    drawInstructions(reading, readingNote, say, state.instructions);
    void checkers.load?.(state.directories.filter(item => item.state !== "missing"));
  }

  async function read(changed = false): Promise<void> {
    if (root.dataset.state === "loading") return;
    root.dataset.state = "loading";
    state = null;
    list.inert = defaultRow.inert = reading.disabled = choose.disabled = submit.disabled = true;
    tell(say.loading);
    try {
      state = await molisWorkRequest<Answer>(route, { fallback: say.read_failed });
      draw();
      list.inert = defaultRow.inert = choose.disabled = submit.disabled = false;
      root.dataset.state = "ready";
      tell(changed ? say.stale : "", changed ? "error" : "");
    } catch (error) {
      root.dataset.state = "failed";
      const retry = () => void read(changed);
      molisWorkRequest.show(status, error, say.read_failed, { retry });
      status.dataset.tone = "error";
      if (!status.querySelector("[data-molis-failure-step]")) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "mw-btn mw-btn--secondary mw-btn--sm";
        button.textContent = say.retry;
        button.addEventListener("click", retry);
        status.append(" ", button);
      }
    }
  }

  async function change(body: Change, done: (answer: Answer) => string): Promise<Outcome> {
    if (busy || !state) return "refused";
    picker++;
    busy = true;
    root.setAttribute("aria-busy", "true");
    try {
      const answer = await molisWorkRequest<Answer>(route, { body: { change: body.change, input: { ...body.input, expected_revision: state.revision } }, fallback: say.failed });
      state = answer; draw(); tell(done(answer), "done");
      return "done";
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "actions.conflict") { draw(); await read(true); return "stale"; }
      fail(error); return "refused";
    } finally { busy = false; root.removeAttribute("aria-busy"); }
  }

  async function pick(adding = false): Promise<string | null> {
    if (busy || !state) return null;
    const turn = ++picker, edited = edits, before = pathField.value;
    try {
      const picked = await molisWorkRequest<{ path?: string; cancelled?: boolean }>(prefix + "/api/workspaces/pick", { body: {}, fallback: say.failed });
      if (turn !== picker || picked.cancelled || !picked.path) return null;
      if (adding && (edited !== edits || before !== pathField.value)) {
        window.molisToast?.(say.path_changed);
        return null;
      }
      return picked.path;
    } catch (error) { if (turn === picker) fail(error); return null; }
  }

  root.addEventListener("click", async event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!button || !root.contains(button) || button.closest("[data-write-checkers]")) return;
    await handleDirectoryAction(button.dataset.act ?? "", button.dataset.workspace ?? "", button.dataset.source ?? "", state, names, say, pathField, form, pick, change);
  });
  root.addEventListener("change", async event => {
    const access = (event.target as HTMLElement).closest<HTMLInputElement>("input[data-act=access]");
    if (!access || !root.contains(access)) return;
    const workspace = access.dataset.workspace ?? "", on = access.checked;
    const directory = state?.directories.find(item => item.workspace_id === workspace);
    const name = directory ? names.nameOf(directory) : "";
    // A refused change draws the switch back as the project has it.
    if (await change({ change: "set_access", input: { workspace_id: workspace, access: on ? "read_write" : "read" } }, () => fill(on ? say.read_write : say.read_only, { name })) !== "done") draw();
  });
  reading.addEventListener("change", async event => {
    event.stopPropagation();
    const on = reading.checked;
    // A refused change draws the switch back as the project has it.
    if (await change({ change: "set_instructions", input: { off: !on } }, () => on ? say.instructions_on : say.instructions_off) !== "done" && state) drawInstructions(reading, readingNote, say, state.instructions);
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    const edited = edits, submitted = pathField.value, path = submitted.trim();
    if (!path || busy || !state) return;
    submit.disabled = true;
    // The path stays in the field when the folder is refused, so it can be corrected. Choosing the folder is the person's consent: nothing
    // asks again (D-16), and the line that says it was added offers to take it back in one click.
    if (await change({ change: "add", input: { workspace_path: path } }, answer => fill(say.added, { name: names.folderNamed(answer, { workspace_path: path }, path) })) === "done") {
      if (edits === edited && pathField.value === submitted) form.reset();
      const added = state?.added_workspace_id;
      if (added && state?.directories.some(item => item.workspace_id === added)) status.append(" ", undoAddButton(say.undo, added));
    }
    submit.disabled = !state;
  });
  void read();
}
