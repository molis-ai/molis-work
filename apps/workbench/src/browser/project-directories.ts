import type {} from "@molis-ai/molis-work-plugin-sdk";
import { type Answer, type Change, directoryNames, directoryRows, fill, type Outcome, type Say } from "./project-directories-rows.js";
import type { WriteCheckersHost } from "./write-checkers.js";

declare const molisWorkWriteCheckers: ((host: WriteCheckersHost) => void) | undefined;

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

/**
 * The project's 「目录」 (the host draws its words: src/project-directories-section.ts). Every change is posted with the revision the page
 * read; one made elsewhere in the meantime is refused (`actions.conflict`), and the page reads again and says so. Nothing a folder is
 * called is put in as markup: the templates' `[data-text]` parts are filled with `textContent`. The rows are drawn by
 * `project-directories-rows.ts`. A folder is picked in the system window of the computer running the Host, or its path is typed in.
 */
export function bindProjectDirectories(root: HTMLElement): void {
  if (root.dataset.bound === "1") return;
  root.dataset.bound = "1";
  const say = JSON.parse(root.dataset.say as string) as Say;
  const prefix = root.dataset.directoriesPrefix as string;
  const part = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector(selector) as T;
  const list = part("[data-directories-list]"), status = part("[data-directories-status]");
  const defaultRow = part("[data-directories-default]");
  const form = part<HTMLFormElement>("[data-directories-add]");
  const pathField = form.elements.namedItem("path") as HTMLInputElement;
  const reading = part<HTMLInputElement>("[data-directories-read-instructions]"), readingNote = part("[data-instructions-note]");
  const clone = (name: string) => (part<HTMLTemplateElement>(`template[data-pd=${name}]`).content.firstElementChild as HTMLElement).cloneNode(true) as HTMLElement;
  const route = prefix + "/api/project-settings/directories";
  const checkers: WriteCheckersHost = { section: root.querySelector<HTMLElement>("[data-write-checkers]"), prefix, load: null };
  if (typeof molisWorkWriteCheckers === "function") molisWorkWriteCheckers(checkers);
  let state: Answer | null = null, busy = false;
  const names = directoryNames(say, () => state);
  const tell = (text: string, tone: "done" | "error" | "" = "") => { status.textContent = text; status.dataset.tone = tone; };
  const fail = (error: unknown, where: HTMLElement = status) => { molisWorkRequest.show(where, error, say.failed); where.dataset.tone = "error"; };

  /** Which folder is the default working directory, and 「设回默认位置」 when it is not the default location. */
  function drawDefault(current: Answer): void {
    const chosen = current.directories.find(item => item.default);
    const path = defaultRow.querySelector("[data-text=default]") as HTMLElement;
    path.textContent = path.title = chosen ? `${names.nameOf(chosen)} · ${chosen.canonical_path}` : "";
    const back = defaultRow.querySelector<HTMLElement>("[data-act=use-default-location]");
    if (back) back.hidden = !chosen || chosen.workspace_id === current.page.default_output_id;
  }

  function draw(): void {
    if (!state) return;
    const focused = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement : null;
    const again = focused?.dataset.act ? `[data-act="${focused.dataset.act}"][data-${focused.dataset.source ? "source" : "workspace"}="${CSS.escape(focused.dataset.source ?? focused.dataset.workspace ?? "")}"]` : "";
    const parts = { clone, say, names, state };
    // The default working directory first, then the rest as the library lists them.
    const ordered = [...state.directories].sort((a, b) => Number(b.default) - Number(a.default));
    list.replaceChildren(...ordered.flatMap(directory => directoryRows(parts, directory)));
    if (again) root.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
    drawDefault(state);
    drawInstructions(reading, readingNote, say, state.instructions);
    void checkers.load?.(state.directories.filter(item => item.state === "ok"));
  }

  async function read(): Promise<void> {
    tell(say.loading);
    try { state = await molisWorkRequest<Answer>(route, { fallback: say.failed }); tell(""); draw(); root.dataset.state = "ready"; }
    catch (error) { fail(error); }
  }

  /** One change from the revision the page read; on a conflict the page reads again and asks for the change once more. */
  async function change(body: Change, done: (answer: Answer) => string): Promise<Outcome> {
    if (busy || !state) return "refused";
    busy = true;
    root.setAttribute("aria-busy", "true");
    try {
      const answer = await molisWorkRequest<Answer>(route, { body: { change: body.change, input: { ...body.input, expected_revision: state.revision } }, fallback: say.failed });
      state = answer;
      draw();
      tell(done(answer), "done");
      return "done";
    } catch (error) {
      if ((error as { code?: string } | null)?.code === "actions.conflict") { await read(); tell(say.stale, "error"); return "stale"; }
      fail(error);
      return "refused";
    } finally {
      busy = false;
      root.removeAttribute("aria-busy");
    }
  }

  /** 「撤销」 beside the line that says a folder was added: removes it again, the files untouched. */
  function undoButton(workspaceId: string): HTMLButtonElement {
    const undo = document.createElement("button");
    undo.type = "button"; undo.className = "mw-btn mw-btn--ghost mw-btn--sm"; undo.textContent = say.undo;
    undo.dataset.act = "undo-add"; undo.dataset.workspace = workspaceId;
    return undo;
  }

  /** The system's folder window; null when the person closed it (its refusals are shown where the page speaks). */
  async function pick(): Promise<string | null> {
    try {
      const picked = await molisWorkRequest<{ path?: string; cancelled?: boolean }>(prefix + "/api/workspaces/pick", { body: {}, fallback: say.failed });
      return picked.cancelled || !picked.path ? null : picked.path;
    } catch (error) { fail(error); return null; }
  }

  const nameOf = (workspace: string) => {
    const directory = state?.directories.find(item => item.workspace_id === workspace);
    return directory ? names.nameOf(directory) : "";
  };

  root.addEventListener("click", async event => {
    const button = (event.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!button || !root.contains(button) || button.closest("[data-write-checkers]")) return;
    const workspace = button.dataset.workspace ?? "", source = button.dataset.source ?? "";
    switch (button.dataset.act) {
      case "pick": {
        const path = await pick();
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
      case "undo-add": {
        const name = nameOf(workspace);
        await change({ change: "remove", input: { workspace_id: workspace } }, () => fill(say.removed, { name }));
        return;
      }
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
        const name = nameOf(target);
        await change({ change: "unmap_source", input: { source_workspace_id: source } }, () => fill(say.unmapped, { name }));
        return;
      }
    }
  });
  root.addEventListener("change", async event => {
    const access = (event.target as HTMLElement).closest<HTMLInputElement>("input[data-act=access]");
    if (!access || !root.contains(access)) return;
    const workspace = access.dataset.workspace ?? "", on = access.checked, name = nameOf(workspace);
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
    const path = pathField.value.trim();
    if (!path) return;
    const submit = form.querySelector<HTMLButtonElement>("[type=submit]")!;
    submit.disabled = true;
    // The path stays in the field when the folder is refused, so it can be corrected. Choosing the folder is the person's consent: nothing
    // asks again (D-16), and the line that says it was added offers to take it back in one click.
    const known = new Set(state?.directories.map(item => item.workspace_id));
    if (await change({ change: "add", input: { workspace_path: path } }, answer => fill(say.added, { name: names.folderNamed(answer, { workspace_path: path }, path) })) === "done") {
      form.reset();
      const added = state?.directories.find(item => !known.has(item.workspace_id));
      if (added) status.append(" ", undoButton(added.workspace_id));
    }
    submit.disabled = false;
  });
  void read();
}
