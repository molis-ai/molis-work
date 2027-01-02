import { type ActionCallContext, ActionError, type ActionExecutionContext, LOCAL_PERSON_ACTOR_ID, pinProvider } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PROACTIVE_OCCASIONS, type ProactiveArrival, type ProactiveChange, ProactiveStart, ProactiveStanding, ProactiveStatus } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, skillCatalogActions as skillsContract, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { type AssistantSendCaller, assistantErrors, CHANGE_WAITS_DUE_OWNER, type ChangedSince, type HoldFolder, type KeptSuggestion, offerSaidKey, type LookReads, pageEventText, suggestionRequest, whenThere } from "@molis-ai/molis-work-service-assistant";
import { localDate, sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { hostHasTextModel } from "@molis-ai/molis-work-service-models";
import { bindLocalWebActions, LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "../local-web-actions.js";
import { spaceName } from "../personal-space.js";
import { automationOfferKey } from "../automation-recommendations.js";
import type { HostObservation } from "../observation-host.js";
import { platformDueEntries } from "../partition-platform-services.js";
import { serviceKinds } from "../service-kinds.js";
import type { AssistantHttpPorts, assistantServiceFor } from "./assistant-http.js";

type Assistant = Pick<ReturnType<typeof assistantServiceFor>, "service" | "store" | "defaultFolder">;
type Control = { readonly signal?: AbortSignal; assertCurrent(): void };
const skillActions = pinProvider(skillsContract, SKILLS_PROVIDER_ID);

/** Read as the person, on their own page: their suggestions' sources as they stand now. */
function personReads({ localHost }: AssistantHttpPorts, project: LocalHostProjectReference, { signal, assertCurrent }: Control): LookReads {
  let asked: ReturnType<typeof localWebActionContext> | undefined;
  const context = () => asked ??= localWebActionContext(localHost, project, LOCAL_OWNER_PERMISSIONS, signal, { assertCurrent }), client = localHost.actionClient(project);
  return { assertCurrent, discover: async () => client.discover(await context()), invoke: async (reference, input) => client.invoke(await context(), reference, input) };
}

/** The kinds as the person has them, in one project or for all of them. */
const kindsFor = async (ports: AssistantHttpPorts, project: LocalHostProjectReference | undefined, control: Control): Promise<SkillCatalogEntry[]> =>
  (await bindLocalWebActions(ports.localHost, project, SKILLS_PERMISSIONS, control).invoke(skillActions.list, { applies_to: "assistant" })).skills.filter(skill => skill.proactive !== undefined);

/** What stands for the person there, each source as it reads now. The page hears of every change in the project: while what it knows of still stands (`known`), no source is read. */
export async function readProactive(ports: AssistantHttpPorts, { service, store }: Assistant, project: LocalHostProjectReference, control: Control, known: string | null): Promise<ProactiveStanding | { same: true }> {
  const offer = service.offers.standingForPerson(automationOfferKey(project.project_id));
  const now = sha256Json([await service.looks.standing(project), offer?.card.card_id ?? null]);
  if (known === now) return { same: true };
  const suggestions = await service.looks.read(project, personReads(ports, project, control));
  const ticked = offer?.card.fields.find(({ key }) => key === "adopt");
  return { suggestions, known: now, ...(offer && ticked ? { project: { work_id: offer.work_id, card_id: offer.card.card_id, things: (ticked.options ?? []).map(({ label }) => label),
    unspoken: store.setting(LOCAL_PERSON_ACTOR_ID, offerSaidKey(project.project_id)) !== offer.card.card_id } } : {}) };
}

export async function proactiveStatus(ports: AssistantHttpPorts, { service, store }: Assistant, control: Control): Promise<ProactiveStatus> {
  const { gate } = service, places = await ports.localHost.partitions();
  await service.usage.today();
  const { projects, tokens } = gate.used(), titles = new Map(places.map(place => [place.project_id, spaceName(place)] as const));
  const today = gate.lastToday().flatMap(({ quiet, ...one }) => { const title = titles.get(one.project_id); return title === undefined || gate.leftOut(one.project_id) ? [] : [{ ...one, title, ...(quiet ? { quiet } : {}) }]; });
  return { today: { projects, said: gate.said(), tokens, progress: gate.progress(), places: today }, per_look: gate.perLook(), paused_until: gate.pausedUntil(), stopped: gate.spent(store.preferences.proactive(LOCAL_PERSON_ACTOR_ID)),
    model: hostHasTextModel({ homeDirectory: ports.homeDirectory }),
    kinds: (await kindsFor(ports, undefined, control)).map(({ ref, name, description, state }) => ({ install_id: ref.install_id, skill_id: ref.skill_id, name, description, on: state === "auto" })),
    places: places.map(place => ({ project_id: place.project_id, title: spaceName(place), out: gate.leftOut(place.project_id) })) };
}

/** The end of today where the person is: until then it neither looks nor says anything. */
function endOfToday(now = new Date()): string { return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString(); }

/** A kind is its Skill's own switch, kept where the person's choice about it is: off, it still works when they name it. */
async function switchKind(ports: AssistantHttpPorts, project: LocalHostProjectReference | undefined, kind: { install_id: string; skill_id: string }, on: boolean, caller: ActionExecutionContext, control: Control): Promise<void> {
  const skill = (await kindsFor(ports, project, control)).find(({ ref }) => ref.install_id === kind.install_id && ref.skill_id === kind.skill_id);
  if (!skill) throw assistantErrors.not_found("No such kind of suggestion", { key: "workbench.skill-catalog.error.not-found" });
  const here = project && (skill.local_state !== undefined || skill.pack.scope === "project");
  const person = bindLocalWebActions(ports.localHost, here ? project : undefined, SKILLS_PERMISSIONS, { ...control, ...(caller.user_action ? { user_action: () => caller.user_action! } : {}) });
  await person.invoke(skillActions.setState, { scope: here ? "project" : "home", ...kind, state: on ? "auto" : "manual" });
}

export async function changeProactive(ports: AssistantHttpPorts, { service, store }: Assistant, project: LocalHostProjectReference, change: ProactiveChange, caller: ActionExecutionContext, control: Control): Promise<object> {
  const { gate, looks } = service, one = "suggestion_id" in change ? gate.suggestion<KeptSuggestion>(project.project_id, String(change.suggestion_id)) : undefined;
  if ("suggestion_id" in change && !one) throw assistantErrors.not_found("No such suggestion", { key: "common.error.not-found" });
  // A card still open in another window cannot dismiss a request that already has a conversation.
  const assertCurrent = () => {
    control.assertCurrent();
    if (one && (change.do === "decline" || change.do === "later" || change.do === "mute") && looks.previousStart(one)) {
      throw assistantErrors.stale("Suggestion already has a conversation", { key: "common.error.conflict" });
    }
  };
  await caller.beforeEffect(); assertCurrent();
  switch (change.do) {
    case "decline": gate.answer(one!.suggestion_id, "declined"); break;
    case "later": gate.putOff(one!.suggestion_id); break;
    case "reopen": gate.reopen(one!.suggestion_id); break;
    case "mute": case "unmute": {
      const { install_id, skill_id } = one!.body.kind.skill, on = change.do === "unmute";
      await switchKind(ports, project, { install_id, skill_id }, on, caller, { ...control, assertCurrent });
      assertCurrent();
      if (on) gate.reopen(one!.suggestion_id); else gate.answer(one!.suggestion_id, "declined");
      break;
    }
    // Asked here and not in the page: of two windows one speaks, and what is quiet now is quiet in both.
    case "speak": {
      const silent = () => {
        const quiet = store.notices.all.quiet(null);
        return !store.preferences.proactive(LOCAL_PERSON_ACTOR_ID).speak_up || quiet === true || typeof change.surface === "string" && quiet.includes(change.surface);
      };
      if (!Array.isArray(change.suggestion_ids) || silent()) return { speaks: [] };
      const ready = change.suggestion_ids.length ? await looks.toSpeak(project, change.suggestion_ids, personReads(ports, project, control)) : [];
      control.assertCurrent();
      if (silent()) return { speaks: [] };
      const active = store.preferences.proactive(LOCAL_PERSON_ACTOR_ID).enabled && !gate.leftOut(project.project_id);
      const speaks = active ? ready.filter(id => gate.speak(id)) : [], { card_id } = change, said = offerSaidKey(project.project_id);
      if (typeof card_id === "string" && store.setting(LOCAL_PERSON_ACTOR_ID, said) !== card_id && service.offers.standingForPerson(automationOfferKey(project.project_id))?.card.card_id === card_id) {
        store.setSetting(LOCAL_PERSON_ACTOR_ID, said, card_id); speaks.push(card_id);
      }
      return { speaks };
    }
    case "kind": await switchKind(ports, undefined, { install_id: String(change.install_id), skill_id: String(change.skill_id) }, change.on === true, caller, control); break;
    case "pause": gate.pause(change.on === true ? endOfToday() : null); if (change.on === true) await looks.halt(); break;
    case "leave-out": {
      const { project_id } = await ports.projectReference(String(change.project_id));
      gate.leaveOut(project_id, change.out === true);
      if (change.out === true) await looks.halt(project_id);
      break;
    }
    // It changes nothing that stands, so nobody is told to read it again.
    case "seen": if (Array.isArray(change.suggestion_ids)) gate.seen(project.project_id, change.suggestion_ids.map(String)); return { ok: true };
    default: throw assistantErrors.invalid("Unknown change to proactive help", { key: "common.error.invalid" });
  }
  attentionChanged(null);
  return { ok: true };
}

/** 「开始办」: what it rests on is read once more, then it goes on in an ordinary conversation. Pressed twice, it is the same one. */
export async function startSuggestion(ports: AssistantHttpPorts, { service, store }: Assistant, project: LocalHostProjectReference, id: string, caller: Omit<AssistantSendCaller, "page_event">, control: Control): Promise<ProactiveStart> {
  const one = service.gate.suggestion<KeptSuggestion>(project.project_id, id);
  control.assertCurrent();
  if (!one) return { state: "gone" };
  // The first window can close between delivery and recording the answer. A late receipt settles it on the next press.
  const finish = (result: ProactiveStart): ProactiveStart => {
    control.assertCurrent();
    if (result.state === "unconfirmed" || result.state === "started" && one.answer === null && service.gate.answer(id, "started")) attentionChanged(project.project_id);
    return result;
  };
  // A reminder leads back to the conversation it reminds of, from every window it is pressed in.
  const before = (): ProactiveStart | undefined => {
    const { unfinished } = one.body;
    if (!unfinished) return service.looks.previousStart(one);
    if (service.gate.suggestion(project.project_id, id)?.answer !== "started") return undefined;
    return whenThere(() => store.get(LOCAL_PERSON_ACTOR_ID, unfinished.work_id)) ? { state: "started", work_id: unfinished.work_id } : { state: "gone" };
  };
  const previous = before();
  if (previous) return finish(previous);
  if (one.answer !== null || service.gate.lapsed(one)) return { state: "gone" };
  const supported = await service.looks.holds(one, personReads(ports, project, control));
  control.assertCurrent();
  // Read once more as the Assistant may read it now: what the person keeps from AI meanwhile does not reach a model by way of a draft.
  const draft = supported ? await service.looks.carried(one) : undefined;
  control.assertCurrent();
  // A second window can have started or dismissed it while the sources were being read.
  const concurrent = before();
  if (concurrent) return finish(concurrent);
  if (!supported || service.gate.suggestion(project.project_id, id)?.answer !== null || service.gate.lapsed(one)) {
    attentionChanged(project.project_id);
    return { state: "gone" };
  }
  const { words, inferred, first_step, sources, occasions, unfinished } = one.body, request_id = suggestionRequest(id);
  // It reminds of a conversation the person has already: they go back to that one, and no second is opened.
  if (unfinished) return finish({ state: "started", work_id: unfinished.work_id });
  const prepared_draft = draft && { material_id: "prepared-draft", kind: "text" as const, explicit: false, title: draft.title, text: draft.text, drawn_from: draft.subjects };
  const page_event = { source: "suggestion" as const, words, ...(inferred ? { inferred } : {}), first_step, occasions, sources: sources.map(({ subject, title, space }) => ({ kind: subject.kind, id: subject.id, title, ...(space ? { space } : {}) })), ...(draft ? { draft: { title: draft.title, next_step: draft.next_step, missing: draft.missing, changed_since: draft.changed } } : {}) };
  try {
    const { work } = await service.send({ request_id, written_by: "page", text: pageEventText(page_event) }, { ...caller, page_event, ...(prepared_draft ? { prepared_draft } : {}), project_ref: project }, "page", () => { control.signal?.throwIfAborted(); return true; });
    return finish({ state: "started", work_id: work.work_id });
  } catch (error) {
    control.assertCurrent();
    // Whether the model has it nobody can tell: its conversation stays, for the person to see what came of it, and it is not begun a second time.
    if (error instanceof ActionError && error.code === "assistant.pending_request") {
      const bound = service.looks.previousStart(one);
      if (bound) return finish(bound);
      throw error;
    }
    // Nothing went on: the conversation opened for it holds nobody's words, so it goes, and the suggestion stays to be pressed again.
    const left = (error as { details?: { work?: { work_id?: unknown } } }).details?.work?.work_id;
    if (typeof left === "string" && !store.rounds(left, 1).length) store.discard(LOCAL_PERSON_ACTOR_ID, left);
    throw error;
  }
}

/** The person opened the project's page or came back to it, or it stands open and something changed there. */
export const arriveAtProject = ({ service, defaultFolder }: Assistant, project: LocalHostProjectReference, caller: ActionExecutionContext, opened: boolean): Promise<ProactiveArrival> =>
  service.looks.arrive(project, caller, defaultFolder satisfies HoldFolder, opened).then(answer => "hold" in answer ? { look: false, hold: answer.hold, ...(answer.again_at ? { again_at: answer.again_at } : {}) } : { look: true });

const within = (since: string, days: number) => {
  const oldest = new Date(Date.now() - days * 86_400_000).toISOString();
  return since > oldest ? since : oldest;
};

/**
 * The same changes decide whether to look again and tell the Assistant what changed: what the platform's register has, without what the Assistant did itself. What an outside
 * service told of stands there for whoever waits for it: it is nothing of the project's, a look may not read it, and much of it would leave no room for what did change here.
 */
export function changedSince(home: string, project: string, since: string): ChangedSince | null {
  const outside = serviceKinds(home), found = platformDueEntries(home, CHANGE_WAITS_DUE_OWNER).since(project, within(since, 7), subject => !outside.some(({ plugin_uuid, kind }) => plugin_uuid === subject.plugin_uuid && kind === subject.kind));
  return found && { changed: found.changes, first_at: found.first_at, last_at: found.last_at };
}
/** What changed in another project since by the Assistant alone: an overview does not say whose a change is. */
export const ownChangesSince = (home: string, project: string, since: string) => platformDueEntries(home, CHANGE_WAITS_DUE_OWNER).ownSince(project, within(since, 7));

export function repeatedByHand(layer: HostObservation["layer"] | undefined, person: ActionCallContext, since: string) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return layer?.handiwork(person, within(since, 21), PROACTIVE_OCCASIONS, at => localDate(new Date(at), zone)) ?? [];
}
