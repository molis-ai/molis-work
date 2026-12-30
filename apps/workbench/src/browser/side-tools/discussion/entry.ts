import { readDiscussionPlace } from "@molis-ai/molis-work-contracts/services/im";
import { composerKey, createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";
import { markNoFiles, refuseFiles } from "../../no-files.js";
import { createReading, type Reading } from "./reading.js";
import type { DiscussionIntake } from "./given.js";
import { createObjectPicker, type ObjectPicker } from "./objects.js";
import { createDrafts, sweepDrafts, type Drafts } from "./drafts.js";
import { createConclusionList } from "./conclusions.js";
import { createNotes } from "./notes.js";
import { createOutgoing, createSender, type Sender } from "./outgoing.js";
import type { ImMessage } from "@molis-ai/molis-work-contracts/services/im";
import { createRoom, type Room } from "./room.js";
import {
  createState,
  imApi,
  projectId,
  titleOf,
  wordsOf,
  type DiscussionState,
} from "./room-state.js";
import { createOwn } from "./own.js";
import { createSteps, drawerFor, focusBox, onPhone, pane, setDrawer, showMessages, type Steps } from "./steps.js";
import { sortDiscussionTopics as sortTopics } from "./topics.js";
import { createTrail, type Trail } from "./trail.js";
import {
  createView,
  type DiscussionObjects,
  type DiscussionView,
} from "./view.js";

declare global {
  var molisWorkDiscussion: ReturnType<typeof createDiscussion>["api"] | undefined;
}

function bindComposer(
  state: DiscussionState,
  { draftKey, writeText }: Drafts,
  setError: DiscussionView["setError"],
  sendMessage: Sender["sendMessage"],
): void {
  const form = document.querySelector<HTMLFormElement>("[data-discussion-form]");
  const field = document.querySelector<HTMLTextAreaElement>("[data-discussion-input]");
  if (!form || !field) return;
  // The Enter that picks a word in an input method sends nothing.
  const ime = createImeGuard();
  ime.bind(field);
  const taking = new Set<string>();
  // Kept as it is typed, unfinished words of an input method too. So nothing is left to save when the page is about to reload, and an
  // older copy in this window never goes over what another one wrote since.
  field.addEventListener("input", () => writeText(field.value));
  field.addEventListener("keydown", (event) => {
    if (ime.isActive(event)) {
      // It breaks no line either. With Shift a line is what they ask for.
      if (event.key === "Enter" && !event.shiftKey) event.preventDefault();
      return;
    }
    if (composerKey(event) !== "send") return;
    event.preventDefault();
    form.requestSubmit();
  });
  const noFiles = globalThis.t.text("workbench.discussion.no-files");
  refuseFiles(form, () => true, () => window.molisToast?.(noFiles, { tone: "error" }));
  markNoFiles(form, noFiles);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = field.value,
      target = state.target,
      key = draftKey();
    // Pressed again before the room has opened: still the same message.
    if (taking.has(key) || (!text.trim() && !state.subjects.length && !state.excerpts.length)) return;
    taking.add(key);
    let taken = false;
    const out = await sendMessage(text, () => {
      taken = true;
      taking.delete(key);
    });
    if (taken) return;
    taking.delete(key);
    if (out.state === "failed" && !state.error && state.target === target && draftKey() === key) setError(out.message);
  });
}

