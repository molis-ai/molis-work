import type { AgentPendingQuestion, AgentQuestion, AgentQuestionAnswer } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { bar, btn, chip, errorLine, esc, glyph, pick, picks, primary, say, saidBefore, secondary, sideCard, spoken, thinking, type Step } from "./parts.js";
import { BLUEPRINT_ANSWER } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { folderInput, folderPick, sourceLabel, type AskHost, type Pack } from "./ask.js";
import { uploadLine } from "./materials.js";
import { sourceIcons } from "./selection.js";
import { failureText, type Journey, type Talk, type TalkRound } from "./state.js";

export interface Reply { indexes: Set<number>; words: string; own?: boolean }
/** What is asked now: by the Assistant in its round, or by the ready-made scene the person picked. `folder`: the scene opens a plugin that works in one. */
export interface Asking { prompt: string; questions: readonly AgentQuestion[]; folder?: true }
export interface TalkHost extends AskHost {
  talk(): Talk | null;
  asking(): Asking | undefined;
  replies: Map<number, Reply>;
  /** A message or an answer is on its way, or the Assistant is at work on one. */
  waiting(): boolean;
}

export const lastRound = (talk: Talk | null): TalkRound | undefined => talk?.rounds.at(-1);
export const questionOf = (talk: Talk | null): AgentPendingQuestion | undefined => lastRound(talk)?.awaiting_input.find(one => one.answerable !== false && one.questions?.length);
const replyText = (round?: TalkRound) => round?.turns.filter(turn => turn.kind === "assistant" && turn.text.trim()).at(-1)?.text.trim() ?? "";

const given = (reply?: Reply) => Boolean(reply && (reply.indexes.size || reply.words.trim()));
/** A question left blank is the Assistant's to decide, when it allows that; one that must be answered keeps the way on shut. */
export const canGoOn = (questions: readonly AgentQuestion[], replies: TalkHost["replies"]) => questions.every(question => !question.required || given(replies.get(question.index)));

/** What the person answered, as the question's owner takes it. A blank one is not sent: nothing is picked on their behalf. */
export function answersOf(questions: readonly AgentQuestion[], replies: TalkHost["replies"]): AgentQuestionAnswer[] {
  return questions.flatMap((question): AgentQuestionAnswer[] => {
    const reply = replies.get(question.index), words = reply?.words.trim() ?? "";
    if (!reply || !given(reply)) return [];
    if (question.type === "choice") return [{ question: question.index, indexes: [...reply.indexes], ...(words ? { other: words } : {}) }];
    return [{ question: question.index, value: question.type === "number" ? Number(words) : words }];
  });
}

/** A scene's own question in the shape every question here has. It can always be left. */
export const packQuestions = ({ ask }: Pack, words: AskHost["words"]): AgentQuestion[] => ask ? [{ index: 1, prompt: words(ask.prompt), type: ask.options.length ? "choice" : "text", required: false,
  options: ask.options.map((option, at) => ({ index: at + 1, label: words(option) })), multiple: false, allow_other: true }] : [];
/** What the person answered to it, in words: the option's, or their own just as they wrote them. */
export function packAnswer({ ask }: Pack, answer: NonNullable<Journey["pick"]>["answer"], words: AskHost["words"]): string {
  const option = ask?.options[(answer?.indexes?.[0] ?? 0) - 1];
  return option ? words(option) : answer?.other ?? (typeof answer?.value === "string" ? answer.value : "");
}
/** The scene's sentence for a space whose question was answered, or its own one when it was left. */
export const packWords = (pack: Pack, field: "title" | "first_task", answer: string, words: AskHost["words"]): string =>
  pack.ask && answer ? words(pack.ask[field]).split(BLUEPRINT_ANSWER).join(answer) : words(pack[field]);

const FIELD: Partial<Record<AgentQuestion["type"], string>> = { number: "number", date: "date", datetime: "datetime-local" };
function field(question: AgentQuestion, reply?: Reply): string {
  const written = `<input class="mw-input ob-own" id="ob-own-${question.index}" type="${FIELD[question.type] ?? "text"}" data-own="${question.index}" aria-label="${esc(question.prompt)}" value="${esc(reply?.words ?? "")}">`;
  if (question.type !== "choice") return written;
  return picks(question.prompt, [...question.options.map(option => pick({ label: option.label, small: true, on: reply?.indexes.has(option.index) ?? false, attrs: { "data-question": question.index, "data-option": option.index, title: option.description } })),
    ...(question.allow_other ? [pick({ label: say("workbench.arrange.talk.own"), small: true, on: reply?.own ?? false, attrs: { "data-own-open": question.index } })] : [])]) + (reply?.own ? written : "");
}

