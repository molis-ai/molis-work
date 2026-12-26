import { t as uiText, format } from "@molis-ai/molis-work-plugin-sdk/ui";
import { sessionTitle, el, type PagePorts } from "./dom.js";

/** The other end of a message: a session. */
interface Peer { readonly session_id: string; readonly title?: string | null; readonly untitled?: boolean }

/** A message between sessions. */
interface Mail {
  readonly message_id: string;
  readonly kind: string;
  readonly state: string;
  readonly outgoing: boolean;
  readonly await_reply?: boolean;
  readonly peer?: Peer | null;
  readonly to_title?: string;
  readonly from_title?: string;
  readonly sent_at_ms: number;
  readonly body: string;
  readonly history?: readonly { readonly event: string; readonly note?: string }[];
}

/** A command a round left running in the background. */
interface BackgroundTask {
  readonly task_id: string;
  readonly state: string;
  readonly summary: string;
  readonly exit_code?: number;
  readonly started_at_ms: number;
  readonly ended_at_ms?: number;
}

export interface SessionMailPorts extends Pick<PagePorts, "lifetime" | "q" | "api" | "current" | "status"> {
  readonly openSession: (id: string, title: string) => unknown;
}

export interface SessionMailClient {
  refresh(force?: boolean): Promise<void>;
  /** Clears everything it drew (another session is on show). */
  reset(): void;
}

/** What the two sections share: the places they draw into, what was read, and how to read again. */
interface Sections {
  readonly ports: SessionMailPorts;
  readonly mailSection: HTMLElement;
  readonly backgroundSection: HTMLElement;
  mail: readonly Mail[];
  /** The messages could not be read now: `mail` is what was read before. */
  mailUnknown: boolean;
  commands: readonly BackgroundTask[];
  backgroundUnknown: boolean;
  /** Reads everything again and draws it. */
  readonly again: () => Promise<void>;
}

/** The last read: for whom, when, and what was drawn from it. */
interface Reading { owner: string; readAt: number; ticket: number; inFlightId: string; drawnKey: string }

const REREAD_MS = 3000;

/** Reads the session's messages and background commands, and draws them when they changed. */
async function refresh(sections: Sections, reading: Reading, force = false) {
  const { api, current } = sections.ports, id = current();
  if (!id) return;
  if (!force && reading.inFlightId === id) return;
  if (!force && reading.owner === id && Date.now() - reading.readAt < REREAD_MS) return;
  const ticket = ++reading.ticket;
  reading.inFlightId = id;
  try {
    const base = "/sessions/" + encodeURIComponent(id);
    const [messages, background] = await Promise.all([
      api<{ messages: Mail[] | null }>(base + "/messages").catch(() => ({ messages: null })),
      api<{ commands: BackgroundTask[] | null }>(base + "/background").catch(() => ({ commands: null })),
    ]);
    if (ticket !== reading.ticket || id !== current()) return;
    const same = reading.owner === id;
    sections.backgroundUnknown = background.commands === null;
    sections.commands = background.commands ?? (same ? sections.commands : []);
    reading.owner = id;
    reading.readAt = Date.now();
    sections.mail = messages.messages ?? (same ? sections.mail : []);
    sections.mailUnknown = messages.messages === null;
    const key = JSON.stringify([id, sections.mail, sections.mailUnknown, sections.commands, sections.backgroundUnknown]);
    if (force || key !== reading.drawnKey) {
      reading.drawnKey = key;
      drawMail(sections);
      drawBackground(sections);
    }
  } finally {
    if (ticket === reading.ticket) reading.inFlightId = "";
  }
}

