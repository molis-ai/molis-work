import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import { RUN_MISSED_GRACE_MS } from "@molis-ai/molis-work-contracts/platform/actions";
import { recurrenceReadAction, type RecurrenceReading } from "@molis-ai/molis-work-contracts/platform/recurrence";
import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { mountRecurrenceEditor } from "@molis-ai/molis-work-plugin-sdk/recurrence-editor";
import { dateArg, escapeHtml as esc, icon, listArg, recurrenceTimingText, renderSwitch, renderToggle, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { AutoLook, AutoView } from "../auto-actions.js";
import type { WatchedObject, WorkflowStart, WorkflowStep } from "../shape.js";
import { flatSteps, numberOf } from "../tree.js";
import { abilityFor, ruleFor, type Asking, type Ui, type WorkflowsPage } from "./page.js";
import { button, note, problem, when } from "./parts.js";
import { pathSentence, restSentence, sentence, stepSentence, word } from "./words.js";

/** When a workflow starts (the first line of the page), whether it may do so by itself, and what there is to say about that. Only the person's press on the platform's card turns it on. */

/** What the rest of the page does for this part. */
export interface StartHands {
  /** Saves another start, or takes it away; `steps` goes with it when the workflow is put back to how it was. */
  change(start: WorkflowStart | null, steps?: readonly WorkflowStep[]): void;
  /** Everything typed is saved and nothing is missing; otherwise the page says what is. */
  ready(): Promise<boolean>;
  reread(): Promise<void>;
  draw(): void;
}

const same = (left: unknown, right: unknown) => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);

// ── The first line ──

function costNote(ui: Ui, steps: readonly WorkflowStep[]): string {
  const charged = flatSteps(steps).filter(step => step.type === "ai" || (step.type === "judge" ? ruleFor(ui, step) : abilityFor(ui, step))?.metered);
  const names = charged.map(step => t.text("workflows.start.cost-step", { step: numberOf(steps, step.step_id)! }));
  return names.length ? note(t("workflows.start.cost", { steps: listArg(names) })) : "";
}

export function startHtml(page: WorkflowsPage, past: boolean): string {
  if (past) return ""; // The run stores its steps, not the current schedule.
  const { ui } = page, { time, watch } = ui.flow!.start ?? {}, itself = !!(time || watch);
  const pieces = { how: word("", "start", ui.auto?.on ? t("workflows.start.itself") : t("workflows.start.conditional")), ...(time ? { time: word("", "when", esc(recurrenceTimingText(time))) } : {}), ...(watch ? { thing: word("", "thing", icon("file") + esc(thingTitle(page, watch))) } : {}) };
  const says = !itself ? sentence(slots => t.text("workflows.start.by-hand", slots), { press: word("", "start", t("workflows.start.press")) })
    : sentence(slots => time && watch ? t.text("workflows.start.on-both", slots) : watch ? t.text("workflows.start.on-watch", slots) : t.text("workflows.start.on-time", slots), pieces);
  const under = (ui.timing ? timingHtml(!!time) : "") + (itself ? switchHtml(page) : ui.timing ? "" : note(t("workflows.start.hint"))) + noteHtml(page) + (ui.asking ? askingHtml(page, ui.asking) : "");
  return `<li class="wf-step wf-step--start"><span class="wf-node">${icon(time ? "clock" : watch ? "eye" : "play")}</span><div class="wf-body"><div class="wf-say">${says}</div>${costNote(ui, ui.flow!.steps)}${under}</div></li>`;
}

/** What a watched object is called now, where the page knows it; else what it was called when it was chosen. */
export const thingTitle = ({ ui }: WorkflowsPage, { owner, kind, id, title }: WatchedObject): string => ui.objects?.find(one => one.owner === owner && one.kind === kind && one.id === id)?.title || title || t.text("workflows.page.untitled");
const quoted = (page: WorkflowsPage, watch: WatchedObject) => t.text("common.punctuation.quoted", { value: thingTitle(page, watch) });

function standsHtml(page: WorkflowsPage): string {
  const { auto, flow } = page.ui, watch = flow!.start?.watch;
  if (!auto?.on) return t("workflows.start.off");
  if (watch) return auto.next ? t("workflows.start.on-both-now", { time: dateArg(auto.next, "month-day-time"), thing: quoted(page, watch) }) : t("workflows.start.watching", { thing: quoted(page, watch) });
  return auto.next ? t("workflows.start.on", { time: dateArg(auto.next, "month-day-time") }) : t("workflows.start.over");
}
const switchHtml = (page: WorkflowsPage) => `<div class="wf-auto">${renderSwitch({ label: t.text("workflows.start.switch"), checked: page.ui.auto?.on ?? false, attrs: { "data-wf": "auto" } })}<span class="wf-low">${standsHtml(page)}</span></div>`;

