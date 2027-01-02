import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { ComposerHandle, ComposerOptions } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantComposerLabels } from "../../assistant-composer-labels.js";
import { isMacPlatform } from "../assistant/stage.js";
import { barReceivers } from "../plugin-frame/bar-receivers.js";
import { homeNamedWord, homeWord } from "../project-home-render.js";
import type { Standing } from "./proposal.js";

// While the person customizes the home, what they say about it goes into the workbench's one input, as a page's words do anywhere else
// (whole-product 121-3): there is no second box on the page. Its tag says who takes the words, and leads back to the Assistant.

/** What the words are about now: the page, or one block that is drawn for the person. */
export interface AskingTarget {
  /** One draft each: words for a block are not words for the page. */
  key: string;
  /** Who takes the words, on the tag; and what the field is called. */
  name: string; icon: PluginIconName; label: string; placeholder: string;
  /** Said with one press, while nothing is written. */
  ideas: readonly string[];
  running: boolean; saving?: boolean; queued?: boolean;
}
export interface AskingBoxPort {
  root: HTMLElement;
  visible(): boolean;
  target(): AskingTarget | null;
  send(key: string, words: string, mode: AgentSteerMode): void;
  stop(key: string): void;
}

/** What could be said about this page, in the person's words and about what stands on it. With a suggestion there, one more thing that goes on from it. */
export function ideasFor(standing: readonly Standing[], suggested?: readonly string[]): string[] {
  const seen = standing.filter(({ block, empty, title }) => !block.hidden && !empty && title), last = seen.filter(({ block }) => !suggested?.includes(block.id)).at(-1);
  if (seen.length < 2 || !last) return [];
  if (suggested) return [homeNamedWord("workbench.home.ask.idea-away", last.title)];
  return [homeWord("workbench.home.ask.idea-waiting"), homeNamedWord("workbench.home.ask.idea-first", last.title), homeWord("workbench.home.ask.idea-only")];
}

export function createAskingBox(port: AskingBoxPort) {
  // The page can be open in two panes, each with its own place in the input's list.
  const mine = crypto.randomUUID(), returned = new Map<string, string[]>();
  // The layout and each block have their own draft for as long as this page is open.
  const drafts = new Map<string, string>();
  let release: (() => void) | null = null, now: AskingTarget | null = null, drawn = "", wanted = false;
  let bound: { handle: ComposerHandle; field: HTMLTextAreaElement; retitle(): void } | null = null;

  // The input reads these again when it is told to; the rest of its words are the workbench's own.
  const labels = {} as Extract<ComposerOptions, { kind: "ai" }>["labels"];
  function letGo(): void { bound = null; drawn = ""; }
  function optionsOf(key: string): ComposerOptions {
    const { modes } = assistantComposerLabels(homeWord, isMacPlatform());
    const description = homeWord("workbench.home.ask.queue-hint");
    labels.modes = {
      "after-run": { ...modes["after-run"], description },
      "next-boundary": { ...modes["next-boundary"], description },
      interrupt: { ...modes.interrupt, description: homeWord("workbench.home.ask.interrupt-hint") },
    };
    return {
      kind: "ai", entry: "home", sources: false,
      labels,
      notice: () => ({ tone: "info", text: homeWord("workbench.home.ask.cost") }),
      suggestions: () => now?.ideas ?? [],
      draft: { adapter: { read: async () => drafts.get(key) ?? "", write: async words => { if (words) drafts.set(key, words); else drafts.delete(key); } } },
      receiver: () => now && { label: now.name, icon: now.icon },
      delivery: () => ({
        "next-boundary": { available: true },
        interrupt: now?.saving ? { available: false, reason: homeWord("workbench.home.draw.saving") } : { available: true },
        "after-run": now?.running ? { available: true } : { available: false, reason: homeWord("common.conversation.input.unsupported") },
      }),
      stop: async () => port.stop(key),
      submit: async sent => {
        // A plugin refresh may have dropped the page before the composer unmounted.
        const target = port.target();
        if (!target || target.key !== key) return { state: "failed", message: homeWord("workbench.home.ask.unavailable") };
        if (target.saving && sent.delivery === "interrupt") return { state: "failed", message: homeWord("workbench.home.draw.saving") };
        drafts.delete(key);
        port.send(key, sent.text.trim(), sent.delivery ?? "next-boundary");
        return { state: "sent" };
      },
    };
  }
  /** What is mounted follows the page: the words around the field, the ideas, and whether it can be stopped. */
  function dress(): void {
    if (!bound || !now) return;
    const { handle, field, retitle } = bound;
    handle.setRunning(now.running && (!now.saving || Boolean(now.queued)));
    if (field.placeholder !== now.placeholder) field.placeholder = now.placeholder;
    retitle();
    const next = JSON.stringify([now.name, now.ideas, now.saving, now.queued]);
    if (next !== drawn) { drawn = next; handle.refresh(); }
  }
  function focus(): void {
    if (!bound) { wanted = true; return; }
    wanted = false;
    const { handle } = bound;
    void handle.ready().then(() => { if (bound?.handle === handle) handle.focus(); }, () => { /* the input says why it did not load */ });
  }
  function sync(): void {
    const next = port.target(), same = next?.key === now?.key;
    now = next;
    if (next) {
      labels.input = next.label;
      const cancelling = next.saving && next.queued;
      labels.stop = homeWord(cancelling ? "workbench.home.ask.cancel-queue" : "workbench.attention.stop");
      labels.stopTitle = homeWord(cancelling ? "workbench.home.ask.cancel-queue" : "common.conversation.input.stop-title");
    }
    if (next && same && release) return dress();
    release?.(); release = null; letGo();
    if (!next) { wanted = false; return; }
    release = barReceivers.offer({
      key: `home:${mine}:${next.key}`, itemTabId: () => null, root: port.root, placeholder: next.placeholder, visible: port.visible, options: optionsOf(next.key),
      bind(handle: ComposerHandle | null, field?: HTMLTextAreaElement, retitle?: () => void) {
        letGo();
        if (!handle || !field || !retitle) return;
        bound = { handle, field, retitle };
        dress();
        if (wanted) focus();
      },
    });
  }
  return {
    sync, focus,
    returned: (key: string) => returned.get(key),
    /** If the block is gone, its input can no longer show these words. Undo brings the input back. */
    removed(blocks: readonly { id: string }[]): string[] {
      const keys = new Set([...returned.keys(), ...drafts.keys()]);
      keys.delete("arrange");
      for (const block of blocks) keys.delete("draw:" + block.id);
      return [...keys].flatMap(key => [...returned.get(key) ?? [], drafts.get(key) ?? ""]).filter(Boolean);
    },
    /** Nothing came of the words: they are where they were written, unless the person wrote something since. */
    giveBack(key: string, words: string): void {
      if (drafts.has(key) || now?.key === key && bound?.field.value) {
        returned.set(key, [...returned.get(key) ?? [], words]);
        return;
      }
      drafts.set(key, words);
      if (now?.key !== key || !bound || bound.field.value) return;
      bound.field.value = words; bound.field.dispatchEvent(new Event("input", { bubbles: true }));
    },
    /** Whether the person is at the input with nothing more to say. */
    resting: () => bound !== null && document.activeElement === bound.field && !bound.field.value.trim(),
    dispose(): void { release?.(); release = null; now = null; letGo(); },
  };
}
