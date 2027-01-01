import { homedir } from "node:os";
import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { escapeHtml, format as say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AgentConversationExport, AgentConversationExportFormat } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentRoundMessages, agentRoundOver, type AgentActivityKind, type AgentRunView, type AgentSavedHistoryRun, type AgentRuntimeAdapter, type AgentSessionView, type AgentToolActivity, capabilityStepName } from "@molis-ai/molis-work-contracts/services/agent-host";
import { savedAgentHistoryView } from "./adapters/prologue-recovery.js";
import { conversationRounds } from "./material-instructions.js";

/**
 * What a step did, for the kinds a reader of the file cares about. The AI's own housekeeping (its task board, its memory, tidying its context)
 * is not a thing it did for the person, and is left out.
 */
const DID: Partial<Record<AgentActivityKind, "read" | "changed" | "ran" | "used" | "handed" | "asked">> = {
  "file-read": "read", "mcp-resource": "read", "file-change": "changed", command: "ran", "capability-read": "used", "capability-change": "used",
  surface: "used", subagent: "handed", delegate: "handed", ask: "asked",
};
/** Not steps: what the model thought, and the platform's own tidying. Neither has a kind in the tool catalog, as an external tool's call has none. */
const NOT_STEPS: ReadonlySet<string> = new Set(["reasoning", "compaction"]);

type Step = { readonly did: "read" | "changed" | "ran" | "used" | "handed" | "asked"; readonly what: string; readonly came: "" | "failed" | "declined" | "unknown" | "unfinished"; readonly answers: readonly string[] };
type Part = { readonly said: "person" | "agent"; readonly text: string } | { readonly steps: Step[] };
type Round = { readonly at: string; readonly parts: readonly Part[] };

const MARKER = /\[REDACTED(?: TOKEN| PRIVATE KEY)?\]/gu;

/** Takes keys out of every text that goes into the file, before it is laid out, and counts them (C-02). */
function hider() {
  let hidden = 0;
  const marks = (text: string) => text.match(MARKER)?.length ?? 0;
  return { count: () => hidden, hide(text: string): string { const safe = redactSecrets(text); hidden += Math.max(0, marks(safe) - marks(text)); return safe; } };
}

function came(step: AgentToolActivity): Step["came"] {
  const outcome = step.settled?.outcome ?? step.state;
  if (outcome === "completed") return typeof step.command_end === "number" && step.command_end !== 0 ? "failed" : "";
  if (step.ended_by === "person-declined" || step.failure_reason === "declined") return "declined";
  return outcome === "failed" ? "failed" : outcome === "unknown" ? "unknown" : "unfinished";
}

/** One line for a step. Where this computer keeps the person's files is shortened; only the platform's own lines are, never what somebody wrote. */
function stepOf(step: AgentToolActivity, hide: (text: string) => string, home: string): Step | undefined {
  if (NOT_STEPS.has(step.name)) return undefined;
  const did = step.activity_kind === undefined ? "used" : DID[step.activity_kind];
  if (!did) return undefined;
  const what = (capabilityStepName(step) || step.target || step.name).replaceAll(`${home}/`, "~/").replace(/\s*\n\s*/gu, " ");
  return { did, what: hide(what), came: came(step), answers: (step.answers ?? []).flatMap(({ values }) => values).map(hide) };
}

/** The rounds that ended, each as it was read: what was said, and between it what was done. */
function roundsOf(rounds: readonly (AgentRunView | AgentSavedHistoryRun)[], hide: (text: string) => string): Round[] {
  const home = homedir(), messages = agentRoundMessages(rounds);
  return rounds.map(round => {
    const said = messages.filter(({ run, kind, text, steer }) => run.session_id === round.ref.session_id && run.run_id === round.ref.run_id && (kind === "user" || kind === "assistant") && steer?.state !== "withdrawn" && text.trim())
      .map(({ kind, text, sequence }) => ({ at: sequence ?? 0, part: { said: kind === "user" ? "person" as const : "agent" as const, text: hide(text) } }));
    const done = round.activity.flatMap(step => { const line = stepOf(step, hide, home); return line ? [{ at: step.sequence ?? 0, part: { steps: [line] } }] : []; });
    const parts: Part[] = [];
    for (const { part } of [...said, ...done].sort((a, b) => a.at - b.at)) {
      const last = parts.at(-1);
      if ("steps" in part && last && "steps" in last) last.steps.push(...part.steps); else parts.push(part);
    }
    return { at: round.started_at, parts };
  });
}

const DONE = {
  read: "workbench.conversation-export.read", changed: "workbench.conversation-export.changed", ran: "workbench.conversation-export.ran",
  used: "workbench.conversation-export.used", handed: "workbench.conversation-export.handed", asked: "workbench.conversation-export.asked",
} as const;
const CAME = {
  failed: "workbench.conversation-export.failed", declined: "workbench.conversation-export.declined",
  unknown: "workbench.conversation-export.unknown", unfinished: "workbench.conversation-export.unfinished",
} as const;