/** The messages a session exchanged with others of the project, and the commands its rounds left running, in the results panel. */
export function sessionMail(ports: SessionMailPorts): SessionMailClient {
  const reading: Reading = { owner: "", readAt: 0, ticket: 0, inFlightId: "", drawnKey: "" };
  const sections: Sections = { ports, mailSection: ports.q("[data-coding-mail]"), backgroundSection: ports.q("[data-coding-background]"),
    mail: [], mailUnknown: false, commands: [], backgroundUnknown: false, again: () => refresh(sections, reading, true) };
  return {
    refresh: force => refresh(sections, reading, force),
    reset() {
      reading.ticket++;
      reading.owner = "";
      reading.readAt = 0;
      reading.inFlightId = "";
      reading.drawnKey = "";
      sections.mail = [];
      sections.commands = [];
      sections.backgroundUnknown = sections.mailUnknown = false;
      for (const part of [sections.backgroundSection, sections.mailSection]) {
        part.hidden = true;
        part.replaceChildren();
      }
    },
  };
}

const time = (value: number | undefined) => value ? format.date(new Date(value).toISOString(), "datetime") : "";

const mailKinds = (): Readonly<Record<string, string>> => ({ request: uiText.text("coding.mail.request"), reply: uiText.text("coding.mail.reply"), notice: uiText.text("coding.mail.notice") });
const mailStates = (): Readonly<Record<string, string>> => ({ queued: uiText.text("coding.mail.queued"), delivered: uiText.text("coding.mail.delivered"), accepted: uiText.text("coding.mail.accepted"), completed: uiText.text("coding.board.phase.completed"),
  rejected: uiText.text("coding.mail.rejected"), cancelled: uiText.text("coding.mail.cancelled"), expired: uiText.text("coding.mail.expired") });
const mailEndNotes = (): Readonly<Record<string, string>> => ({ "mail.recipient_failed": uiText.text("coding.mail.ended-failed"), "mail.recipient_tripped": uiText.text("coding.mail.ended-tripped") });
const taskStates = (): Readonly<Record<string, string>> => ({ running: uiText.text("coding.background.running"), succeeded: uiText.text("coding.background.succeeded"), failed: uiText.text("coding.timeline.failed"),
  stopped: uiText.text("coding.phase.stopped"), interrupted: uiText.text("coding.background.interrupted") });
const MAIL_TONE: Readonly<Record<string, string>> = { queued: "attention", delivered: "progress", accepted: "progress", completed: "done", rejected: "blocked", cancelled: "idle", expired: "idle" };
const MAIL_RING: Readonly<Record<string, string>> = { queued: "queued", delivered: "waiting", accepted: "ready", completed: "round-ended", rejected: "cancelled", cancelled: "cancelled", expired: "stale" };
const TASK_TONE: Readonly<Record<string, string>> = { running: "progress", succeeded: "done", failed: "blocked", stopped: "idle", interrupted: "attention" };
/** The states in which a message still waits for something, so its sender may take it back. */
const OPEN = ["queued", "delivered", "accepted"];

function button(sections: Sections, label: string, handler: () => unknown) {
  const node = el("button", label, "mw-btn mw-btn--ghost");
  node.type = "button";
  sections.ports.lifetime.listen(node, "click", handler);
  return node;
}

/** Posts a request that stops or withdraws something, says so, and reads again. */
async function post(sections: Sections, path: string, said: string) {
  const { api, current, status, lifetime } = sections.ports;
  try {
    await api("/sessions/" + encodeURIComponent(current()) + path, "POST", {});
    status(said);
  } catch (error) {
    if (!lifetime.alive) return;
    status({ error });
  }
  await sections.again();
}

/** Commands a round left running in the background, with a button to stop each. */
function drawBackground(sections: Sections) {
  const section = sections.backgroundSection, word = taskStates();
  section.hidden = !sections.commands.length && !sections.backgroundUnknown;
  section.replaceChildren();
  if (section.hidden) return;
  section.append(el("h3", uiText.text("coding.results.background")));
  if (sections.backgroundUnknown) section.append(el("p", uiText.text("coding.background.unreadable")));
  const list = el("ol", "", "coding-mail-list coding-background-list");
  for (const task of sections.commands.slice().reverse()) list.append(backgroundItem(sections, task, word));
  section.append(list);
}