/** The person's sentence and what they brought, kept above every later step in their own words. */
export function historyOf(host: AskHost, answered: readonly string[] = []): string {
  const { selection } = host, journey = selection.journey!, said = journey.wish?.trim() ?? "";
  const pack = journey.pick && host.packs().find(one => one.source.plugin_id === journey.pick!.plugin_id);
  const chips = selection.picked().map(source => chip({ label: sourceLabel(host, source), icon: sourceIcons[source.kind] })).join("");
  const first = (pack ? esc(say("workbench.arrange.said-pack", { name: host.words(pack.title) })) : esc(said)) + (chips ? ` ${chips}` : "");
  const reply = pack && packAnswer(pack, journey.pick!.answer, host.words);
  return saidBefore([...(first.trim() ? [first] : []), ...(reply ? [esc(reply)] : []), ...answered.map(esc)]);
}

/** Two or three lines of a headline, whatever the script: a wide character takes the room of two. */
const HEADLINE = 96;
const fitsHeadline = (text: string) => [...text].reduce((width, char) => width + (char > "\u2e7f" ? 2 : 1), 0) <= HEADLINE;

export function talkView(host: TalkHost): Step {
  const { selection, page, progress } = host, journey = selection.journey!, talk = host.talk(), round = lastRound(talk), pending = host.asking(), before = historyOf(host);
  const failure = errorLine(page.error ? failureText(page.error) : ""), again = primary(say("workbench.arrange.talk.again"), "again"), packs = host.packs().length ? secondary(say("workbench.arrange.talk.packs"), "to-packs") : "";
  if (progress.uploading || progress.readingLocal || journey.phase === "reading") {
    const read = journey.reading_bytes, now = journey.sources.find(source => source.reading)?.reading, done = journey.sources.reduce((sum, source) => sum + (source.references?.length ?? 0), 0) + (now?.done ?? 0);
    return { id: "talk", view: "reading", left: before + spoken(esc(say("workbench.arrange.talk.reading")) + thinking, say("workbench.arrange.talk.reading-sub"),
      `<div class="ob-count" role="status">${uploadLine(progress.uploading) || (read?.total ? bar(read.done, read.total, say("workbench.context-onboarding.reading-progress")) : "")}${done ? `<p class="ob-quiet">${esc(say("workbench.arrange.talk.read-n", { n: done }))}</p>` : ""}</div>` + failure) };
  }
  if (journey.phase === "failed" && !journey.adoption) return { id: "talk", view: "unread", back: true,
    left: before + spoken(esc(say("workbench.arrange.talk.unread")), journey.error ?? "", failure), actions: primary(say("workbench.arrange.talk.again"), "read-again") };
  if (page.error && !pending) return { id: "talk", view: "failed", back: true, left: before + spoken(esc(say("workbench.arrange.talk.failed")), say("workbench.arrange.talk.kept"), failure), actions: packs + again };
  if (pending && !host.waiting()) {
    const { questions, folder } = pending, answered = questions.some(question => given(host.replies.get(question.index)));
    // What the Assistant makes of it is the headline. One that runs on is read as the paragraph it is.
    const why = pending.prompt.trim(), short = why && fitsHeadline(why), lead = short ? why : say("workbench.arrange.talk.ask", { n: questions.length + (folder ? 1 : 0) });
    const leave = say(questions.some(question => question.required) ? "workbench.arrange.talk.needed" : "workbench.arrange.talk.leave"), long = why && !short;
    if (folder && !questions.length) return { id: "talk", view: "asking", back: true, left: before + spoken(esc(say("workbench.arrange.talk.folder")), say("workbench.arrange.talk.folder-sub"), folderField() + failure),
      actions: primary(say("workbench.arrange.talk.folder-later"), "answer") };
    return { id: "talk", view: "asking", back: true, left: before + spoken(esc(lead), long ? why : leave,
      `${long ? `<p class="ob-quiet">${esc(leave)}</p>` : ""}<div class="ob-questions">${questions.map(question => `<section><h2>${esc(question.prompt)}</h2>${question.help ? `<p class="ob-quiet">${esc(question.help)}</p>` : ""}${field(question, host.replies.get(question.index))}</section>`).join("")}${folder ? `<section><h2>${esc(say("workbench.arrange.talk.folder"))}</h2>${folderField()}</section>` : ""}</div>` + failure),
      ...(packs ? { right: otherWays(host) } : {}),
      actions: primary(say(answered ? "workbench.arrange.talk.done" : "workbench.arrange.talk.decide"), "answer", { disabled: !canGoOn(questions, host.replies) }) };
  }
  if (host.waiting() || !round) return { id: "talk", view: "thinking", left: before + spoken(esc(say(page.decide ? "workbench.arrange.talk.deciding" : "workbench.arrange.talk.thinking")) + thinking, say("workbench.arrange.talk.soon")),
    actions: page.decide ? "" : secondary(say("workbench.arrange.talk.skip"), "decide") };
  if (["failed", "stopped", "cancelled"].includes(round.phase)) return { id: "talk", view: "failed", back: true,
    left: before + spoken(esc(say("workbench.arrange.talk.failed")), round.stop_reason || say("workbench.arrange.talk.kept")), actions: packs + again };
  // The Assistant answered without a plan: what it said stands, and the person goes on in their own words.
  return { id: "talk", view: "reply", back: true, left: before + spoken(esc(say("workbench.arrange.talk.replied")), "", `<p class="ob-reply">${esc(replyText(round))}</p>
    <div class="ob-compose"><textarea data-fit id="ob-more" rows="2" aria-label="${esc(say("workbench.arrange.talk.more"))}" placeholder="${esc(say("workbench.arrange.talk.more"))}"></textarea><div class="ob-compose__foot"><span class="ob-grow"></span>${primary(say("workbench.arrange.talk.send"), "say-more")}</div></div>`) };
}

