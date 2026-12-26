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
import {
  createRoom,
  createState,
  headOf,
  imApi,
  projectId,
  spaceName,
  titleOf,
  writeHint,
  type DiscussionState,
  type Room,
} from "./room.js";
import { createSteps, focusBox, onPhone, setDrawer, type Steps } from "./steps.js";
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

function bindDockComposer(
  state: DiscussionState,
  { draftKey, writeText }: Drafts,
  setError: DiscussionView["setError"],
  sendMessage: Sender["sendMessage"],
): void {
  const dockForm = document.querySelector<HTMLFormElement>("[data-discussion-dock-form]");
  const dockInput = document.querySelector<HTMLTextAreaElement>("[data-discussion-dock-input]");
  if (!dockForm || !dockInput || dockForm.dataset.bound) return;
  dockForm.dataset.bound = "1";
  // The same rule as the bottom's box: the Enter that picks a word in an input method sends nothing.
  const ime = createImeGuard();
  ime.bind(dockInput);
  const taking = new Set<string>();
  // Kept as it is typed, unfinished words of an input method too. So nothing is left to save when the page is about to reload, and an
  // older copy in this window never goes over what another one wrote since.
  dockInput.addEventListener("input", () => writeText(dockInput.value));
  dockInput.addEventListener("keydown", (event) => {
    if (ime.isActive(event)) {
      // It breaks no line either. With Shift a line is what they ask for.
      if (event.key === "Enter" && !event.shiftKey) event.preventDefault();
      return;
    }
    if (composerKey(event) !== "send") return;
    event.preventDefault();
    dockForm.requestSubmit();
  });
  const noFiles = globalThis.t.text("workbench.discussion.no-files");
  refuseFiles(dockForm, () => true, () => window.molisToast?.(noFiles, { tone: "error" }));
  markNoFiles(dockForm, noFiles);
  dockForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = dockInput.value,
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
  const { paintAll, setError, emitState } = view;
  const { ensureReady } = room;
  let naming = false;

  return function bindDom() {
    for (const prefix of ["", "dock-"])
      reading.watch(
        document.querySelector<HTMLElement>("[data-discussion-" + prefix + "messages]"),
        document.querySelector<HTMLElement>("[data-discussion-" + prefix + "latest]"),
      );
    for (const form of document.querySelectorAll<HTMLFormElement>(
      "[data-discussion-name-form], [data-discussion-dock-name-form]",
    )) {
      if (form.dataset.bound) continue;
      form.dataset.bound = "1";
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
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
          if (state.member && !document.activeElement?.closest("input, textarea")?.checkVisibility()) focusBox(state);
          // Not reached: the form waits behind the way to try again.
          else if (!state.member && !form.checkVisibility())
            [...document.querySelectorAll<HTMLElement>("[data-discussion-status] button, [data-discussion-dock-status] button")]
              .find((button) => button.checkVisibility())
              ?.focus();
        } catch (error) {
          setError({ cause: error });
        } finally {
          naming = false;
        }
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>(
      "[data-discussion-quote-clear], [data-discussion-dock-quote-clear]",
    )) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        state.quote = null;
        drafts.saveAttached();
        paintAll();
        focusBox(state);
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>(
      "[data-discussion-jump-source], [data-discussion-dock-jump-source]",
    )) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        if (state.sourceMessage?.id) trail.follow("", state.sourceMessage.id, { message: "", act: "source" });
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>(
      "[data-discussion-quote-copy], [data-discussion-dock-quote-copy]",
    )) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => {
        if (state.quote) trail.follow(state.target.threadId, state.quote.id, { message: "", act: "draft-quote" });
      });
    }
    for (const btn of document.querySelectorAll<HTMLElement>("[data-discussion-new-topic]")) {
      if (btn.dataset.bound) continue;
      btn.dataset.bound = "1";
      btn.addEventListener("click", () => void steps.topic());
    }
    trail.bind();
    const dockToggle = document.querySelector<HTMLElement>("[data-discussion-dock-topics-toggle]"),
      dockDrawer = document.querySelector<HTMLElement>("[data-discussion-dock-drawer]");
    if (dockToggle && dockDrawer && !dockToggle.dataset.bound) {
      dockToggle.dataset.bound = "1";
      dockToggle.addEventListener("click", () => setDrawer(dockDrawer.hidden));
    }
    const returnBtn = document.querySelector<HTMLElement>("[data-discussion-return-bottom]");
    if (returnBtn && !returnBtn.dataset.bound) {
      returnBtn.dataset.bound = "1";
      returnBtn.addEventListener("click", () => {
        state.dockedRight = false;
        document.dispatchEvent(
          new CustomEvent("molis:discussion-return-bottom", { detail: { threadId: state.target.threadId } }),
        );
        emitState();
      });
    }
    bindDockComposer(state, drafts, setError, sendMessage);
    objects.bind();
  };
}

