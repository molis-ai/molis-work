import type { AgentBoardChange } from "@molis-ai/molis-work-contracts/services/agent-host";
import { searchRevisionOf } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientScope } from "@molis-ai/molis-work-contracts/platform/ui";
import { compareTexts, DIFF_SIGN } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml, format, icon, listArg, renderAttrs, renderButton, renderCheckbox, renderTaskMark, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { plainMarkdown } from "@molis-ai/molis-work-plugin-sdk/html-text";
import { changePlan, liveSteps, openQuestions, settledAnswer, type CodingPlanChange, type CodingPlanQuestion, type CodingPlanStep } from "../plan-content.js";
import type { CodingPlanCodeView, CodingPlanView } from "../routes-plan.js";
import type { PlanEntry, StepNode } from "./dom.js";

/** The plan as the page has it now, and what is happening with it. Told by the conversation, whichever of the two places draws it. */
export interface PlanPicture {
  readonly plan: CodingPlanView;
  /**
   * `open`: the person can change it and run it. `revising`: the AI is writing it again. `queued`: it starts once other work is over.
   * `running`, `stopped`, `done`: a round runs it, or ran it. `away`: it was written on another device. `past`: another plan took its place.
   */
  readonly stand: "open" | "revising" | "queued" | "running" | "stopped" | "done" | "away" | "past";
  /** Its steps as the board has them, once a round runs it. */
  readonly board?: NonNullable<PlanEntry["board"]>;
  /** Something else is under way in the conversation: nothing new can be started. */
  readonly busy: boolean;
  /** A document can be made here. */
  readonly documents: boolean;
}

export interface PlanPorts {
  readonly scope: Pick<UiClientScope, "alive" | "signal">;
  /** One change to the plan; answers the plan as it is then. */
  readonly edit: (plan: CodingPlanView, change: CodingPlanChange) => Promise<Pick<CodingPlanView, "revision" | "content">>;
  readonly code: (plan: CodingPlanView) => Promise<Readonly<Record<string, readonly CodingPlanCodeView[]>>>;
  /** Starts the round that runs it, or the one that writes it again. */
  readonly run: (revision: number) => Promise<unknown>;
  readonly revise: (revision: number) => Promise<unknown>;
  /** One change to the board its steps stand on. */
  readonly change: (change: AgentBoardChange) => Promise<unknown>;
  /** The work goes on: where it stopped, or after something the person settled. */
  readonly goOn: () => Promise<unknown>;
  readonly stop: () => void;
  /** Tells the AI something about a step while the plan is under way. */
  readonly say: (step: string, words: string) => Promise<unknown>;
  /** Opens the record of a step, by its cell on the board. */
  readonly openStep: (task: string) => void;
  readonly saveDocument: (plan: CodingPlanView, document: { readonly title: string; readonly body: string; readonly of: string }) => void;
  readonly openDocument: (document: NonNullable<CodingPlanView["document"]>) => void;
  readonly failed: (error: unknown) => void;
}

export interface PlanPage {
  /** `null`: the conversation has no plan. `undefined`: not known yet. */
  show(picture: PlanPicture | null | undefined): void;
  /** The page is on show again: the code may have changed meanwhile, and is read anew. */
  again(): void;
  /** What is still being typed is saved now. */
  flush(): Promise<void>;
}

/** One row of the page: a step of the plan, one the person added while it ran, or both once it runs. */
interface Row { readonly id: string; readonly title: string; readonly step?: CodingPlanStep; readonly node?: StepNode; readonly off: boolean }

const press = (act: string, label: string, options: { value?: string; variant?: "primary" | "secondary" | "ghost"; disabled?: boolean; size?: "sm" } = {}) =>
  renderButton({ label, variant: options.variant ?? "secondary", ...(options.size ? { size: options.size } : {}), ...(options.disabled ? { disabled: true } : {}), attrs: { "data-plan": act, ...(options.value === undefined ? {} : { "data-value": options.value }) } });
const quiet = (act: string, value: string, label: string, disabled = false) => `<button type="button" class="coding-plan-quiet"${renderAttrs({ "data-plan": act, "data-value": value, disabled })}>${escapeHtml(label)}</button>`;

const STATES = { checking: "coding.board.state.unknown-outcome", done: "coding.plan.state.done", failed: "coding.plan.state.failed", running: "coding.plan.state.running", waiting: "coding.plan.state.waiting", skipped: "coding.plan.skipped", queued: "coding.plan.state.queued" } as const;
/** The mark of a step while the plan is under way. */
function markOf(node: StepNode) {
  const state: keyof typeof STATES = node.unknown_outcome ? "checking" : node.state === "succeeded" ? "done" : node.state === "failed" ? "failed" : node.state === "running" ? "running" : node.state === "blocked" || node.state === "waiting" ? "waiting" : node.state === "cancelled" ? "skipped" : "queued";
  return { state, label: uiText.text(STATES[state]) };
}