/** One step as a sentence, with how it came out where that is not simply done. `what` as the format shows an object. */
function stepLine({ did, came: end, answers }: Step, what: string): string {
  const tail = [...(end ? [t.text(CAME[end])] : []), ...(answers.length ? [t.text("workbench.conversation-export.answered", { answers: say.list.text(answers) })] : [])];
  return t.text(DONE[did], { target: what }) + (tail.length ? t.text("common.punctuation.in-parens", { value: say.list.text(tail) }) : "");
}

/** Code in Markdown, whatever backquotes it holds. */
function markdownCode(text: string): string {
  const fence = "`".repeat(Math.max(0, ...[...text.matchAll(/`+/gu)].map(([run]) => run.length)) + 1), pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

interface Written { readonly title: string; readonly rounds: readonly Round[]; /** How many of them the conversation it branched off had. */ readonly carried: number; readonly foot: string }

const roundTitle = (round: Round, at: number) => `${t.text("workbench.conversation-export.round", { n: at + 1 })} · ${say.date(round.at, "datetime")}`;

function markdown({ title, rounds, carried, foot }: Written): string {
  const quoted = (text: string) => text.split(/\r?\n/u).map(line => line ? `> ${line}` : ">").join("\n");
  return [`# ${title}`, ...rounds.flatMap((round, at) => [
    ...(carried && at === carried ? [`*${t.text("workbench.conversation-export.branched")}*`] : []),
    `## ${roundTitle(round, at)}`,
    ...round.parts.map(part => "steps" in part ? part.steps.map(step => `- ${stepLine(step, markdownCode(step.what))}`).join("\n") : part.said === "person" ? quoted(part.text) : part.text),
  ]), "---", foot].join("\n\n") + "\n";
}

const STYLE = `:root{color-scheme:light dark}body{max-width:720px;margin:48px auto;padding:0 20px;font:16px/1.7 system-ui,sans-serif;overflow-wrap:anywhere}h1{font-size:28px;line-height:1.3}h2{margin-top:48px;font-size:14px;font-weight:600;opacity:.65}.said{margin:16px 0;padding:12px 16px;border-radius:12px;background:color-mix(in srgb,currentColor 7%,transparent);white-space:pre-wrap}ul.did{padding-left:20px;font-size:14px;opacity:.75}pre{overflow:auto;padding:12px 16px;border-radius:12px;background:color-mix(in srgb,currentColor 7%,transparent)}table{border-collapse:collapse}td,th{padding:4px 10px;border:1px solid color-mix(in srgb,currentColor 20%,transparent)}footer,.branched{margin-top:48px;font-size:14px;opacity:.65}`;

/** One file that runs nothing and fetches nothing: what was said is text, the model's Markdown goes through the platform's sanitizer, and the policy allows its own style alone (C-05). */
function html({ title, rounds, carried, foot }: Written): string {
  return `<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body><h1>${escapeHtml(title)}</h1>\n`
    + rounds.map((round, at) => `${carried && at === carried ? `<p class="branched">${t("workbench.conversation-export.branched")}</p>\n` : ""}<h2>${escapeHtml(roundTitle(round, at))}</h2>\n`
      + round.parts.map(part => "steps" in part ? `<ul class="did">${part.steps.map(step => `<li>${escapeHtml(stepLine(step, step.what))}</li>`).join("")}</ul>`
        : part.said === "person" ? `<div class="said">${escapeHtml(part.text)}</div>` : `<div>${renderRichText(part.text)}</div>`).join("\n")).join("\n")
    + `\n<footer>${escapeHtml(foot)}</footer></body></html>\n`;
}

/**
 * A conversation as one file for the person to keep or pass on, in their language: every round that ended, with what the conversation it branched off
 * or took over from had before. What was said is whole and as written but for keys; a command's output, the model's thinking and what it was
 * told by the platform are not in it. A round that is still on is left out.
 */
export async function exportConversation(local: { adapter: AgentRuntimeAdapter; view: AgentSessionView } | undefined, archives: readonly string[],
  to: AgentConversationExportFormat, named: string | undefined, readable: (run: AgentRunView) => Promise<AgentRunView>): Promise<AgentConversationExport> {
  const { hide, count } = hider(), session = local?.view;
  // Read every archive through the same passive reader as the timeline. A damaged one fails the whole export.
  const copies = archives.flatMap(json => savedAgentHistoryView(json).runs);
  const views: AgentRunView[] = [];
  if (local) for (const run of await conversationRounds(local.adapter, local.view)) {
    if (agentRoundOver(run)) views.push(await readable(run));
  }
  const own = new Set(session?.runs.map(run => run.run_id));
  const carried = session?.forked_from ? views.filter(run => !own.has(run.ref.run_id)).length : 0;
  const title = hide((named ?? session?.title ?? "").trim()) || t.text("workbench.conversation-export.untitled");
  const rounds = roundsOf([...views.slice(0, carried), ...copies, ...views.slice(carried)], hide), hidden = count();
  const written = { title, rounds, carried, foot: hidden ? t.text("workbench.conversation-export.foot-hidden", { n: hidden }) : t.text("workbench.conversation-export.foot") };
  return to === "html" ? { filename: `${title}.html`, media_type: "text/html", text: html(written), rounds: rounds.length, hidden }
    : { filename: `${title}.md`, media_type: "text/markdown", text: markdown(written), rounds: rounds.length, hidden };
}
