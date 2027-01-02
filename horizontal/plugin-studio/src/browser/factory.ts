import { type AgentRunView, type AgentSessionView } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentCollaborationSessionView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { createFailureToast, isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { paintReading } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import type { ComposerHandle, ComposerOutcome, ComposerSubmission } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { agentConversationWords } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { listArg, renderComposer } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { StudioSpace } from "../actions.js";
import type { StudioDraft, StudioKeptBuild } from "../drafts.js";
import type { StudioDraftFile } from "../files.js";
import type { StudioPlan, StudioPlanState } from "../plan.js";
import type { StudioQaState } from "../qa.js";
import type { StudioUses } from "../uses.js";
import type { StudioEarlier, StudioRemovalsAsked } from "../actions.js";
import type { StudioRehearsalView } from "../rehearsal.js";
import { partKey } from "../removed.js";
import { drawingPad } from "./canvas.js";
import { type ChangeFacts, entryFile, foundIn, shownKey } from "./change.js";
import { asked, type AskedQuestion, doingNow, foundWrong, latestRound, missing, renewalLost, stageOf, standingPicks, stepNow, type StudioFacts, type StudioStep, type StudioStage, unread, working } from "./facts.js";
import { press, studioCalls, type StudioHost, t } from "./page.js";
import { settingsPage } from "./settings-page.js";
import { drawSketches } from "./sketches.js";
import { followConversation, type Following, paintThread, questionCards, receiptsOf, saidView, threadTurns } from "./talk.js";
import { sideSash } from "./sash.js";
import { keptData } from "./picked.js";
import { toolPane, type TriedSpace } from "./tool.js";
import { codeView, EXAMPLE_INDEXES, exampleWords, headView, type ListedStudioDraft, mendWords, openingView, panelView, type Picking, startView, stoppedWhy, turnsView, wayInView } from "./views.js";

/** How often a draft is read again while its team works: what its members build and check is on record, and nothing tells the page of it. */
const WHILE_WORKING = 3000;
/** Which draft was open here, so that coming back finds it as it was. */
const OPEN = "studio-open";

/** One draft as it is open on the page. */
interface Open {
  readonly id: string;
  readonly again: boolean;
  readonly following: Following;
  readonly tool: ReturnType<typeof toolPane>;
  readonly questions: ReturnType<typeof questionCards>;
  readonly life: AbortController;
  facts: StudioFacts | null;
  picking: Picking;
  drawing: boolean;
  busy: string | null;
  /** Per-requirement person confirmation saves currently in flight. */
  readonly answering: Map<string, "right" | "wrong">;
  code: { files: readonly StudioDraftFile[]; path: string | null; text: string | null } | null;
  codeSeq: number;
  returnedFromSheet: boolean;
  /** Whether text or files typed right after the first send were handed over to this draft, and whether initial load finished. */
  carried: boolean;
  loaded: boolean;
  /** The earlier turn the person went back to; null for the one that is on, which is all that is shown until they do. */
  turn: number | null;
  /** The screen that was drawn last: another one starts at its beginning. */
  shown: StudioStage | null;
  qa: string | null;
  /** The builds and plan the list of what it uses was last read for. */
  usesFor: string;
  /** What is read besides where a plugin in use is changed, each with what it was last read for. */
  change: ChangeFacts;
  readonly changeFor: { -readonly [Name in keyof ChangeFacts]?: string };
  /** The version they left where it is. */
  stays: string | null;
  /** The entries of theirs they let the assistant see, by where they stood in the try of `of`. */
  readonly entries: Set<string>;
  entriesOf: string;
}

const STEP_WORDS: Readonly<Record<StudioStep, string>> = {
  given: "plugin-builder.page.step.given", look: "plugin-builder.page.step.look", handbook: "plugin-builder.page.step.handbook", read: "plugin-builder.page.step.read",
  write: "plugin-builder.page.step.write", build: "plugin-builder.page.step.build", run: "plugin-builder.page.step.run", table: "plugin-builder.page.step.table",
  try: "plugin-builder.page.step.try", needs: "plugin-builder.page.step.needs", plan: "plugin-builder.page.step.plan", share: "plugin-builder.page.step.share",
};

/** A screen comes up as a title does: what it is about first and by itself, the rest behind it. Nothing waits for it, and nothing moves for whoever asked for less motion. */
function comeUp(places: readonly HTMLElement[]): void {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let at = 0;
  for (const place of places) if (place.checkVisibility() && place.childElementCount) {
    place.animate([{ opacity: 0, filter: "blur(5px)", transform: "translateY(6px)" }, { opacity: 1, filter: "none", transform: "none" }], { duration: 720, delay: at++ * 260, easing: "cubic-bezier(.22,1,.36,1)", fill: "backwards" });
  }
}

function studioPage(host: StudioHost): void {
  const root = host.root.querySelector<HTMLElement>("[data-agent-studio]");
  if (!root) return;
  const call = studioCalls(host), receipts = receiptsOf(host), { signal } = host.scope, failed = createFailureToast(root, host.scope);
  const region = (name: string) => root.querySelector<HTMLElement>(`[data-studio-${name}]`)!;
  const parts = { start: region("start"), work: region("work"), settings: region("settings"), title: region("title"), head: region("head"), thread: region("thread"), panel: region("panel"), questions: region("questions"), tool: region("tool"), talk: region("talk"), composer: region("composer"), turns: region("turns"), cap: region("cap"), more: region("more"), files: region("files") as HTMLInputElement };
  let drafts: readonly ListedStudioDraft[] = [], open: Open | null = null, composer: ComposerHandle | undefined, timer: ReturnType<typeof setTimeout> | undefined;
  /** A draft made for words that did not go through: the next try is for the same one. */
  let begun: string | null = null;
  /** The project each draft was tried on a copy of last, for as long as the page is there. `joined`: whether its plugin is in it by now; null until that was looked up. */
  const triedOn = new Map<string, TriedSpace & { joined: boolean | null }>();
  // Reusing a draft adapter lets the composer keep its attachments and any send already under way.
  const boxes = new Map<string, ReturnType<typeof draftBox>>();
  let written = "", startGen = 0;
  let start = draftBox();
  function carryTo(sent: string, text: string): void {
    const target = boxes.get(sent) ?? draftBox(sent);
    boxes.set(sent, target);
    if (text === target.lastCarried) return;
    target.lastCarried = text;
    void target.seed(text);
    const current = open?.id === sent ? open : null;
    if (!current) return;
    current.carried = true;
    const mounted = composer;
    if (!target.userEdited && target.readDone) {
      void mounted?.ready().then(() => {
        if (!isOpen(current) || composer !== mounted || target.userEdited || target.lastCarried !== text) return;
        const field = parts.composer.querySelector<HTMLTextAreaElement>(".mw-composer__input");
        if (field && field.value !== text) {
          field.value = text;
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
        if (current.loaded) mounted.focus();
      }, () => undefined);
    } else if (current.loaded) {
      void mounted?.ready().then(() => { if (isOpen(current) && composer === mounted) mounted.focus(); }, () => undefined);
    }
  }
  function draftBox(id?: string) {
    const key = `studio-say:${id ?? "start"}`;
    const gen = id ? 0 : ++startGen;
    let queue: Promise<unknown> = Promise.resolve();
    const save = (text: string) => {
      if (!id) {
        if (gen !== startGen) return Promise.resolve();
        written = text;
      }
      const run = queue.then(() => host.drafts.write(key, text || null));
      queue = run.catch(() => undefined);
      return run;
    };
    const box = {
      id, files: new Map<string, File>(), serializesWrites: true as const,
      readDone: false, userEdited: false, lastCarried: "",
      afterSubmit: false, latestTyped: "", handedTo: null as string | null,
      seed(text: string) { return save(text); },
      async read() {
        await queue;
        const text = await host.drafts.read(key) ?? "";
        box.readDone = true;
        if (!id && gen === startGen) written = text;
        return text;
      },
      write(text: string) {
        if (!id) {
          if (box.handedTo !== null) {
            if (text) carryTo(box.handedTo, text);
            return save("");
          }
          if (box.afterSubmit) box.latestTyped = text;
        } else {
          box.userEdited = true;
        }
        return save(text);
      },
      ...(!id ? { sent() { box.latestTyped = ""; return save(""); } } : {}),
    };
    return box;
  }
  /** Moves keyboard focus back into the Studio after a control, drawing pad, or install sheet goes away. */
  function restoreFocus(act?: string, force = false): void {
    if (!force && typeof document.hasFocus === "function" && !document.hasFocus()) return;
    if (document.activeElement && root!.contains(document.activeElement) && document.activeElement !== root) return;
    const target = (act && /^[a-z-]+$/u.test(act) ? parts.work.querySelector<HTMLElement>(`[data-act="${act}"]:not(:disabled)`) : null)
      ?? parts.head.querySelector<HTMLElement>("button:not(:disabled), a[href]")
      ?? parts.talk;
    target.focus({ preventScroll: true });
  }
  const isOpen = (one: Open) => open === one && !signal.aborted;
  const show = (which: "start" | "work" | "settings") => {
    for (const name of ["start", "work", "settings"] as const) parts[name].hidden = name !== which;
    root.dataset.view = which;
    parts.more.hidden = which === "settings";
    // What acts on a draft is there once the draft has been read (`paint`).
    for (const act of ["code", "delete"]) offer(act, which === "work" && !!open?.facts);
  };
  /** Whether the menu at the end of the page has this for the draft that is open. */
  const offer = (act: string, is: boolean) => { parts.more.querySelector<HTMLElement>(`[data-act="${act}"]`)!.hidden = !is; };

  // ── what is on record ──
  async function read(one: Open): Promise<void> {
    const build_uuid = one.id;
    const [{ draft, installed }, { session, waits, resting, stopped }, plan, qa, { builds }] = await Promise.all([
      call<{ draft: StudioDraft; installed: StudioFacts["installed"] }>("drafts.get", { build_uuid }), call<{ session: AgentSessionView | null; waits: AgentCollaborationSessionView | null; resting: boolean; stopped: boolean }>("session.get", { build_uuid }),
      call<StudioPlanState>("plan.get", { build_uuid }), call<StudioQaState>("requirements.get", { build_uuid }), call<{ builds: readonly StudioKeptBuild[] }>("builds.list", { build_uuid }),
    ]);
    await one.following.read(session);
    if (!isOpen(one)) return;
    // Start with the person's saved choices. A refresh while they are choosing must leave their edits alone.
    if (!one.facts || one.facts.plan.chosen.option !== plan.chosen.option)
      one.picking = { later: new Set(plan.chosen.later), rules: { ...plan.chosen.rules } };
    one.facts = { draft, installed, session, waits, resting, stopped, plan, qa, builds, uses: one.facts?.uses ?? null };
    const usesFor = JSON.stringify([builds[0]?.version, plan.plan?.uses, installed]);
    // What was missing may have been connected in the settings meanwhile.
    if (one.usesFor !== usesFor || !working(one.facts, one.following.live) && one.facts.uses?.uses.some(missing)) {
      one.usesFor = usesFor;
      const uses = call<StudioUses>("uses.read", { build_uuid }).then(uses => { if (isOpen(one) && one.usesFor === usesFor && one.facts) { one.facts = { ...one.facts, uses }; paint(one); } },
        error => { if (isOpen(one)) { one.usesFor = ""; failed(error, t("plugin-builder.page.failed.read")); } });
      // Whether there is a tool to put beside the ways hangs on it: drawn before it is known, the page would be laid out twice in front of the person.
      if (one.facts.uses === null && builds.length && stageOf(one.facts, one.following.live) === "pick") await uses;
      if (!isOpen(one)) return;
    }
    await joinable(one);
    changing(one);
    one.qa = working(one.facts, one.following.live) && builds.length ? (await call<{ view_url: string | null }>("qa.watch", { build_uuid })).view_url : null;
  }
  /** What the person is asked or told where a plugin of theirs is changed: read on its own, as trying a version on copies takes its time, and again only when it is about something else. */
  function changing(one: Open): void {
    const { installed, qa, builds } = one.facts!, { build_uuid } = one.facts!.draft, rests = !working(one.facts!, one.following.live), kept = installed && !installed.trial;
    const about = <Name extends keyof ChangeFacts>(name: Name, of: string | null, read: () => Promise<ChangeFacts[Name]>) => {
      if (of !== null && one.changeFor[name] === of) return;
      const { [name]: _was, ...rest } = one.change;
      one.change = rest;
      if (of === null) { delete one.changeFor[name]; return; }
      one.changeFor[name] = of;
      void read().then(found => { if (isOpen(one) && one.changeFor[name] === of) { one.change = { ...one.change, [name]: found }; paint(one); } },
        (error: unknown) => { if (isOpen(one) && one.changeFor[name] === of) { delete one.changeFor[name]; paint(one); if (!isAbort(error)) failed(error, t("plugin-builder.page.failed.read"), { retry: () => void refresh() }); } });
    };
    const asks = qa.removed?.filter(({ state }) => state === "asked") ?? [], latest = builds[0]?.version;
    about("removals", asks.length ? JSON.stringify(asks.map(partKey)) : null, () => call<StudioRemovalsAsked>("removals.get", { build_uuid }));
    about("update", kept && !installed.current && latest && rests ? `${installed.content} ${latest}` : null, async () => {
      const { told } = await call<{ told: StudioRehearsalView | null }>("update.told", { build_uuid });
      // Another version's findings stand elsewhere: nothing of these was shown.
      if (one.entriesOf !== latest) { one.entries.clear(); one.entriesOf = latest!; }
      return { of: latest!, told };
    });
    about("after", installed && (kept || installed.stopped) && rests ? installed.content : null, () => call<StudioEarlier>("earlier.get", { build_uuid }));
  }
  /** Kept for good, it can go into the project it was tried on, if that is still there and does not have it. */
  async function joinable(one: Open): Promise<void> {
    const was = triedOn.get(one.id), { installed } = one.facts!;
    if (!was || was.joined !== null || !installed || installed.trial) return;
    const found = await call<{ spaces: readonly StudioSpace[] }>("spaces.list", { build_uuid: one.id }).catch(() => null), there = found?.spaces.find(({ space }) => space === was.space);
    if (!found) return;
    if (!there || there.has) triedOn.delete(one.id); else was.joined = false;
  }
  let reading: Promise<void> | null = null, next: Promise<void> | null = null;
  /** Reads the draft again and draws it; asked while a read is on, it is done once more after it, and that one is waited for. */
  function refresh(): Promise<void> {
    if (reading) return next ??= reading.then(() => { next = null; return refresh(); });
    const one = open;
    if (!one) return Promise.resolve();
    clearTimeout(timer);
    reading = read(one).then(() => { if (!isOpen(one)) return; paint(one); void one.tool.check(); }, error => {
      if (isOpen(one) && !isAbort(error)) failed(error, t("plugin-builder.page.failed.read"), { retry: () => void (isOpen(one) ? refresh() : !open ? openDraft(one.id, undefined, one.again) : undefined) });
    })
      .finally(() => {
        reading = null;
        if (next || !open?.facts || !host.scope.visible) return;
        const { facts, following: { live } } = open;
        if (asked(facts, live).some(unread)) timer = setTimeout(() => void refresh(), 500);
        else if (working(facts, live) || facts.installed?.renewal?.state === "renewing") timer = setTimeout(() => void refresh(), WHILE_WORKING);
      });
    return reading;
  }

  // ── drawing ──
  const roundsOf = ({ following, facts }: Open): AgentRunView[] => { const latest = latestRound(facts!, following.live); return [...following.ended, ...(latest ? [latest] : [])]; };
  function wordsNow(one: Open, stage: StudioStage): string {
    // While it is tried as the person would use it, that is what is being done, whoever does it.
    if (one.qa) return t(STEP_WORDS.try);
    const facts = one.facts!, step = stepNow(latestRound(facts, one.following.live)), doing = doingNow(one.following.board);
    // Before anything is made, what it reads of the draft's own files is the empty start of one.
    if (step && !(stage === "talk" && step === "read")) return t(STEP_WORDS[step]);
    if (doing) return doing;
    return t(stage === "talk" ? "plugin-builder.page.now.reading" : stage === "pick" ? "plugin-builder.page.now.planning" : facts.installed && !renewalLost(facts) ? "plugin-builder.page.now.improving" : "plugin-builder.page.now.making");
  }
  const joinOf = ({ id }: Open): { name: string; joined: boolean } | null => { const was = triedOn.get(id); return was && was.joined !== null ? { name: was.name, joined: was.joined } : null; };
  function paint(one: Open): void {
    const facts = one.facts;
    if (!facts || !isOpen(one)) return;
    const { live } = one.following, stage = stageOf(facts, live), busy = working(facts, live), beside = one.tool.has(stage, facts), waits = asked(facts, live).length > 0;
    parts.title.textContent = facts.draft.title;
    parts.work.dataset.stage = stage;
    parts.work.toggleAttribute("data-beside", beside || one.code !== null);
    const following = parts.talk.scrollHeight - parts.talk.scrollTop - parts.talk.clientHeight < 80, turned = one.shown !== stage;
    one.shown = stage;
    const rounds = roundsOf(one), turns = threadTurns(rounds), at = Math.min(one.turn ?? Infinity, turns.length - 1), back = at < turns.length - 1;
    paintThread(parts.thread, rounds, turns[at] ?? "", receipts);
    paintReading(parts.turns, turnsView(at, turns.length));
    parts.turns.hidden = turns.length < 2;
    parts.panel.hidden = parts.head.hidden = back;
    offer("code", facts.builds.length > 0); offer("delete", true);
    const state = { stage, onTrial: one.tool.onTrial(), working: busy && !waits, now: wordsNow(one, stage), picking: one.picking, drawing: one.drawing, busy: one.busy, answering: one.answering, stopped: stoppedWhy(facts, live), live, join: joinOf(one), change: { ...one.change, stays: one.stays !== null && one.stays === facts.builds[0]?.version, trying: one.changeFor.update !== undefined && !one.change.update, shown: one.entries } };
    paintReading(parts.head, headView(facts, state));
    paintReading(parts.panel, panelView(facts, state));
    drawSketches(parts.head, facts.plan.plan);
    one.questions.show(one.id, back ? [] : asked(facts, live).filter(question => !unread(question)));
    if (turned) { parts.talk.scrollTop = 0; comeUp([parts.head, parts.thread, parts.panel]); } else if (following && busy && stage === "talk") parts.talk.scrollTop = parts.talk.scrollHeight;
    if (one.code) paintReading(parts.tool.querySelector<HTMLElement>("[data-code]")!, codeView(one.code.files, one.code.path, one.code.text));
    else if (beside) void one.tool.show(facts, stage, one.qa, busy).catch(error => { if (isOpen(one)) failed(error, t("plugin-builder.page.tool.cannot-show")); });
    // As long as anything of the team's is at work, whether or not the assistant's own turn is over: what is stopped then is the rest of it (`stop`).
    composer?.setRunning(busy);
  }

  // ── saying something ──
  async function handOver(build_uuid: string, files: readonly File[]): Promise<MaterialRef[]> {
    return Promise.all(files.map(async file => {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let at = 0; at < bytes.length; at += 32768) binary += String.fromCharCode(...bytes.subarray(at, at + 32768));
      return (await call<{ attachment: { ref: MaterialRef } }>("files.attach", { build_uuid, file_name: file.name, data_base64: btoa(binary) })).attachment.ref;
    }));
  }
  async function say(build_uuid: string, text: string, files: readonly File[], request_id: string): Promise<void> {
    const attachments = await handOver(build_uuid, files);
    await call("session.send", { build_uuid, text, request_id, ...(attachments.length ? { attachments } : {}) });
  }
  /** Whether words whose answer was lost arrived: they are in the conversation under the name they were sent by, or they did not. */
  async function arrived(build_uuid: string, request_id: string): Promise<"sent" | "not-sent" | "unknown"> {
    try {
      const { session } = await call<{ session: AgentSessionView | null }>("session.get", { build_uuid }), latest = session?.latest_run;
      return latest && (latest.original_input?.ref.input_id === request_id || latest.turns.some(turn => turn.steer?.key === request_id)) ? "sent" : "not-sent";
    } catch { return "unknown"; }
  }
  async function submit(box: typeof start, { text, materials, request_id }: ComposerSubmission): Promise<ComposerOutcome> {
    const refs = materials.flatMap(one => one.kind === "attachment" ? [one.ref] : []), files = refs.flatMap(ref => box.files.get(ref) ?? []);
    let build_uuid = box.id ?? begun;
    if (!box.id) { box.afterSubmit = true; box.latestTyped = ""; }
    try {
      if (build_uuid === null) {
        begun = build_uuid = (await call<{ draft: StudioDraft }>("drafts.create", { title: t("plugin-builder.page.untitled") })).draft.build_uuid;
      }
      await say(build_uuid, text, files, request_id);
    } catch (error) {
      const { status, message } = (error ?? {}) as { status?: unknown; message?: unknown };
      if (build_uuid === null || typeof status === "number" && status >= 400 && status < 500) {
        if (!box.id) { box.afterSubmit = false; box.latestTyped = ""; }
        return { state: "failed", message: typeof message === "string" && message ? message : t("plugin-builder.page.failed.send") };
      }
      const sent = build_uuid;
      return { state: "unknown", check: async () => {
        if (box === start && begun !== sent && !boxes.has(sent)) return "not-sent"; // The person deleted the unfinished draft here.
        const found = await arrived(sent, request_id);
        if (found === "sent") went(sent);
        else if (found === "not-sent" && !box.id) { box.afterSubmit = false; box.latestTyped = ""; }
        return found;
      } };
    }
    went(build_uuid);
    return { state: "sent" };
    function went(sent: string): void {
      for (const ref of refs) box.files.delete(ref);
      if (sent === begun) begun = null;
      if (open?.id === sent) { open.turn = null; void refresh(); }
      // Let the start box settle its own send. A reply to a draft we left must not navigate back.
      if (box === start && !open) {
        const carry = box.latestTyped;
        box.afterSubmit = false;
        box.latestTyped = "";
        box.handedTo = sent;
        void box.sent?.();
        if (carry) carryTo(sent, carry);
        setTimeout(() => {
          if (signal.aborted || open) return;
          const extraFiles = [...box.files.values()];
          box.files.clear();
          void openDraft(sent, text, false, extraFiles, Boolean(boxes.get(sent)?.lastCarried || extraFiles.length));
        }, 0);
      }
    }
  }
  function mountComposer(): void {
    const { labels: words } = agentConversationWords(), one = open;
    const box = one ? boxes.get(one.id) ?? draftBox(one.id) : start;
    if (one) boxes.set(one.id, box);
    const labels = { ...words, input: t(one ? "plugin-builder.page.input.more" : "plugin-builder.page.input.start") };
    parts.composer.innerHTML = renderComposer({ kind: "ai", labels, placeholder: labels.input, add: true });
    composer = window.molisComposer?.(parts.composer, {
      kind: "ai", entry: "studio", labels, sources: false, draft: { adapter: box },
      ...(!one ? { newDraftOnSend: { checking: t("plugin-builder.page.input.checking"), restore: t("plugin-builder.page.input.restore"), returnToDraft: t("plugin-builder.page.input.return-to-draft") } } : {}),
      receiver: () => ({ label: t("plugin-builder.page.receiver"), icon: "wand" }),
      delivery: () => ({ "next-boundary": { available: true }, interrupt: { available: false, reason: labels.unsupported }, "after-run": { available: false, reason: labels.unsupported } }),
      attachments: {
        upload: async file => { const ref = crypto.randomUUID(); box.files.set(ref, file); return { state: "attached", ref, title: file.name }; },
        release: ref => { box.files.delete(ref); },
      },
      ...(one ? { stop: () => stop(one) } : {}),
      submit: message => submit(box, message),
    });
    if (one) composer?.hold(t("plugin-builder.page.tool.opening"));
  }
  /** An example goes into an empty box, or in the place of another example; beside words of the person's own it is added. */
  async function useExample(index: number): Promise<void> {
    const words = exampleWords(index);
    if (written.trim() && !EXAMPLE_INDEXES.some(one => exampleWords(one) === written.trim())) composer?.insert(words);
    else { await start.write(words); if (open || signal.aborted) return; mountComposer(); }
    // The words stand there either way; a box that is not up yet only does not get the cursor.
    await composer?.ready().then(() => composer?.focus(), () => undefined);
  }
  async function stop(one: Open): Promise<void> {
    const facts = one.facts, latest = facts && latestRound(facts, one.following.live);
    if (!latest) return;
    await call("session.control", { build_uuid: one.id, run_id: latest.ref.run_id, control: { kind: "stop" } });
    await refresh();
  }
  async function answer(one: Open, question: AskedQuestion, given: { readonly text?: string; readonly answers?: unknown }): Promise<string | null> {
    const latest = latestRound(one.facts!, one.following.live), { pending_id, pending_revision, part, parked } = question;
    if (!latest) return t("plugin-builder.page.failed.send");
    const asks = { pending_id, ...(pending_revision === undefined ? {} : { pending_revision }), ...(part ? { subagent_id: part.subagent_id } : {}) };
    const control = (more: Record<string, unknown>) => call("session.control", { build_uuid: one.id, run_id: latest.ref.run_id, control: more });
    try {
      await control({ kind: "answer", ...asks, ...given });
      // Kept while the Home was closed: the round that asked has ended, and the next one takes the answer.
      if (parked) await control({ kind: "take-up", pending_id });
      await refresh();
      return null;
    } catch (error) { return error instanceof Error && error.message ? error.message : t("plugin-builder.page.failed.send"); }
  }

  // ── moving between drafts ──
  /** `left`: for something else here. A page that goes may be back in a moment. */
  function leave(left = true): void {
    clearTimeout(timer);
    if (!open) return;
    open.life.abort(); open.following.close(); open.questions.clear(); open.tool.close(left); receipts.release(parts.thread);
    for (const place of [parts.head, parts.thread, parts.panel]) place.replaceChildren();
    open = null;
  }
  /** `again`: the page was loaded again, and it was open. */
  async function openDraft(id: string, said?: string, again = false, extraFiles: readonly File[] = [], refocus = false): Promise<void> {
    leave();
    show("work");
    // What was just said stands there at once; the draft's own record of it takes its place as soon as it is read.
    parts.title.textContent = drafts.find(one => one.build_uuid === id)?.title ?? "";
    parts.work.dataset.stage = "talk";
    side("talk");
    parts.work.removeAttribute("data-beside");
    if (said !== undefined) { parts.thread.innerHTML = saidView(said); parts.panel.innerHTML = openingView(); }
    const life = new AbortController();
    const one: Open = { id, again, life, facts: null, picking: { later: new Set(), rules: {} }, drawing: false, busy: null, answering: new Map(), code: null, codeSeq: 0, returnedFromSheet: false, carried: refocus, loaded: false, turn: null, shown: null, qa: null, usesFor: "", change: {}, changeFor: {}, stays: null, entries: new Set(), entriesOf: "",
      tool: toolPane(host, call, parts.tool, parts.cap, { build_uuid: id, kept: keptData(host.drafts, id), trialChanged: () => { if (isOpen(one)) void refresh(); },
        tried: ({ space, name }) => {
          if (space === PERSONAL_SPACE_PROJECT_ID) return;
          triedOn.set(id, { space, name, joined: null });
          // Whether it can go into that project is looked up with the rest.
          if (isOpen(one)) void refresh();
        } }), questions: questionCards(host, parts.questions, (question, given) => answer(one, question, given)),
      following: followConversation(host, call, id, what => { if (!isOpen(one)) return; if (what === "over" || one.facts && asked(one.facts, one.following.live).some(unread)) void refresh(); else host.scope.frame(() => paint(one)); }) };
    open = one;
    mountComposer();
    const mounted = composer;
    if (extraFiles.length) void mounted?.ready().then(() => { if (isOpen(one) && composer === mounted) mounted.attach(extraFiles); }, () => undefined);
    void host.drafts.write(OPEN, id).catch(() => { /* Only which draft to open here next time. */ });
    await one.tool.open(again);
    await refresh();
    if (!isOpen(one)) return;
    // It could not be read now, and is still the one to open next time.
    if (!one.facts) { await openStart(false); return; }
    one.loaded = true;
    composer?.hold(null);
    if (one.carried) void mounted?.ready().then(() => { if (isOpen(one) && composer === mounted) mounted.focus(); }, () => undefined);
  }
  async function openStart(left = true): Promise<void> {
    // A start adapter that handed off a send keeps its parked slot retired; returning to Start gets a clean one.
    if (start.handedTo !== null) start = draftBox();
    leave(left);
    show("start");
    if (left) void host.drafts.write(OPEN, null).catch(() => { /* As above. */ });
    paintReading(parts.start, startView(drafts, false));
    mountComposer();
    try {
      drafts = (await call<{ drafts: readonly ListedStudioDraft[] }>("drafts.list", {})).drafts;
      if (!open && !signal.aborted) paintReading(parts.start, startView(drafts, false));
    } catch (error) {
      if (open || signal.aborted || isAbort(error)) return;
      paintReading(parts.start, startView([], true));
      const place = parts.start.querySelector<HTMLElement>("[data-load-failed]");
      if (place) molisWorkRequest.show(place, error, t("plugin-builder.page.failed.read"), { retry: () => void openStart(left) });
    }
  }

  // ── what the person presses ──
  /** One thing at a time on a draft; its button says so while it is done. */
  async function doing(one: Open, name: string, work: () => Promise<void>): Promise<void> {
    if (one.busy) return;
    const hadFocus = document.activeElement !== null && root!.contains(document.activeElement);
    one.returnedFromSheet = false;
    one.busy = name;
    paint(one);
    try { await work(); }
    catch (error) { if (isOpen(one) && !isAbort(error)) failed(error, t("plugin-builder.page.failed.act")); }
    // What it did is read before the button comes back, or it would offer the same thing once more.
    finally {
      if (isOpen(one)) await refresh();
      one.busy = null;
      const fromSheet = one.returnedFromSheet;
      one.returnedFromSheet = false;
      if (isOpen(one)) {
        paint(one);
        if (hadFocus || fromSheet) restoreFocus(name, fromSheet);
      }
    }
  }
  async function sheet(one: Open, target: Parameters<StudioHost["packageInstall"]>[1]): Promise<boolean> {
    const { busy } = one;
    one.busy = "sheet";
    paint(one);
    const place = document.createElement("div");
    place.className = "as-sheet";
    parts.head.querySelector("[data-sheet]")!.append(place);
    root!.dataset.agreeing = "";
    // The sheet can only be agreed to while all of it is in sight, and its height is known once it is drawn.
    const seen = new ResizeObserver(() => { place.scrollIntoView({ block: "nearest" }); });
    seen.observe(place);
    try { return (await host.packageInstall(place, target, { signal: one.life.signal })).status === "installed"; }
    finally { seen.disconnect(); place.remove(); delete root!.dataset.agreeing; one.busy = busy; one.returnedFromSheet = true; if (isOpen(one)) paint(one); }
  }
  /** What may go and what stays is theirs to say; once all of it is said the assistant hears it in their conversation, and goes on. */
  const decide = (one: Open, name: string, value: string, agree: boolean) => doing(one, name, async () => {
    const asked = one.change.removals!.parts.filter(({ state }) => state === "asked"), parts = asked.filter(part => !value || partKey(part) === value);
    await call("removals.decide", { build_uuid: one.id, parts: parts.map(({ kind, id, of }) => ({ kind, id, ...(of ? { of } : {}) })), agree });
    delete one.changeFor.removals;
    if (parts.length === asked.length) await say(one.id, t(agree ? "plugin-builder.page.cut.said" : "plugin-builder.page.cut.keep.said", { names: listArg(parts.map(({ name }) => t("common.punctuation.quoted", { value: name }))) }), [], crypto.randomUUID());
  });
  /** One entry of theirs, and no other, as a file of theirs in the conversation: they were told that it stays there. */
  async function showEntry(one: Open, value: string): Promise<void> {
    const [space, finding, entry] = value.split(" ") as [string, string, string], found = one.change.update?.told?.spaces.find(({ partition_id }) => partition_id === space)?.findings[Number(finding)], told = found?.told?.[Number(entry)];
    if (!found || !told) return;
    await say(one.id, t("plugin-builder.page.told.show.said"), [new File([entryFile(found, told)], `${t("plugin-builder.page.told.show.file")}.txt`, { type: "text/plain" })], crypto.randomUUID());
    one.entries.add(shownKey(space, Number(finding), Number(entry)));
  }
  const begin = (one: Open, { id: option, title }: StudioPlan["options"][number]) => doing(one, "begin", async () => {
    const { later, rules } = one.picking;
    const chosen = standingPicks(one.facts!.plan.plan!, { option, later: [...later], rules });
    await call("plan.choose", { build_uuid: one.id, ...chosen });
    await say(one.id, t("plugin-builder.page.pick.said", { way: title }), [], crypto.randomUUID());
  });
  /** The sheet for the latest build that worked: it starts the trial, goes on with it, or replaces what the person uses for good. */
  const install = (one: Open, name: string, trial: boolean) => doing(one, name, async () => {
    const { bundle } = await call<{ bundle: unknown }>("package", { build_uuid: one.id });
    if (await sheet(one, { bundle, ...(trial ? { trial: { ref: one.id } } : {}) })) await Promise.all([name === "try" && one.tool.agreed(), call("tables.move", { build_uuid: one.id })]);
  });
  function draw(one: Open): void {
    one.drawing = true;
    paint(one);
    drawingPad(parts.head.querySelector<HTMLElement>("[data-pad]")!, one.life.signal, async picture => {
      try { if (picture) await say(one.id, t("plugin-builder.page.draw.said"), [picture], crypto.randomUUID()); }
      catch (error) { failed(error, t("plugin-builder.page.failed.send")); return; }
      if (!isOpen(one)) return;
      one.drawing = false;
      parts.head.querySelector("[data-pad]")!.replaceChildren();
      if (picture) await refresh(); else paint(one);
      if (isOpen(one)) restoreFocus(picture ? undefined : "draw");
    }, () => failed(undefined, t("plugin-builder.page.failed.act")));
    // The sheet stands above what was pressed for it.
    parts.talk.scrollTop = 0;
  }
  async function readCode(one: Open, path?: string, seq = ++one.codeSeq): Promise<void> {
    let found: { files: readonly StudioDraftFile[]; text?: string };
    try { found = await call<{ files: readonly StudioDraftFile[]; text?: string }>("files.read", { build_uuid: one.id, ...(path ? { path } : {}) }); }
    catch (error) { if (one.codeSeq !== seq) return; throw error; }
    if (!isOpen(one) || one.codeSeq !== seq) return;
    if (!one.code) one.tool.lend(t("plugin-builder.page.code"), press("tool", t("plugin-builder.page.code.back"), { icon: "chevron-left", iconOnly: true, attrs: { title: t("plugin-builder.page.code.back") } })).dataset.code = "";
    one.code = { files: found.files, path: path ?? null, text: found.text ?? null };
    if (!path && found.files.length) return readCode(one, found.files.find(file => file.path === "src/index.ts")?.path ?? found.files[0]!.path, seq);
    paint(one);
  }
  /** Where there is room for one of the two, which one shows. */
  function side(which: string): void {
    parts.work.dataset.side = which;
    for (const one of parts.work.querySelectorAll<HTMLElement>('[data-act="side"]')) one.setAttribute("aria-pressed", String(one.dataset.value === which));
  }
  const settings = settingsPage(parts.settings, call, signal, failed, options => host.confirm(options), () => {
    if (open) show("work"); else void openStart();
  });

  /** What is shown on the tool goes on the box as a file, and the person says beside it what they want. */
  async function showOnTool(one: Open, way: "part" | "drawing"): Promise<void> {
    const file = await one.tool.mark(way, one.life.signal).catch((error: unknown) => { if (!isAbort(error)) failed(error, t("plugin-builder.page.failed.act")); return null; });
    if (!isOpen(one)) return;
    if (!file) { parts.cap.querySelector<HTMLElement>(`[data-act="${way === "part" ? "show-part" : "show-drawing"}"]`)?.focus({ preventScroll: true }); return; }
    composer?.attach([file]);
    side("talk");
    composer?.focus();
  }

  const presses: Record<string, (value: string, one: Open, name?: string) => unknown> = {
    "show-part": (_value, one) => showOnTool(one, "part"),
    "show-drawing": (_value, one) => showOnTool(one, "drawing"),
    pick: (value, one) => { one.picking.option = value; paint(one); },
    later: (value, one) => { const { later } = one.picking; if (!later.delete(value)) later.add(value); paint(one); },
    word: (value, one) => { if (one.picking.word === value) delete one.picking.word; else one.picking.word = value; paint(one); },
    "word-pick": (value, one) => { const [id, index] = value.split(" ") as [string, string]; one.picking.rules[id] = one.facts!.plan.plan!.rules.find(rule => rule.id === id)!.choices[Number(index)]!; delete one.picking.word; paint(one); },
    begin: (_value, one) => begin(one, wayInView(one.facts!.plan.plan!, one.picking)),
    draw: (_value, one) => draw(one),
    picture: () => { parts.files.click(); },
    "go-on": (_value, one) => doing(one, "go-on", async () => {
      if ((await call<{ run_id: string | null }>("session.continue", { build_uuid: one.id })).run_id) return;
      // Nothing was cut off: the last turn came to its end short of the work, or what was to follow it never went out. The person's word begins the next.
      await refresh();
      if (isOpen(one) && !working(one.facts!, one.following.live)) await say(one.id, t("plugin-builder.page.go-on.said"), [], crypto.randomUUID());
    }),
    "put-in": (_value, one) => doing(one, "put-in", async () => { await call("tables.move", { build_uuid: one.id }); }),
    "swap-tables": (_value, one) => doing(one, "swap-tables", async () => {
      const { left_in } = await call<{ left_in?: string[] }>("tables.move", { build_uuid: one.id, replace: one.facts!.installed!.tables_replacing });
      if (left_in && isOpen(one)) failed(undefined, t("plugin-builder.page.tables.left-in", { names: listArg(left_in) }));
    }),
    try: (_value, one) => install(one, "try", true),
    mend: (_value, one) => doing(one, "mend", async () => { const installed = one.facts!.installed!; await say(one.id, mendWords({ ...installed, found: installed.found ?? foundIn(one.change.update?.told) }), [], crypto.randomUUID()); }),
    fix: (_value, one) => doing(one, "fix", async () => { await say(one.id, t("plugin-builder.page.look.mend.said", { names: listArg(foundWrong(one.facts!.qa).map(({ statement }) => statement)) }), [], crypto.randomUUID()); }),
    swap: async (_value, one) => { await install(one, "swap", one.facts!.installed!.trial); delete one.changeFor.after; await refresh(); },
    "tell-again": (_value, one) => doing(one, "tell-again", async () => { delete one.changeFor.update; }),
    stay: (_value, one) => { one.stays = one.facts!.builds[0]?.version ?? null; paint(one); },
    "look-again": (_value, one) => { one.stays = null; paint(one); },
    earlier: (_value, one) => doing(one, "earlier", async () => { await sheet(one, { earlier: one.facts!.draft.plugin_uuid }); delete one.changeFor.after; }),
    cut: (value, one) => decide(one, "cut", value, true),
    "cut-keep": (value, one) => decide(one, "cut-keep", value, false),
    "show-entry": (value, one) => doing(one, `show-entry ${value}`, () => showEntry(one, value)),
    "mend-left": (_value, one) => doing(one, "mend-left", async () => {
      const tables = (one.change.after?.earlier?.spaces ?? []).flatMap(({ tables }) => tables.filter(({ left }) => left > 0));
      // By count and place, as it is told to the team everywhere: what the rows say stays with the person.
      await say(one.id, t("plugin-builder.page.after.mend.said", { count: tables.reduce((sum, { left }) => sum + left, 0), at: listArg(tables.map(({ table, to, at = [] }) => `${table} → ${to}: ${at.map(place => `#${place}`).join(" ")}`)) }), [], crypto.randomUUID());
    }),
    keep: (_value, one) => doing(one, "keep", async () => { await sheet(one, { keep: one.facts!.draft.plugin_uuid }); }),
    seen: async (value, one) => {
      const [requirement_id, result, version, content] = value.split(" ") as [string, "right" | "wrong", string, string];
      if (one.tool.onTrial() !== content) return refresh();
      if (one.busy || one.answering.has(requirement_id)) return;
      const hadFocus = document.activeElement !== null && root!.contains(document.activeElement);
      one.answering.set(requirement_id, result);
      paint(one);
      try { await call("qa.person", { build_uuid: one.id, requirement_id, result, version, content }); }
      catch (error) { if (isOpen(one) && !isAbort(error)) failed(error, t("plugin-builder.page.failed.act")); }
      finally {
        if (isOpen(one)) await refresh();
        one.answering.delete(requirement_id);
        if (isOpen(one)) { paint(one); if (hadFocus) restoreFocus(); }
      }
    },
    "back-to": (version, one) => doing(one, "back-to", async () => {
      if (await host.confirm({ title: t("plugin-builder.page.back-to.title"), body: t("plugin-builder.page.back-to.note"), confirmLabel: t("plugin-builder.page.details.back-to") })) await call("builds.restore", { build_uuid: one.id, version });
    }),
    code: (_value, one) => { side("tool"); return readCode(one); },
    file: (path, one) => readCode(one, path),
    turn: (value, one) => { const to = Number(value); one.turn = to < threadTurns(roundsOf(one)).length - 1 ? to : null; paint(one); parts.talk.scrollTop = 0; },
    tool: (_value, one) => { one.codeSeq += 1; one.code = null; one.tool.back(); paint(one); },
    data: (_value, one) => { one.codeSeq += 1; side("tool"); one.code = null; return one.tool.choose(); },
    "data-back": (_value, one) => { one.tool.back(); paint(one); },
    use: (value, one, name) => { one.codeSeq += 1; side("tool"); one.code = null; return one.tool.use(value, name); },
    "data-again": (_value, one) => one.tool.renew(),
    "data-mend": (value, one) => doing(one, "data-mend", async () => { const [step, code] = value.split(" "); await say(one.id, t("plugin-builder.page.data.mend.said", { step: t(step === "start" ? "plugin-builder.page.data.step-start" : "plugin-builder.page.data.step-prepare"), code: code! }), [], crypto.randomUUID()); }),
    join: (_value, one) => doing(one, "join", async () => { const was = triedOn.get(one.id)!; await call("spaces.join", { build_uuid: one.id, space: was.space }); was.joined = true; }),
    "tool-again": (_value, one) => { one.tool.again(); paint(one); },
    "open-plugin": (_value, one) => { host.openPlugin(one.facts!.draft.plugin_uuid); },
    delete: (_value, one) => doing(one, "delete", async () => {
      const { draft, installed } = one.facts!;
      if (!await host.confirm({ title: t("plugin-builder.page.delete"), body: t(installed?.trial ? "plugin-builder.page.delete.note-trial" : installed ? "plugin-builder.page.delete.note-installed" : "plugin-builder.page.delete.note", { title: draft.title }), confirmLabel: t("plugin-builder.page.delete"), tone: "danger" })) return;
      await call("drafts.delete", { build_uuid: one.id });
      boxes.delete(one.id);
      keptData(host.drafts, one.id).forget();
      if (begun === one.id) begun = null;
      await openStart();
    }),
  };
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-act]"), { act, value = "", name } = button?.dataset ?? {};
    if (!button || !act || button.matches(":disabled")) return;
    if (act === "example") { void useExample(Number(value)).catch(error => { failed(error, t("plugin-builder.page.failed.act")); }); return; }
    if (act === "open") { void openDraft(value); return; }
    if (act === "home") { void openStart(); return; }
    if (act === "settings") { show("settings"); void settings.open(); return; }
    if (act === "side") { side(value); return; }
    if (open?.facts && Object.hasOwn(presses, act)) void Promise.resolve(presses[act]!(value, open, name)).catch(error => { failed(error, t("plugin-builder.page.failed.act")); });
  }, { signal });
  parts.files.addEventListener("change", () => { composer?.attach([...parts.files.files ?? []]); parts.files.value = ""; composer?.focus(); }, { signal });
  host.scope.own(host.onRefresh(() => refresh()));
  host.scope.whenVisible(() => { open?.tool.retryIfDown(); void refresh(); return () => { clearTimeout(timer); }; });
  host.scope.own(() => leave(false));
  sideSash(root, region("sash"), on => { parts.tool.toggleAttribute("data-moving", on); parts.tool.dataset.name = parts.title.textContent ?? ""; }, host.drafts, signal);

  // A draft by its own id, or 「改一改」 of a plugin the person made: its draft, or one begun for it where that is gone.
  let sent = false;
  const offRecord = host.onOpenRecord?.(async ({ id, reason }) => {
    if (!id || reason === "restore" && open) return false;
    sent = true;
    let draft: ListedStudioDraft;
    try { draft = (await call<{ drafts: readonly ListedStudioDraft[] }>("drafts.list", {})).drafts.find(one => one.build_uuid === id) ?? (await call<{ draft: StudioDraft }>("drafts.open", { plugin_uuid: id })).draft; }
    catch (error) {
      if (signal.aborted) return false;
      // Where it was to open there is nothing yet: the start comes up, and why it is that.
      if (!open) await openStart();
      failed(error, t("plugin-builder.page.failed.read"));
      return false;
    }
    if (signal.aborted) return false;
    if (open?.id !== draft.build_uuid) { drafts = [draft, ...drafts.filter(one => one.build_uuid !== draft.build_uuid)]; await openDraft(draft.build_uuid); }
    return true;
  });
  if (offRecord) host.scope.own(offRecord);
  void host.drafts.read(OPEN).catch(() => null).then(async id => {
    if (signal.aborted || sent) return;
    if (!id) return openStart();
    // Deleted meanwhile, elsewhere: the start says what there is. A list that could not be read says nothing of the draft.
    const listed = await call<{ drafts: readonly ListedStudioDraft[] }>("drafts.list", {}).then(found => drafts = found.drafts, () => null);
    if (signal.aborted || sent) return;
    if (!listed || listed.some(({ build_uuid }) => build_uuid === id)) await openDraft(id, undefined, true); else await openStart();
  });
}

/** The bundle's entry: runs inside `(host) => { ... }` wrapped by esbuild banner/footer. */
declare const host: StudioHost;
studioPage(host);