function createBindings(
  state: DiscussionState,
  drafts: Drafts,
  view: DiscussionView,
  room: Room,
  reading: Reading,
  { sendMessage }: Sender,
  steps: Steps,
  trail: Trail,
  objects: ObjectPicker,
) {
  const { paintAll, setError } = view;
  const { ensureReady } = room;
  let naming = false;
  const one = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const giveName = async (form: HTMLFormElement) => {
    const field = form.querySelector("input"),
      submitted = field?.value ?? "",
      name = submitted.trim();
    if (naming) return;
    if (!name) {
      setError(globalThis.t.text("workbench.discussion.name-first"));
      return field?.focus();
    }
    naming = true;
    try {
      setError("");
      // The form may have stood here while the person came in from another browser or the desktop app: ask again who they are.
      state.booted = false;
      await ensureReady();
      if (state.booted && !state.member) {
        await imApi("/session", { display_name: name, client_id: crypto.randomUUID() });
        // The hidden name field also counts as an unsaved edit on a language change.
        if (field?.value === submitted) field.value = "";
        state.booted = false;
        await ensureReady();
      }
      paintAll();
      // The name is given and its field is gone: on to what they came to write.
      if (state.member && !document.activeElement?.closest("input, textarea")?.checkVisibility()) focusBox();
      // Not reached: the form waits behind the way to try again.
      else if (!state.member && !form.checkVisibility()) one("[data-discussion-status] button")?.focus();
    } catch (error) {
      setError({ cause: error });
    } finally {
      naming = false;
    }
  };

  return function bindDom() {
    const host = pane();
    if (!host || host.dataset.discussionBound) return;
    host.dataset.discussionBound = "1";
    reading.watch(one("[data-discussion-messages]"), one("[data-discussion-latest]"));
    const form = one<HTMLFormElement>("[data-discussion-name-form]");
    form?.addEventListener("submit", (event) => {
      event.preventDefault();
      void giveName(form);
    });
    one("[data-discussion-quote-clear]")?.addEventListener("click", () => {
      state.quote = null;
      drafts.saveAttached();
      paintAll();
      focusBox();
    });
    one("[data-discussion-jump-source]")?.addEventListener("click", () => {
      if (state.sourceMessage?.id) trail.follow("", state.sourceMessage.id, { message: "", act: "source" });
    });
    one("[data-discussion-quote-copy]")?.addEventListener("click", () => {
      if (state.quote) trail.follow(state.target.threadId, state.quote.id, { message: "", act: "draft-quote" });
    });
    one("[data-discussion-new-topic]")?.addEventListener("click", () => void steps.topic());
    const people = one("[data-discussion-people-toggle]"),
      members = one("[data-discussion-members]");
    const showPeople = (on: boolean) => {
      if (members) members.hidden = !on;
      people?.setAttribute("aria-expanded", String(on));
    };
    people?.addEventListener("click", () => {
      setDrawer(null);
      showPeople(members?.hidden === true);
    });
    for (const [selector, to] of [["[data-discussion-topics-toggle]", "topics"], ["[data-discussion-find]", "find"]] as const)
      one(selector)?.addEventListener("click", () => {
        const on = drawerFor() !== to;
        showPeople(false);
        setDrawer(on ? to : null);
        if (on) one(to === "find" ? "[data-discussion-search]" : "[data-discussion-topics] [aria-current]")?.focus();
      });
    // These buttons stand in the title bar, outside the discussion itself: Escape there folds what they opened before the side block goes.
    for (const selector of ["[data-discussion-topics-toggle]", "[data-discussion-find]", "[data-discussion-people-toggle]"])
      one(selector)?.addEventListener("keydown", (event) => {
        if (event.key !== "Escape" || !(drawerFor() || members?.hidden === false)) return;
        setDrawer(null);
        showPeople(false);
        event.preventDefault();
        event.stopPropagation();
      });
    trail.bind();
    bindComposer(state, drafts, setError, sendMessage);
    objects.bind();
  };
}