/** Steps as they read: a plan's own order, with what the person added while it ran where it stands on the board. */
function rowsOf({ plan: { content }, board }: Pick<PlanPicture, "plan" | "board">): Row[] {
  if (!board) return content.steps.map(step => ({ id: step.id, title: step.title, step, off: step.skipped === true }));
  const steps = new Map(content.steps.map(step => [step.id, step])), asks = new Set(content.steps.flatMap(step => step.questions ?? []).map(({ id }) => id));
  const rows = board.nodes.filter(node => !asks.has(node.id) && !node.scope_removed).map((node): Row => ({ id: node.id, title: node.title ?? steps.get(node.id)?.title ?? node.id, step: steps.get(node.id), node, off: node.state === "cancelled" }));
  // What the person left out before it ran stands on no board: it keeps its place after the step it followed.
  content.steps.forEach((step, index) => {
    if (!step.skipped) return;
    const before = content.steps[index - 1], at = before ? rows.findIndex(row => row.id === before.id) + 1 : 0;
    rows.splice(at || (before ? rows.length : 0), 0, { id: step.id, title: step.title, step, off: true });
  });
  return rows;
}

/** What was last reported of a step by whoever works on it, and what the person last said of it, in their own words. */
const lastReport = (node: StepNode | undefined) => [...node?.reports ?? []].reverse().find(report => report.by?.kind !== "person")?.note;
const lastSaid = (node: StepNode | undefined) => [...node?.reports ?? []].reverse().find(report => report.words)?.words;
/** A question of a step is reached and nobody has answered it: the work stands still there. */
const asksNow = (node: StepNode | undefined) => Boolean(node && !["not-started", "succeeded", "cancelled"].includes(node.state));
const fileLine = (step: CodingPlanStep) => format.list.text([...new Set((step.code ?? []).map(({ path }) => path))]);

/** Words of a plan inside Markdown, on one line: what they hold is never read as its marks. */
const plain = (text: string) => plainMarkdown(text.replace(/\s*\n\s*/gu, " "));
/**
 * The plan as a document: what it says now, what was decided and the steps, those done ticked. No code and no notes go with it. `of` stands
 * for what it was made of, so that a plan changed since can be saved again.
 */
export function planDocument(picture: Pick<PlanPicture, "plan" | "board">): { body: string; of: string } {
  const { title, summary } = picture.plan.content, rows = rowsOf(picture), live = rows.filter(row => !row.off), left = rows.filter(row => row.off).map(row => row.title);
  const steps = live.map(({ title: name, step, node }) => ({ title: name, done: node?.state === "succeeded" && !node.unknown_outcome, under: [step ? step.acceptance : node?.inserted?.acceptance, step && fileLine(step)].filter((line): line is string => Boolean(line)) }));
  const decided = live.flatMap(({ step }) => step?.questions ?? []).map(ask => { const settled = settledAnswer(ask);
    return [ask.text, lastSaid(picture.board?.nodes.find(node => node.id === ask.id)) ?? (settled?.detail ? uiText.text("common.punctuation.label-value", { label: settled.text, value: settled.detail }) : settled?.text)] as const; });
  const part = (name: string, lines: readonly string[]) => lines.length ? [`## ${name}`, lines.join("\n")] : [];
  return { body: [summary && plain(summary), ...part(uiText.text("coding.plan.document.decided"), decided.map(([asked, answer]) => `- **${plain(asked)}** ${plain(answer ?? uiText.text("coding.plan.undecided"))}`)),
    ...part(uiText.text("coding.plan.document.steps"), steps.map(({ title: name, done, under }) => [`- [${done ? "x" : " "}] ${plain(name)}`, ...under.map(line => `  ${plain(line)}`)].join("  \n"))),
    ...part(uiText.text("coding.plan.document.left"), left.map(name => `- ${plain(name)}`)), uiText.text("coding.plan.document.from", { at: format.date(new Date().toISOString(), "datetime") })].filter(Boolean).join("\n\n"),
  of: searchRevisionOf([JSON.stringify([title, summary, steps, left, decided])]) };
}

