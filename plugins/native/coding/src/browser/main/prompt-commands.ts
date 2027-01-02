import { format } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PromptCommandFile } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { fillPromptCommand } from "@molis-ai/molis-work-plugin-sdk/prompt-commands";
import type { ComposerChip, ComposerCommandMenu, ComposerRequirement } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { Command as CommandItem } from "../draft.js";
import { chooseIntent } from "./configuration.js";
import { api, listedWorkspace, roundActive, shut, status } from "./helpers.js";
import type { Page } from "./page.js";

/**
 * Prompt commands in Coding's `/` menu and palette (A2, docs/design/coding-daily-basics scheme A): the project's (`.molis/commands`,
 * `.claude/commands` in the round's workspace) and the person's own, read again when the workspace changes and every half minute
 * while the page draws its commands. Choosing one puts its chip at the start of the box: what is typed after it is the argument,
 * and the whole prompt it makes is shown folded under the words. The send's task is that prompt; nothing else comes with a command.
 *
 * `/init` (A1) is the one built-in that is a prompt too: it drafts an AGENTS.md from what the round reads in the repository, in the
 * first way of working that writes, so the draft reaches the repository only through the review card like any other write.
 */

type Listed = PromptCommandFile & { readonly origin: "project" | "mine" };
type Readable = Extract<Listed, { text: string }>;
/** A choice is the file as the person saw it, never the next file to have that name. */
type Chosen = (Readable & { readonly workspace: string }) | { readonly origin: "builtin"; readonly name: string; readonly text: string; readonly takes_arguments: false };
type Listing = { commands: Listed[]; unread?: Listed["origin"][] };
type Read = Listing & { workspace: string; at: number; loading?: Promise<void> };
const sameFile = (one: Readable, file: Readable) => one.origin === file.origin && one.location === file.location
  && one.path === file.path && one.name === file.name && one.text === file.text && one.takes_arguments === file.takes_arguments
  && one.description === file.description && one.argument_hint === file.argument_hint;

const AGAIN_MS = 30_000;
/** Typing `/` reads them again (a file just added shows up), at most this often. */
const SLASH_MS = 3_000;
const PROBLEMS = { "front-matter": "coding.commands.why-front-matter", "too-large": "coding.commands.why-too-large", "not-text": "coding.commands.why-not-text", link: "coding.commands.why-link", unreadable: "coding.commands.why-unreadable" } as const;

export interface PromptCommands {
  /** The menu rows, built-in commands' slashes taken first (a file named like one is listed as not usable). */
  commands(builtIn: ReadonlySet<string>): CommandItem[];
  /** `/init`, among the built-in commands. */
  init(): CommandItem;
  readonly menu: () => ComposerCommandMenu;
  /** The chip for the command chosen for the next send, with the prompt it makes from what is typed now. */
  chip(): ComposerChip | null;
  /** Why the chosen file cannot be used yet, and how to recover without sending. */
  required(): ComposerRequirement | string | null;
  /**
   * The task this send carries, the chosen command filled with `words`; null when none is chosen. `sent`: it was taken, so its chip goes, but
   * not one chosen meanwhile for the next.
   */
  take(words: string): { readonly task: string; verify?(): Promise<void>; current?(approvedWorktree?: string): boolean; sent(): void } | null;
}

