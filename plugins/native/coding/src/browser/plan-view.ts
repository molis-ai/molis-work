import type { AgentBoardChange } from "@molis-ai/molis-work-contracts/services/agent-host";
import { searchRevisionOf } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiClientScope } from "@molis-ai/molis-work-contracts/platform/ui";
import { compareTexts, DIFF_SIGN } from "@molis-ai/molis-work-plugin-sdk/diff-view";
import { escapeHtml, format, icon, listArg, renderAttrs, renderButton, renderCheckbox, renderTaskMark, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { composing } from "@molis-ai/molis-work-plugin-sdk/browser";
import { plainMarkdown } from "@molis-ai/molis-work-plugin-sdk/html-text";
import { liveSteps, openQuestions, settledAnswer, type CodingPlanChange, type CodingPlanContent, type CodingPlanQuestion, type CodingPlanStep } from "../plan-content.js";
import type { CodingPlanCodeView, CodingPlanView } from "../routes-plan.js";
import type { PlanEntry, StepNode } from "./dom.js";
import { planEdits, type PlanEdits } from "./plan-edits.js";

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
  /** Tells the AI something about a step while the plan is under way; `false` where nobody can say whether it got there. */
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

/** The step of the plan a node stands for: itself, or the one it took the place of when the person changed its words. */
function planned(nodes: readonly StepNode[], id: string): string {
  const before = nodes.find(node => node.id === id)?.replaces;
  return before ? planned(nodes, before) : id;
}
/** Where a step or a question of the plan stands on the board now. */
const standsAs = (nodes: readonly StepNode[], id: string) => nodes.find(node => planned(nodes, node.id) === id && !nodes.some(other => other.replaces === node.id));

/** Steps as they read: a plan's own order, with what the person added while it ran where it stands on the board. */
function rowsOf({ plan: { content }, board }: Pick<PlanPicture, "plan" | "board">): Row[] {
  if (!board) return content.steps.map(step => ({ id: step.id, title: step.title, step, off: step.skipped === true }));
  const { nodes } = board, steps = new Map(content.steps.map(step => [step.id, step])), asks = new Set(content.steps.flatMap(step => step.questions ?? []).map(({ id }) => id));
  const all = nodes.filter(node => !asks.has(planned(nodes, node.id)) && !nodes.some(other => other.replaces === node.id))
    .map((node): Row => { const step = steps.get(planned(nodes, node.id)); return { id: node.id, title: node.title ?? step?.title ?? node.id, step, node, off: node.state === "cancelled" || node.skipped === true || node.scope_removed === true }; });
  const rows = all.filter(row => !row.off);
  // What is left out keeps its place after the step it followed, whether that was said before the plan ran or since.
  const place = (row: Row, index: number) => {
    const before = content.steps.slice(0, index).reverse().map(step => rows.findIndex(one => one.step === step)).find(at => at >= 0);
    rows.splice(before === undefined ? 0 : before + 1, 0, row);
  };
  content.steps.forEach((step, index) => { const off = all.find(row => row.off && row.step === step); if (off) place(off, index); else if (step.skipped) place({ id: step.id, title: step.title, step, off: true }, index); });
  return [...rows, ...all.filter(row => row.off && !row.step)];
}

/** What was last reported of a step by whoever works on it, and what the person last said of it, in their own words. */
const lastReport = (node: StepNode | undefined) => [...node?.reports ?? []].reverse().find(report => report.by?.kind !== "person")?.note;
const lastSaid = (node: StepNode | undefined) => [...node?.reports ?? []].reverse().find(report => report.words)?.words;
/** What nothing waits for any more. */
const over = (node: StepNode) => node.state === "succeeded" && !node.unknown_outcome || node.state === "cancelled" || node.skipped === true;
/** The work has come to this step and cannot go on before the person answers what is asked at it. */
function asksNow({ node, step }: Row, nodes: readonly StepNode[]): boolean {
  const open = (step?.questions ?? []).flatMap(ask => { const at = standsAs(nodes, ask.id); return at && !over(at) ? [at.id] : []; });
  return Boolean(node && open.length && !over(node) && (node.depends_on ?? []).every(id => open.includes(id) || !nodes.some(other => other.id === id && !over(other))));
}
const fileLine = (step: CodingPlanStep) => format.list.text([...new Set((step.code ?? []).map(({ path }) => path))]);

/** Words of a plan inside Markdown, on one line: what they hold is never read as its marks. */
const plain = (text: string) => plainMarkdown(text.replace(/\s*\n\s*/gu, " "));
/**
 * The plan as a document: what it says now, what was decided and the steps, those done ticked. No code and no notes go with it. `of` stands
 * for what it was made of, so that a plan changed since can be saved again.
 */
export function planDocument(picture: Pick<PlanPicture, "plan" | "board">): { body: string; of: string } {
  const { title, summary } = picture.plan.content, rows = rowsOf(picture), live = rows.filter(row => !row.off), left = rows.filter(row => row.off).map(row => row.title);
  const steps = live.map(({ title: name, step, node }) => ({ title: name, done: node?.state === "succeeded" && !node.unknown_outcome, under: [node?.inserted ? node.inserted.acceptance : step?.acceptance, step && fileLine(step)].filter((line): line is string => Boolean(line)) }));
  const decided = live.flatMap(({ step }) => step?.questions ?? []).map(ask => { const settled = settledAnswer(ask);
    return [ask.text, lastSaid(standsAs(picture.board?.nodes ?? [], ask.id)) ?? (settled?.detail ? uiText.text("common.punctuation.label-value", { label: settled.text, value: settled.detail }) : settled?.text)] as const; });
  const part = (name: string, lines: readonly string[]) => lines.length ? [`## ${name}`, lines.join("\n")] : [];
  return { body: [summary && plain(summary), ...part(uiText.text("coding.plan.document.decided"), decided.map(([asked, answer]) => `- **${plain(asked)}** ${plain(answer ?? uiText.text("coding.plan.undecided"))}`)),
    ...part(uiText.text("coding.plan.document.steps"), steps.map(({ title: name, done, under }) => [`- [${done ? "x" : " "}] ${plain(name)}`, ...under.map(line => `  ${plain(line)}`)].join("  \n"))),
    ...part(uiText.text("coding.plan.document.left"), left.map(name => `- ${plain(name)}`)), uiText.text("coding.plan.document.from", { at: format.date(new Date().toISOString(), "datetime") })].filter(Boolean).join("\n\n"),
  of: searchRevisionOf([JSON.stringify([title, summary, steps, left, decided])]) };
}

/** What a plan says, whatever order its fields come in. */
const said = (content: CodingPlanContent) => JSON.stringify(content, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([one], [other]) => one < other ? -1 : 1)) : value);

