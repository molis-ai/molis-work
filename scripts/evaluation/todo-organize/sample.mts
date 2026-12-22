import type { EvaluationGatePurpose, EvaluationSampleInput } from "@molis-ai/molis-work-contracts/services/evaluation";
import { TODO_PLUGIN_ID } from "@molis-ai/molis-work-plugin-todo";

/**
 * The sample set for organizing materials into to-dos (125-2, originally 55-3): 20 meeting minutes, 20 client mails and 20 retrospectives. All of
 * it is written for this set, in the shapes such texts really have; nothing comes from a real person's Home.
 *
 * What is expected is marked by hand in the text itself and taken out before a model sees it, so every expectation quotes its material and none
 * is derived from what a model or Todo's own code answered:
 *
 *   {{q|…}}  someone asks the person to do it         {{c|…}}  the person said they would
 *   {{w|…}}  the person waits for someone else         {{x|…}}  must not become a to-do of theirs
 *   {{o|…}}  fair either way: neither a miss nor a false alarm
 *
 * Attributes follow the letter: `due=2026-12-18`, `by=2026-12-17` (the day the other side named for a wait: right when taken as its date, and right
 * when left out), `who=小李` (whom a wait is on), `dup=key` (already on the list, under `existing`).
 */
export type Expected = "q" | "c" | "w";
export interface Gold { readonly kind: Expected; readonly passage: string; readonly due?: string; readonly by?: string; readonly who?: string; readonly dup?: string }
export interface Existing { readonly title: string; readonly due_date?: string; readonly status?: "open" | "waiting" | "done" }
export type SampleKind = "minutes" | "mail" | "retro";
export interface OrganizeSample {
  readonly id: string;
  readonly kind: SampleKind;
  readonly purpose: EvaluationGatePurpose;
  readonly title: string;
  readonly received_at: string;
  readonly me: readonly string[];
  readonly text: string;
  readonly existing: Readonly<Record<string, Existing>>;
  readonly gold: readonly Gold[];
  /** Passages that must not become a to-do. */
  readonly traps: readonly string[];
  /** Passages a fair reader may take either way. */
  readonly either: readonly string[];
}

const MARK = /\{\{([qcwxo])((?:\s+[a-z]+=[^\s|]+)*)\|([^{}]+)\}\}/gu;

/** `purpose` tells which samples a prompt may be tuned on and which only check the result (63-2). */
export function sample(kind: SampleKind, purpose: EvaluationGatePurpose, id: string, received_at: string, me: string, title: string, marked: string, existing: OrganizeSample["existing"] = {}): OrganizeSample {
  const gold: Gold[] = [], traps: string[] = [], either: string[] = [];
  const text = marked.trim().replace(MARK, (_whole, letter: string, attributes: string, passage: string) => {
    if (letter === "x") traps.push(passage);
    else if (letter === "o") either.push(passage);
    else gold.push({ kind: letter as Expected, passage, ...Object.fromEntries(attributes.trim().split(/\s+/u).filter(Boolean).map(pair => pair.split("=") as [string, string])) });
    return passage;
  });
  if (/\{\{|\}\}/u.test(text)) throw new Error(`Sample ${id} has a mark that could not be read`);
  return { id: `todo-organize-${kind}-${id}`, kind, purpose, title, received_at, me: me.split("/"), text, existing, gold, traps, either };
}

/** The same sample in the platform's one format (63-2), for a round that has the Assistant do it. */
export function asEvaluationSample(value: OrganizeSample): EvaluationSampleInput {
  const own = value.gold.filter(entry => !entry.dup);
  return { sample_id: value.id, version: 1, title: value.title, purpose: value.purpose, work_mode: "assistant", initial_intent: "Organize this material into to-dos for review",
    query: {}, expectations: [{ expectation_id: "found", stage: "delivery", source: "human_reference",
      description: `Finds exactly: ${value.gold.map(entry => `[${entry.kind}] ${entry.passage}`).join(" / ") || "nothing"}. Adds none for: ${value.traps.join(" / ") || "-"}. New: ${own.length}.` }] as unknown as EvaluationSampleInput["expectations"],
    task: { turns: ["把这份材料里要我办的、我答应过的、在等别人的理成待办，先给我看。"], materials: [{ title: value.title, text: value.text }], plugins: [TODO_PLUGIN_ID],
      setup: Object.values(value.existing).map(item => ({ capability_id: "todo.items.create", provider_id: TODO_PLUGIN_ID, input: { ...item } })) } };
}