export function planPage(place: HTMLElement, ports: PlanPorts): PlanPage {
  let picture: PlanPicture | null | undefined, opened = "", naming = "", adding = false, busy = false, sketch: { readonly run: string; code?: Awaited<ReturnType<PlanPorts["code"]>>; asked?: true | undefined } | undefined;
  /** What is being typed, by field, until it is saved; and the order it is saved in. */
  const typed = new Map<string, string>(), timers = new Map<string, () => void>();
  /** The board's questions the person is answering, by question: an option, or their own words. */
  const picked = new Map<string, string>();
  let saving: Promise<void> = Promise.resolve(), drawn = "", writing = false;

  const plan = () => picture!.plan;
  const open = () => picture?.stand === "open";
  /** While a round runs it or after one stopped, what nobody has begun can still be changed, on the board. */
  const going = () => picture?.stand === "running" || picture?.stand === "stopped";
  const cell = (id: string) => `plan-${picture!.board!.plan}.${id}`;
  const valueOf = (field: string, kept: string | undefined) => typed.get(field) ?? kept ?? "";

  // ── What is drawn ──

  const field = (name: string, value: string, options: { label: string; placeholder?: string; quiet?: boolean; disabled?: boolean }) =>
    `<textarea class="${options.quiet ? "coding-plan-line" : "mw-textarea coding-plan-note"}" rows="1"${renderAttrs({ "data-plan-field": name, "aria-label": options.label, placeholder: options.placeholder, disabled: options.disabled })}>${escapeHtml(value)}</textarea>`;

  /** A question the person can answer: before it runs it is only kept, on the board it is theirs to hand in. */
  function question(ask: CodingPlanQuestion, node: StepNode | undefined): string {
    const settled = settledAnswer(ask), waits = Boolean(node && node.state !== "succeeded" && node.state !== "cancelled" && going());
    if (!open() && !waits) {
      // What they answered on the board is its own report; before that, what the plan was run with.
      const answer = lastSaid(node) ?? settled?.text;
      return `<p class="coding-plan-said"><span>${escapeHtml(ask.text)}</span> ${escapeHtml(answer ?? uiText.text("coding.plan.undecided"))}</p>`;
    }
    const answer = ask.answer, kept = picked.get(ask.id) ?? (!answer ? open() && ask.recommended !== undefined ? String(ask.recommended) : ask.options.length ? "" : "own" : "words" in answer ? "own" : String(answer.option));
    const own = `own:${ask.id}`, text = valueOf(own, answer && "words" in answer ? answer.words : undefined);
    const option = (value: string, label: string, detail = "", recommended = false) => `<label><input type="radio" class="mw-radio" name="plan-${escapeHtml(ask.id)}"${renderAttrs({ value, checked: kept === value, disabled: busy, "data-plan-pick": ask.id })}><b>${escapeHtml(label)}${
      recommended ? `<em>${escapeHtml(uiText.text("common.interaction.recommended"))}</em>` : ""}</b>${detail ? `<small>${escapeHtml(detail)}</small>` : ""}</label>`;
    const options = ask.options.length ? [...ask.options.map((one, index) => option(String(index), one.label, one.detail, ask.recommended === index)), option("own", uiText.text("coding.plan.own-answer"))].join("") : "";
    return `<section class="coding-plan-ask" data-plan-ask="${escapeHtml(ask.id)}"><h4 id="plan-${escapeHtml(ask.id)}">${escapeHtml(ask.text)}</h4>${ask.why ? `<p>${escapeHtml(ask.why)}</p>` : ""}${
      options ? `<div class="coding-plan-options" role="radiogroup" aria-labelledby="plan-${escapeHtml(ask.id)}">${options}</div>` : ""}${
      kept === "own" ? field(own, text, { label: uiText.text("coding.plan.own-answer"), placeholder: uiText.text("coding.plan.own-hint") }) : ""}${
      waits ? `<div class="coding-plan-acts">${press("settle", uiText.text("coding.plan.settle"), { value: ask.id, variant: "primary", size: "sm", disabled: busy || (kept === "own" ? !text.trim() : kept === "") })}</div>` : ""}</section>`;
  }

  /** What stopped a step and is the person's to settle, with the ways on. */
  function halt(row: Row): string {
    const { node } = row;
    if (!node || !going() || row.off) return "";
    const note = lastReport(node) ?? "";
    const box = (title: string, why: string, acts: string, more = "") => `<section class="coding-plan-ask"><h4>${escapeHtml(title)}</h4>${why ? `<p>${escapeHtml(why)}</p>` : ""}${more}<div class="coding-plan-acts">${acts}</div></section>`;
    if (node.unknown_outcome) return box(uiText.text("coding.plan.unknown-title"), uiText.text("coding.plan.unknown-why"), press("confirm-done", uiText.text("coding.board.reconcile-confirm"), { value: row.id, size: "sm", disabled: busy }) + press("rerun", uiText.text("coding.plan.rerun"), { value: row.id, size: "sm", disabled: busy }));
    if (node.state === "failed") return box(uiText.text("coding.plan.failed-title"), note, press("rerun", uiText.text("coding.plan.keep-fixing"), { value: row.id, size: "sm", disabled: busy }) + press("pass", uiText.text("coding.board.pass-over"), { value: row.id, size: "sm", disabled: busy }));
    if (node.state === "blocked") return box(uiText.text("coding.plan.blocked-title"), note, press("unblock", uiText.text("coding.board.decide-ok"), { value: row.id, size: "sm", variant: "primary", disabled: busy }),
      field(`decide:${row.id}`, valueOf(`decide:${row.id}`, undefined), { label: uiText.text("coding.board.decide"), placeholder: uiText.text("coding.plan.decide-hint") }));
    return "";
  }

  function codeOf(step: CodingPlanStep): string {
    if (!picture!.plan.local) return `<p class="coding-plan-low">${escapeHtml(uiText.text("coding.plan.code-away"))}</p>`;
    const read = sketch?.code?.[step.id];
    return (step.code ?? []).map((at, index) => {
      const now = read?.[index], range = at.from ? at.to && at.to !== at.from ? uiText.text("coding.plan.lines", { from: at.from, to: at.to }) : uiText.text("coding.plan.line", { from: at.from }) : now?.state === "missing" ? uiText.text("coding.plan.new-file") : "";
      const lines = now?.lines ?? [], rows = at.instead === undefined ? lines.map(text => ({ kind: "equal", text })) : compareTexts(lines.join("\n"), at.instead).ops.map(op => ({ kind: op.kind, text: op.line.text }));
      const said = now?.state === "unread" ? uiText.text("coding.plan.code-unread") : now?.state === "changed" ? uiText.text("coding.plan.code-changed") : "";
      return `<div class="coding-plan-code"><p>${[escapeHtml(at.path), escapeHtml(range), at.instead ? escapeHtml(uiText.text("coding.plan.sketch")) : "", escapeHtml(said)].filter(Boolean).join(" · ")}</p>${
        rows.length && now?.state !== "unread" ? `<pre tabindex="0"><code>${rows.map(row => `<span data-kind="${row.kind}"><i aria-hidden="true">${DIFF_SIGN[row.kind as keyof typeof DIFF_SIGN]}</i>${escapeHtml(row.text)}\n</span>`).join("")}</code></pre>` : ""}</div>`;
    }).join("");
  }

  /** What opens under a step: when it is done, the code it touches, and what the person can write and change there. */
  function inside(row: Row, index: number, rows: readonly Row[]): string {
    const { step, node, id } = row, edits = open(), unbegun = going() && node && ["not-started", "ready"].includes(node.state);
    const line = (name: string, html: string) => `<dt>${escapeHtml(name)}</dt><dd>${html}</dd>`;
    const acceptance = step ? step.acceptance : node?.inserted?.acceptance, was = step?.revised?.was;
    const done = edits ? field(`acceptance:${id}`, valueOf(`acceptance:${id}`, acceptance), { label: uiText.text("coding.plan.acceptance"), placeholder: uiText.text("coding.plan.acceptance-hint"), quiet: true }) : escapeHtml(acceptance ?? uiText.text("coding.plan.acceptance-none"));
    const note = edits ? field(`note:${id}`, valueOf(`note:${id}`, step?.note), { label: uiText.text("coding.plan.note"), placeholder: uiText.text("coding.plan.note-hint") })
      : unbegun ? field(`say:${id}`, valueOf(`say:${id}`, undefined), { label: uiText.text("coding.plan.say"), placeholder: uiText.text("coding.plan.say-hint") }) : "";
    const acts = edits && !row.off ? [quiet("name", id, uiText.text("coding.plan.edit-text")), quiet("up", id, uiText.text("coding.plan.move-up"), index === 0), quiet("down", id, uiText.text("coding.plan.move-down"), index === rows.length - 1)]
      : unbegun ? [quiet("name", id, uiText.text("coding.plan.edit-text")), quiet("skip", id, uiText.text("coding.board.skip")), `<span>${escapeHtml(uiText.text("coding.plan.skip-final"))}</span>`] : [];
    return `<dl class="coding-plan-inside">${line(uiText.text("coding.plan.acceptance"), `${was?.acceptance && open() ? `<s>${escapeHtml(was.acceptance)}</s>` : ""}${done}`)}${
      step?.code?.length ? line(uiText.text("coding.plan.code"), codeOf(step)) : ""}${
      note || acts.length ? line(uiText.text(unbegun ? "coding.plan.say" : "coding.plan.note"), note + (acts.length ? `<div class="coding-plan-quiets">${acts.join("")}</div>` : "")) : ""}</dl>`;
  }

  function stepRow(row: Row, index: number, rows: readonly Row[]): string {
    const { id, step, node, off } = row, edits = open(), shown = opened === id, revised = open() ? step?.revised : undefined, asked = going() && step?.questions?.some(ask => asksNow(picture!.board?.nodes.find(one => one.id === ask.id))), mark = node && !off ? markOf(asked && !node.unknown_outcome ? { ...node, state: "blocked" } : node) : undefined;
    const box = mark ? renderTaskMark({ state: mark.state, label: mark.label, plain: true }) : picture!.board || picture!.stand === "away" || picture!.stand === "past" ? "" : renderCheckbox({ checked: !off, disabled: !edits || busy, attrs: { "data-plan-skip": id, "aria-label": uiText.text("coding.plan.do-step", { step: row.title }) } });
    const files = step ? fileLine(step) : "", under = files || (step?.by || node?.inserted ? uiText.text("coding.plan.by-you") : ""), opens = Boolean(node && !off && (node.state === "running" || node.state === "waiting" || node.reports.some(report => report.by?.kind !== "handover" && report.by?.kind !== "person")));
    const stale = open() && sketch?.code?.[id]?.some(at => at.state === "changed");
    const said = off ? uiText.text("coding.plan.skipped") : revised?.added ? uiText.text("coding.plan.added") : revised?.was ? uiText.text("coding.plan.changed") : stale ? uiText.text("coding.plan.code-changed") : mark && ["checking", "failed", "waiting"].includes(mark.state) ? mark.label : "";
    const title = naming === id ? `<input class="mw-input coding-plan-name" data-plan-name="${escapeHtml(id)}" value="${escapeHtml(valueOf(`title:${id}`, row.title))}" aria-label="${escapeHtml(uiText.text("coding.plan.step"))}" autocomplete="off">`
      : `<button type="button" class="coding-plan-title"${renderAttrs({ "data-plan": opens ? "record" : "open", "data-value": id, "aria-expanded": opens ? undefined : String(shown) })}><b>${escapeHtml(row.title)}</b>${under ? `<small>${escapeHtml(under)}</small>` : ""}</button>`;
    const asks = off ? "" : (step?.questions ?? []).map(ask => question(ask, picture!.board?.nodes.find(one => one.id === ask.id))).join("");
    const note = step?.note && !shown && edits ? `<p class="coding-plan-said"><span>${escapeHtml(uiText.text("coding.plan.your-note"))}</span> ${escapeHtml(step.note)}</p>` : "";
    const reply = revised?.note || revised?.reply ? `<div class="coding-plan-reply">${revised.note ? `<p class="coding-plan-said"><span>${escapeHtml(uiText.text("coding.plan.your-note"))}</span> ${escapeHtml(revised.note)}</p>` : ""}${revised.reply ? `<p class="coding-plan-said"><span>${escapeHtml(uiText.text("coding.plan.its-reply"))}</span> ${escapeHtml(revised.reply)}</p>` : ""}</div>` : "";
    return `<li class="coding-plan-step" data-plan-step="${escapeHtml(id)}"${off ? " data-off" : ""}><div class="coding-plan-row"><span class="coding-plan-box">${box}</span><span class="coding-plan-number">${index + 1}</span>${title}<span class="coding-plan-tag"${revised && !off ? " data-new" : ""}>${escapeHtml(said)}</span></div>${
      [halt(row), asks, reply, note, shown && !opens ? inside(row, index, rows) : ""].filter(Boolean).map(html => `<div class="coding-plan-under">${html}</div>`).join("")}</li>`;
  }

  /** The line under the plan's name: what it is waiting for, or what became of it. */
  function standing(rows: readonly Row[]): string {
    const { stand, plan: { content } } = picture!;
    if (stand === "revising") return escapeHtml(uiText.text("coding.plan.revising"));
    if (stand === "past") return escapeHtml(uiText.text("coding.plan.past"));
    if (stand === "queued") return escapeHtml(uiText.text("coding.plan.queued"));
    if (stand === "done") return escapeHtml(uiText.text("coding.plan.done"));
    const changed = open() ? rows.flatMap((row, index) => row.step?.revised?.was || row.step?.revised?.added ? [String(index + 1)] : []) : [];
    const stale = open() ? [...new Set(content.steps.flatMap(step => (sketch?.code?.[step.id] ?? []).flatMap(at => at.state === "changed" && !step.skipped ? [at.path] : [])))] : [];
    return [changed.length ? escapeHtml(uiText.text("coding.plan.revised-steps", { steps: listArg(changed) })) : "", open() && content.removed?.length ? escapeHtml(uiText.text("coding.plan.removed-steps", { steps: listArg(content.removed.map(title => uiText.text("common.punctuation.quoted", { value: title }))) })) : "",
      stale.length ? `${escapeHtml(uiText.text("coding.plan.code-moved", { files: listArg(stale) }))} ${press("again", uiText.text("coding.plan.again"), { size: "sm", disabled: busy || picture!.busy })}` : ""].filter(Boolean).join(" ");
  }

  /** The one thing to press, and what it comes to. */
  function foot(rows: readonly Row[]): string {
    const { stand, plan: { content }, busy: occupied } = picture!, note = (html: string) => html ? `<p>${html}</p>` : "", bar = (html: string) => `<footer class="coding-plan-foot">${html}</footer>`;
    if (stand === "away") return bar(note(escapeHtml(uiText.text("coding.plan.away"))));
    if (stand === "revising") return bar(press("stop", uiText.text("coding.plan.stop")));
    if (stand === "past" || stand === "done" || stand === "queued") return "";
    if (stand === "running" || stand === "stopped") {
      const waits = rows.findIndex(row => !row.off && row.node && (row.node.unknown_outcome || ["failed", "blocked"].includes(row.node.state) || row.node.state !== "succeeded" && (row.step?.questions ?? []).some(ask => picture!.board!.nodes.some(node => node.id === ask.id && !["succeeded", "cancelled"].includes(node.state)))));
      const left = rows.filter(row => !row.off && row.node && (row.node.state !== "succeeded" || row.node.unknown_outcome)).length;
      if (stand === "running") return bar(note(escapeHtml(uiText.text("coding.plan.still-open"))));
      return bar(waits >= 0 ? note(escapeHtml(uiText.text("coding.plan.waits-at", { step: waits + 1 }))) : left ? press("go-on", uiText.text("coding.plan.go-on", { count: left }), { variant: "primary", disabled: busy || occupied }) + note(escapeHtml(uiText.text("coding.plan.still-open"))) : "");
    }
    const live = liveSteps(content).length, notes = content.steps.filter(step => valueOf(`note:${step.id}`, step.note).trim()).length, asks = openQuestions(content), unsaid = liveSteps(content).flatMap(step => step.questions ?? []).filter(ask => !ask.answer).length;
    const at = asks.length ? rows.findIndex(row => row.step?.questions?.some(ask => ask.id === asks[0]!.id)) + 1 : 0, run = (variant: "primary" | "secondary") => press("run", uiText.text("coding.plan.run", { count: live }), { variant, disabled: !live || busy || occupied });
    const why = !live ? escapeHtml(uiText.text("coding.plan.none-left")) : occupied ? escapeHtml(uiText.text("coding.plan.busy")) : notes ? escapeHtml(uiText.text("coding.plan.notes-count", { count: notes })) : asks.length ? escapeHtml(uiText.text("coding.plan.will-ask", { count: asks.length, step: at })) : unsaid ? escapeHtml(uiText.text("coding.plan.as-recommended", { count: unsaid })) : "";
    return bar((notes ? press("revise", uiText.text("coding.plan.revise"), { variant: "primary", disabled: busy || occupied }) + run("secondary") : run("primary")) + note(why));
  }

  function documentButtons(): string {
    const { plan: { document }, stand, documents } = picture!;
    if (stand === "revising" || stand === "past" || !documents && !document) return "";
    const again = document && document.of !== planDocument(picture!).of;
    return (document ? press("open-document", uiText.text("coding.plan.open-document"), { variant: "ghost", size: "sm" }) : "") + (documents && (!document || again) ? press("save-document", uiText.text(document ? "coding.plan.save-again" : "coding.plan.save-document"), { variant: "ghost", size: "sm" }) : "");
  }

  function html(): string {
    if (picture === undefined) return "";
    if (!picture) return `<p class="mw-tasks__notice">${escapeHtml(uiText.text("coding.plan.none"))}</p>`;
    const { content } = picture.plan, rows = rowsOf(picture), says = standing(rows), adds = open() || going();
    return `<article class="coding-plan-page" data-stand="${picture.stand}"${busy ? ' aria-busy="true"' : ""}><header><h2>${escapeHtml(content.title)}</h2><div class="coding-plan-docs">${documentButtons()}</div>${content.summary ? `<p class="coding-plan-summary">${escapeHtml(content.summary)}</p>` : ""}${says ? `<p class="coding-plan-standing" role="status">${says}</p>` : ""}</header>
      <ol class="coding-plan-steps">${rows.map(stepRow).join("")}</ol>${adds ? `<div class="coding-plan-add">${adding ? `<input class="mw-input" data-plan-add value="${escapeHtml(typed.get("add") ?? "")}" placeholder="${escapeHtml(uiText.text("coding.plan.add-hint"))}" aria-label="${escapeHtml(uiText.text("coding.plan.add-step"))}" autocomplete="off">`
        : `<button type="button" class="coding-plan-quiet" data-plan="add">${icon("plus")}${escapeHtml(uiText.text("coding.plan.add-step"))}</button>`}</div>` : ""}${foot(rows)}</article>`;
  }

  /** Drawn anew, the keyboard stays where it was and nothing being typed is lost. */
  function draw(to?: string) {
    if (writing) return;
    const next = html();
    if (next === drawn && !to) return;
    const held = document.activeElement instanceof HTMLElement && place.contains(document.activeElement) ? document.activeElement : undefined, key = to ?? (held && selector(held));
    const field = held instanceof HTMLTextAreaElement || held instanceof HTMLInputElement && !["checkbox", "radio"].includes(held.type) ? { start: held.selectionStart, end: held.selectionEnd } : undefined;
    drawn = next;
    place.innerHTML = next;
    for (const area of place.querySelectorAll("textarea")) window.molisFit?.(area);
    const back = key ? place.querySelector<HTMLElement>(key) : null;
    back?.focus({ preventScroll: true });
    if (back && field && !to && (back instanceof HTMLTextAreaElement || back instanceof HTMLInputElement)) back.setSelectionRange(field.start, field.end);
  }
  const selector = (node: HTMLElement): string | undefined => {
    const { planField, plan: act, value, planSkip, planName, planAdd, planPick } = node.dataset;
    if (planPick !== undefined) return `[data-plan-pick="${CSS.escape(planPick)}"][value="${CSS.escape((node as HTMLInputElement).value)}"]`;
    return planField !== undefined ? `[data-plan-field="${CSS.escape(planField)}"]` : planSkip !== undefined ? `[data-plan-skip="${CSS.escape(planSkip)}"]` : planName !== undefined ? "[data-plan-name]" : planAdd !== undefined ? "[data-plan-add]"
      : act !== undefined ? `[data-plan="${CSS.escape(act)}"]${value === undefined ? "" : `[data-value="${CSS.escape(value)}"]`}` : undefined;
  };
  const title = (id: string) => `[data-plan-step="${CSS.escape(id)}"] .coding-plan-title`;

  // ── What is changed ──

  /** The change stands on the page at once and goes out after those before it. Refused, the plan is as it was told last. */
  function edit(change: CodingPlanChange, to?: string) {
    const was = picture!;
    try { picture = { ...was, plan: { ...was.plan, content: changePlan(was.plan.content, change) } }; } catch (error) { ports.failed(error); return; }
    draw(to);
    saving = saving.then(async () => {
      const asked = was.plan.source.run_id, next = await ports.edit(was.plan, change);
      if (picture?.plan.source.run_id === asked) picture = { ...picture, plan: { ...picture.plan, revision: Math.max(picture.plan.revision, next.revision) } };
    }).catch(error => { if (ports.scope.alive) { ports.failed(error); if (picture?.plan.source.run_id === was.plan.source.run_id) picture = { ...picture, plan: was.plan }; draw(); } });
  }
  /** What a field holds goes out as the change it stands for. */
  function save(name: string) {
    timers.get(name)?.();
    timers.delete(name);
    const text = typed.get(name), at = name.indexOf(":"), kind = name.slice(0, at), id = name.slice(at + 1);
    if (text === undefined || !open()) return;
    const step = plan().content.steps.find(one => one.id === id);
    if (kind === "note" || kind === "acceptance") { typed.delete(name); if (step && (step[kind] ?? "") !== text.trim()) edit({ kind, step: id, text }); }
    if (kind === "own" && text.trim()) { typed.delete(name); edit({ kind: "answer", question: id, answer: { words: text } }); }
  }
  const flush = async () => { for (const name of [...typed.keys()]) save(name); await saving; };

  /** One press that reaches beyond the plan itself: nothing else is pressed until it is answered. */
  async function during(work: () => Promise<unknown>) {
    if (busy) return;
    busy = true;
    draw();
    try { await flush(); await work(); } catch (error) { if (ports.scope.alive) ports.failed(error); } finally { busy = false; if (ports.scope.alive) draw(); }
  }
  /** The person settled what the work stopped at: it goes on by itself, unless a round is at it and hears of it there. */
  const settle = (change: AgentBoardChange) => during(async () => { const stopped = picture!.stand === "stopped"; await ports.change(change); if (stopped) await ports.goOn(); });

  function rename(id: string, keep: boolean) {
    const name = `title:${id}`, text = typed.get(name)?.trim(), row = rowsOf(picture!).find(one => one.id === id);
    naming = "";
    typed.delete(name);
    if (!keep || !text || text === row?.title) { draw(title(id)); return; }
    if (open()) edit({ kind: "title", step: id, text }, title(id));
    else void during(() => ports.change({ kind: "rename", node: cell(id), title: text }));
  }
  function add(keep: boolean) {
    const text = typed.get("add")?.trim();
    adding = false;
    typed.delete("add");
    if (!keep || !text) { draw('[data-plan="add"]'); return; }
    if (open()) edit({ kind: "add", title: text }, '[data-plan="add"]'); else void during(() => ports.change({ kind: "add", title: text }));
  }
  function choose(id: string, value: string) {
    const ask = plan().content.steps.flatMap(step => step.questions ?? []).find(one => one.id === id);
    if (!ask) return;
    picked.set(id, value);
    if (value === "own") { draw(`[data-plan-field="own:${CSS.escape(id)}"]`); return; }
    typed.delete(`own:${id}`);
    if (open()) { picked.delete(id); edit({ kind: "answer", question: id, answer: { option: Number(value) } }); } else draw();
  }
  function answer(id: string): string | undefined {
    const ask = plan().content.steps.flatMap(step => step.questions ?? []).find(one => one.id === id), value = picked.get(id) ?? (ask?.options.length ? "" : "own");
    if (value === "own") return typed.get(`own:${id}`)?.trim();
    const option = ask?.options[Number(value)];
    return value && option ? [option.label, option.detail].filter(Boolean).join(": ") : undefined;
  }
  function move(id: string, by: -1 | 1) {
    const top = (one: HTMLElement) => one.getBoundingClientRect().top, before = new Map([...place.querySelectorAll<HTMLElement>("[data-plan-step]")].map(one => [one.dataset.planStep!, top(one)]));
    const act = by < 0 ? "up" : "down";
    edit({ kind: "move", step: id, by }, opened === id ? `[data-plan="${act}"][data-value="${CSS.escape(id)}"]:enabled, ${title(id)}` : title(id));
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) for (const one of place.querySelectorAll<HTMLElement>("[data-plan-step]")) {
      const from = (before.get(one.dataset.planStep!) ?? top(one)) - top(one);
      if (from) one.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
  }

  const ACTS: Readonly<Record<string, (value: string) => unknown>> = {
    open: id => { opened = opened === id ? "" : id; naming = ""; draw(title(id)); if (opened) { readCode(); place.querySelector(`[data-plan-step="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }); } },
    record: id => ports.openStep(cell(id)),
    name: id => { naming = id; draw("[data-plan-name]"); place.querySelector<HTMLInputElement>("[data-plan-name]")?.select(); },
    up: id => move(id, -1), down: id => move(id, 1),
    add: () => { adding = true; draw("[data-plan-add]"); },
    skip: id => during(() => ports.change({ kind: "skip", node: cell(id) })),
    "confirm-done": id => settle({ kind: "reconcile", node: cell(id), action: "confirm-done" }),
    rerun: id => settle({ kind: "reconcile", node: cell(id), action: "rerun" }),
    pass: id => settle({ kind: "skip", node: cell(id) }),
    unblock: id => { const note = typed.get(`decide:${id}`)?.trim(); return settle({ kind: "unblock", node: cell(id), ...(note ? { note } : {}) }).then(() => typed.delete(`decide:${id}`)); },
    settle: id => { const note = answer(id); return note ? settle({ kind: "resolve", node: cell(id), state: "succeeded", note }).then(() => { typed.delete(`own:${id}`); picked.delete(id); }) : undefined; },
    "go-on": () => during(() => ports.goOn()),
    run: () => during(() => ports.run(plan().revision)),
    revise: () => during(() => ports.revise(plan().revision)),
    again: () => during(() => ports.revise(plan().revision)),
    stop: () => ports.stop(),
    "save-document": () => { ports.saveDocument(plan(), { title: plan().content.title, ...planDocument(picture!) }); },
    "open-document": () => { const { document } = plan(); if (document) ports.openDocument(document); },
  };

  /** The code the plan names is read once the plan is on show, and again for another plan; it also says which steps no longer match. */
  function readCode() {
    if (!picture?.plan.local || picture.stand === "past" || !picture.plan.content.steps.some(step => step.code)) return;
    const run = picture.plan.source.run_id;
    if (sketch?.run === run && sketch.asked) return;
    // What was read before stands until it is read anew.
    const mine: NonNullable<typeof sketch> = sketch = { run, asked: true, ...(sketch?.run === run && sketch.code ? { code: sketch.code } : {}) };
    void ports.code(picture.plan).then(code => { if (sketch === mine) { mine.code = code; draw(); } }, error => { if (sketch === mine) sketch = undefined; if (ports.scope.alive) ports.failed(error); });
  }

  const listen = (name: string, heard: (event: Event) => void) => place.addEventListener(name, heard, { signal: ports.scope.signal });
  const later = (job: () => void, delay: number) => { const timer = setTimeout(() => { if (ports.scope.alive) job(); }, delay); return () => clearTimeout(timer); };
  /** What is typed is kept as it is typed. Only what goes by it is drawn: the field itself keeps its own history. */
  function typing(target: EventTarget | null): boolean {
    const input = target as HTMLInputElement | HTMLTextAreaElement, { planField, planName, planAdd } = input.dataset, name = planField ?? (planName !== undefined ? `title:${planName}` : planAdd !== undefined ? "add" : undefined);
    if (name === undefined) return false;
    typed.set(name, input.value);
    if (!planField || writing) return true;
    const bar = place.querySelector(".coding-plan-foot"), press = place.querySelector<HTMLButtonElement>(`[data-plan=settle][data-value="${CSS.escape(planField.slice(planField.indexOf(":") + 1))}"]`);
    if (bar) bar.outerHTML = foot(rowsOf(picture!));
    if (press) press.disabled = busy || !input.value.trim();
    drawn = html();
    if (/^(?:note|acceptance|own):/u.test(planField) && open()) { timers.get(planField)?.(); timers.set(planField, later(() => save(planField), 700)); }
    return true;
  }
  listen("click", event => {
    const target = event.target instanceof Element ? event.target : null, button = target?.closest<HTMLElement>("[data-plan]");
    if (button) void ACTS[button.dataset.plan!]?.(button.dataset.value ?? "");
  });
  listen("change", event => {
    const box = event.target as HTMLInputElement;
    if (box.dataset?.planSkip) edit({ kind: "skip", step: box.dataset.planSkip, skipped: !box.checked });
    if (box.dataset?.planPick) choose(box.dataset.planPick, box.value);
  });
  listen("compositionstart", () => { writing = true; });
  listen("compositionend", event => { writing = false; if (!typing(event.target)) draw(); });
  listen("input", event => { typing(event.target); });
  listen("focusout", event => {
    const { planField, planName, planAdd } = (event.target as HTMLElement).dataset;
    // Drawn anew, the field is there again with the keyboard in it: only leaving it for good settles what it holds.
    later(() => {
      if (place.contains(document.activeElement) && selector(document.activeElement as HTMLElement) === selector(event.target as HTMLElement)) return;
      if (planField) save(planField);
      if (planName !== undefined && naming === planName) rename(planName, true);
      if (planAdd !== undefined && adding) add(true);
    }, 0);
  });
  listen("keydown", event => {
    const key = event as KeyboardEvent, target = key.target as HTMLElement, { planField, planName, planAdd, plan: act, value } = target.dataset;
    if (composing(key) || !picture) return;
    const take = () => { key.preventDefault(); key.stopPropagation(); };
    if (planName !== undefined || planAdd !== undefined) {
      if (key.key !== "Enter" && key.key !== "Escape") return;
      take();
      if (planName !== undefined) rename(planName, key.key === "Enter"); else add(key.key === "Enter");
    } else if (planField) {
      const [kind, id] = [planField.slice(0, planField.indexOf(":")), planField.slice(planField.indexOf(":") + 1)];
      if (key.key === "Enter" && !key.shiftKey && kind === "say") {
        take();
        const text = typed.get(planField)?.trim(), row = rowsOf(picture).find(one => one.id === id);
        if (text && row) void during(async () => { await ports.say(row.title, text); typed.delete(planField); });
      } else if (key.key === "Escape") { take(); save(planField); if (kind === "note" || kind === "acceptance" || kind === "say") { opened = ""; draw(title(id)); } else target.blur(); }
    } else if (act === "open" || act === "record") {
      const all = [...place.querySelectorAll<HTMLElement>(".coding-plan-title")], at = all.indexOf(target);
      if (key.altKey && (key.key === "ArrowUp" || key.key === "ArrowDown") && open()) { take(); move(value!, key.key === "ArrowUp" ? -1 : 1); }
      else if (key.key === "ArrowUp" || key.key === "ArrowDown") { take(); all[at + (key.key === "ArrowDown" ? 1 : -1)]?.focus(); }
      else if (key.key === "Escape" && opened) { take(); opened = ""; draw(target.dataset.value ? title(target.dataset.value) : undefined); }
    }
  });

  return {
    again() { if (sketch) sketch = { ...sketch, asked: undefined }; readCode(); },
    show(next) {
      const other = next?.plan.source.run_id !== picture?.plan.source.run_id || next?.plan.source.session_id !== picture?.plan.source.session_id;
      if (other) { opened = ""; naming = ""; adding = false; typed.clear(); picked.clear(); sketch = undefined; place.scrollTop = 0; }
      // A reading that left before the person's last change came back is older than what is on the page.
      picture = !other && next && picture && next.plan.revision < picture.plan.revision ? { ...next, plan: { ...next.plan, revision: picture.plan.revision, content: picture.plan.content } } : next;
      if (next && !other && next.stand !== "open") { naming = open() || going() ? naming : ""; }
      readCode();
      draw();
    },
    flush,
  };
}
