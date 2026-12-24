import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StepNode } from "./dom.js";
import type { PagePorts, ReceiptLinks } from "./dom.js";
import type { CodingPickedMaterial } from "../materials.js";

/** The person's words on their way: they stand in the conversation from the moment they are sent until its own record has them. */
interface OnTheWay {
  readonly id: string;
  readonly text: string;
  /** The answer was lost (the connection dropped, or the reply could not be read): whether the words arrived is not known. */
  lost: boolean;
  /** The request has been answered, or its answer lost; until then the conversation may show the words already (`seen`). */
  settled?: true;
  /** The conversation shows them: they arrived, whatever becomes of the answer. */
  seen?: true;
  node?: HTMLElement;
}

/** A supplement on its way to a round, with the key it keeps until the Host answers: the same words go again under the same key. */
export interface Sent extends OnTheWay {
  readonly run: string;
  readonly command?: true;
  readonly mode: string;
  readonly key: string;
  readonly materials: readonly CodingPickedMaterial[];
  readonly acknowledge?: () => void;
  /** Looked for and not there: the words are the composer's alone again, and the key waits for them to be sent once more. */
  absent?: true;
}

/** The words of a round asked for: `input` is their identity when the Host keeps one, `run` the round once it was started. */
interface Opening extends OnTheWay {
  readonly acknowledge: () => void;
  input?: string;
  run?: string;
}

export interface InputReceiptsPorts extends Pick<PagePorts, "api" | "q" | "translate"> {
  readonly refresh: () => unknown;
  /** Draws the conversation again as the page has it, at once. */
  readonly show: () => void;
  /** One Element lookup under the Coding page's root, for what the page may not have drawn; none: null. */
  readonly find: <Found extends Element = HTMLElement>(selector: string) => Found | null;
  /** Words whose answer was lost arrived after all; what still held them has let go (`acknowledge`). */
  readonly landed: (sent: { readonly id: string; readonly text: string }, said: string) => void;
  /** The identity a session's send goes under, as its record will show it (`shows`). */
  readonly identified: (id: string, input: string) => void;
  readonly receipts: ReceiptLinks;
}

/** What a receipt may do to a supplement the round has not put in the context. */
export interface ReceiptActions {
  withdraw(inputId: string): Promise<string>;
  correct(about: string, text: string, key: string): Promise<string>;
}

/** The round as the bubble reads it: whether its record shows the supplement under a key. */
export interface BubbleRun { readonly turns: readonly { readonly steer?: { readonly key?: string } }[] }
/** A round as the words that asked for one are matched to it. */
export interface OpenedRun { readonly ref: { readonly run_id: string }; readonly original_input?: { readonly ref?: { readonly input_id: string } } }

export interface InputReceipts {
  /**
   * Shows the words of a new round while `work` asks for it (what is saved first, who goes first, the start itself). `work` answers
   * false when the person called it off; then, as after a refusal, the words are in the composer alone again.
   */
  open(id: string, text: string, acknowledge: () => void, work: () => Promise<boolean>): Promise<boolean>;
  /** Those words until the session has their round, or keeps it waiting behind other work (`queued`); null once it has, or when there are none. */
  opening(id: string, runs: readonly OpenedRun[], queued: boolean): HTMLElement | null;
  /** An initial send keeps its source identity until its answer is known. */
  start<Result>(id: string, command: Record<string, unknown>): Promise<Result>;
  /** The button of a step added for a supplement, to the receipt Coding's conversation drew; null when it drew none. */
  from(node: StepNode | undefined, first?: () => void): Node | null;
  /** Sends words to a round under way; resolves to what the person is told. */
  steer(id: string, run: string, text: string, mode: string, materials?: readonly CodingPickedMaterial[], acknowledge?: () => void, commandPrompt?: true): Promise<string>;
  act(id: string, run: string): ReceiptActions;
  /** Normal owner reads may prove a lost response succeeded, including an input waiting for the next Run. */
  observe(id: string, keys: readonly (string | undefined)[]): void;
  /** Whether nobody knows if the words just sent, to a new round or to the one under way, arrived. */
  inDoubt(id: string, to: "new-round" | "round"): boolean;
  /** The words this session has on their way: they are in no draft meanwhile. */
  onTheWay(id: string): string | undefined;
  /**
   * What a good read of the session found of its lost words: `sent` when it showed them, `not-sent` when it did not and the Host is not taking a
   * request in either (`submitting`): only then are they safe to send again. `unknown` while the Host still is, or with nothing to tell.
   */
  settled(id: string, submitting: boolean): "sent" | "not-sent" | "unknown";
  /**
   * Same check on a fresh session read (e.g. returning from another session): remembers `"not-sent"` so the composer's check
   * receives `"not-sent"` instead of seeing `"unknown"` after the lost bubble is cleared.
   */
  reconcile(id: string, submitting: boolean): "sent" | "not-sent" | "unknown";
  /** True once when a prior `reconcile` already proved the lost words never reached the Host. */
  consumeNotSent(id: string): boolean;
  /** The bubble a supplement shows while on its way; null when none is. */
  bubble(id: string, run: BubbleRun): HTMLElement | null;
}

