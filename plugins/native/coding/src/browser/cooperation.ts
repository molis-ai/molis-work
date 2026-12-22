import { t as uiText, format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { requiredQuery } from "@molis-ai/molis-work-plugin-sdk/browser";
import { sessionTitle, el, showFailure, type PagePorts, type Translate } from "./dom.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";

/** What the delegation dialog holds: the project knowledge picked to go with the task. */
interface Dialog {
  readonly node: HTMLDialogElement;
  picks: { ref: unknown; title: string }[];
  ticket: number;
}

/** The last read: for whom, when, and what was drawn from it. */
interface Reading { owner: string; readAt: number; ticket: number; inFlightId: string; drawnKey: string }

const REREAD_MS = 3000;

/** Reads the session's delegations, messages and background commands, and draws them when they changed. */
async function refresh(coop: Coop, reading: Reading, force = false) {
  const { ports } = coop, { api, current, lifetime } = ports, id = current();
  if (!id) return;
  if (!force && reading.inFlightId === id) return;
  if (!force && reading.owner === id && Date.now() - reading.readAt < REREAD_MS) return;
  const ticket = ++reading.ticket;
  reading.inFlightId = id;
  try {
    const base = "/sessions/" + encodeURIComponent(id);
    const [value, messages, background] = await Promise.all([
      api<Delegations>(base + "/delegations"),
      api<{ messages: Mail[] }>(base + "/messages").catch(() => ({ messages: [] as Mail[] })),
      api<{ commands: BackgroundTask[] | null }>(base + "/background").catch(() => ({ commands: null })),
    ]);
    if (ticket !== reading.ticket || id !== current()) return;
    coop.backgroundUnknown = background.commands === null;
    coop.commands = background.commands ?? (reading.owner === id ? coop.commands : []);
    reading.owner = id;
    reading.readAt = Date.now();
    coop.mail = messages.messages;
    const key = JSON.stringify([id, value, coop.mail, coop.commands, coop.backgroundUnknown, ports.rounds().map(round => [round.run_id, round.phase, round.number])]);
    if (force || key !== reading.drawnKey) {
      reading.drawnKey = key;
      drawBanner(coop, value.incoming);
      drawSection(coop, value);
      drawBackground(coop);
    }
  } catch {
    if (!lifetime.alive || ticket !== reading.ticket) return;
    if (id === current()) coop.banner.hidden = true;
  } finally {
    if (ticket === reading.ticket) reading.inFlightId = "";
  }
}

const fieldQuery = requiredQuery(selector => "delegation dialog: " + selector);
const field = <Found extends HTMLElement>(dialog: Dialog, selector: string) => fieldQuery<Found>(dialog.node, selector);

function drawPicks(_coop: Coop, dialog: Dialog) {
  field(dialog, "[data-coding-delegate-outputs]").replaceChildren(...(dialog.picks.length ? dialog.picks.map(pick => el("p", pick.title, "coding-coop-line")) : [el("p", uiText.text("coding.coop.no-materials"), "coding-coop-note")]));
}

/** Opens the dialog that hands a task to a new session, with the composer's text as the start. */
function openDialog(coop: Coop, dialog: Dialog) {
  const { current, task } = coop.ports;
  if (!current()) return;
  field<HTMLFormElement>(dialog, "form").reset();
  field(dialog, "[data-coding-delegate-status]").textContent = "";
  field<HTMLTextAreaElement>(dialog, "[data-coding-delegate-task]").value = task().trim();
  dialog.picks = [];
  dialog.ticket++;
  drawPicks(coop, dialog);
  field(dialog, "[data-coding-delegate-pick]").hidden = document.documentElement.dataset.knowledgePicker !== "1";
  dialog.node.showModal();
  field(dialog, "[data-coding-delegate-title]").focus();
}

/** Creates the session the task is handed to. */
async function createDelegation(coop: Coop, dialog: Dialog, reading: Reading, event: Event) {
  const { ports } = coop, { api, current, status, lifetime } = ports;
  event.preventDefault();
  const id = current(), message = field(dialog, "[data-coding-delegate-status]"), send = field<HTMLButtonElement>(dialog, "[data-coding-delegate-create]");
  const task = field<HTMLTextAreaElement>(dialog, "[data-coding-delegate-task]").value.trim(), title = field<HTMLInputElement>(dialog, "[data-coding-delegate-title]").value.trim();
  if (!task) {
    message.textContent = uiText.text("coding.coop.write-task");
    return;
  }
  const materials = dialog.picks;
  send.disabled = true;
  message.textContent = uiText.text("coding.coop.creating");
  try {
    const result = await api<{ delivery_unconfirmed?: boolean; session: { title: string } }>("/sessions/" + encodeURIComponent(id) + "/delegations", "POST", { task, ...(title ? { title } : {}), materials });
    dialog.node.close();
    await ports.refreshSessions();
    status(result.delivery_unconfirmed ? uiText.text("coding.coop.unconfirmed") : uiText.text("coding.coop.created", { title: sessionTitle(result.session) }), Boolean(result.delivery_unconfirmed));
    await refresh(coop, reading, true);
  } catch (error) {
    if (!lifetime.alive) return;
    showFailure(message, error);
  } finally {
    send.disabled = false;
  }
}

/** The cooperation panels of a session: the delegation it received, the ones it made, its messages and its background commands. */
export function cooperationClient(ports: CooperationPorts): CooperationClient {
  const { lifetime, q } = ports;
  const reading: Reading = { owner: "", readAt: 0, ticket: 0, inFlightId: "", drawnKey: "" };
  const coop: Coop = {
    ports, banner: q("[data-coding-delegation-banner]"), section: q("[data-coding-cooperation]"), backgroundSection: q("[data-coding-background]"),
    mail: [], commands: [], backgroundUnknown: false, again: () => refresh(coop, reading, true),
  };
  // What goes with the task is picked from project knowledge in the page's one picker (specs/project-knowledge PMAT-18), as the
  // next round's materials are; the other session reads each piece by its reference when its round starts.
  const dialog: Dialog = { node: q<HTMLDialogElement>("[data-coding-delegate-dialog]"), picks: [], ticket: 0 };
  lifetime.listen(field(dialog, "[data-coding-delegate-pick]"), "click", () => {
    document.dispatchEvent(new CustomEvent("molis-work:knowledge-pick", { detail: { request_id: "coding-delegate:" + (++dialog.ticket), selected: structuredClone(dialog.picks) } }));
  });
  lifetime.listen(document, "molis-work:knowledge-picked", event => {
    const detail: { request_id?: unknown; outcome?: unknown; items?: { ref: unknown; title: string; hint?: string }[] } | null = event instanceof CustomEvent ? event.detail : null;
    if (String(detail?.request_id || "") !== "coding-delegate:" + dialog.ticket || !dialog.node.open || detail?.outcome !== "confirmed") return;
    dialog.picks = (detail.items || []).map(item => ({ ref: item.ref, title: item.hint ? item.title + " · " + item.hint : item.title }));
    drawPicks(coop, dialog);
  });
  lifetime.listen(field(dialog, "form"), "submit", event => createDelegation(coop, dialog, reading, event));
  lifetime.listen(field(dialog, "[data-coding-delegate-cancel]"), "click", () => dialog.node.close());
  return {
    refresh: force => refresh(coop, reading, force),
    openDialog: async () => openDialog(coop, dialog),
    reset() {
      reading.ticket++;
      reading.owner = "";
      reading.readAt = 0;
      reading.inFlightId = "";
      reading.drawnKey = "";
      coop.mail = [];
      coop.commands = [];
      coop.backgroundUnknown = false;
      for (const part of [coop.backgroundSection, coop.banner, coop.section]) {
        part.hidden = true;
        part.replaceChildren();
      }
    },
  };
}

// Merged from browser/cooperation-types.ts
/** The other end of a delegation or message: a session. */
export interface Side { readonly session_id: string; readonly title?: string | null; readonly untitled?: boolean; readonly delegated?: boolean; readonly state?: string | null }

export interface Delivery {
  readonly delivery_id: string;
  readonly state: string;
  readonly kind: string;
  readonly run_id: string;
  readonly title: string;
  readonly note?: string;
  readonly reason?: string;
  readonly sent_at: number;
  readonly decided_at?: number;
  readonly artifact?: ArtifactReference;
}

export interface Receipt { readonly event: string; readonly at: number; readonly note?: string; readonly recorded_only?: boolean }

/** Work one session handed to another, as `GET /sessions/<id>/delegations` lists it. */
export interface Delegation {
  readonly delegation_id: string;
  readonly revision: number;
  readonly title: string;
  readonly state: string;
  readonly state_label: string;
  readonly task: string;
  readonly from?: Side;
  readonly to?: Side;
  readonly to_session?: string;
  readonly deliveries: readonly Delivery[];
  readonly receipts: readonly Receipt[];
}

export interface Delegations {
  readonly outgoing: readonly Delegation[];
  readonly incoming: Delegation | null;
  readonly related: readonly (Side & { readonly relation: readonly string[] })[];
}

/** A message between sessions. */
export interface Mail {
  readonly message_id: string;
  readonly kind: string;
  readonly state: string;
  readonly outgoing: boolean;
  readonly await_reply?: boolean;
  readonly peer?: Side | null;
  readonly to_title?: string;
  readonly from_title?: string;
  readonly sent_at_ms: number;
  readonly body: string;
  readonly history?: readonly { readonly event: string; readonly note?: string }[];
}

/** A command a round left running in the background. */
export interface BackgroundTask {
  readonly task_id: string;
  readonly state: string;
  readonly summary: string;
  readonly exit_code?: number;
  readonly started_at_ms: number;
  readonly ended_at_ms?: number;
}

export interface RoundLine { readonly run_id: string; readonly number: number; readonly phase: string }

export interface CooperationPorts extends Pick<PagePorts, "lifetime" | "translate" | "q" | "api" | "current" | "status"> {
  readonly openSession: (id: string, title: string) => unknown;
  readonly refreshSessions: () => Promise<unknown>;
  readonly rounds: () => readonly RoundLine[];
  /** Puts the task in the composer. */
  readonly prefill: (text: string) => void;
  /** What the composer holds now: the delegate dialog starts from it. */
  readonly task: () => string;
  /** A taken delivery was attached to the session's materials: the page's selection follows. */
  readonly materialsChanged: () => Promise<void>;
  readonly openArtifact?: (reference: ArtifactReference, title: string) => void;
}

export interface CooperationClient {
  refresh(force?: boolean): Promise<void>;
  openDialog(): Promise<void>;
  /** Clears everything it drew (another session is on show). */
  reset(): void;
}

/** What the cooperation panels share: the places they draw into, what was read, and how to read again. */
export interface Coop {
  readonly ports: CooperationPorts;
  readonly banner: HTMLElement;
  readonly section: HTMLElement;
  readonly backgroundSection: HTMLElement;
  mail: readonly Mail[];
  commands: readonly BackgroundTask[];
  backgroundUnknown: boolean;
  /** Reads everything again and draws it. */
  readonly again: () => Promise<void>;
}

// Merged from browser/cooperation-draw.ts
type Variant = "secondary" | "ghost" | "";

const time = (value: number | undefined) => value ? format.date(new Date(value).toISOString(), "datetime") : "";
const ENDED = ["completed", "rejected", "cancelled", "failed"];

/** The words and tones of every state the panels name. */
function words(_L: Translate) {
  return {
    event: { submitted: uiText.text("coding.coop.event.submitted"), delivered: uiText.text("coding.coop.event.delivered"), accepted: uiText.text("coding.coop.event.accepted"), started: uiText.text("coding.coop.event.started"), "delivery-sent": uiText.text("coding.coop.event.delivery-sent"), "delivery-accepted": uiText.text("coding.coop.event.delivery-accepted"), "delivery-rejected": uiText.text("coding.coop.event.delivery-rejected"), completed: uiText.text("coding.coop.event.completed"), rejected: uiText.text("coding.coop.event.rejected"), cancelled: uiText.text("coding.state.cancelled"), failed: uiText.text("coding.timeline.failed") } as Readonly<Record<string, string>>,
    session: { idle: uiText.text("coding.state.idle"), running: uiText.text("coding.state.running"), paused: uiText.text("coding.state.paused"), "waiting-answer": uiText.text("coding.state.waiting-answer"), "waiting-approval": uiText.text("coding.state.waiting-approval"), failed: uiText.text("coding.state.failed"), stopped: uiText.text("coding.phase.stopped"), cancelled: uiText.text("coding.state.cancelled"), "reconcile-required": uiText.text("coding.coop.state.reconcile"), queued: uiText.text("coding.state.queued"), done: uiText.text("coding.state.done") } as Readonly<Record<string, string>>,
    delegation: { received: uiText.text("coding.coop.state.received"), delivered: uiText.text("coding.coop.state.delivered"), accepted: uiText.text("coding.coop.state.accepted"), committing: uiText.text("coding.coop.state.committing"), completed: uiText.text("coding.coop.state.completed"), rejected: uiText.text("coding.coop.state.rejected"), cancelled: uiText.text("coding.coop.state.cancelled"), failed: uiText.text("coding.coop.state.failed") } as Readonly<Record<string, string>>,
    mailKind: { request: uiText.text("coding.coop.mail.request"), reply: uiText.text("coding.coop.mail.reply"), notice: uiText.text("coding.coop.mail.notice") } as Readonly<Record<string, string>>,
    mailState: { queued: uiText.text("coding.coop.mail.queued"), delivered: uiText.text("coding.coop.mail.delivered"), accepted: uiText.text("coding.coop.event.accepted"), completed: uiText.text("coding.board.phase.completed"), rejected: uiText.text("coding.coop.event.rejected"), cancelled: uiText.text("coding.coop.mail.cancelled"), expired: uiText.text("coding.coop.mail.expired") } as Readonly<Record<string, string>>,
    mailEndNote: {
      "mail.recipient_failed": uiText.text("coding.coop.mail.ended-failed"),
      "mail.recipient_tripped": uiText.text("coding.coop.mail.ended-tripped"),
    } as Readonly<Record<string, string>>,
    task: { running: uiText.text("coding.coop.task.running"), succeeded: uiText.text("coding.coop.task.succeeded"), failed: uiText.text("coding.timeline.failed"), stopped: uiText.text("coding.phase.stopped"), interrupted: uiText.text("coding.coop.task.interrupted") } as Readonly<Record<string, string>>,
  };
}
const TONE: Readonly<Record<string, string>> = { received: "attention", delivered: "attention", accepted: "progress", committing: "progress", completed: "done", rejected: "blocked", cancelled: "idle", failed: "blocked" };
const RING: Readonly<Record<string, string>> = { received: "approval", delivered: "approval", accepted: "ready", committing: "running", completed: "done", rejected: "cancelled", cancelled: "cancelled", failed: "failed" };
const MAIL_TONE: Readonly<Record<string, string>> = { queued: "attention", delivered: "progress", accepted: "progress", completed: "done", rejected: "blocked", cancelled: "idle", expired: "idle" };
const MAIL_RING: Readonly<Record<string, string>> = { queued: "queued", delivered: "waiting", accepted: "ready", completed: "round-ended", rejected: "cancelled", cancelled: "cancelled", expired: "stale" };
const TASK_TONE: Readonly<Record<string, string>> = { running: "progress", succeeded: "done", failed: "blocked", stopped: "idle", interrupted: "attention" };

function button(coop: Coop, label: string, variant: Variant, handler: () => unknown) {
  const node = el("button", label, "mw-btn" + (variant ? " mw-btn--" + variant : ""));
  node.type = "button";
  coop.ports.lifetime.listen(node, "click", handler);
  return node;
}

/** Posts a change to a delegation, says it is done, and reads again. Returns true only when the action succeeded while still on the same session. */
async function act(coop: Coop, path: string, body: unknown, done?: string): Promise<boolean> {
  const { api, current, status, lifetime } = coop.ports;
  const owner = current();
  if (!owner) return false;
  try {
    await api("/sessions/" + encodeURIComponent(owner) + "/delegations" + path, "POST", body);
    const same = lifetime.alive && current() === owner;
    if (same && done) status(done);
    if (same) await coop.again();
    return lifetime.alive && current() === owner;
  } catch (error) {
    if (!lifetime.alive) return false;
    if (current() === owner) {
      status({ error });
      await coop.again();
    }
    return false;
  }
}

/** Posts a request that stops or withdraws something, says so, and reads again. */
async function post(coop: Coop, path: string, said: string) {
  const { api, current, status, lifetime } = coop.ports;
  try {
    await api("/sessions/" + encodeURIComponent(current()) + path, "POST", {});
    status(said);
  } catch (error) {
    if (!lifetime.alive) return;
    status({ error });
  }
  await coop.again();
}

function receipts(coop: Coop, delegation: Delegation) {
  const readText = coop.ports.translate, word = words(readText).event;
  const details = el("details", "", "coding-coop-receipts"), list = el("ol");
  for (const receipt of delegation.receipts) {
    const item = el("li");
    item.append(el("span", word[receipt.event] || receipt.event, "coding-coop-event"), el("time", time(receipt.at)));
    if (receipt.note) item.append(el("span", receipt.note, "coding-coop-note"));
    if (receipt.recorded_only) item.append(el("span", uiText.text("coding.coop.late"), "coding-coop-late"));
    list.append(item);
  }
  details.append(el("summary", uiText.text("coding.coop.receipts", { count: delegation.receipts.length })), list);
  return details;
}

function stateChip(readText: Translate, delegation: Delegation) {
  const chip = el("span", words(readText).delegation[delegation.state] || delegation.state_label, "mw-status mw-status--plain");
  chip.dataset.tone = TONE[delegation.state] || "idle";
  chip.dataset.mwState = RING[delegation.state] || "verify";
  return chip;
}

const sessionLink = (coop: Coop, side: Side | null | undefined) => side != null && side.title != null
  ? button(coop, uiText.text("coding.coop.quoted", { title: sessionTitle(side) }), "ghost", () => void coop.ports.openSession(side.session_id, sessionTitle(side)))
  : el("span", uiText.text("coding.coop.gone"), "coding-coop-gone");

/** A form that asks for an optional note, then hands it to the handler. */
function reasonForm(coop: Coop, label: string, confirm: string, handler: (reason: string) => unknown) {
  const form = el("form", "", "coding-coop-reason"), input = el("textarea", "", "mw-textarea"), send = el("button", confirm, "mw-btn mw-btn--secondary");
  input.rows = 2;
  input.setAttribute("aria-label", label);
  input.placeholder = label;
  send.type = "submit";
  form.append(input, send);
  coop.ports.lifetime.listen(form, "submit", event => {
    event.preventDefault();
    void handler(input.value.trim());
  });
  return form;
}

/** Commands a round left running in the background, with a button to stop each. */
export function drawBackground(coop: Coop) {
  const { translate: readText } = coop.ports, section = coop.backgroundSection, word = words(readText).task;
  section.hidden = !coop.commands.length && !coop.backgroundUnknown;
  section.replaceChildren();
  if (section.hidden) return;
  section.append(el("h3", uiText.text("coding.results.background")));
  if (coop.backgroundUnknown) section.append(el("p", uiText.text("coding.coop.state-unreadable")));
  const list = el("ol", "", "coding-coop-mail coding-background-list");
  for (const task of coop.commands.slice().reverse()) list.append(backgroundItem(coop, task, word));
  section.append(list);
}

function backgroundItem(coop: Coop, task: BackgroundTask, word: Readonly<Record<string, string>>) {
  const item = el("li"), head = el("div", "", "coding-coop-head"), chip = el("span", word[task.state] || task.state, "mw-status mw-status--plain");
  chip.dataset.tone = TASK_TONE[task.state] || "idle";
  chip.dataset.mwState = task.state === "succeeded" ? "done" : task.state;
  item.dataset.state = task.state;
  head.append(el("code", task.summary, "coding-background-command"), chip);
  const line = el("p", "", "coding-coop-line");
  line.append(el("span", (task.exit_code === undefined ? "" : "exit " + task.exit_code + " · ") + uiText.text("coding.coop.started-at", { time: time(task.started_at_ms) }) + (task.ended_at_ms ? " · " + uiText.text("coding.coop.ended-at", { time: time(task.ended_at_ms) }) : ""), "coding-coop-note"));
  item.append(head, line);
  if (task.state === "running") item.append(button(coop, uiText.text("coding.coop.stop"), "ghost", () => post(coop, "/background/" + encodeURIComponent(task.task_id) + "/stop", uiText.text("coding.coop.stopped-command"))));
  return item;
}

/** A work-in-progress hand-off the other session delivered: the choice of which round and which result to deliver. */
function deliverForm(coop: Coop, incoming: Delegation, path: string) {
  const { lifetime } = coop.ports, finished = coop.ports.rounds().filter(round => round.phase === "completed");
  const form = el("form", "", "coding-coop-deliver"), choice = el("select", "", "mw-select"), kind = el("select", "", "mw-select"), note = el("input", "", "mw-input"), send = el("button", uiText.text("coding.coop.deliver"), "mw-btn mw-btn--secondary");
  for (const round of finished.slice().reverse()) {
    const option = el("option", uiText.text("coding.turn.number", { number: round.number }));
    option.value = round.run_id;
    choice.append(option);
  }
  for (const [value, label] of [["report", uiText.text("coding.coop.kind.report")], ["changeset", uiText.text("coding.coop.kind.changeset")]] as const) {
    const option = el("option", label);
    option.value = value;
    kind.append(option);
  }
  choice.setAttribute("aria-label", uiText.text("coding.coop.which-turn"));
  kind.setAttribute("aria-label", uiText.text("coding.coop.which-result"));
  note.placeholder = uiText.text("coding.coop.note-optional");
  note.setAttribute("aria-label", uiText.text("coding.coop.note"));
  send.type = "submit";
  form.append(choice, kind, note, send);
  lifetime.listen(form, "submit", event => {
    event.preventDefault();
    send.disabled = true;
    void act(coop, path + "/deliveries", { run_id: choice.value, kind: kind.value, note: note.value, expected_revision: incoming.revision }, uiText.text("coding.coop.delivered"))
      .then(ok => {
        if (!ok && lifetime.alive && send.isConnected) send.disabled = false;
      });
  });
  return form;
}

/** What the incoming delegation is waiting for while it is being carried out. */
function committing(coop: Coop, incoming: Delegation, path: string) {
  const { banner } = coop, finished = coop.ports.rounds().filter(round => round.phase === "completed");
  const pending = incoming.deliveries.find(item => item.state === "sent");
  if (pending) {
    const number = coop.ports.rounds().find(round => round.run_id === pending.run_id)?.number || "?";
    banner.append(el("p", pending.kind === "report" ? uiText.text("coding.coop.delivered-report", { number }) : uiText.text("coding.coop.delivered-change", { number }), "coding-coop-note"));
  } else if (!finished.length) {
    banner.append(el("p", uiText.text("coding.coop.deliver-later"), "coding-coop-note"));
  } else {
    banner.append(deliverForm(coop, incoming, path));
  }
  for (const delivery of incoming.deliveries.filter(item => item.state === "rejected").slice(-1)) banner.append(el("p", uiText.text("coding.coop.last-rejected", { reason: delivery.reason ?? "" }), "coding-coop-rejected"));
}

/** The accept and reject buttons of a delegation that has arrived. */
function answerRow(coop: Coop, incoming: Delegation, path: string) {
  const row = el("div", "", "coding-coop-actions");
  const reject = (why: string) => reasonForm(coop, why, uiText.text("coding.coop.reject-ok"), reason => act(coop, path, { action: "reject", reason, expected_revision: incoming.revision }, uiText.text("coding.coop.rejected")));
  if (incoming.state === "delivered") {
    row.append(button(coop, uiText.text("coding.coop.accept"), "secondary", () => {
      const owner = coop.ports.current();
      void act(coop, path, { action: "accept", expected_revision: incoming.revision }, uiText.text("coding.coop.accepted"))
        .then(ok => {
          if (ok && coop.ports.current() === owner) coop.ports.prefill(incoming.task);
        });
    }), button(coop, uiText.text("coding.coop.reject"), "ghost", () => {
      row.replaceChildren(reject(uiText.text("coding.coop.reject-why-seen")));
      row.querySelector("textarea")?.focus();
    }));
  } else {
    row.append(button(coop, uiText.text("coding.coop.reject"), "ghost", () => row.replaceChildren(reject(uiText.text("coding.coop.reject-why")))));
  }
  return row;
}

/** The delegation another session handed to this one: what it asks, and what can be done with it now. */
export function drawBanner(coop: Coop, incoming: Delegation | null) {
  const { translate: readText } = coop.ports, { banner } = coop;
  banner.hidden = !incoming;
  banner.replaceChildren();
  if (!incoming) return;
  const head = el("div", "", "coding-coop-head");
  head.append(el("strong", uiText.text("coding.coop.incoming")), stateChip(readText, incoming));
  const from = el("p", "", "coding-coop-line");
  from.append(document.createTextNode(uiText.text("coding.coop.from")), sessionLink(coop, incoming.from), document.createTextNode(" · " + sessionTitle({ title: incoming.title, untitled: !incoming.title })));
  const ended = ENDED.includes(incoming.state);
  banner.classList.toggle("is-ended", ended);
  if (ended) {
    head.append(from);
    banner.append(head, receipts(coop, incoming));
    return;
  }
  const task = el("details", "", "coding-coop-task");
  task.append(el("summary", uiText.text("coding.coop.task")), el("p", incoming.task));
  banner.append(head, from, task);
  const path = "/" + encodeURIComponent(incoming.delegation_id);
  if (incoming.state === "delivered") {
    banner.append(el("p", uiText.text("coding.coop.accept-note"), "coding-coop-note"), answerRow(coop, incoming, path));
  } else if (incoming.state === "accepted") {
    banner.append(el("p", uiText.text("coding.coop.accepted-note"), "coding-coop-note"), answerRow(coop, incoming, path));
  } else if (incoming.state === "committing") {
    committing(coop, incoming, path);
  } else {
    banner.append(el("p", incoming.state === "completed" ? uiText.text("coding.coop.completed") : (incoming.receipts.at(-1)?.note || words(readText).delegation[incoming.state] || incoming.state_label), "coding-coop-note"));
  }
  banner.append(receipts(coop, incoming));
}

/** One message between sessions. */
function mailItem(coop: Coop, message: Mail, word: ReturnType<typeof words>) {
  const item = el("li"), head = el("div", "", "coding-coop-head"), line = el("p", "", "coding-coop-line");
  item.dataset.state = message.state;
  const ending = message.state === "cancelled" ? message.history?.find(entry => entry.event === "failed" || entry.event === "stopped") : undefined;
  const failed = ending?.event === "failed", stopped = ending?.event === "stopped";
  const chip = el("span", failed ? uiText.text("coding.coop.mail.failed") : stopped ? uiText.text("coding.phase.stopped") : (word.mailState[message.state] || message.state), "mw-status mw-status--plain");
  chip.dataset.tone = failed ? "blocked" : (MAIL_TONE[message.state] || "idle");
  chip.dataset.mwState = failed ? "failed" : stopped ? "stopped" : MAIL_RING[message.state] || "verify";
  const kind = word.mailKind[message.kind] || message.kind;
  head.append(el("strong", (message.outgoing ? uiText.text("coding.coop.mail.sent", { kind }) : uiText.text("coding.coop.mail.received", { kind })) + (message.await_reply && ["queued", "delivered", "accepted"].includes(message.state) ? uiText.text("coding.coop.mail.awaiting") : "")), chip);
  line.append(document.createTextNode(message.outgoing ? uiText.text("coding.coop.mail.to") : uiText.text("coding.coop.mail.from")), message.peer ? sessionLink(coop, message.peer) : el("span", uiText.text("coding.coop.quoted", { title: (message.outgoing ? message.to_title : message.from_title) ?? "" })), el("time", time(message.sent_at_ms)));
  const body = el("details", "", "coding-coop-task");
  body.append(el("summary", message.body.split("\n")[0]?.slice(0, 80) ?? ""), el("p", message.body));
  item.append(head, line, body);
  if (stopped && ending.note) item.append(el("p", word.mailEndNote[ending.note] || ending.note, "coding-coop-note"));
  if (message.outgoing && ["queued", "delivered", "accepted"].includes(message.state)) item.append(button(coop, uiText.text("coding.coop.withdraw"), "ghost", () => post(coop, "/messages/" + encodeURIComponent(message.message_id) + "/cancel", uiText.text("coding.coop.withdrawn"))));
  return item;
}

function drawMail(coop: Coop) {
  if (!coop.mail.length) return;
  const word = words(coop.ports.translate), list = el("ol", "", "coding-coop-mail");
  for (const message of coop.mail.slice().reverse()) list.append(mailItem(coop, message, word));
  coop.section.append(el("h4", uiText.text("coding.coop.mail")), list);
}

/** One delivery of a delegation this session handed out: what came back, and the buttons to take or decline it. */
function deliveryRow(coop: Coop, delegation: Delegation, delivery: Delivery, path: string, open: boolean) {
  const { openArtifact } = coop.ports, row = el("div", "", "coding-coop-delivery");
  row.dataset.state = delivery.state;
  row.append(el("p", uiText.text("coding.coop.delivery", { kind: delivery.kind === "report" ? uiText.text("coding.coop.report") : uiText.text("coding.coop.change") }) + " · " + delivery.title + (delivery.note ? " · " + delivery.note : "") + " · " + time(delivery.sent_at)));
  const artifact = delivery.artifact;
  if (artifact && openArtifact) row.append(button(coop, delivery.kind === "report" ? uiText.text("coding.coop.open-report") : uiText.text("coding.coop.open-change"), "ghost", () => openArtifact(artifact, delivery.title)));
  const decide = path + "/deliveries/" + encodeURIComponent(delivery.delivery_id);
  if (delivery.state === "sent" && open) {
    const actions = el("div", "", "coding-coop-actions");
    actions.append(button(coop, uiText.text("coding.coop.take"), "secondary", () => {
      const owner = coop.ports.current();
      void act(coop, decide, { decision: "accept", expected_revision: delegation.revision }, uiText.text("coding.coop.taken"))
        .then(ok => {
          if (ok && coop.ports.current() === owner) void coop.ports.materialsChanged();
        });
    }), button(coop, uiText.text("coding.coop.decline"), "ghost", () => {
      actions.replaceChildren(reasonForm(coop, uiText.text("coding.coop.decline-why"), uiText.text("coding.coop.confirm"), reason => act(coop, decide, { decision: "reject", reason, expected_revision: delegation.revision }, uiText.text("coding.coop.declined"))));
    }));
    row.append(actions);
  } else if (delivery.state !== "sent") {
    row.append(el("p", delivery.state === "accepted" ? uiText.text("coding.coop.took-at", { time: time(delivery.decided_at) }) : uiText.text("coding.coop.not-taken", { reason: delivery.reason ?? "" }), "coding-coop-note"));
  }
  return row;
}

/** A delegation this session handed to another. */
function outgoingCard(coop: Coop, delegation: Delegation) {
  const readText = coop.ports.translate, word = words(readText);
  const card = el("article", "", "coding-coop-card"), head = el("div", "", "coding-coop-head"), path = "/" + encodeURIComponent(delegation.delegation_id);
  head.append(el("strong", sessionTitle({ title: delegation.title, untitled: !delegation.title })), stateChip(readText, delegation));
  const open = !ENDED.includes(delegation.state), to = el("p", "", "coding-coop-line");
  to.append(document.createTextNode(uiText.text("coding.coop.delegated-to")), sessionLink(coop, delegation.to));
  if (delegation.to?.state) to.append(el("span", uiText.text("coding.coop.there", { state: word.session[delegation.to.state] || delegation.to.state }), "coding-coop-note"));
  card.append(head, to);
  for (const delivery of delegation.deliveries) card.append(deliveryRow(coop, delegation, delivery, path, open));
  if (delegation.state === "received") card.append(button(coop, uiText.text("coding.coop.retry"), "secondary", () => void act(coop, path, { action: "deliver", expected_revision: delegation.revision })));
  if (open) card.append(button(coop, uiText.text("coding.coop.cancel"), "ghost", () => void act(coop, path, { action: "cancel", expected_revision: delegation.revision }, uiText.text("coding.coop.cancelled"))));
  card.append(receipts(coop, delegation));
  return card;
}

/** Every delegation of the session, the sessions related to it, and its messages. */
export function drawSection(coop: Coop, value: Delegations) {
  const { translate: readText } = coop.ports, { section } = coop, word = words(readText);
  const empty = !value.outgoing.length && !value.related.length && !value.incoming && !coop.mail.length;
  section.hidden = empty;
  section.replaceChildren();
  if (empty) return;
  section.append(el("h3", uiText.text("coding.results.cooperation")));
  for (const delegation of value.outgoing) section.append(outgoingCard(coop, delegation));
  if (value.incoming) {
    const line = el("p", "", "coding-coop-line");
    line.append(document.createTextNode(uiText.text("coding.coop.came-from")), sessionLink(coop, value.incoming.from), document.createTextNode(uiText.text("coding.coop.came-from-after", { state: word.delegation[value.incoming.state] || value.incoming.state_label })));
    section.append(line);
  }
  const others = value.related.filter(item => !value.outgoing.some(delegation => delegation.to_session === item.session_id));
  if (others.length) {
    const list = el("ul", "", "coding-coop-related");
    for (const item of others) {
      const entry = el("li");
      entry.append(sessionLink(coop, item), el("span", format.list.text(item.relation) + (item.state ? " · " + (word.session[item.state] || item.state) : ""), "coding-coop-note"));
      list.append(entry);
    }
    section.append(el("h4", uiText.text("coding.coop.related")), list);
  }
  drawMail(coop);
}
