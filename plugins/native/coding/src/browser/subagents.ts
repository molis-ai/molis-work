import { type FailureFacts, codingComposerLabels } from "../words.js";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { listArg, format, renderTaskAttemptBudget, t as uiText, t, renderInteractionQuestion, type MwSubtaskConversationLabels } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readStoredText, setContentHtml, writeStoredText } from "@molis-ai/molis-work-plugin-sdk/browser";
import { agentUsageFieldCoverage, type AgentActivityKind, type AgentRunUsage, type AgentSubagentBudgetView, type AgentSubagentView, type AgentSubagentConversation, type AgentSubagentRequestResult, type AgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { el, type FailureExplanation, type PagePorts, type Lifetime } from "./dom.js";
import { createAgentSubtaskSource, createSubtaskConversation, createSubtaskQuestions } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import type { InteractionQuestionView } from "@molis-ai/molis-work-contracts/platform/ui";
import { hostRequest } from "./main/helpers.js";
import type { CodingHost } from "./main/helpers.js";

const text = uiText.text;

interface Activity { readonly name: string; readonly activity_kind?: AgentActivityKind; readonly state: string; readonly target?: string; readonly at?: string | null }

/** What a subagent used; `usageSummary` words it. */
export type ChildUsage = AgentRunUsage;

export interface Child {
  readonly subagent_id: string;
  readonly role_id: string;
  readonly role_name: string;
  readonly workspace_path?: string;
  readonly state: string;
  readonly queued?: true;
  readonly queue_unconfirmed?: true;
  readonly task: string;
  readonly continuation_task?: AgentSubagentView["continuation_task"];
  readonly host_tools?: readonly string[];
  readonly activity?: readonly Activity[];
  readonly usage?: ChildUsage;
  readonly result?: string;
  readonly error?: string;
  readonly error_code?: string;
  readonly stop_category?: FailureFacts["stop_category"];
  readonly model_failure?: FailureFacts["model_failure"];
  readonly integration_available?: boolean;
  /** The run the subagent is executing (while it runs). */
  readonly child_run?: AgentSubagentView["child_run"];
  readonly retry_of?: string;
  readonly budget?: AgentSubagentBudgetView;
  readonly works_in?: AgentSubagentView["works_in"];
  readonly verdict?: { readonly status: string; readonly notes?: string; readonly revision?: number };
}

/** One run's subagents, or why they could not be read. */
export interface SubagentGroup { readonly run_id: string; readonly error?: string; readonly children: readonly Child[] }

export interface SubagentPorts extends PagePorts {
  readonly roleName: (id: string) => string;
  readonly openConversation: (session: string, run: string, child: string) => Promise<void>;
  /** Opens the conversation of a part another plugin does, on that plugin's own page. */
  readonly openThere: (works: NonNullable<Child["works_in"]>, title: string) => void;
  readonly openIntegration: (id: string, runId: string, child: Child) => Promise<void> | void;
  readonly usageSummary: (usage: ChildUsage) => string;
  /** A failed subtask in plain words, from its structured facts (the timeline's reading); its `error` is for developers. */
  readonly explainFailure: (child: Child) => FailureExplanation | null;
  /** Puts a rework instruction for a subagent in the composer. */
  readonly prepareRework: (id: string, runId: string, child: Child, notes: string) => Promise<void>;
}

export interface SubagentGroups {
  update(id: string, groups: readonly SubagentGroup[]): void;
}

/** What the pieces of the panel share: the region, the two attempts being compared and the requests under way. */
interface Panel {
  readonly ports: SubagentPorts;
  readonly region: HTMLElement;
  readonly compare: string[];
  readonly pending: Set<string>;
  readonly stateText: (state: string) => string;
  /** Draws the panel again from the last groups. */
  readonly redraw: () => void;
  /** The next `update` draws even when nothing it shows changed. */
  readonly stale: () => void;
}

const draftKey = (id: string) => "coding-subagent-feedback:" + location.pathname + ":" + id;

const edits = (child: Child) => [...new Set((child.activity || []).filter(item => item.activity_kind === "file-change" && item.state === "completed" && item.target).map(item => item.target as string))];

/** Subtasks of one role look alike; the directory each worked in tells them apart. */
const heading = (panel: Panel, child: Child) => (!child.works_in && panel.ports.roleName(child.role_id) || child.role_name) + (child.workspace_path ? text("common.punctuation.in-parens", { value: child.workspace_path.split("/").pop() ?? "" }) : "");

const failureLine = (panel: Panel, child: Child) => {
  const explained = child.state !== "completed" && child.state !== "running" ? panel.ports.explainFailure(child) : null;
  return explained ? el("p", explained.title + text("coding.timeline.colon") + explained.hint) : null;
};
const resultBox = (child: Child) => {
  const body = el("div");
  body.className = "coding-turn";
  setContentHtml(body, renderRichText(child.result));
  return body;
};

const button = (panel: Panel, label: string, action: () => unknown, disabled?: boolean) => {
  const node = el("button", label);
  node.type = "button";
  node.className = "mw-btn";
  node.disabled = Boolean(disabled);
  panel.ports.lifetime.listen(node, "click", () => void action());
  return node;
};

const wholeCoverage = (coverage: AgentUsageCoverage) => coverage === "reported" || coverage === "estimated";

const column = (panel: Panel, child: Child) => {
  const box = el("article");
  box.className = "coding-compare-column";
  box.append(el("h4", heading(panel, child)), el("p", child.queued ? text("coding.subtask.phase.queued") : panel.stateText(child.state)));
  const files = edits(child);
  box.append(el("p", files.length ? text("coding.sub.files", { files: listArg(files) }) : text("coding.sub.no-files")));
  const usage = child.usage;
  if (usage && wholeCoverage(agentUsageFieldCoverage(usage, "input")) && wholeCoverage(agentUsageFieldCoverage(usage, "output"))) {
    box.append(el("p", text("coding.sub.usage", { tokens: format.number(usage.tokens.input + usage.tokens.output) })));
  }
  if (child.result) box.append(resultBox(child));
  const failure = failureLine(panel, child);
  if (failure) box.append(failure);
  return box;
};

/** Two results side by side, as Cursor compares attempts: retries of one subtask, or two takes on the same question. */
const compareView = (panel: Panel, all: readonly Child[]) => {
  const { compare } = panel;
  const view = el("section");
  view.className = "coding-compare";
  view.setAttribute("aria-label", text("coding.sub.compare-label"));
  const head = el("div");
  head.className = "coding-compare-head";
  head.append(el("strong", text("coding.sub.compare")), button(panel, text("coding.sub.compare-clear"), () => {
    compare.length = 0;
    panel.stale();
    panel.redraw();
  }));
  view.append(head, ...compare.flatMap(id => all.filter(child => child.subagent_id === id).map(child => column(panel, child))));
  return view;
};

const compareToggle = (panel: Panel, child: Child) => {
  const { compare } = panel;
  const pick = el("label"), box = el("input");
  pick.className = "mw-check-row";
  box.type = "checkbox";
  box.className = "mw-check";
  box.checked = compare.includes(child.subagent_id);
  panel.ports.lifetime.listen(box, "change", () => {
    const at = compare.indexOf(child.subagent_id);
    if (box.checked && at < 0) {
      compare.push(child.subagent_id);
      if (compare.length > 2) compare.shift();
    } else if (!box.checked && at >= 0) {
      compare.splice(at, 1);
    }
    panel.stale();
    panel.redraw();
  });
  pick.append(box, el("span", text("coding.sub.compare-add")));
  return pick;
};

/** The task, the directory and the tools the subagent was given. */
const assignment = (_panel: Panel, child: Child, opened: ReadonlySet<string | undefined>) => {
  const box = el("details");
  box.className = "coding-material";
  box.dataset.child = child.subagent_id + ":assignment";
  box.open = opened.has(box.dataset.child);
  box.append(el("summary", text("coding.sub.assignment")), el("p", subtaskDescription(child.task)), el("p", text("coding.sub.workspace", { path: child.workspace_path || text("coding.sub.unknown") })), el("p", text("coding.sub.tools", { tools: listArg((child.host_tools || [])) })));
  return box;
};

/** The person's verdict on a subagent, or a request to stop it, then the session read again. */
const act = async (panel: Panel, id: string, group: SubagentGroup, child: Child, action: "stop" | "accepted" | "needs-work" | "retry" | "extend-budget", notes = "") => {
  const { ports, pending } = panel, { lifetime, api, current, status, refresh } = ports;
  if (pending.has(child.subagent_id)) return;
  pending.add(child.subagent_id);
  panel.stale();
  try {
    const payload = action === "extend-budget"
      ? { action, extend_attempts: 3, request_id: crypto.randomUUID(), child_run: child.child_run }
      : action === "retry" || action === "stop"
        ? { action, request_id: crypto.randomUUID(), child_run: child.child_run }
        : { action, notes, expected_revision: child.verdict?.revision ?? 0 };
    await api("/sessions/" + encodeURIComponent(id) + "/runs/" + encodeURIComponent(group.run_id) + "/subagents/" + encodeURIComponent(child.subagent_id), "POST", payload);
    if (action === "accepted" || action === "needs-work") {
      writeStoredText(draftKey(child.subagent_id), null, "session");
    }
    if (action === "needs-work" && child.task) await ports.prepareRework(id, group.run_id, child, notes);
    if (current() === id) {
      status(action === "needs-work" ? child.task ? text("coding.sub.rework-saved") : text("coding.rework.task-unavailable") : action === "stop" ? text("coding.sub.stop-asked") : action === "extend-budget" ? text("coding.card.budget-extended") : action === "retry" ? text("coding.card.retry-asked") : text("coding.sub.verdict-saved"));
      await refresh();
    }
  } catch (error) {
    if (!lifetime.alive) return;
    if (current() === id) status({ error });
  } finally {
    pending.delete(child.subagent_id);
    panel.stale();
  }
};

/** The feedback box of a finished subagent, kept in the window while it is typed. */
const feedback = (panel: Panel, child: Child) => {
  const label = el("label"), input = el("textarea");
  label.className = "mw-field";
  label.append(el("span", text("coding.sub.feedback")));
  input.className = "mw-input";
  input.rows = 2;
  input.dataset.feedback = child.subagent_id;
  input.value = readStoredText(draftKey(child.subagent_id), "session") ?? "";
  panel.ports.lifetime.listen(input, "input", () => {
    writeStoredText(draftKey(child.subagent_id), input.value, "session");
  });
  label.append(input);
  return { label, input };
};

/** The buttons a subagent in its state is offered. */
function offers(panel: Panel, row: HTMLElement, id: string, group: SubagentGroup, child: Child) {
  const { ports, pending } = panel, busy = pending.has(child.subagent_id);
  if (child.state === "running" || child.queue_unconfirmed) row.append(button(panel, text("coding.sub.stop"), () => act(panel, id, group, child, "stop"), busy));
  // Ended badly but wrote files in its own directory: the work may be whole or partial, so it is shown, never assumed.
  if (["failed", "cancelled"].includes(child.state)) {
    if (child.integration_available && (child.activity || []).some(item => item.activity_kind === "file-change" && item.state === "completed")) {
      row.append(el("p", text("coding.sub.partial")));
      row.append(button(panel, text("coding.sub.look"), () => ports.openIntegration(id, group.run_id, child), busy));
    }
    if (child.budget?.exhausted) row.append(button(panel, text("coding.card.extend-budget"), () => act(panel, id, group, child, "extend-budget"), busy));
    else if (child.budget) row.append(button(panel, text("coding.card.retry"), () => act(panel, id, group, child, "retry"), busy));
  }
  if (child.state !== "completed") return;
  if (child.integration_available) row.append(button(panel, text("coding.sub.integrate"), () => ports.openIntegration(id, group.run_id, child), busy));
  const { label, input } = feedback(panel, child);
  row.append(label);
  row.append(button(panel, text("coding.sub.accept"), () => act(panel, id, group, child, "accepted", input.value), busy), button(panel, text("coding.sub.rework"), () => act(panel, id, group, child, "needs-work", input.value), busy));
}

/** What the subagent reported, then what it did and used. */
function outcome(panel: Panel, row: HTMLElement, child: Child) {
  if (child.budget) {
    const budget = child.budget;
    const sources: Readonly<Record<string, string>> = {
      "check-failed": text("coding.card.budget.reason.verification"),
      "model-error": text("coding.card.budget.reason.provider"),
      "user-requested": text("coding.card.budget.reason.user"),
    };
    const headerText = [
      text("coding.card.budget.count", { attempt: budget.attempt, max: budget.max_attempts }),
      budget.exhausted ? text("coding.card.budget.exhausted") : "",
    ].filter(Boolean).join(" · ");
    const pastAttempts = budget.prior_attempts?.map(item => {
      const stateWord = panel.stateText(item.state);
      const detail = item.reason || (item.source ? sources[item.source] : "") || "";
      return {
        state: (item.state === "completed" ? "done" : item.state === "cancelled" ? "stopped" : "failed") as "done" | "stopped" | "failed",
        text: text("coding.card.budget.past-line", { attempt: item.attempt, state: stateWord, detail: detail ? " · " + detail : "" }),
      };
    });
    const wrap = el("div");
    wrap.innerHTML = renderTaskAttemptBudget({
      headerText,
      budgetPercent: budget.max_attempts > 0 ? Math.round((budget.attempt / budget.max_attempts) * 100) : 0,
      meterLabel: text("coding.card.budget.meter-label"),
      ...(budget.retry_source && sources[budget.retry_source] ? { retryReasonLabel: sources[budget.retry_source], retryReasonTone: budget.retry_source === "user-requested" ? "info" : "warning" } : {}),
      ...(budget.retry_reason ? { summaryText: budget.retry_reason } : {}),
      ...(pastAttempts?.length ? { pastSummaryLabel: text("coding.card.budget.past-summary", { count: pastAttempts.length }), pastAttempts } : {}),
    });
    row.append(wrap);
  }
  if (child.result) row.append(resultBox(child));
  const failure = failureLine(panel, child);
  if (failure) row.append(failure);
  for (const activity of child.activity || []) row.append(el("p", activity.name + " · " + activity.state));
  if (child.usage) row.append(el("p", text("coding.sub.own-usage", { usage: panel.ports.usageSummary(child.usage) }), "coding-sub-usage"));
  if (child.verdict) {
    const notes = child.verdict.notes || text("coding.sub.verdict.no-notes");
    row.append(el("p", child.verdict.status === "accepted" ? text("coding.sub.verdict.accepted", { notes }) : text("coding.sub.verdict.needs-work", { notes })));
  }
}

function childRow(panel: Panel, id: string, group: SubagentGroup, child: Child, opened: ReadonlySet<string | undefined>) {
  const resultState = child.queued ? text("coding.subtask.phase.queued") : child.state === "completed" && child.verdict ? (child.verdict.status === "accepted" ? text("coding.sub.state.accepted") : text("coding.sub.state.needs-work")) : panel.stateText(child.state);
  const row = el("details"), summary = el("summary", heading(panel, child) + " · " + resultState);
  row.dataset.child = child.subagent_id;
  row.open = opened.has(child.subagent_id);
  const conversation = button(panel, text("coding.subtask.open-result"), () => panel.ports.openConversation(id, group.run_id, child.subagent_id).catch(error => panel.ports.status({ error })));
  conversation.classList.add("mw-btn--ghost"); conversation.dataset.codingChildConversation = child.subagent_id;
  conversation.id = "coding-child-result-" + encodeURIComponent(JSON.stringify([id, group.run_id, child.subagent_id]));
  const { works_in: there } = child;
  row.append(summary, conversation, ...(there ? [button(panel, text("coding.sub.open-there", { plugin: there.title }), () => panel.ports.openThere(there, heading(panel, child)))] : []), assignment(panel, child, opened));
  if (child.state !== "running") row.append(compareToggle(panel, child));
  outcome(panel, row, child);
  offers(panel, row, id, group, child);
  return row;
}

/** UI projections never turn a runtime completion into user acceptance. */
export function subagentGroups(ports: SubagentPorts): SubagentGroups {
  const { q } = ports, region = q("[data-coding-subagents]");
  let key = "", lastGroups: readonly SubagentGroup[] = [], lastId = "";
  const compare: string[] = [], pending = new Set<string>();
  const stateKeys: Readonly<Record<string, string>> = { running: "coding.state.running", completed: "coding.sub.state.completed", failed: "coding.phase.failed", cancelled: "coding.phase.stopped", "reconcile-required": "coding.plan.run.reconcile" };
  const stateText = (state: string) => stateKeys[state] ? text(stateKeys[state]!) : state;
  const panel: Panel = { ports, region, compare, pending, stateText, redraw: () => update(lastId, lastGroups), stale: () => { key = ""; } };
  const update = (id: string, groups: readonly SubagentGroup[]) => {
    lastGroups = groups;
    lastId = id;
    const next = JSON.stringify([id, groups, [...pending], compare]);
    if (key === next) return;
    key = next;
    const opened = new Set([...region.querySelectorAll<HTMLElement>("details[open]")].map(node => node.dataset.child));
    const focused = document.activeElement, focusId = focused instanceof HTMLTextAreaElement && region.contains(focused) ? focused.dataset.feedback : undefined;
    const selection = focusId && focused instanceof HTMLTextAreaElement ? [focused.selectionStart, focused.selectionEnd] as const : null;
    region.replaceChildren();
    region.hidden = !groups.length;
    if (!groups.length) return;
    region.append(el("h3", text("coding.sub.title")), el("p", text("coding.sub.note")));
    const all = groups.flatMap(group => group.children || []);
    for (let index = compare.length - 1; index >= 0; index--) {
      if (!all.some(child => child.subagent_id === compare[index])) compare.splice(index, 1);
    }
    if (compare.length === 2) region.append(compareView(panel, all));
    else if (all.filter(child => child.state !== "running").length > 1) region.append(el("p", text("coding.sub.compare-hint")));
    for (const group of groups) {
      if (group.error) { region.append(el("p", text("coding.sub.unreadable", { reason: group.error }))); continue; }
      if (!group.children.length) { region.append(el("p", text("coding.sub.none"))); continue; }
      for (const child of group.children) region.append(childRow(panel, id, group, child, opened));
    }
    if (!focusId) return;
    const node = [...region.querySelectorAll("textarea")].find(each => each.dataset.feedback === focusId);
    if (!node) return;
    node.focus({ preventScroll: true });
    if (selection) node.setSelectionRange(selection[0], selection[1]);
  };
  return { update };
}

// Merged from browser/subtask-words.ts
/** What each role is called where the page names a round's or a subtask's role. */
export function roleNames(): Record<string, string> {
  return {
    planner: text("coding.role.planner"), reader: text("coding.role.reader"), reviewer: text("coding.role.reviewer"), writers: text("coding.role.writers"),
    builder: text("coding.role.builder"), writer: text("coding.role.writer"), "coding-reviewer": text("coding.role.coding-reviewer"),
    "coding-builder": text("coding.role.coding-builder"),
  };
}

/** Owner-localized names used by the common child conversation; every word has a literal catalog key. */
const words: Readonly<Record<string, (values?: Parameters<typeof text>[1]) => string>> = {
  "action-failed": () => text("coding.subtask.action-failed"),
  "back": () => text("coding.subtask.back"),
  "check": () => text("coding.subtask.check"),
  "children": () => text("coding.subtask.children"),
  "close": () => text("coding.subtask.close"),
  "continue": () => text("coding.subtask.continue"),
  "extend-budget": () => text("coding.card.extend-budget"),
  "budget-exhausted": values => text("coding.card.budget.count", values),
  "continue-note": () => text("coding.subtask.continue-note"),
  "input": () => text("coding.subtask.input"),
  "latest": () => text("coding.subtask.latest"),
  "loading": () => text("coding.subtask.loading"),
  "messages": () => text("coding.subtask.messages"),
  "notice.peer-update": () => text("coding.subtask.notice.peer-update"),
  "notice.subagent-input": () => text("coding.subtask.notice.subagent-input"),
  "notice.task-unavailable": () => text("coding.subtask.notice.task-unavailable"),
  "parent": () => text("coding.subtask.parent"),
  "phase.awaiting-input": () => text("coding.subtask.phase.awaiting-input"),
  "phase.awaiting-review": () => text("coding.subtask.phase.awaiting-review"),
  "phase.cancelled": () => text("coding.subtask.phase.cancelled"),
  "phase.compacting": () => text("coding.subtask.phase.compacting"),
  "phase.completed": () => text("coding.subtask.phase.completed"),
  "phase.failed": () => text("coding.subtask.phase.failed"),
  "phase.paused": () => text("coding.subtask.phase.paused"),
  "phase.pausing": () => text("coding.subtask.phase.pausing"),
  "phase.reconcile-required": () => text("coding.subtask.phase.reconcile-required"),
  "phase.queued": () => text("coding.subtask.phase.queued"),
  "phase.running": () => text("coding.subtask.phase.running"),
  "phase.starting": () => text("coding.subtask.phase.starting"),
  "phase.stopped": () => text("coding.subtask.phase.stopped"),
  "process": () => text("coding.subtask.process"),
  "read-failed": () => text("coding.subtask.read-failed"),
  "receipt.applied": () => text("coding.subtask.receipt.applied"),
  "receipt.read": () => text("coding.subtask.receipt.read"),
  "receipt.received": () => text("coding.subtask.receipt.received"),
  "receipt.unread": () => text("coding.subtask.receipt.unread"),
  "receipt.withdrawn": () => text("coding.subtask.receipt.withdrawn"),
  "reconcile": () => text("coding.subtask.reconcile"),
  "retry": () => text("coding.subtask.retry"),
  "stop": () => text("coding.subtask.stop"),
  "unavailable": () => text("coding.subtask.unavailable"),
  "unknown": () => text("coding.subtask.unknown"),
  "unread": () => text("coding.subtask.unread"),
  "working": () => text("coding.subtask.working"),
  "answer-needed": () => text("coding.subtask.answer-needed"),
  "draft-unsaved": () => text("coding.subtask.draft-unsaved"),
  "answer-accepted": () => text("coding.subtask.answer-accepted"),
  "approvals": () => text("coding.subtask.approvals"),
};
export const subtaskWord: typeof text = (key, values) => words[key]!(values);
export const subtaskDescription = (task: string | undefined): string => task || text("coding.subtask.notice.task-unavailable");

// Merged from browser/subtask-conversation.ts
const subtaskSay = subtaskWord;
const labels = (): MwSubtaskConversationLabels => ({ back: subtaskSay("back"), close: subtaskSay("close"), loading: subtaskSay("loading"), readFailed: subtaskSay("read-failed"), retry: subtaskSay("retry"), latest: subtaskSay("latest"), messages: subtaskSay("messages"), children: subtaskSay("children"), unread: subtaskSay("unread"), working: subtaskSay("working"), actionFailed: subtaskSay("action-failed"), unknown: subtaskSay("unknown"), check: subtaskSay("check") });
const pathOf = (target: string) => {
  const [session, run, child] = (JSON.parse(target) as string[]).map(encodeURIComponent);
  return `/sessions/${session}/runs/${run}/subagents/${child}/conversation`;
};

/** Which subtask's conversation is on show: the session and round that handed it out, and the subtask. */
export interface SubtaskAddress { readonly session: string; readonly run: string; readonly child: string }
export interface SubtaskRecord {
  /** Shows a subtask's conversation, or none; the same one goes on as it is. */
  show(address: SubtaskAddress | null): void;
}

/** The shared subtask conversation inside one of the conversation's record tabs (91-4): its steps, what it writes and its approvals. While it is on show the workbench bar's words go to it alone; the conversation has the bar again once it leaves. */
export function subtaskRecord(host: CodingHost, lifetime: Lifetime, content: HTMLElement, leave: () => void): SubtaskRecord {
  const questions = createSubtaskQuestions({
    drafts: host.drafts, interaction: host.interaction, text: subtaskSay,
    render: (question: AgentPendingQuestion & { view?: InteractionQuestionView }) => question.view && renderInteractionQuestion(question.view),
  });
  const names = roleNames();
  const present = (target: string, conversation: AgentSubagentConversation) => ({
    conversation: Object.hasOwn(names, conversation.child.role_id)
      ? { ...conversation, child: { ...conversation.child, role_name: names[conversation.child.role_id] } }
      : conversation,
    parent: { target: "", title: subtaskSay("parent") },
    get details() { return [...questions.remember(target, JSON.stringify(conversation.child.child_run), conversation.questions), ...(conversation.approvals.length ? [{ id: "approvals:" + JSON.stringify(conversation.approvals), title: subtaskSay("approvals"), content: { text: "" }, expanded: true }] : [])]; },
  });
  const composerLabels = { ...codingComposerLabels(t.text, /Mac/i.test(navigator.platform)), input: subtaskSay("input") };
  const source = createAgentSubtaskSource({
    drafts: host.drafts, labels: composerLabels, text: subtaskSay,
    read: async (target, signal) => present(target, await hostRequest<AgentSubagentConversation>(host, lifetime, pathOf(target), { signal })),
    async wait(target, since, signal) {
      const { version, view } = await hostRequest<{ version: string; view: AgentSubagentConversation }>(host, lifetime,
        pathOf(target) + "/live?" + new URLSearchParams(since ? { since } : {}), { signal });
      return { version, snapshot: present(target, view) };
    },
    command: (target, command, signal) => hostRequest<AgentSubagentRequestResult>(host, lifetime, pathOf(target), { method: "POST", signal,
      body: command.kind === "send" || command.kind === "continue" ? { ...command, original_input: { input_id: command.request_id, text: command.text, use: "supplement" } } : command }),
    check: (target, requestId, signal) => hostRequest<AgentSubagentRequestResult>(host, lifetime, pathOf(target) + "/request?request_id=" + encodeURIComponent(requestId), { signal }),
  });
  const handle = createSubtaskConversation(content, { get labels() { return labels(); }, source, mountDetail: (element, view, detail, submit) => {
    if (!detail.id.startsWith("approvals:")) return questions.mount(element, view, detail, submit);
    const run = JSON.parse(view.binding) as { run_id: string }, controller = new AbortController();
    void Promise.resolve(host.showReviews?.(element, [{ run_id: run.run_id }], null, null, { limit: 0 }, { lifetime, signal: controller.signal })).catch(() => {
      if (!controller.signal.aborted) element.textContent = subtaskSay("read-failed");
    });
    return { destroy: () => controller.abort() };
  }, onBack: leave, onClose: leave, input: "bar" });
  let shown = "", openTicket = 0;
  const open = () => {
    if (!shown || !lifetime.visible) return;
    const ticket = ++openTicket;
    delete content.dataset.subtaskLive;
    void handle.open(shown).finally(() => { if (lifetime.alive && ticket === openTicket) content.dataset.subtaskLive = "ready"; });
  };
  const stop = () => { openTicket++; delete content.dataset.subtaskLive; handle.close(); };
  lifetime.whenVisible(() => { open(); return stop; });
  lifetime.own(() => handle.destroy());
  return {
    show(address) {
      const next = address ? JSON.stringify([address.session, address.run, address.child]) : "";
      if (next === shown) return;
      if (shown) stop();
      shown = next;
      content.hidden = !next;
      open();
    },
  };
}
