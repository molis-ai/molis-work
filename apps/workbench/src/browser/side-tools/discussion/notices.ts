import type { Drafts, NoteDraft } from "./drafts.js";
import type { Outgoing, Sender } from "./outgoing.js";
import { el, replaceChanged, saidIn, showError, smallButton, titleOf, wordsOf, type DiscussionState } from "./room.js";
import { focusBox } from "./steps.js";

type Action = [label: string, run: (button: HTMLButtonElement) => void];

/** A line above the box with what can be done about it, the words it is about, and why when something went wrong. */
function noticeRow(line: string, text: string, actions: Action[], cause?: unknown) {
  const row = el("div", "mw-disc-notice"),
    acts = el("div", "mw-disc-notice-acts"),
    said = el("span", "", line);
  if (cause) {
    const why = el("span", "");
    showError(why, { cause });
    said.append(" ", why);
  }
  row.append(said);
  if (text) row.append(el("p", "mw-disc-notice-text", text));
  acts.append(...actions.map(([label, run]) => smallButton(label, run)));
  if (actions.length) row.append(acts);
  return row;
}
/** Objects alone leave no words to copy, and copying none would empty the clipboard. */
const copyAction = (words: () => string): Action[] =>
  words() ? [[globalThis.t.text("common.control.copy"), (button) => void window.molisCopy?.(button, words)]] : [];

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
  if (ask.kind === "conclusion")
    return {
      going: t.text("workbench.discussion.conclusion-saving"),
      unsure: t.text("workbench.discussion.conclusion-unconfirmed"),
      refused: t.text("workbench.discussion.conclusion-not-saved"),
      confirmed: t.text("workbench.discussion.conclusion-saved"),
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
function wordsIn({ ask }: Outgoing, state: DiscussionState): string {
  if (ask.kind === "message") return ask.draft.text || ask.draft.excerpts.map(({ text }) => text).join("\n");
  if (ask.kind === "topic") return ask.topic.title + (ask.topic.text ? "\n" + ask.topic.text : "");
  if (ask.kind === "conclusion") return ask.note.text;
  const reply = state.messages.find((message) => message.id === ask.reply);
  return reply ? wordsOf(reply) : "";
}

function outgoingRow(entry: Outgoing, settle: Sender["settle"], state: DiscussionState): HTMLElement | null {
  const words = wordsFor(entry),
    own = wordsIn(entry, state),
    { t } = globalThis,
    carried = entry.ask.kind === "message" && own ? entry.ask.draft.subjects.length : 0,
    // They left the box with the words, and are not lost.
    along = carried ? " " + t.text("workbench.discussion.with-objects", { count: carried }) : "",
    text = entry.ask.kind === "message" ? saidIn({ body: entry.ask.draft.text, excerpts: entry.ask.draft.excerpts.map(({ text }) => ({ text })) }) || t.text("workbench.discussion.objects-only") : own;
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
    return noticeRow((entry.state === "unsure" ? t.text("workbench.discussion.checking") : words.going) + along, text, []);
  }
  const refused = entry.state === "refused";
  return noticeRow(
    (refused ? words.refused : words.unsure) + along,
    text,
    [
      [
        refused ? t.text("common.control.retry") : t.text("workbench.discussion.check-send"),
        () => void settle.again(entry),
      ],
      ...(entry.ask.kind === "share" ? [] : copyAction(() => own)),
      [
        refused ? t.text("workbench.discussion.discard") : t.text("workbench.discussion.stop-checking"),
        () => settle.dismiss(entry),
      ],
    ],
    entry.cause,
  );
}

/** A conclusion put away before it was saved, or refused after that, with the way back to it. */
function noteRow({ text, sources, revises, sent }: NoteDraft, why: unknown, go: () => void): HTMLElement {
  const { t } = globalThis;
  return noticeRow(
    sent
      ? t.text("workbench.discussion.conclusion-not-saved")
      : revises
        ? t.text("workbench.discussion.revision-unfinished")
        : t.text("workbench.discussion.conclusion-unfinished"),
    text.trim() ? text : t.text("workbench.discussion.conclusion-sources", { count: sources.length }),
    [[t.text("workbench.discussion.conclusion-continue"), go]],
    why,
  );
}