/** The folder is chosen the way it is anywhere here, and goes through the materials step: what is in it is looked over before anything reads it. */
const folderField = () => btn({ icon: "folder", label: say("workbench.arrange.talk.folder-pick"), attrs: folderPick }) + folderInput();

/** Beside the questions: the other ready-made scenes, for whoever meant something else. */
const otherWays = ({ packs, words, selection }: AskHost) => sideCard(say("workbench.arrange.talk.other"), `<div class="ob-packs">${packs().filter(pack => pack.source.plugin_id !== selection.journey!.pick?.plugin_id).map(pack => `<button type="button" class="ob-pack" data-pack="${esc(pack.source.plugin_id)}"><span class="ob-pack__mark">${glyph("grid")}</span><span><strong>${esc(words(pack.title))}</strong><small>${esc(words(pack.work))}</small></span>${glyph("chevron-right")}</button>`).join("")}${
  btn({ variant: "ghost", icon: "plus", label: say("workbench.arrange.talk.blank"), attrs: { "data-action": "skip" } })}</div>`, "is-open");

/** Without a model nothing can read the sentence. The ready-made scenes need none. */
export function modelView(host: AskHost): Step {
  const { selection: { config }, page } = host, ready = config.ai_available;
  return { id: "model", view: ready ? "model-ready" : "model", back: true, deco: true,
    left: historyOf(host) + spoken(esc(say(ready ? "workbench.arrange.model.ready" : "workbench.arrange.model.ask")), say(ready ? "workbench.arrange.model.ready-sub" : "workbench.arrange.model.sub"), errorLine(page.error ? failureText(page.error) : "")),
    right: `<section class="ob-model-card">${glyph("key")}<strong>${esc(ready ? config.model ?? say("workbench.arrange.model.yours") : say("workbench.arrange.model.key"))}</strong><p>${esc(say(ready ? "workbench.arrange.model.from-settings" : "workbench.arrange.model.key-note"))}</p></section>`,
    actions: (host.packs().length ? secondary(say("workbench.arrange.model.without"), "to-packs") : "") + (ready ? primary(say("workbench.arrange.model.use"), "talk") : primary(say("workbench.arrange.model.settings"), "model-settings")) };
}