/** What the person is doing to one plan. It outlives the plan being on show: they look at something else, come back, and go on. */
interface Desk {
  readonly edits: PlanEdits | undefined;
  /** What is being typed, by field, until it is kept; and when it is sent. */
  readonly typed: Map<string, string>;
  readonly timers: Map<string, () => void>;
  /** What is on its way already, by field. */
  readonly sending: Map<string, { readonly text: string; readonly kept: Promise<boolean> }>;
  /** The questions the person is answering, by question: an option, or their own words. */
  readonly picked: Map<string, string>;
  saving: Promise<unknown>;
  opened: string;
  naming: string;
  adding: boolean;
  sketch: { code?: Awaited<ReturnType<PlanPorts["code"]>>; asked?: true | undefined };
}
const deskFor = (plan?: CodingPlanView): Desk => ({ edits: plan && planEdits(plan), typed: new Map(), timers: new Map(), sending: new Map(), picked: new Map(), saving: Promise.resolve(), opened: "", naming: "", adding: false, sketch: {} });
const deskKey = ({ source }: CodingPlanView) => JSON.stringify([source.session_id, source.run_id]);

export function planPage(place: HTMLElement, ports: PlanPorts): PlanPage {
  const desks = new Map<string, Desk>();
  let picture: PlanPicture | null | undefined, desk = deskFor(), busy = false;
  /** What is drawn; whether something came while the person was composing a word; what the keyboard was on when a drawing took it away. */
  let drawn = "", writing = false, behind = false, lost: string | undefined;

  const plan = () => picture!.plan;
  const open = () => picture?.stand === "open";
  /** While a round runs it or after one stopped, what nobody has begun can still be changed, on the board. */
  const going = () => picture?.stand === "running" || picture?.stand === "stopped";
  const nodes = () => picture?.board?.nodes ?? [];
  const cell = (id: string) => `plan-${picture!.board!.plan}.${id}`;
  const valueOf = (field: string, kept: string | undefined) => desk.typed.get(field) ?? kept ?? "";

  // ── What is drawn ──

  const field = (name: string, value: string, options: { label: string; placeholder?: string; quiet?: boolean; disabled?: boolean }) =>
    `<textarea class="${options.quiet ? "coding-plan-line" : "mw-textarea coding-plan-note"}" rows="1"${renderAttrs({ "data-plan-field": name, "data-fit": "", "aria-label": options.label, placeholder: options.placeholder, disabled: options.disabled })}>${escapeHtml(value)}</textarea>`;

  /** A question the person can answer: before it runs it is only kept, on the board it is theirs to hand in. */
  function question(ask: CodingPlanQuestion, node: StepNode | undefined): string {
    const settled = settledAnswer(ask), waits = Boolean(node && !over(node) && going());
    if (!open() && !waits) {
      // What they answered on the board is its own report; before that, what the plan was run with.
      const answer = lastSaid(node) ?? settled?.text;
      return `<p class="coding-plan-said"><span>${escapeHtml(ask.text)}</span> ${escapeHtml(answer ?? uiText.text("coding.plan.undecided"))}</p>`;
    }
    const answer = ask.answer, kept = desk.picked.get(ask.id) ?? (!answer ? open() && ask.recommended !== undefined ? String(ask.recommended) : ask.options.length ? "" : "own" : "words" in answer ? "own" : String(answer.option));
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
    const read = desk.sketch.code?.[step.id];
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
    const quietly = (act: string, label: string, off = false) => quiet(act, id, label, off || busy), line = (name: string, html: string) => `<dt>${escapeHtml(name)}</dt><dd>${html}</dd>`;
    const acceptance = node?.inserted ? node.inserted.acceptance : step?.acceptance, was = step?.revised?.was;
    const done = edits ? field(`acceptance:${id}`, valueOf(`acceptance:${id}`, acceptance), { label: uiText.text("coding.plan.acceptance"), placeholder: uiText.text("coding.plan.acceptance-hint"), quiet: true }) : escapeHtml(acceptance ?? uiText.text("coding.plan.acceptance-none"));
    const note = edits ? field(`note:${id}`, valueOf(`note:${id}`, step?.note), { label: uiText.text("coding.plan.note"), placeholder: uiText.text("coding.plan.note-hint") })
      : unbegun ? field(`say:${id}`, valueOf(`say:${id}`, undefined), { label: uiText.text("coding.plan.say"), placeholder: uiText.text("coding.plan.say-hint") }) : "";
    const acts = edits && !row.off ? [quietly("name", uiText.text("coding.plan.edit-text")), quietly("up", uiText.text("coding.plan.move-up"), index === 0), quietly("down", uiText.text("coding.plan.move-down"), index === rows.length - 1)]
      : unbegun ? [quietly("name", uiText.text("coding.plan.edit-text")), quietly("skip", uiText.text("coding.board.skip")), `<span>${escapeHtml(uiText.text("coding.plan.skip-final"))}</span>`] : [];
    return `<dl class="coding-plan-inside">${line(uiText.text("coding.plan.acceptance"), `${was?.acceptance && open() ? `<s>${escapeHtml(was.acceptance)}</s>` : ""}${done}`)}${
      step?.code?.length ? line(uiText.text("coding.plan.code"), codeOf(step)) : ""}${
      note || acts.length ? line(uiText.text(unbegun ? "coding.plan.say" : "coding.plan.note"), note + (acts.length ? `<div class="coding-plan-quiets">${acts.join("")}</div>` : "")) : ""}</dl>`;
  }

  function stepRow(row: Row, index: number, rows: readonly Row[]): string {
    const { id, step, node, off } = row, edits = open(), shown = desk.opened === id, revised = open() ? step?.revised : undefined, asked = going() && asksNow(row, nodes()), mark = node && !off ? markOf(asked && !node.unknown_outcome ? { ...node, state: "blocked" } : node.state === "running" && picture!.stand === "stopped" ? { ...node, state: "ready" } : node) : undefined;
    const box = mark ? renderTaskMark({ state: mark.state === "queued" ? "held" : mark.state, label: mark.label, plain: true }) : picture!.board || picture!.stand === "away" || picture!.stand === "past" ? "" : renderCheckbox({ checked: !off, disabled: !edits || busy, attrs: { "data-plan-skip": id, "aria-label": uiText.text("coding.plan.do-step", { step: row.title }) } });
    const files = step ? fileLine(step) : "", under = files || (step?.by || node?.inserted && !step ? uiText.text("coding.plan.by-you") : ""), opens = Boolean(node && !off && (node.state === "running" || node.state === "waiting" || node.reports.some(report => report.by?.kind !== "handover" && report.by?.kind !== "person")));
    const stale = open() && desk.sketch.code?.[id]?.some(at => at.state === "changed");
    const said = off ? uiText.text("coding.plan.skipped") : revised?.added ? uiText.text("coding.plan.added") : revised?.was ? uiText.text("coding.plan.changed") : stale ? uiText.text("coding.plan.code-changed") : mark && ["checking", "failed", "waiting"].includes(mark.state) ? mark.label : "";
    const title = desk.naming === id ? `<input class="mw-input coding-plan-name" data-plan-name="${escapeHtml(id)}" value="${escapeHtml(valueOf(`title:${id}`, row.title))}" aria-label="${escapeHtml(uiText.text("coding.plan.step"))}" autocomplete="off">`
      : `<button type="button" class="coding-plan-title"${renderAttrs({ "data-plan": opens ? "record" : "open", "data-value": id, "aria-expanded": opens ? undefined : String(shown) })}><b>${escapeHtml(row.title)}</b>${under ? `<small>${escapeHtml(under)}</small>` : ""}</button>`;
    const asks = off ? "" : (step?.questions ?? []).map(ask => question(ask, standsAs(nodes(), ask.id))).join("");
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
    if (stand === "done") { const left = rows.filter(row => row.off && row.node).length; return escapeHtml(left ? uiText.text("coding.plan.done-some", { count: left }) : uiText.text("coding.plan.done")); }
    const changed = open() ? rows.flatMap((row, index) => row.step?.revised?.was || row.step?.revised?.added ? [String(index + 1)] : []) : [];
    const stale = open() ? [...new Set(content.steps.flatMap(step => (desk.sketch.code?.[step.id] ?? []).flatMap(at => at.state === "changed" && !step.skipped ? [at.path] : [])))] : [];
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
      if (stand === "running") return bar(note(escapeHtml(uiText.text("coding.plan.still-open"))));
      const left = rows.filter(row => !row.off && row.node && !over(row.node)), able = left.some(({ node }) => !node!.unknown_outcome && ["ready", "running", "waiting"].includes(node!.state));
      const waits = able ? -1 : rows.findIndex(row => !row.off && row.node && (row.node.unknown_outcome || ["failed", "blocked"].includes(row.node.state) || asksNow(row, nodes())));
      return bar(waits >= 0 ? note(escapeHtml(uiText.text("coding.plan.waits-at", { step: waits + 1 }))) : left.length ? press("go-on", uiText.text("coding.plan.go-on", { count: left.length }), { variant: "primary", disabled: busy || occupied }) + note(escapeHtml(uiText.text("coding.plan.still-open"))) : "");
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
    return `<article class="coding-plan-page" data-stand="${picture.stand}"${busy ? ' aria-busy="true"' : ""}><header><h2 tabindex="-1">${escapeHtml(content.title)}</h2><div class="coding-plan-docs">${documentButtons()}</div>${content.summary ? `<p class="coding-plan-summary">${escapeHtml(content.summary)}</p>` : ""}${says ? `<p class="coding-plan-standing" role="status">${says}</p>` : ""}</header>
      <ol class="coding-plan-steps">${rows.map(stepRow).join("")}</ol>${adds ? `<div class="coding-plan-add">${desk.adding ? `<input class="mw-input" data-plan-add value="${escapeHtml(desk.typed.get("add") ?? "")}" placeholder="${escapeHtml(uiText.text("coding.plan.add-hint"))}" aria-label="${escapeHtml(uiText.text("coding.plan.add-step"))}" autocomplete="off">`
        : `<button type="button" class="coding-plan-quiet" data-plan="add">${icon("plus")}${escapeHtml(uiText.text("coding.plan.add-step"))}</button>`}</div>` : ""}${foot(rows)}</article>`;
  }

  /** Drawn anew, the keyboard stays where it was and nothing being typed is lost. What it was on may be off for now, or gone. */
  function draw(to?: string) {
    if (writing) { behind = true; return; }
    behind = false;
    const next = html();
    if (next === drawn && !to) return;
    const held = document.activeElement instanceof HTMLElement && place.contains(document.activeElement) ? document.activeElement : undefined;
    const key = to ?? (held ? selector(held) : document.activeElement === document.body ? lost : undefined);
    const field = held instanceof HTMLTextAreaElement || held instanceof HTMLInputElement && !["checkbox", "radio"].includes(held.type) ? { start: held.selectionStart, end: held.selectionEnd } : undefined;
    const row = held?.closest("[data-plan-step]"), index = row ? [...place.querySelectorAll("[data-plan-step]")].indexOf(row) : -1;
    drawn = next;
    place.innerHTML = next;
    for (const area of place.querySelectorAll("textarea")) window.molisFit?.(area);
    const back = key ? place.querySelector<HTMLElement>(key) ?? place.querySelectorAll<HTMLElement>("[data-plan-step]")[index]?.querySelector<HTMLElement>(".coding-plan-title") ?? place.querySelector<HTMLElement>("h2") : null;
    back?.focus({ preventScroll: true });
    lost = back && document.activeElement !== back ? key : undefined;
    if (back && field && !to && (back instanceof HTMLTextAreaElement || back instanceof HTMLInputElement)) back.setSelectionRange(field.start, field.end);
  }
  const selector = (node: HTMLElement): string | undefined => {
    if (node.matches("h2")) return "h2";
    const { planField, plan: act, value, planSkip, planName, planAdd, planPick } = node.dataset;
    if (planPick !== undefined) return `[data-plan-pick="${CSS.escape(planPick)}"][value="${CSS.escape((node as HTMLInputElement).value)}"]`;
    return planField !== undefined ? `[data-plan-field="${CSS.escape(planField)}"]` : planSkip !== undefined ? `[data-plan-skip="${CSS.escape(planSkip)}"]` : planName !== undefined ? "[data-plan-name]" : planAdd !== undefined ? "[data-plan-add]"
      : act !== undefined ? `[data-plan="${CSS.escape(act)}"]${value === undefined ? "" : `[data-value="${CSS.escape(value)}"]`}` : undefined;
  };
  const title = (id: string) => `[data-plan-step="${CSS.escape(id)}"] .coding-plan-title`;

  // ── What is changed ──

  /** The plan on the page is what the server last had of it with what is still on its way. One another plan took the place of is as it was written. */
  const settlePicture = () => { if (picture && picture.stand !== "past" && desk.edits) picture = { ...picture, plan: { ...picture.plan, ...desk.edits.now() } }; };
  /** The change stands on the page at once and goes out after those before it; answers whether it was kept. One that was not comes off again. */
  function edit(change: CodingPlanChange, to?: string): Promise<boolean> {
    const mine = desk, at = plan();
    try { mine.edits!.add(change); } catch (error) { ports.failed(error); return Promise.resolve(false); }
    settlePicture();
    draw(to);
    const answered = (next?: Pick<CodingPlanView, "revision" | "content">) => { mine.edits!.settled(change, next); if (desk === mine) { settlePicture(); if (ports.scope.alive) draw(); } };
    const kept = mine.saving.then(() => ports.edit(at, change)).then(next => { answered(next); return true; }, error => { answered(); if (ports.scope.alive) ports.failed(error); return false; });
    mine.saving = kept;
    void kept.then(() => { if (mine.saving === kept) mine.saving = Promise.resolve(); });
    return kept;
  }
  /** What a field holds goes out as the change it stands for. Until that is kept, the words stay where they were typed. */
  function save(name: string): Promise<boolean> {
    const mine = desk, { typed, sending } = mine;
    mine.timers.get(name)?.();
    mine.timers.delete(name);
    const text = typed.get(name), at = name.indexOf(":"), kind = name.slice(0, at), id = name.slice(at + 1), under = sending.get(name);
    if (text === undefined || !open() || !["note", "acceptance", "own"].includes(kind)) return Promise.resolve(true);
    if (under?.text === text) return under.kept;
    const { steps } = plan().content, step = steps.find(one => one.id === id), ask = steps.flatMap(one => one.questions ?? []).find(one => one.id === id), words = ask?.answer && "words" in ask.answer ? ask.answer.words : "";
    const change: CodingPlanChange | undefined = kind === "own" ? ask && words !== text.trim() ? { kind: "answer", question: id, answer: text.trim() ? { words: text } : null } : undefined
      : step && (step[kind as "note" | "acceptance"] ?? "") !== text.trim() ? { kind: kind as "note" | "acceptance", step: id, text } : undefined;
    if (!change) { typed.delete(name); return Promise.resolve(true); }
    const kept = edit(change).then(done => { if (sending.get(name)?.kept === kept) sending.delete(name); if (done && typed.get(name) === text) typed.delete(name); return done; });
    sending.set(name, { text, kept });
    return kept;
  }
  /** Everything typed and everything on its way is kept; answers whether all of it was. */
  const flush = async () => { const kept = await Promise.all([...desk.typed.keys()].map(save)); return kept.every(Boolean) && await desk.saving.then(last => last !== false); };

  /** One press that reaches beyond the plan itself: nothing else is pressed until it is answered, and it is not made while something the person wrote could not be kept. */
  async function during(work: () => Promise<unknown>): Promise<boolean> {
    if (busy) return false;
    const mine = desk;
    busy = true;
    draw();
    try { if (!await flush() || desk !== mine) return false; await work(); return true; } catch (error) { if (ports.scope.alive) ports.failed(error); return false; } finally { busy = false; if (ports.scope.alive) draw(); }
  }
  /** Starts a round for the plan as the person sees it. Another window may have changed it until just now: then they look at it again first. */
  function start(begin: (revision: number) => Promise<unknown>) {
    for (const name of [...desk.typed.keys()]) void save(name);
    const seen = said(plan().content);
    return during(async () => { if (said(plan().content) !== seen) ports.failed(uiText.text("coding.server.plan-changed-view")); else await begin(plan().revision); });
  }
  /** The person settled what the work stopped at: it goes on by itself, unless a round is at it and hears of it there. */
  const settle = (change: AgentBoardChange, done?: () => void) => during(async () => { const stopped = picture!.stand === "stopped"; await ports.change(change); done?.(); if (stopped) await ports.goOn(); });

  function rename(id: string, keep: boolean) {
    const mine = desk, name = `title:${id}`, text = mine.typed.get(name)?.trim(), row = rowsOf(picture!).find(one => one.id === id);
    const close = () => { if (mine.naming === id) mine.naming = ""; mine.typed.delete(name); };
    if (!keep || !text || text === row?.title) { close(); draw(title(id)); return; }
    if (!open()) { void during(async () => { await ports.change({ kind: "rename", node: cell(id), title: text }); close(); }); return; }
    close();
    void edit({ kind: "title", step: id, text }, title(id)).then(kept => { if (kept || mine.typed.has(name)) return; mine.typed.set(name, text); mine.naming ||= id; if (desk === mine) draw(); });
  }
  function add(keep: boolean) {
    const mine = desk, text = mine.typed.get("add")?.trim(), close = () => { mine.adding = false; mine.typed.delete("add"); };
    if (!keep || !text) { close(); draw('[data-plan="add"]'); return; }
    if (!open()) { void during(async () => { await ports.change({ kind: "add", title: text }); close(); }); return; }
    close();
    void edit({ kind: "add", title: text }, '[data-plan="add"]').then(kept => { if (kept || mine.typed.has("add")) return; mine.typed.set("add", text); mine.adding = true; if (desk === mine) draw(); });
  }
  const askOf = (id: string) => plan().content.steps.flatMap(step => step.questions ?? []).find(one => one.id === id);
  function choose(id: string, value: string) {
    if (!askOf(id)) return;
    desk.picked.set(id, value);
    if (value === "own") { draw(`[data-plan-field="own:${CSS.escape(id)}"]`); return; }
    desk.typed.delete(`own:${id}`);
    if (open()) { desk.picked.delete(id); void edit({ kind: "answer", question: id, answer: { option: Number(value) } }); } else draw();
  }
  /** Their own answer was left empty: what holds is what held before, and the page says so. */
  function unpick(id: string) {
    if (!open() || desk.picked.get(id) !== "own" || valueOf(`own:${id}`, undefined).trim()) return;
    desk.picked.delete(id);
    desk.typed.delete(`own:${id}`);
    draw();
  }
  function answer(id: string): string | undefined {
    const ask = askOf(id), value = desk.picked.get(id) ?? (ask?.options.length ? "" : "own");
    if (value === "own") return desk.typed.get(`own:${id}`)?.trim();
    const option = ask?.options[Number(value)];
    return value ? option?.label : undefined;
  }
  function move(id: string, by: -1 | 1) {
    const top = (one: HTMLElement) => one.getBoundingClientRect().top, before = new Map([...place.querySelectorAll<HTMLElement>("[data-plan-step]")].map(one => [one.dataset.planStep!, top(one)]));
    const act = by < 0 ? "up" : "down";
    edit({ kind: "move", step: id, by }, desk.opened === id ? `[data-plan="${act}"][data-value="${CSS.escape(id)}"]:enabled, ${title(id)}` : title(id));
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) for (const one of place.querySelectorAll<HTMLElement>("[data-plan-step]")) {
      const from = (before.get(one.dataset.planStep!) ?? top(one)) - top(one);
      if (from) one.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: 240, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
  }

  const ACTS: Readonly<Record<string, (value: string) => unknown>> = {
    open: id => { desk.opened = desk.opened === id ? "" : id; desk.naming = ""; draw(title(id)); if (desk.opened) { readCode(); place.querySelector(`[data-plan-step="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest" }); } },
    record: id => ports.openStep(cell(id)),
    name: id => { desk.naming = id; draw("[data-plan-name]"); place.querySelector<HTMLInputElement>("[data-plan-name]")?.select(); },
    up: id => move(id, -1), down: id => move(id, 1),
    add: () => { desk.adding = true; draw("[data-plan-add]"); },
    skip: id => during(() => ports.change({ kind: "skip", node: cell(id) })),
    "confirm-done": id => settle({ kind: "reconcile", node: cell(id), action: "confirm-done" }),
    rerun: id => settle({ kind: "reconcile", node: cell(id), action: "rerun" }),
    // Where nothing waits for the step that failed, leaving it is taking it off.
    pass: id => settle({ kind: nodes().some(node => node.depends_on?.includes(id) && !over(node)) ? "skip" : "remove", node: cell(id) }),
    unblock: id => { const note = desk.typed.get(`decide:${id}`)?.trim(); return settle({ kind: "unblock", node: cell(id), ...(note ? { note } : {}) }, () => desk.typed.delete(`decide:${id}`)); },
    settle: id => { const note = answer(id), at = standsAs(nodes(), id); return note && at ? settle({ kind: "resolve", node: cell(at.id), state: "succeeded", note }, () => { desk.typed.delete(`own:${id}`); desk.picked.delete(id); }) : undefined; },
    "go-on": () => during(() => ports.goOn()),
    run: () => start(ports.run),
    revise: () => start(ports.revise),
    again: () => start(ports.revise),
    stop: () => ports.stop(),
    "save-document": () => { ports.saveDocument(plan(), { title: plan().content.title, ...planDocument(picture!) }); },
    "open-document": () => { const { document } = plan(); if (document) ports.openDocument(document); },
  };

  /** The code the plan names is read once the plan is on show, and again for another plan; it also says which steps no longer match. */
  function readCode() {
    if (!picture?.plan.local || picture.stand === "past" || !picture.plan.content.steps.some(step => step.code)) return;
    const mine = desk;
    if (mine.sketch.asked) return;
    // What was read before stands until it is read anew.
    mine.sketch.asked = true;
    void ports.code(picture.plan).then(code => { mine.sketch.code = code; if (desk === mine) draw(); }, error => { if (ports.scope.alive) ports.failed(error); });
  }

  const listen = (name: string, heard: (event: Event) => void) => place.addEventListener(name, heard, { signal: ports.scope.signal });
  const later = (job: () => void, delay: number) => { const timer = setTimeout(() => { if (ports.scope.alive) job(); }, delay); return () => clearTimeout(timer); };
  /** What is typed is kept as it is desk.typed. Only what goes by it is drawn: the field itself keeps its own history. */
  function typing(target: EventTarget | null): boolean {
    const input = target as HTMLInputElement | HTMLTextAreaElement, { planField, planName, planAdd } = input.dataset, name = planField ?? (planName !== undefined ? `title:${planName}` : planAdd !== undefined ? "add" : undefined);
    if (name === undefined) return false;
    desk.typed.set(name, input.value);
    if (!planField || writing) return true;
    const bar = place.querySelector(".coding-plan-foot"), press = place.querySelector<HTMLButtonElement>(`[data-plan=settle][data-value="${CSS.escape(planField.slice(planField.indexOf(":") + 1))}"]`);
    if (planField.startsWith("own:")) desk.picked.set(planField.slice(4), "own");
    if (/^(?:note|acceptance|own):/u.test(planField) && open()) { desk.timers.get(planField)?.(); desk.timers.set(planField, later(() => void save(planField), 700)); }
    if (behind) { draw(); return true; }
    if (bar) bar.outerHTML = foot(rowsOf(picture!));
    if (press) press.disabled = busy || !input.value.trim();
    drawn = html();
    return true;
  }
  listen("pointerdown", () => { lost = undefined; });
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
  listen("compositionend", event => { writing = false; if (!typing(event.target) || behind) draw(); });
  listen("input", event => { typing(event.target); });
  listen("focusout", event => {
    const { planField, planName, planAdd } = (event.target as HTMLElement).dataset;
    // Drawn anew, the field is there again with the keyboard in it: only leaving it for good settles what it holds.
    later(() => {
      if (place.contains(document.activeElement) && selector(document.activeElement as HTMLElement) === selector(event.target as HTMLElement)) return;
      if (planField) void save(planField).then(() => { if (planField.startsWith("own:")) unpick(planField.slice(4)); });
      if (planName !== undefined && desk.naming === planName) rename(planName, true);
      if (planAdd !== undefined && desk.adding) add(true);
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
        const text = desk.typed.get(planField)?.trim(), row = rowsOf(picture).find(one => one.id === id);
        if (text && row) void during(async () => { if (await ports.say(row.title, text) !== false) desk.typed.delete(planField); });
      } else if (key.key === "Escape") { take(); void save(planField); if (kind === "note" || kind === "acceptance" || kind === "say") { desk.opened = ""; draw(title(id)); } else target.blur(); }
    } else if (act === "open" || act === "record") {
      const all = [...place.querySelectorAll<HTMLElement>(".coding-plan-title")], at = all.indexOf(target);
      if (key.altKey && (key.key === "ArrowUp" || key.key === "ArrowDown") && open()) { take(); move(value!, key.key === "ArrowUp" ? -1 : 1); }
      else if (key.key === "ArrowUp" || key.key === "ArrowDown") { take(); all[at + (key.key === "ArrowDown" ? 1 : -1)]?.focus(); }
      else if (key.key === "Escape" && desk.opened) { take(); desk.opened = ""; draw(target.dataset.value ? title(target.dataset.value) : undefined); }
    }
  });

  return {
    again() { desk.sketch.asked = undefined; readCode(); },
    show(next) {
      const key = (one: PlanPicture | null | undefined) => one ? deskKey(one.plan) : "", other = key(next) !== key(picture);
      // What was typed for the plan before goes out with it; what cannot yet, waits there for them to come back.
      if (other && picture) void flush();
      picture = next;
      if (other) {
        desk = next ? desks.get(key(next)) ?? deskFor(next.plan) : deskFor();
        if (next) desks.set(key(next), desk);
        place.scrollTop = 0;
      }
      if (next) { if (next.stand !== "past") desk.edits!.told(next.plan); settlePicture(); if (!open() && !going()) desk.naming = ""; }
      readCode();
      draw();
    },
    flush: async () => { await flush(); },
  };
}