/** What a line is about: one of what is not settled, a message that came back to the box, a conclusion not saved yet, or a draft kept only here. */
const about = new WeakMap<Element, object>(),
  RETURNED = {},
  DRAFT = {};
const said = new Map<string, object>(),
  aboutNamed = (name: string) => said.get(name) ?? said.set(name, {}).get(name)!;
const lineOf = (row: HTMLElement | null, what: object) => {
  if (row) about.set(row, what);
  return row;
};

/** Beside the box in both places: what is not settled, a message that came back, and words that could not be saved. */
export function paintNotices(state: DiscussionState, drafts: Drafts, settle: Sender["settle"], resume: (name: string) => void): void {
  const { t } = globalThis,
    // Where conclusions cannot be recorded, or the room is closed to this person, there is no way back to one either.
    notes = state.conclusions ? Object.entries(drafts.readNotes()).filter(([name]) => drafts.notesKey() + name !== state.note) : [],
    notesHere = notes.length > 0 && drafts.notesOnlyHere(),
    entries = settle.entries(),
    elsewhere = settle.elsewhere(),
    returned = entries.some(({ ask }) => ask.kind === "message") ? null : settle.returned();
  for (const place of document.querySelectorAll<HTMLElement>("[data-discussion-notices]")) {
    const rows = [
      returned ? lineOf(noticeRow(t.text("workbench.discussion.not-sent"), "", [], returned.cause), RETURNED) : null,
      ...entries.map((entry) => lineOf(outgoingRow(entry, settle, state), entry)),
      ...notes.map(([name, note]) => lineOf(noteRow(note, note.sent && drafts.noteReasons.get(note.sent), () => resume(name)), aboutNamed("note:" + name))),
      drafts.onlyHere() || settle.onlyHere() || notesHere
        ? lineOf(
            noticeRow(t.text("workbench.discussion.draft-only-here"), "", [
              [t.text("common.control.retry"), settle.saveAgain],
              ...copyAction(() =>
                drafts.onlyHere() || (!notesHere && !entries[0])
                  ? drafts.text()
                  : settle.onlyHere() && entries[0]
                    ? wordsIn(entries[0], state)
                    : notes.map(([, { text }]) => text).join("\n\n"),
              ),
            ]),
            DRAFT,
          )
        : null,
      ...elsewhere.map(({ threadId, refused }) => {
        const topic = titleOf(state, threadId);
        return lineOf(
          noticeRow(
            refused
              ? t.text("workbench.discussion.elsewhere-not-sent", { topic })
              : t.text("workbench.discussion.elsewhere-unconfirmed", { topic }),
            "",
            [[t.text("workbench.discussion.elsewhere-open"), () => settle.goTo(threadId)]],
          ),
          aboutNamed("elsewhere:" + threadId),
        );
      }),
    ].filter((row) => row !== null);
    const active = place.contains(document.activeElement) ? document.activeElement : null,
      line = active && [...place.children].find((row) => row.contains(active)),
      what = line && about.get(line),
      at = line ? [...line.querySelectorAll("button")].indexOf(active as HTMLButtonElement) : 0;
    replaceChanged(place, rows, (now, next) => about.get(now) === about.get(next));
    place.hidden = !rows.length;
    // The line under the keyboard was drawn again: the step in the same place in it, or the box when it has none now.
    if (active && !active.isConnected) {
      const row = [...place.children].find((row) => what && about.get(row) === what),
        steps = row?.querySelectorAll("button");
      if (steps?.length) (steps[at] ?? steps[0]!).focus({ preventScroll: true });
      else focusBox(state);
    }
  }
}