/** The shared repeat editor, in place: `settleStart` puts it there once this is drawn, and drawing again leaves it alone. */
const timingHtml = (has: boolean) => `<div class="wf-card" role="group" aria-label="${t("workflows.start.pick-time")}" data-wf-keep="when"><div data-wf-recurrence></div><p class="wf-low wf-quiet">${t("workflows.start.time-rule", { minutes: RUN_MISSED_GRACE_MS / 60_000 })}</p>
  <div class="wf-go">${button(t("workflows.start.done"), "when-done", {}, "primary")}${has ? button(t("workflows.start.off-time"), "when-off", {}, "ghost") : button(t("workflows.start.cancel"), "when-cancel", {}, "ghost")}</div></div>`;

// ── Why it is off, or what became of a time ──

function noteHtml(page: WorkflowsPage): string {
  const { ui } = page, { auto } = ui, flow = ui.flow!;
  if (!auto) return "";
  const look = ui.asking || !flow.start?.time && !flow.start?.watch ? "" : button(t("workflows.start.look"), "auto-look");
  const back = auto.was && !(same(auto.was.steps, flow.steps) && same(auto.was.start, flow.start)) ? (label: string) => button(label, "auto-back", {}, "ghost") : () => "";
  if (auto.added) return problem(auto.added.length ? t("workflows.start.added", { what: listArg(auto.added.map(one => one.title)) }) : t("workflows.start.added-unknown"), look + back(t("workflows.start.back-on")));
  if (auto.taken) return problem(t("workflows.start.taken"), look);
  const { note: said } = auto, at = said && when(said.at);
  if (said?.kind === "changed") {
    const words = said.by === "assistant" ? t("workflows.start.changed-assistant", { time: at! }) : said.by === "tool" ? t("workflows.start.changed-tool", { time: at! }) : t("workflows.start.changed-computer", { time: at! });
    return problem(words, look + back(t("workflows.start.back"))) + (auto.was ? changesHtml(page, auto.was) : "");
  }
  // What it watches stands in its way, not in that of its times.
  const another = button(t("workflows.start.other-thing"), "word", { step: "", about: "thing" }) + (flow.start?.time ? button(t("workflows.start.time-only"), "watch-off", {}, "ghost") : "");
  if (said?.kind === "gone") return problem(t("workflows.start.gone", { thing: flow.start?.watch ? quoted(page, flow.start.watch) : "" }), another);
  if (said?.kind === "loop" && !said.workflow_id) return problem(t("workflows.start.loop-plugin", { thing: flow.start?.watch ? quoted(page, flow.start.watch) : "" }), another);
  if (said?.kind === "loop") return problem(t("workflows.start.loop", { title: said.title || t.text("workflows.flow.untitled") }), `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-wf-open="${esc(said.workflow_id!)}">${t("workflows.start.see-other")}</button>` + (flow.start?.time && flow.start.watch ? button(t("workflows.start.time-only"), "watch-off", {}, "ghost") : ""));
  if (auto.owes && flow.start?.watch) return problem(t("workflows.start.owes", { thing: quoted(page, flow.start.watch) }), "");
  if (said?.kind === "cut") return problem(t("workflows.start.cut", { time: at! }), "");
  if (said?.kind === "busy") return problem(t("workflows.start.busy", { time: at! }), "");
  return auto.missed ? problem(t("workflows.start.missed", { time: when(auto.missed) }), button(t("workflows.start.run-now"), "start")) : "";
}

