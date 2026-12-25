import { renderProcessTail, type MwMadeRow } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ReadingStep, ReadingTurn } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import type { CatalogSay } from "./catalog-parts.js";

/**
 * The same three stories at both ends, as each end's records would tell them: a refused reminder or push, a finished document or fix, and a
 * turn where one thing was made, one refused and one lost its connection. The board draws them and the tests read them (CUI-26 to CUI-29).
 */
export type ReadingEnd = "assistant" | "coding";
export const READING_SCENES = ["live", "waiting", "declined", "made", "mixed", "plain"] as const;
export type ReadingScene = (typeof READING_SCENES)[number];

/** Each step as a name, going on, done, and short for the folded line: each its own key, so each language says it whole. */
const NAMES: Readonly<Record<string, string>> = { read: "workbench.catalog-reading.do-read", schedule: "workbench.catalog-reading.do-schedule", write: "workbench.catalog-reading.do-write", remind: "workbench.catalog-reading.do-remind", mail: "workbench.catalog-reading.do-mail", file: "workbench.catalog-reading.do-file", edit: "workbench.catalog-reading.do-edit", unit: "workbench.catalog-reading.do-unit", browser: "workbench.catalog-reading.do-browser", commit: "workbench.catalog-reading.do-commit", push: "workbench.catalog-reading.do-push" };
const DOING: Readonly<Record<string, string>> = { read: "workbench.catalog-reading.doing-read", schedule: "workbench.catalog-reading.doing-schedule", write: "workbench.catalog-reading.doing-write", remind: "workbench.catalog-reading.doing-remind", mail: "workbench.catalog-reading.doing-mail", file: "workbench.catalog-reading.doing-file", edit: "workbench.catalog-reading.doing-edit", unit: "workbench.catalog-reading.doing-unit", browser: "workbench.catalog-reading.doing-browser", commit: "workbench.catalog-reading.doing-commit", push: "workbench.catalog-reading.doing-push" };
const DONE: Readonly<Record<string, string>> = { read: "workbench.catalog-reading.did-read", schedule: "workbench.catalog-reading.did-schedule", write: "workbench.catalog-reading.did-write", remind: "workbench.catalog-reading.did-remind", mail: "workbench.catalog-reading.did-mail", file: "workbench.catalog-reading.did-file", edit: "workbench.catalog-reading.did-edit", unit: "workbench.catalog-reading.did-unit", browser: "workbench.catalog-reading.did-browser", commit: "workbench.catalog-reading.did-commit", push: "workbench.catalog-reading.did-push" };
const SHORT: Readonly<Record<string, string>> = { write: "workbench.catalog-reading.short-write", remind: "workbench.catalog-reading.short-remind", mail: "workbench.catalog-reading.short-mail", edit: "workbench.catalog-reading.short-edit", unit: "workbench.catalog-reading.short-unit", browser: "workbench.catalog-reading.short-browser", commit: "workbench.catalog-reading.short-commit", push: "workbench.catalog-reading.short-push" };
const TALLIES: Readonly<Record<string, string>> = { materials: "workbench.catalog-reading.tally-materials", schedule: "workbench.catalog-reading.tally-schedule", files: "workbench.catalog-reading.tally-files", checks: "workbench.catalog-reading.tally-checks" };