function createDiscussion(discussionObjects?: DiscussionObjects) {
  const state = createState();
  const drafts = createDrafts(state, () => view.paintNotices());
  const reading = createReading(state, {
    changed: () => {
      view.paintTopics();
      view.emitState();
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
    },
    reading,
    discussionObjects,
  );
  const room = createRoom(state, drafts, view, reading);
  const sender: Sender = createSender(state, drafts, createOutgoing(state, () => sender.recheck()), view, reading, room);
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
  const conclusions = createConclusionList(state, room, () => trail);
  const objects = createObjectPicker(state, drafts.saveAttached, view, room.ensureReady);
  const bindDom = createBindings(state, drafts, view, room, reading, sender, steps, trail, objects);
  const { draftKey, draftAdapter } = drafts;
  const { ensureReady, selectTarget, refreshMessages, closeEvents } = room;
  const { syncPrimaryYield, emitState, paintAll, totalUnreadCount, markLists } = view;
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
    } catch (error) {
      room.readFailed(error);
    }
  };
  const shown = (): DiscussionState => (held() ? state : { ...state, members: [], threads: [], target: { kind: "main", threadId: "" } });
  /** The bottom hears this and goes back to the assistant with its own draft. */
  const goRight = () => {
    bindDom();
    state.dockedRight = true;
    if (!state.bottomActive) return;
    state.bottomActive = false;
    emitState();
  };
  const api = {
    bind: () => {
      bindDom();
      syncPrimaryYield();
    },
    ensureReady,
    openInBottom: async (threadId = "", messageId = "") => {
      bindDom();
      state.bottomActive = true;
      state.dockedRight = false;
      // One conversation, one place to write in it.
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion", close: true } }));
      if (messageId) await trail.follow(threadId, messageId, { message: "", act: "" });
      else await selectTarget(threadId);
    },
    leaveBottom: () => {
      state.bottomActive = false;
      emitState();
    },
    dockRight: async () => {
      goRight();
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion" } }));
      // What was being written has moved here, and so has whoever writes it. A conclusion takes the place of the box.
      if (onPhone()) setDrawer(false);
      notes.paint();
      const note = document.querySelector<HTMLElement>("[data-discussion-dock] [data-discussion-note-text]");
      if (note) note.focus();
      else {
        drafts.bringCaret();
        focusBox(state);
      }
      await show();
    },
    /** `toNew`: the person pressed the discussion's own button, which has a dot for something new and leads there. */
    openInSide: async (toNew = false) => {
      goRight();
      await show(toNew);
    },
    /** One message, from what it was put into: the discussion opens beside the page, at that message, with the way back it always has. */
    openPlace: async (place: string) => {
      const { thread_id, message_id } = readDiscussionPlace(place);
      goRight();
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "discussion" } }));
      if (!(await ensureReady())) return paintAll();
      if (message_id) trail.follow(thread_id, message_id, { message: "", act: "" });
      else await selectTarget(thread_id);
    },
    closeEvents,
    // The bottom's box stays in use beside a step; what is sent from it is seen among the messages.
    send: (text: string, taken?: () => void) =>
      sender.sendMessage(text, () => {
        steps.leave();
        taken?.();
      }),
    addObject: objects.open,
    /** Something is attached that goes with the next message, with or without words. */
    carrying: () => state.subjects.length + state.excerpts.length > 0,
    /** For what is brought from outside the discussion into the open conversation's draft (`given.ts`). */
    intake: { state, drafts, view, ensureReady } satisfies DiscussionIntake,
    activeTitle: () => titleOf(shown(), shown().target.threadId),
    memberCount: () => shown().members.length,
    space: spaceName,
    head: () => headOf(shown()),
    /** The open conversation as one line, for the bar it is written in. */
    address: () => [spaceName(), titleOf(shown(), shown().target.threadId)].filter(Boolean).join(" · "),
    writeHint: () => writeHint(shown()),
    topics: () => {
      const room = shown();
      return sortTopics(room.threads, state.unread).map(topic => ({ ...topic, label: titleOf(room, topic.id) }));
    },
    unread: () => (held() ? state.unread : {}),
    totalUnread: totalUnreadCount,
    /** Spread over the page, the assistant's panel has a button of its own for the lists, which comes and goes with that. */
    markLists,
    target: () => state.target,
    showingPlace: (place: string) => {
      const { thread_id, message_id } = readDiscussionPlace(place);
      return held() && state.target.threadId === thread_id && reading.showing(message_id);
    },
    draftKey,
    draftAdapter,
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