export function promptCommands(page: Page): PromptCommands {
  const { readText, refs, s, input } = page;
  const folder = () => listedWorkspace(page);
  let read: Read = { workspace: "\u0000", at: 0, commands: [] }, pendingWhileHidden = false;
  let slashDuringRead: Read | undefined;
  // Each session's own, like its words: chosen in one, it is never sent with another's.
  const chosen = new Map<string, Chosen>(), now = () => chosen.get(s.current);
  const choose = (one: Chosen | undefined) => { if (one) chosen.set(s.current, one); else chosen.delete(s.current); };
  const groupLabel = (kind: "builtin" | "project" | "mine") => readText(kind === "builtin" ? "coding.commands.builtin" : kind === "project" ? "coding.commands.project" : "coding.commands.mine");
  const originLabel = (origin: "builtin" | "project" | "mine") => readText(origin === "builtin" ? "coding.commands.from-builtin" : origin === "project" ? "coding.commands.from-project" : "coding.commands.from-mine");
  const load = (wait = AGAIN_MS) => {
    if (!page.lifetime.visible) { pendingWhileHidden = true; return; }
    pendingWhileHidden = false;
    const workspace = folder();
    if (read.workspace === workspace && (read.loading || Date.now() - read.at < wait)) return read.loading;
    const next: Read = { workspace, at: 0, commands: [] };
    read = next;
    slashDuringRead = undefined;
    next.loading = api<Listing>(page, "/commands" + (workspace ? "?workspace=" + encodeURIComponent(workspace) : ""))
      .catch((): Listing => ({ commands: [], unread: workspace ? ["project", "mine"] : ["mine"] }))
      .then(found => {
        if (next !== read || !page.lifetime.alive) return;
        delete next.loading;
        if (folder() !== workspace || (found.unread?.length && slashDuringRead === next && input.value === "/")) { void load(0); return; }
        Object.assign(next, found, { at: Date.now() });
        refs.composer?.refresh();
      });
    return next.loading;
  };
  page.lifetime.whenVisible(() => { if (pendingWhileHidden) load(0); });
  // What is typed after the chip is its argument: the prompt under the box follows it.
  page.lifetime.listen(input, "input", () => {
    if (now()) refs.composer?.refresh("lines");
    else if (input.value === "/") {
      if (read.loading) slashDuringRead = read;
      void load(read.unread?.length ? 0 : SLASH_MS);
    }
  });
  const source = (one: Listed) => originLabel(one.origin);
  const remove = (one: Chosen) => ({ label: readText("coding.commands.remove", { name: one.name }), run: () => {
    if (now() !== one) return;
    choose(undefined);
    refs.composer?.refresh("lines");
    refs.composer?.focus();
  } });
  const pending = () => read.workspace !== folder() || Boolean(read.loading);
  const required = (): ComposerRequirement | string | null => {
    const one = now();
    if (!one || one.origin === "builtin") return null;
    if (one.origin === "project" && one.workspace !== folder()) return { text: readText("coding.commands.folder-changed", { name: one.name }), ...remove(one) };
    if (pending()) return readText("coding.commands.reading");
    const file = read.commands.find(item => item.name === one.name);
    if (read.unread?.includes(one.origin) || file && "unreadable" in file && file.unreadable === "unreadable") {
      return { text: readText("coding.commands.read-failed"), label: readText("coding.subtask.retry"), run: () => {
        if (now() === one) { void load(0); refs.composer?.refresh(); }
      } };
    }
    return file && "text" in file && sameFile(one, file) ? null : { text: readText("coding.commands.changed", { name: one.name }), ...remove(one) };
  };
  const empty = (origin: Listed["origin"]) => pending() ? readText("coding.commands.reading")
    : read.unread?.includes(origin) ? readText("coding.commands.read-failed") : origin === "project" ? readText("coding.commands.project-empty") : undefined;
  return {
    required,
    commands(builtIn) {
      void load();
      if (pending()) return [];
      const { workspace } = read, { current, generation } = s;
      return read.commands.map((one): CommandItem => {
        const group = groupLabel(one.origin);
        if (!("text" in one) || builtIn.has(one.name)) {
          const why = !("text" in one) ? readText(PROBLEMS[one.unreadable]) : readText("coding.commands.why-built-in", { name: one.name });
          return { slash: one.name, label: one.name, hint: why, group, source: source(one), warning: readText("coding.commands.unreadable"),
            run: () => status(page, readText("coding.commands.unreadable-status", { path: `${one.location}/${one.path}`, why }), true) };
        }
        const hints = [...(one.argument_hint || one.takes_arguments ? [readText("coding.commands.takes", { hint: one.argument_hint || readText("coding.commands.argument") })] : []),
          ...(one.location === ".claude/commands" ? [readText("coding.commands.also-claude")] : [])];
        return { slash: one.name, label: one.description, ...(hints.length ? { hint: format.list.text(hints) } : {}), group, source: source(one), keywords: [one.path],
          run: () => {
            if (s.current !== current || s.generation !== generation || folder() !== workspace) return;
            choose({ ...one, workspace }); refs.composer?.refresh("lines"); refs.composer?.focus();
          } };
      });
    },
    init() {
      return { slash: "init", label: readText("coding.commands.init"), hint: readText(s.writes ? "coding.commands.init-hint" : "coding.commands.init-no-write"), keywords: ["AGENTS.md", "CLAUDE.md", "说明", "instructions"],
        enabled: s.writes === true && !shut(page) && !roundActive(page),
        run: () => {
          choose({ name: "init", text: readText("coding.commands.init-prompt"), takes_arguments: false, origin: "builtin" });
          chooseIntent(page, "execute");
          refs.composer?.refresh("lines"); refs.composer?.focus();
        } };
    },
    menu: () => ({ groups: [{ label: groupLabel("builtin") }, { label: groupLabel("project"), empty: empty("project") }, { label: groupLabel("mine"), empty: empty("mine") }], note: readText("coding.commands.note") }),
    chip() {
      const one = now();
      if (!one) return null;
      const reason = required();
      return { name: one.name, source: typeof reason === "string" ? reason : originLabel(one.origin), remove: remove(one),
        ...(!reason ? { prompt: { label: readText("coding.commands.prompt"), text: fillPromptCommand(one, input.value) } } : {}) };
    },
    take(typed) {
      const one = now(), { current: id, generation, workspaceId } = s;
      if (!one || required()) return null;
      const worktree = s.worktree?.worktree_id;
      let checked: Read;
      return { task: fillPromptCommand(one, typed),
        ...(one.origin === "builtin" ? {} : {
          async verify() { const loaded = load(0); checked = read; await loaded; },
          current: (approvedWorktree = worktree) => page.lifetime.alive && page.lifetime.visible && id === s.current && generation === s.generation && workspaceId === s.workspaceId
            && approvedWorktree === s.worktree?.worktree_id && checked === read && now() === one && !required(),
        }),
        sent() { if (chosen.get(id) !== one) return; chosen.delete(id); if (id === s.current) refs.composer?.refresh("lines"); } };
    },
  };
}