function createDiscussion(discussionObjects?: DiscussionObjects) {
  const state = createState();
  const drafts = createDrafts(state, () => view.paintNotices());
  /** The words go to the person's own assistant below, as a quote of the message they came from. */
  const ask = (message: ImMessage) =>
    document.dispatchEvent(
      new CustomEvent("molis:assistant-open", {
        detail: {
          ask: true,
          source: { surface: "discussion", title: titleOf(state, message.thread_id ?? "") },
          materials: [{ kind: "text", title: globalThis.t.text("workbench.discussion.said-by", { name: message.author.display_name }), text: wordsOf(message) }],
        },
      }),
    );
  const reading = createReading(state, {
    changed: () => {
      view.paintTopics();
      view.markLists();
    },
    loadOlder: () => room.loadOlder(),
    loadNewer: () => room.loadNewer(),
    openLatest: () => room.openLatest(),
    ended: () => {
      trail.end(notes.away());
      // Written where they are, it no longer has anything behind it to go back to.
      notes.paint();
    },
  });
  const view = createView(
    state,
    drafts,
    {
      roomPath: () => room.roomPath(),
      settle: () => sender.settle,
      steps: () => steps,
      trail: () => trail,
      notes: () => notes,
      conclusions: () => conclusions,
      own: () => own,
      ask,
    },
    reading,
    discussionObjects,
  );
  const room = createRoom(state, drafts, view, reading, () => own.close());
  const sender: Sender = createSender(state, drafts, createOutgoing(state, () => sender.unanswered()), view, reading, room);
  const trail = createTrail(state, reading, room, () => steps);
  const steps = createSteps(state, drafts, {
    submit: sender.submit,
    takeBack: sender.takeBack,
    ensureReady: room.ensureReady,
    selectTarget: room.selectTarget,
    setError: view.setError,
    paintNotices: () => view.paintNotices(),
    leaveNote: () => notes.leave(),
  });
  const notes = createNotes(state, drafts, {
    submit: sender.submit,
    selectTarget: room.selectTarget,
    roomPath: room.roomPath,
    follow: trail.follow,
    setError: view.setError,
    paintNotices: () => view.paintNotices(),
    yieldPrimary: () => view.syncPrimaryYield(),
    hold: ({ id, sequence }, offset) => {
      reading.resume({ id, sequence, offset, passed: 0 }, true);
      view.paintAll();
    },
    saved: ({ conclusion, id, thread_id }) => {
      const heads = state.conclusions;
      if (!conclusion || !heads || (heads.get(conclusion.conclusion_id)?.version ?? 0) >= conclusion.version) return;
      const { conclusion_id, version } = conclusion;
      heads.delete(conclusion_id);
      // Last saved first, as the room gives them.
      state.conclusions = new Map([[conclusion_id, { conclusion_id, version, message_id: id, thread_id }], ...heads]);
    },
    recheck: room.scheduleRefresh,
    leaveStep: () => steps.leave(),
  });
  const conclusions = createConclusionList(state, room, { trail: () => trail, notes: () => notes, ask, actions: view.decisionActions });
  const own = createOwn(state, () => room, () => view.paintAll());
  const objects = createObjectPicker(state, drafts.saveAttached, view, room.ensureReady);
  const bindDom = createBindings(state, drafts, view, room, reading, sender, steps, trail, objects);
  const { ensureReady, selectTarget, refreshMessages, closeEvents } = room;
  const { syncPrimaryYield, paintAll } = view;
  /**
   * The conversation that has something new when the one that opens has nothing: the main discussion, then the topics as they are listed.
   * Someone who was writing a conclusion, was in a step or was led to an old message comes back to that.
   */
  const elsewhere = () => {
    if (state.unread[state.target.threadId] || state.note || steps.open() || state.trail.length) return undefined;
    return ["", ...sortTopics(state.threads, state.unread).map(({ id }) => id)].find((id) => state.unread[id]);
  };
  // On the list of projects another one can be chosen while the last one's room is still held: none of that is said of this one.
  const held = () => state.projectId === projectId();
  const show = async (toNew = false) => {
    const opened = held() && state.booted,
      { target, projectId: from } = state,
      // Whatever is in view counts as read at once: whether the conversation that opens has something new is asked before it is seen.
      stays = !toNew || (opened && Boolean(state.unread[target.threadId]));
    try {
      if (!(await ensureReady())) return paintAll();
      // A page that was asleep has not heard what is new; one that opened just now has read the conversation with it.
      if (!stays && opened) await reading.refresh().catch(() => {});
      // Asked for another conversation meanwhile, they are where they want to be.
      const chose = target !== state.target && (!from || from === state.projectId);
      const to = stays || chose || (!opened && reading.news()) ? undefined : elsewhere();
      if (to === undefined) await refreshMessages();
      else await selectTarget(to);
      sender.takeUp();
    } catch (error) {
      room.readFailed(error);
    }
  };
  const api = {
    ensureReady,
    /** `pressed`: the person pressed the discussion's own button, which has a dot for something new and leads there; then they write. */
    open: async (pressed = false) => {
      bindDom();
      // The lists it was closed under do not stand in the way when it comes back.
      setDrawer(null);
      // A refusal can leave a short panel scrolled to the buttons. Return to the draft before
      // refreshing, so a late answer never moves someone who has already scrolled elsewhere.
      if (state.note) notes.reveal();
      else if (pressed && !onPhone() && !steps.open()) focusBox();
      await show(pressed);
    },
    /** Opens it on one conversation, from wherever that was told of. */
    openThread: async (threadId = "") => {
      bindDom();
      steps.leave();
      showMessages();
      await selectTarget(threadId);
    },
    /** One message, from what it was put into: the discussion opens at that message, with the way back it always has. */
    openPlace: async (place: string) => {
      const { thread_id, message_id } = readDiscussionPlace(place);
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion" } }));
      bindDom();
      steps.leave();
      showMessages();
      if (!(await ensureReady())) return paintAll();
      if (message_id) await trail.follow(thread_id, message_id, { message: "", act: "" });
      else await selectTarget(thread_id);
    },
    closeEvents,
    /** For what is brought from outside the discussion into the open conversation's draft (`given.ts`). */
    intake: { state, drafts, view, ensureReady } satisfies DiscussionIntake,
    activeTitle: () => titleOf(state, held() ? state.target.threadId : ""),
    target: () => state.target,
    showingPlace: (place: string) => {
      const { thread_id, message_id } = readDiscussionPlace(place);
      return held() && state.target.threadId === thread_id && reading.showing(message_id);
    },
    syncPrimaryYield,
  };
  return { api, bindDom };
}

export function mountDiscussion(discussionObjects?: DiscussionObjects) {
  if (!globalThis.molisWorkDiscussion) {
    const { api, bindDom } = createDiscussion(discussionObjects);
    globalThis.molisWorkDiscussion = api;
    if (projectId()) {
      bindDom();
    }
    void sweepDrafts();
  }
}