const MOST_CHANGES = 3;
/** What stands otherwise than when it was turned on, each as the page words it. */
function changesHtml(page: WorkflowsPage, was: NonNullable<AutoView["was"]>): string {
  const { ui } = page, flow = ui.flow!, plain = document.createElement("template");
  const words = (html: string) => { plain.innerHTML = html; return plain.content.textContent!.trim(); };
  const own = (step: WorkflowStep) => step.type === "each" ? { ...step, steps: null } : step.type === "judge" ? { ...step, paths: step.paths?.map(path => path.when) } : step;
  const told = (steps: readonly WorkflowStep[], step: WorkflowStep) => words([stepSentence(ui, steps, step), ...(step.type === "ai" ? [esc(step.instructions)] : []), ...(step.type === "judge" && step.paths ? [...step.paths.map(path => pathSentence(step, path)), restSentence(ui, step)] : [])].filter(Boolean).join(" "));
  const before = new Map(flatSteps(was.steps).map(step => [step.step_id, step])), now = new Map(flatSteps(flow.steps).map(step => [step.step_id, step]));
  const pairs: { readonly was?: string; readonly now?: string }[] = same(was.start, flow.start) ? [] : [{ ...(was.start?.time ? { was: recurrenceTimingText(was.start.time) } : {}), ...(flow.start?.time ? { now: recurrenceTimingText(flow.start.time) } : {}) }].filter(pair => pair.was !== pair.now);
  const thing = (start: WorkflowStart | undefined) => start?.watch && t.text("workflows.start.thing-changes", { thing: quoted(page, start.watch) }), [saw, sees] = [thing(was.start), thing(flow.start)];
  if (saw !== sees) pairs.push({ ...(saw ? { was: saw } : {}), ...(sees ? { now: sees } : {}) });
  for (const [id, step] of before) { const next = now.get(id); if (!next || !same(own(step), own(next))) pairs.push({ was: told(was.steps, step), ...(next ? { now: told(flow.steps, next) } : {}) }); }
  for (const [id, step] of now) if (!before.has(id)) pairs.push({ now: told(flow.steps, step) });
  const more = pairs.length - MOST_CHANGES;
  return pairs.length ? `<dl class="wf-diff">${pairs.slice(0, MOST_CHANGES).map(pair => (pair.was === undefined ? "" : `<dt>${t("workflows.start.before")}</dt><dd><del>${esc(pair.was)}</del></dd>`) + (pair.now === undefined ? "" : `<dt>${t("workflows.start.now")}</dt><dd>${esc(pair.now)}</dd>`)).join("")}</dl>${more > 0 ? note(t("workflows.start.more-changes", { count: more })) : ""}` : "";
}

// ── Before it is turned on ──

/** What is there already and what an earlier run left are the person's to say; the platform's card then lists what they let it do. */
function askingHtml(page: WorkflowsPage, { look, old, left }: Asking): string {
  if (!look) return note(t("workflows.start.counting"));
  const choice = (what: "old" | "left", name: string, count: string, now: string, doing: string, not: string) => `<div class="wf-choice"><span>${name}</span><span class="wf-low">${count}</span><span class="mw-toggle-group" data-slot="toggle-group" role="group" aria-label="${name}">${
    [["skip", not], ["do", doing]].map(([value, label]) => renderToggle({ label: label!, pressed: now === value, attrs: { "data-wf": "auto-choice", "data-about": what, "data-answer": value! } })).join("")}</span></div>`;
  return `<div class="wf-asking">${look.left ? choice("left", t("workflows.start.left"), t("workflows.start.left-count", { count: look.left }), left, t.text("workflows.start.left-do"), t.text("workflows.start.left-skip")) : ""}${
    look.old ? choice("old", t("workflows.start.old"), t("workflows.start.old-count", { count: look.old }), old, t.text("workflows.start.old-do"), t.text("workflows.start.old-skip")) : ""}${look.later ? note(t("workflows.start.later")) : ""}${
    page.ui.auto?.elsewhere ? note(t("workflows.start.elsewhere", { time: when(page.ui.auto.elsewhere) })) : ""}<div class="wf-send" data-wf-grant="${esc([look.request, old, left].join(":"))}"></div></div>`;
}

async function ask(page: WorkflowsPage, hands: StartHands): Promise<void> {
  const { ui, nav } = page;
  if (ui.asking || !await hands.ready() || nav !== page.nav) return;
  const mine: Asking = ui.asking = { look: null, old: "skip", left: "do" };
  hands.draw();
  try {
    const look = await page.api<AutoLook>(`/${encodeURIComponent(ui.flow!.workflow_id)}/auto`);
    if (nav !== page.nav || ui.asking !== mine) return;
    ui.asking = { ...mine, look };
  } catch (error) {
    if (ui.asking === mine) ui.asking = null;
    if (!isAbort(error)) page.failure(error);
  }
  if (nav === page.nav) hands.draw();
}

async function close(page: WorkflowsPage, hands: StartHands): Promise<void> {
  const { ui, nav } = page, id = ui.flow!.workflow_id, own = ui.run && ["running", "waiting", "held", "checking"].includes(ui.run.run.state) && ui.run.run.by && !ui.run.run.by.taken && !ui.run.imported;
  await page.api(`/${encodeURIComponent(id)}/auto/close`, {});
  if (nav !== page.nav) return;
  await hands.reread();
  if (ui.flow?.workflow_id !== id || ui.auto?.on) return;
  page.host.showToast(own ? t.text("workflows.start.closed-stopped") : t.text("workflows.start.closed"));
}

// ── The person's presses, and what is put in place once the page is drawn ──