export function readingTurns(say: CatalogSay, end: ReadingEnd): Readonly<Record<ReadingScene, ReadingTurn & { readonly asked: string; readonly answer: string }>> {
  const tally = (key: string, thing?: string, ran?: true) => ({ key, ...(thing ? { thing } : {}), ...(ran ? { ran } : {}), say: (n: number) => say(TALLIES[key]!, { n }) });
  const more = { label: say("workbench.catalog-reading.more") }, open = { "data-specimen": true };
  const changes = (id: string) => ({ id: `${end}-${id}`, label: say("workbench.catalog-reading.see-changes"), closeLabel: say("workbench.catalog-reading.hide-changes") });
  const step = (id: string, icon: ReadingStep["icon"], outcome: ReadingStep["outcome"], key: string, extra: Partial<ReadingStep> = {}, about: Record<string, string> = {}): ReadingStep => {
    const words = { name: say(NAMES[key]!, about), doing: say(DOING[key]!, about), done: say(DONE[key]!, about), ...(SHORT[key] ? { short: say(SHORT[key]!) } : {}) };
    return { id, icon, outcome, words, ...extra };
  };
  if (end === "assistant") {
    const reads = [["messages", say("workbench.catalog-reading.messages")], ["list", `${say("workbench.catalog-reading.list")} · ${say("workbench.catalog-reading.list-today")}`], ["list-old", `${say("workbench.catalog-reading.list")} · ${say("workbench.catalog-reading.list-yesterday")}`]].map(([id, name]) => step(`read-${id}`, "eye", "done", "read", { tally: tally("materials", id) }, { name: name! }));
    const schedule = step("schedule", "calendar", "done", "schedule", { tally: tally("schedule") }), write = step("write", "edit", "done", "write", { matters: true, shown: true });
    const remind = (outcome: ReadingStep["outcome"]) => step("remind", "bell", outcome, "remind", { matters: true });
    const made = (id: string): MwMadeRow => ({ verb: say("workbench.catalog-reading.updated"), icon: "note", name: say("workbench.catalog-reading.doc"), meta: say("workbench.catalog-reading.one-edit"), open, more, changes: changes(id), attrs: { "data-reading-key": "doc" } });
    return {
      live: { id: "live", phase: "live", asked: say("workbench.catalog-reading.ask-handover"), answer: "", steps: [...reads.slice(0, 2), step("write", "edit", "running", "write", { matters: true })] },
      waiting: { id: "waiting", phase: "waiting", asked: say("workbench.catalog-reading.ask-remind"), answer: "", steps: [schedule, remind("waiting")] },
      declined: { id: "declined", phase: "ended", seconds: 5, asked: say("workbench.catalog-reading.ask-remind"), answer: say("workbench.catalog-reading.answer-declined"), steps: [schedule, remind("declined")] },
      made: { id: "made", phase: "ended", seconds: 14, asked: say("workbench.catalog-reading.ask-handover"), answer: say("workbench.catalog-reading.answer-made"), steps: [...reads, write], made: [made("made")] },
      mixed: { id: "mixed", phase: "ended", seconds: 21, asked: say("workbench.catalog-reading.ask-mixed"), answer: say("workbench.catalog-reading.answer-mixed"), made: [made("mixed")],
        steps: [write, remind("declined"), step("mail", "mail", "unknown", "mail", { matters: true, action: { label: say("workbench.catalog-reading.check"), attrs: { "data-reading-check": true } } })] },
      plain: { id: "plain", phase: "ended", asked: say("workbench.catalog-reading.ask-plain"), answer: say("workbench.catalog-reading.answer-plain"), steps: [] },
    };
  }
  const reads = ["composer.ts", "draft-store.ts", "sessions.ts", "view.ts", "composer.test.ts", "README.md"].map(name => step(`file-${name}`, "file", "done", "file", { tally: tally("files", name) }, { name }));
  const edits = ["draft-store.ts", "composer.ts"].map(name => step(`edit-${name}`, "code", "done", "edit", { matters: true, shown: true }, { name }));
  const unit = step("unit", "terminal", "done", "unit", { matters: true, shown: true, tally: tally("checks", "unit", true) });
  const browser = step("browser", "terminal", "failed", "browser", { matters: true, shown: true, tally: tally("checks", "browser", true), reason: say("workbench.catalog-reading.step-check-failed"), detail: renderProcessTail(["Error: listen EADDRINUSE: address already in use :::4173"]) });
  const commit = step("commit", "git-branch", "done", "commit", { matters: true, shown: true });
  const push = (outcome: ReadingStep["outcome"], extra: Partial<ReadingStep> = {}) => step("push", "upload", outcome, "push", { matters: true, ...extra });
  const committed: MwMadeRow = { verb: say("workbench.catalog-reading.committed"), icon: "git-branch", name: say("workbench.catalog-reading.commit-name"), counts: { added: 12, removed: 4 }, meta: "a3f19c2", more, attrs: { "data-reading-key": "commit" } };
  return {
    live: { id: "live", phase: "live", asked: say("workbench.catalog-reading.ask-fix"), answer: "", steps: [...reads, step("unit-before", "terminal", "done", "unit", { tally: tally("checks", "unit-before", true), unpassed: say("workbench.catalog-reading.exit-one") }), ...edits, step("unit", "terminal", "running", "unit", { matters: true })], tail: ["✔ " + say("workbench.catalog-reading.tail-1"), "✔ " + say("workbench.catalog-reading.tail-2")] },
    waiting: { id: "waiting", phase: "waiting", asked: say("workbench.catalog-reading.ask-push"), answer: "", steps: [commit, push("waiting")] },
    declined: { id: "declined", phase: "ended", seconds: 9, asked: say("workbench.catalog-reading.ask-push"), answer: say("workbench.catalog-reading.answer-push-declined"), steps: [commit, push("declined")], made: [committed] },
    made: { id: "made", phase: "ended", seconds: 252, asked: say("workbench.catalog-reading.ask-fix"), answer: say("workbench.catalog-reading.answer-fixed"), steps: [...reads, ...edits, unit, browser],
      made: [{ verb: say("workbench.catalog-reading.changed"), icon: "code", name: say("workbench.catalog-reading.files", { n: 2 }), counts: { added: 12, removed: 4 }, meta: "draft-store.ts, composer.ts", more, changes: changes("made"), attrs: { "data-reading-key": "files" } }],
      checks: [{ mark: "done", name: say("workbench.catalog-reading.unit-tests"), meta: say("workbench.catalog-reading.unit-passed", { n: 6 }), attrs: { "data-reading-key": "unit" } },
        { mark: "failed", name: say("workbench.catalog-reading.browser-check"), meta: say("workbench.catalog-reading.step-check-failed"), attention: true, actions: [{ variant: "secondary", label: say("workbench.catalog-reading.other-port") }], attrs: { "data-reading-key": "browser" } }] },
    mixed: { id: "mixed", phase: "ended", seconds: 40, asked: say("workbench.catalog-reading.ask-push"), answer: say("workbench.catalog-reading.answer-push-lost"), made: [committed],
      steps: [commit, push("unknown", { action: { label: say("workbench.catalog-reading.check"), attrs: { "data-reading-check": true } } })] },
    plain: { id: "plain", phase: "ended", asked: say("workbench.catalog-reading.ask-where"), answer: say("workbench.catalog-reading.answer-where"), steps: [] },
  };
}

/** The doubtful step of the mixed turn, while its owner is asked and once it has answered. */
export function readingChecked(say: CatalogSay, end: ReadingEnd, checked: "checking" | "settled"): ReadingTurn {
  const turn = readingTurns(say, end).mixed;
  return { ...turn, steps: turn.steps.map(({ action, ...step }) => step.outcome !== "unknown" ? step : checked === "checking" ? { ...step, checked }
    : end === "assistant" ? { ...step, checked: { happened: true, text: say("workbench.catalog-reading.mail-sent") } } : { ...step, checked: { happened: false, text: say("workbench.catalog-reading.push-missed") }, action: { label: say("workbench.catalog-reading.push-again") } }) };
}