function backgroundItem(sections: Sections, task: BackgroundTask, word: Readonly<Record<string, string>>) {
  const item = el("li"), head = el("div", "", "coding-mail-head"), chip = el("span", word[task.state] || task.state, "mw-status mw-status--plain");
  chip.dataset.tone = TASK_TONE[task.state] || "idle";
  chip.dataset.mwState = task.state === "succeeded" ? "done" : task.state;
  item.dataset.state = task.state;
  head.append(el("code", task.summary, "coding-background-command"), chip);
  const line = el("p", "", "coding-mail-line");
  line.append(el("span", (task.exit_code === undefined ? "" : "exit " + task.exit_code + " · ") + uiText.text("coding.background.started-at", { time: time(task.started_at_ms) }) + (task.ended_at_ms ? " · " + uiText.text("coding.background.ended-at", { time: time(task.ended_at_ms) }) : ""), "coding-mail-note"));
  item.append(head, line);
  if (task.state === "running") item.append(button(sections, uiText.text("coding.background.stop"), () => post(sections, "/background/" + encodeURIComponent(task.task_id) + "/stop", uiText.text("coding.background.stopped"))));
  return item;
}

/** One message between sessions. */
function mailItem(sections: Sections, message: Mail) {
  const item = el("li"), head = el("div", "", "coding-mail-head"), line = el("p", "", "coding-mail-line");
  item.dataset.state = message.state;
  const ending = message.state === "cancelled" ? message.history?.find(entry => entry.event === "failed" || entry.event === "stopped") : undefined;
  const failed = ending?.event === "failed", stopped = ending?.event === "stopped";
  const chip = el("span", failed ? uiText.text("coding.mail.failed") : stopped ? uiText.text("coding.phase.stopped") : (mailStates()[message.state] || message.state), "mw-status mw-status--plain");
  chip.dataset.tone = failed ? "blocked" : (MAIL_TONE[message.state] || "idle");
  chip.dataset.mwState = failed ? "failed" : stopped ? "stopped" : MAIL_RING[message.state] || "verify";
  const kind = mailKinds()[message.kind] || message.kind, { peer } = message;
  head.append(el("strong", (message.outgoing ? uiText.text("coding.mail.sent", { kind }) : uiText.text("coding.mail.received", { kind })) + (message.await_reply && OPEN.includes(message.state) ? uiText.text("coding.mail.awaiting") : "")), chip);
  line.append(document.createTextNode(message.outgoing ? uiText.text("coding.mail.to") : uiText.text("coding.mail.from")),
    peer ? button(sections, uiText.text("coding.mail.quoted", { title: sessionTitle(peer) }), () => void sections.ports.openSession(peer.session_id, sessionTitle(peer)))
      : el("span", uiText.text("coding.mail.quoted", { title: (message.outgoing ? message.to_title : message.from_title) ?? "" })),
    el("time", time(message.sent_at_ms)));
  const body = el("details", "", "coding-mail-body");
  body.append(el("summary", message.body.split("\n")[0]?.slice(0, 80) ?? ""), el("p", message.body));
  item.append(head, line, body);
  if (stopped && ending.note) item.append(el("p", mailEndNotes()[ending.note] || ending.note, "coding-mail-note"));
  if (message.outgoing && OPEN.includes(message.state)) item.append(button(sections, uiText.text("coding.mail.withdraw"), () => post(sections, "/messages/" + encodeURIComponent(message.message_id) + "/cancel", uiText.text("coding.mail.withdrawn"))));
  return item;
}

function drawMail(sections: Sections) {
  const { mailSection: section, mail, mailUnknown } = sections;
  section.hidden = !mail.length && !mailUnknown;
  section.replaceChildren();
  if (section.hidden) return;
  const list = el("ol", "", "coding-mail-list");
  for (const message of mail.slice().reverse()) list.append(mailItem(sections, message));
  section.append(el("h3", uiText.text("coding.mail.title")), ...(mailUnknown ? [el("p", uiText.text("coding.mail.unread"))] : []), list);
}