/** Answers whether the press was one of this part. */
export function startPressed(page: WorkflowsPage, pressed: HTMLElement, hands: StartHands): boolean {
  const { ui } = page, { wf, about, answer, owner, kind, object } = pressed.dataset, run = (work: Promise<void>) => { work.catch(error => { if (!isAbort(error)) page.failure(error); }); };
  if (wf === "auto") { run(ui.auto?.on ? close(page, hands) : ask(page, hands)); return true; }
  if (wf === "auto-look") { run(ask(page, hands)); return true; }
  if (wf === "auto-back") {
    const { was } = ui.auto ?? {}, { workflow_id, start, steps } = ui.flow!;
    if (!was) return true;
    hands.change(was.start ?? null, was.steps);
    const { saving, nav } = page;
    const current = () => nav === page.nav && page.ui.flow?.workflow_id === workflow_id && saving === page.saving && !page.typed;
    void saving.then(() => {
      if (current()) page.host.showToast(t.text("workflows.start.put-back"), { undo: () => { if (current()) hands.change(start ?? null, steps); } });
    }, () => undefined); // The save already showed its failure.
    return true;
  }
  if (wf === "auto-choice") { if (ui.asking) { ui.asking = { ...ui.asking, [about as "old"]: answer as "do" }; hands.draw(); } return true; }
  if (wf === "when-done") { const { timing } = page; if (timing?.editor.usable()) { const { rule, start, time, time_zone } = timing.editor.value(); hands.change({ ...ui.flow!.start, time: { rule, start, time: time!, time_zone } }); } return true; }
  if (wf === "when-off") { const { time: _time, ...rest } = ui.flow!.start ?? {}; hands.change(rest); return true; }
  if (wf === "watch-off") { const { watch: _watch, ...rest } = ui.flow!.start ?? {}; hands.change(rest); return true; }
  if (wf === "watch-thing") {
    const found = ui.objects?.find(one => one.owner === owner && one.kind === kind && one.id === object);
    if (found) hands.change({ ...ui.flow!.start, watch: { owner: found.owner, kind: found.kind, id: found.id, title: found.title } });
    return true;
  }
  if (wf === "when-cancel") { ui.timing = false; hands.draw(); return true; }
  return false;
}

/** The repeat editor and the platform's card each go to the place just drawn for them, and leave with it. */
export function settleStart(page: WorkflowsPage, hands: StartHands): void {
  const { ui, view, host } = page, box = view.querySelector<HTMLElement>("[data-wf-recurrence]"), place = view.querySelector<HTMLElement>("[data-wf-grant]") ?? undefined;
  if (page.timing && page.timing.box !== box) { page.timing.life.abort(); page.timing = undefined; }
  if (box && !page.timing) void placeEditor(page, box);
  if (place === page.granting) return;
  page.granting = place;
  if (!place) return;
  host.grantCard(place, { action: "workflows.auto.open", request_id: place.dataset.wfGrant! }).then(async ({ status }) => {
    if (page.granting !== place) return;
    ui.asking = null;
    if (status !== "decided") { hands.draw(); view.querySelector<HTMLElement>('[data-wf="auto"]')?.focus({ preventScroll: true }); return; }
    const id = ui.flow?.workflow_id;
    await hands.reread();
    if (!id || ui.flow?.workflow_id !== id) return;
    // The card they pressed is gone: they are back at the switch it turned.
    view.querySelector<HTMLElement>('[data-wf="auto"]')?.focus({ preventScroll: true });
    const watch = ui.flow?.start?.watch;
    if (ui.auto?.on && ui.auto.next) host.showToast(t.text("workflows.start.opened", { time: dateArg(ui.auto.next, "month-day-time") }));
    else if (ui.auto?.on && watch) host.showToast(t.text("workflows.start.opened-watch", { thing: quoted(page, watch) }));
  }).catch(error => { if (!isAbort(error)) page.failure(error); });
}

async function placeEditor(page: WorkflowsPage, box: HTMLElement): Promise<void> {
  const { host, ui } = page, life = new AbortController(), signal = AbortSignal.any([host.scope.signal, life.signal]), read = { capability_id: recurrenceReadAction.capability_id };
  const value = ui.flow!.start?.time ?? { rule: { unit: "day" as const, every: 1 }, start: formatLocalDate(), time: "09:00", time_zone: null };
  const mount = (sentence: boolean) => mountRecurrenceEditor(box, { value, signal, onChange: () => { const done = page.view.querySelector<HTMLButtonElement>('[data-wf="when-done"]'); if (done && page.timing) done.disabled = !page.timing.editor.usable(); },
    ...(sentence ? { read: (text: string) => host.invokeAction<RecurrenceReading>(read, { text, start: value.start }, { readOnly: true }) } : {}) });
  // Whether a sentence can be read decides if its line is drawn, so it is known before the editor opens; until then the place is taken.
  page.timing = { box, life, editor: { value: () => value, usable: () => false } };
  const readable = await host.actionAvailability(read).then(answer => answer.available, () => false);
  if (signal.aborted || page.timing?.box !== box) return;
  page.timing = { box, life, editor: mount(readable) };
  box.querySelector<HTMLElement>("input, select, button")?.focus({ preventScroll: true });
}