/** Whether a read of the session has the send of this identity: as a round's opening words, a supplement in one, or one still waiting. */
export const shows = (input: string, runs: readonly (OpenedRun & BubbleRun)[], waiting: readonly { readonly key?: string }[] = []) => waiting.some(one => one.key === input)
  || runs.some(run => run.original_input?.ref?.input_id === input || run.turns.some(turn => turn.steer?.key === input));

interface Receipt { readonly delivered: string; readonly replayed?: boolean }

/**
 * An answer that never came, or could not be read: the request may or may not have arrived. The page's request client
 * says so with its own codes (a dropped connection or a cut reply is `outcome_unknown`, an unreadable one `invalid_response`).
 */
const UNSURE: ReadonlySet<string> = new Set(["ui_host.outcome_unknown", "ui_host.invalid_response"]);
const unsure = (error: unknown) => error !== null && typeof error === "object"
  && ("code" in error && UNSURE.has(String(error.code)) || "recovery" in error && error.recovery === "check_result");

const control = (id: string) => "/sessions/" + encodeURIComponent(id) + "/control";

const small = (text: string) => {
  const node = document.createElement("small");
  node.className = "coding-turn-receipt";
  node.textContent = text;
  return node;
};

/**
 * The person's words on their way, to a new round or to the one under way, and what became of each (specs/ai-input-receipts §3.3,
 * §4.1, §4.2): how they are sent and the bubble they show meanwhile. The receipt under it is the workbench's shared one
 * (`host.receipts`, the same as the Assistant's): it says what the run's own ledger says and, apart from that, what the AI
 * says, and it announces its own changes.
 *
 * Every supplement has a key from the moment it is sent. When the answer is lost (the connection dropped, or the reply
 * could not be read), the words and the mode stay in the composer until the session is looked at: the same words sent again in
 * the same mode go under the same key, so the runtime returns the first one instead of taking it twice (§7). Changed
 * words are a new supplement. An answer the Host refused clears the bubble. When the run's record shows a supplement under
 * that key, the lost one did arrive: the bubble goes, so the same words are not shown twice with opposite claims, and the
 * page says once that it had arrived, as it does for a resend the runtime recognises (`landed`).
 *
 * From a receipt (`act`, stage 3b-2a) the person takes back a supplement the round has not put in the context, or sends a
 * correction naming it (`about`); both go through the round's control, and the receipt keeps the words until they arrive.
 *
 * A step a person added for a supplement says so (`from`, stage 3d-3): the plan card and the TaskBoard draw the same
 * 「来自补充「…」」 button, the shared receipt's own link to the receipt Coding's conversation drew; none when it drew none.
 *
 * Interrupting drops the reply the model was writing: the page dims the one it was showing being written and says so. The runtime's
 * record does not mark that reply (a Prologue need in the spec), so the mark is the page's own and a reload loses it.
 */
