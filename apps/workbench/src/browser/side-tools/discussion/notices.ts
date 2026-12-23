import type { Drafts } from "./drafts.js";
import type { Outgoing, Sender } from "./outgoing.js";
import { el, errorText, replaceChanged, wordsOf, type DiscussionState } from "./room.js";
import { focusBox } from "./steps.js";

type Action = [label: string, run: (button: HTMLButtonElement) => void];

/** A line above the box with what can be done about it, and the words it is about. */
function noticeRow(line: string, text: string, actions: Action[]) {
  const row = el("div", "mw-disc-notice"),
    acts = el("div", "mw-disc-notice-acts");
  row.append(el("span", "", line));
  if (text) row.append(el("p", "mw-disc-notice-text", text));
  for (const [label, run] of actions) {
    const button = el("button", "mw-btn mw-btn--ghost mw-btn--sm", label);
    button.type = "button";
    button.addEventListener("click", () => run(button));
    acts.append(button);
  }
  if (actions.length) row.append(acts);
  return row;
}
const copyAction = (text: () => string): Action => [
  globalThis.t.text("common.control.copy"),
  (button) => void window.molisCopy?.(button, text),
];

/** What is said about each kind: on its way, open, not taken, taken, and the way to what it made. */
function wordsFor({ ask }: Outgoing) {
  const { t } = globalThis;
  if (ask.kind === "topic")
    return {
      going: t.text("workbench.discussion.topic-creating"),
      unsure: t.text("workbench.discussion.topic-unconfirmed"),
      refused: t.text("workbench.discussion.topic-not-created"),
      confirmed: t.text("workbench.discussion.topic-created"),
      visit: t.text("workbench.discussion.open-topic"),
    };
  if (ask.kind === "share")
    return {
      going: t.text("workbench.discussion.sharing"),
      unsure: t.text("workbench.discussion.share-unconfirmed"),
      refused: t.text("workbench.discussion.not-shared"),
      confirmed: t.text("workbench.discussion.shared"),
      visit: t.text("workbench.discussion.view-shared"),
    };
  return {
    going: t.text("workbench.discussion.sending"),
    unsure: t.text("workbench.discussion.unconfirmed"),
    refused: t.text("workbench.discussion.not-sent"),
    confirmed: t.text("workbench.discussion.checked-sent"),
    visit: "",
  };
}
/** The person's own words as they wrote them; a shared reply is someone's message, shown only while it can be read here. */
function textOf({ ask }: Outgoing, state: DiscussionState): string {
  if (ask.kind === "message") return ask.draft.text;
  if (ask.kind === "topic") return ask.topic.title + (ask.topic.text ? "\n" + ask.topic.text : "");
  const reply = state.messages.find((message) => message.id === ask.reply);
  return reply ? wordsOf(reply) : "";
}

function outgoingRow(entry: Outgoing, settle: Sender["settle"], state: DiscussionState): HTMLElement | null {
  const words = wordsFor(entry),
    text = textOf(entry, state),
    { t } = globalThis;
  if (entry.state === "confirmed")
    return noticeRow(
      words.confirmed,
      entry.made ? text : "",
      entry.made
        ? [
            [words.visit, () => settle.visit(entry)],
            [t.text("common.control.close"), () => settle.dismiss(entry)],
          ]
        : [],
    );
  if (entry.asking || entry.state === "sending") {
    if ((!entry.slow && entry.state === "sending") || entry.watched?.()) return null;
    return noticeRow(entry.state === "unsure" ? t.text("workbench.discussion.checking") : words.going, text, []);
  }
  const refused = entry.state === "refused";
  return noticeRow((refused ? words.refused : words.unsure) + (entry.cause ? " " + errorText(entry.cause) : ""), text, [
    [
      refused ? t.text("common.control.retry") : t.text("workbench.discussion.check-send"),
      () => void settle.again(entry),
    ],
    ...(entry.ask.kind === "share" ? [] : [copyAction(() => text)]),
    [
      refused ? t.text("workbench.discussion.discard") : t.text("workbench.discussion.stop-checking"),
      () => settle.dismiss(entry),
    ],
  ]);
}

/** Which one a line is about. */
const about = new WeakMap<Element, Outgoing>();

/** Beside the box in both places: what is not settled, a message that came back, and words that could not be saved. */
export function paintNotices(state: DiscussionState, drafts: Drafts, settle: Sender["settle"]): void {
  const { t } = globalThis,
    entries = settle.entries(),
    returned = entries.some(({ ask }) => ask.kind === "message") ? null : settle.returned();
  for (const place of document.querySelectorAll<HTMLElement>("[data-discussion-notices]")) {
    const rows = [
      returned
        ? noticeRow(
            t.text("workbench.discussion.not-sent") + (returned.cause ? " " + errorText(returned.cause) : ""),
            "",
            [],
          )
        : null,
      ...entries.map((entry) => {
        const row = outgoingRow(entry, settle, state);
        if (row) about.set(row, entry);
        return row;
      }),
      drafts.onlyHere() || settle.onlyHere()
        ? noticeRow(t.text("workbench.discussion.draft-only-here"), "", [
            [t.text("common.control.retry"), settle.saveAgain],
            copyAction(() => (drafts.onlyHere() || !entries[0] ? drafts.text() : textOf(entries[0], state))),
          ])
        : null,
    ].filter((row) => row !== null);
    const active = place.contains(document.activeElement) ? document.activeElement : null,
      entry = active && about.get([...place.children].find((row) => row.contains(active))!);
    replaceChanged(place, rows, (now, next) => about.get(now) === about.get(next));
    place.hidden = !rows.length;
    // The line under the keyboard says something else now: its first step, or the box when it has none.
    if (active && !active.isConnected) {
      const step = [...place.children].find((row) => entry && about.get(row) === entry)?.querySelector("button");
      if (step) step.focus({ preventScroll: true });
      else focusBox(state);
    }
  }
}
