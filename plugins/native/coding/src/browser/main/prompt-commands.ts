import { format } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PromptCommandFile } from "@molis-ai/molis-work-contracts/services/prompt-commands";
import { fillPromptCommand } from "@molis-ai/molis-work-plugin-sdk/prompt-commands";
import type { ComposerChip, ComposerCommandMenu } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { Command as CommandItem } from "../commands.js";
import { chooseIntent } from "./configuration.js";
import { roundActive, shut } from "./composer-state.js";
import type { Page } from "./page.js";
import { api, status } from "./request.js";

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
/** What the next send is made from: a listed command (`listed`, read again with the list) or `/init`. */
type Chosen = { readonly name: string; readonly text: string; readonly takes_arguments: boolean; readonly origin: "builtin" | "project" | "mine"; readonly listed: boolean };
/** The ways of working that write, in the order `/init` takes them. */
const WRITES = ["execute", "edit"] as const;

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
  /**
   * The task this send carries, the chosen command filled with `words`; null when none is chosen. `sent`: it was taken, so its chip goes, but
   * not one chosen meanwhile for the next.
   */
  take(words: string): { readonly task: string; sent(): void } | null;
}

export function promptCommands(page: Page): PromptCommands {
  const { readText, refs, s, input } = page;
  let list: Listed[] = [], read = { workspace: "\u0000", at: 0 }, loading: Promise<void> | null = null, queuedWait: number | null = null, pendingWhileHidden = false;
  // Each session's own, like its words: chosen in one, it is never sent with another's.
  const chosen = new Map<string, Chosen>(), now = () => chosen.get(s.current);
  const choose = (one: Chosen | undefined) => { if (one) chosen.set(s.current, one); else chosen.delete(s.current); };
  const groupLabel = (kind: "builtin" | "project" | "mine") => readText(kind === "builtin" ? "coding.commands.builtin" : kind === "project" ? "coding.commands.project" : "coding.commands.mine");
  const originLabel = (origin: "builtin" | "project" | "mine") => readText(origin === "builtin" ? "coding.commands.from-builtin" : origin === "project" ? "coding.commands.from-project" : "coding.commands.from-mine");
  const load = (wait = AGAIN_MS) => {
    if (!page.lifetime.visible) { pendingWhileHidden = true; return; }
    pendingWhileHidden = false;
    const workspace = s.workspaceId || "";
    if (loading) { queuedWait = queuedWait === null ? wait : Math.min(queuedWait, wait); return; }
    if (read.workspace === workspace && Date.now() - read.at < wait) return;
    loading = api<{ commands: Listed[] }>(page, "/commands" + (workspace ? "?workspace=" + encodeURIComponent(workspace) : ""))
      .then(found => {
        if ((s.workspaceId || "") !== workspace) return;
        read = { workspace, at: Date.now() };
        const before = JSON.stringify(list);
        list = found.commands;
        const one = now();
        if (one?.listed) {
          const again = list.find((file): file is Readable => file.name === one.name && "text" in file);
          if (again) Object.assign(one, listed(again)); else choose(undefined);
        }
        if (JSON.stringify(list) !== before) refs.composer?.refresh();
      }, () => undefined)
      .finally(() => {
        loading = null;
        const nextWait = queuedWait;
        queuedWait = null;
        if ((s.workspaceId || "") !== workspace) load(0);
        else if (nextWait !== null) load(nextWait);
      });
  };
  page.lifetime.whenVisible(() => { if (pendingWhileHidden) load(0); });
  // What is typed after the chip is its argument: the prompt under the box follows it.
  page.lifetime.listen(input, "input", () => { if (now()) refs.composer?.refresh("lines"); else if (input.value === "/") load(SLASH_MS); });
  const words = () => input.value;
  const source = (one: Listed) => originLabel(one.origin);
  const listed = (one: Readable): Chosen => ({ name: one.name, text: one.text, takes_arguments: one.takes_arguments, origin: one.origin, listed: true });
  const writes = () => WRITES.find(value => s.intents.some(option => option.value === value && !option.disabled));
  return {
    commands(builtIn) {
      load();
      return list.map((one): CommandItem => {
        const group = groupLabel(one.origin);
        if (!("text" in one) || builtIn.has(one.name)) {
          const why = !("text" in one) ? readText(PROBLEMS[one.unreadable]) : readText("coding.commands.why-built-in", { name: one.name });
          return { slash: one.name, label: one.name, hint: why, group, source: source(one), warning: readText("coding.commands.unreadable"),
            run: () => status(page, readText("coding.commands.unreadable-status", { path: `${one.location}/${one.path}`, why }), true) };
        }
        const hints = [...(one.argument_hint || one.takes_arguments ? [readText("coding.commands.takes", { hint: one.argument_hint || readText("coding.commands.argument") })] : []),
          ...(one.location === ".claude/commands" ? [readText("coding.commands.also-claude")] : [])];
        return { slash: one.name, label: one.description, ...(hints.length ? { hint: format.list.text(hints) } : {}), group, source: source(one), keywords: [one.path],
          run: () => { choose(listed(one)); refs.composer?.refresh("lines"); refs.composer?.focus(); } };
      });
    },
    init() {
      const intent = writes();
      return { slash: "init", label: readText("coding.commands.init"), hint: readText(intent ? "coding.commands.init-hint" : "coding.commands.init-no-write"), keywords: ["AGENTS.md", "CLAUDE.md", "说明", "instructions"],
        enabled: Boolean(intent) && !shut(page) && !roundActive(page),
        run: () => {
          choose({ name: "init", text: readText("coding.commands.init-prompt"), takes_arguments: false, origin: "builtin", listed: false });
          if (intent) chooseIntent(page, intent);
          refs.composer?.refresh("lines"); refs.composer?.focus();
        } };
    },
    menu: () => ({ groups: [{ label: groupLabel("builtin") }, { label: groupLabel("project"), empty: readText("coding.commands.project-empty") }, { label: groupLabel("mine") }], note: readText("coding.commands.note") }),
    chip() {
      const one = now();
      if (!one) return null;
      return { name: one.name, source: originLabel(one.origin), remove: { label: readText("coding.commands.remove", { name: one.name }), run: () => choose(undefined) },
        prompt: { label: readText("coding.commands.prompt"), text: fillPromptCommand(one, words()) } };
    },
    take(typed) {
      const one = now(), id = s.current;
      return one ? { task: fillPromptCommand(one, typed), sent() { if (chosen.get(id) !== one) return; chosen.delete(id); if (id === s.current) refs.composer?.refresh("lines"); } } : null;
    },
  };
}