export function inputReceipts({ api, refresh, show, q, find, landed, identified, receipts }: InputReceiptsPorts): InputReceipts {
  const sentText = (mode: string) => mode === "next-boundary" ? uiText.text("coding.sent.next-boundary")
    : mode === "interrupt" ? uiText.text("coding.sent.interrupt")
    : mode === "after-run" ? uiText.text("coding.sent.after-run") : "";
  const againText = () => uiText.text("coding.sent.again");
  // The words each session has on their way, by session: a send in one session never settles another's.
  const items = new Map<string, Sent>();
  const openings = new Map<string, Opening>();
  // Sessions whose lost words a read has shown arrived or did not arrive, until their check asks.
  const arrived = new Set<string>();
  const notSent = new Set<string>();
  const release = (sent: Sent) => { if (items.get(sent.id) === sent) items.delete(sent.id); };
  const close = (opening: Opening) => { if (openings.get(opening.id) === opening) openings.delete(opening.id); };
  /** Lost words that a read shows arrived: the composer lets go of them, and the page says so once. */
  const land = (item: Sent | Opening) => {
    notSent.delete(item.id);
    arrived.add(item.id);
    item.acknowledge?.();
    landed(item, againText());
  };
  const unconfirmed = (again: boolean, cause?: unknown) => Object.assign(new Error(uiText.text(again ? "coding.sent.unconfirmed-retry" : "coding.sent.unconfirmed")),
    { recovery: "check_result" as const, callId: (cause as { callId?: string } | null)?.callId });
  const bubbleOf = (item: OnTheWay) => {
    // `data-lost` stays "1"/"0" (read by tests and styles).
    const mark = item.lost ? "1" : "0";
    if (item.node?.dataset.lost !== mark) {
      const node = item.node = document.createElement("article");
      node.className = "coding-turn is-sending";
      node.dataset.kind = "user";
      node.dataset.lost = mark;
      node.textContent = item.text;
      node.append(small(item.lost ? uiText.text("coding.sent.lost") : uiText.text("coding.sent.sending")));
    }
    return item.node;
  };
  /** Each session's last request for a round that is not known to have been taken: asked again unchanged, it is the same one. */
  const initials = new Map<string, { readonly signature: string; readonly id: string; lost?: true }>();
  const start = async <Result>(id: string, command: Record<string, unknown>): Promise<Result> => {
    const direct = typeof command.task === "string" && command.task.trim() && ["material_notice_offsets", "repeat_run_id", "continued_from", "reask", "board_go_on", "plan_revision", "plan_version_uuid", "continue_plan_of", "origin_task", "wait_for"].every(key => command[key] === undefined);
    const signature = JSON.stringify([id, command]);
    if (direct && initials.get(id)?.signature !== signature) initials.set(id, { signature, id: crypto.randomUUID() });
    // Only the words being asked for now are this request's; those of an earlier one, still in doubt, are not (a round continued meanwhile).
    const original = direct ? initials.get(id) : undefined, held = openings.get(id), opening = held?.settled ? undefined : held;
    if (opening) opening.input = original?.id;
    if (opening?.input) identified(id, opening.input);
    try {
      const result = await api<Result & { run?: { ref: { run_id: string } } }>("/sessions/" + encodeURIComponent(id) + "/runs", "POST", { ...command,
        ...(original ? { original_input: { input_id: original.id, text: command.task } } : {}) });
      if (original && initials.get(id) === original) initials.delete(id);
      if (opening) opening.run = result?.run?.ref.run_id;
      return result;
    } catch (error) {
      // A refusal of the same request sent again cannot disprove that its earlier sending was taken: the Host may be working on it now.
      if (opening && (unsure(error) || original?.lost)) opening.lost = true;
      if (original && unsure(error)) original.lost = true;
      throw error;
    }
  };
  const open = async (id: string, text: string, acknowledge: () => void, work: () => Promise<boolean>): Promise<boolean> => {
    const opening: Opening = { id, text, acknowledge, lost: false };
    openings.set(id, opening);
    arrived.delete(id);
    notSent.delete(id);
    show();
    try {
      const went = await work();
      // Called off, or kept behind other work: no round has these words yet.
      if (!opening.run || opening.seen) close(opening);
      return went;
    } catch (error) {
      if (opening.seen) { close(opening); return true; }
      if (opening.lost) throw unconfirmed(false);
      close(opening);
      throw error;
    } finally {
      opening.settled = true;
      show();
    }
  };
  const supplement = (id: string, body: { run_id: string; text: string; key: string; mode?: string; about?: string; materials?: readonly CodingPickedMaterial[]; command_prompt?: true }) =>
    api<{ receipt: Receipt }>(control(id), "POST", { kind: "steer", ...body, original_input: { input_id: body.key.slice(5), text: body.text, use: "supplement" } });
  const send = async (sent: Sent) => {
    // A refusal of this retry cannot disprove acceptance of an earlier attempt with the same identity.
    const previouslyLost = sent.lost;
    sent.lost = false;
    items.set(sent.id, sent);
    identified(sent.id, sent.key);
    arrived.delete(sent.id);
    notSent.delete(sent.id);
    show();
    const writing = sent.mode === "interrupt" ? find(".coding-turn.is-writing") : null;
    let taken = false;
    try {
      const { receipt } = await supplement(sent.id, { run_id: sent.run, text: sent.text, key: sent.key, mode: sent.mode, command_prompt: sent.command, ...(sent.materials.length ? { materials: sent.materials } : {}) });
      taken = true;
      if (writing && receipt.delivered === "run" && !receipt.replayed) {
        writing.classList.add("is-dropped");
        writing.append(small(uiText.text("coding.sent.dropped")));
      }
      return receipt.replayed ? againText() : receipt.delivered === "queued" && sent.mode !== "after-run" ? uiText.text("coding.sent.just-ended") : sentText(sent.mode);
    } catch (error) {
      // The conversation shows them: they arrived, and only the answer did not.
      if (sent.seen) { release(sent); return againText(); }
      if (unsure(error) || previouslyLost) {
        sent.lost = true;
        // Whether the words arrived is not known: the next step is checking, and sending them again goes under the same key.
        throw unconfirmed(previouslyLost && !unsure(error), error);
      }
      release(sent);
      throw error;
    } finally {
      sent.settled = true;
      show();
      // The round's record, or the tray of what waits, has the words once it is read again.
      void Promise.resolve(refresh()).then(() => { if (taken) { release(sent); show(); } });
    }
  };
  const observe = (id: string, keys: readonly (string | undefined)[]) => {
    const sent = items.get(id);
    if (!sent || !keys.includes(sent.key)) return;
    sent.seen = true;
    if (!sent.settled) return;
    items.delete(id);
    if (sent.lost || sent.absent) land(sent);
  };
  return {
    start, open,
    opening(id, runs, queued) {
      const opening = openings.get(id);
      if (!opening) return null;
      const has = runs.some(run => opening.run ? run.ref.run_id === opening.run : opening.input !== undefined && run.original_input?.ref?.input_id === opening.input);
      if (!has && !(queued && opening.lost && opening.input === undefined)) return bubbleOf(opening);
      opening.seen = true;
      // The round has this request: the same words asked for after it are a request of their own.
      if (opening.input !== undefined && initials.get(id)?.id === opening.input) initials.delete(id);
      if (!opening.settled) return null;
      close(opening);
      if (opening.lost) land(opening);
      return null;
    },
    observe,
    inDoubt: (id, to) => Boolean((to === "round" ? items : openings).get(id)?.lost),
    onTheWay: id => { const item = openings.get(id) ?? items.get(id); return item && !item.settled ? item.text : undefined; },
    settled(id, submitting) {
      if (arrived.delete(id)) return "sent";
      if (notSent.delete(id)) return "not-sent";
      const opening = openings.get(id);
      if (submitting) return "unknown";
      // Looked for and not there: a refusal from here on is what it says.
      delete initials.get(id)?.lost;
      // No round has these words and none is being begun: they are the composer's again, and safe to send.
      if (opening?.lost) { close(opening); show(); return "not-sent"; }
      const sent = items.get(id);
      if (!sent?.lost) return "unknown";
      sent.lost = false; sent.absent = true;
      show();
      return "not-sent";
    },
    reconcile(id, submitting) {
      if (arrived.delete(id)) return "sent";
      const opening = openings.get(id);
      if (submitting) return "unknown";
      delete initials.get(id)?.lost;
      if (opening?.lost) { close(opening); notSent.add(id); show(); return "not-sent"; }
      const sent = items.get(id);
      if (!sent?.lost) return notSent.has(id) ? "not-sent" : "unknown";
      sent.lost = false; sent.absent = true;
      notSent.add(id);
      show();
      return "not-sent";
    },
    consumeNotSent: id => notSent.delete(id),
    from(node, first) {
      const one = node?.origins?.[0];
      return one ? receipts.link(q("[data-coding-turns]"), one.input_id, first, "origin") : null;
    },
    steer(id, run, text, mode, materials = [], acknowledge, command) {
      const item = items.get(id);
      const again = item && (item.lost || item.absent) && item.run === run && item.text === text && item.mode === mode
        && item.command === command && JSON.stringify(item.materials) === JSON.stringify(materials);
      return send({ id, run, text, mode, materials, command, acknowledge, key: again ? item.key : "send." + crypto.randomUUID(), lost: Boolean(again && item.lost) });
    },
    act(id, run) {
      const path = control(id), lost = (error: unknown): never => {
        if (!unsure(error)) throw error;
        const failure = error as { callId?: string; recovery?: string };
        throw Object.assign(new Error(uiText.text("coding.sent.unconfirmed-again")), { callId: failure.callId, recovery: failure.recovery });
      };
      return {
        withdraw: inputId => api<{ withdrawn: { from: string } }>(path, "POST", { kind: "withdraw", run_id: run, input_id: inputId })
          .then(({ withdrawn }) => withdrawn.from === "queued" ? uiText.text("coding.sent.withdrawn") : "", lost).finally(refresh),
        correct: (about, text, key) => supplement(id, { run_id: run, text, about, key: "send." + key })
          .then(({ receipt }) => receipt.replayed ? againText() : receipt.delivered === "queued" ? sentText("after-run") : uiText.text("coding.sent.corrected"), lost).finally(refresh),
      };
    },
    bubble(id, run) {
      observe(id, run.turns.map(turn => turn.steer?.key));
      const item = items.get(id);
      return item && !item.seen && !item.absent ? bubbleOf(item) : null;
    },
  };
}
