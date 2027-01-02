import { type ActionCallContext, type ActionChangeText, type ActionClient, type ActionSubjectContext, type ActionView, type FileContent, findSubjectReader, isFileContentSource, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { isMemorySessionBindingAction, type MemoryNameGiven } from "@molis-ai/molis-work-contracts/services/memory";
import { actionReferenceOf, errorCode, untilAborted } from "@molis-ai/molis-work-plugin-sdk";
import { type AssistantMemorySourcePort, LAYOUT_TEXT_CHARS, type TextChange } from "@molis-ai/molis-work-service-memory";
import { withObservationSource } from "@molis-ai/molis-work-service-observation";
import { existingPartitionPluginHost } from "../partition-plugin-hosts.js";
import type { HostPersonEntry } from "../project-host-ports.js";
import { readerOutcome } from "./memory-upkeep.js";
import type { AiWrote } from "./named-things.js";

const SHOWN = 5, LOOKED_AT = 20, WAIT_MS = 1_500;
type Thing = Pick<MemoryNameGiven, "by" | "kind" | "id">;
interface NamesPorts {
  readonly home: string;
  readonly localHost: Pick<HostPersonEntry, "projects" | "quietly" | "observeProjectActivity" | "actionClient" | "localPersonContext">;
  readonly assistantSources?: Pick<AssistantMemorySourcePort, "choiceOf">;
}

interface Open { readonly client: ActionClient; readonly caller: ActionCallContext; readonly views: readonly ActionView[]; until<T>(answer: T | Promise<T>): Promise<T> }
/** Asks a project's plugins something, only while somebody has it open: none is opened or kept awake for it, and none of its plugins started (S-partition-wake-scope). */
async function whileOpen({ home, localHost }: Pick<NamesPorts, "home" | "localHost">, project_id: string | null, within: AbortSignal, read: (open: Open) => Promise<unknown>): Promise<void> {
  const done = new AbortController(), reference = localHost.projects().find(row => row.project_id === project_id && row.state === "ready");
  if (!reference || !existingPartitionPluginHost(home)?.isPartitionOpen(reference.project_id)) return;
  try {
    // Held while it is read, so that one about to go to sleep is either read or gone, never opened again for this.
    const lifetime = AbortSignal.any([localHost.observeProjectActivity(reference, done.signal), within]), until = <T>(answer: T | Promise<T>) => untilAborted(Promise.resolve(answer), lifetime);
    const caller: ActionCallContext = { ...await until(localHost.localPersonContext(reference, lifetime)), query_only: true, allowed_effects: ["read"], signal: lifetime }, client = localHost.actionClient(reference, false);
    await read({ client, caller, views: await until(client.discover(caller)), until });
  } catch { /* It went to sleep, or time ran out: what was read by then is told. */ } finally { done.abort(); }
}
/** What it is called now, asked of its own plugin; null: it is gone. Undefined: nobody can tell. */
async function titleNow({ client, caller, views, until }: Open, one: Thing): Promise<string | null | undefined> {
  const reader = findSubjectReader(views, one.kind, { plugin_id: one.by! });
  if (reader.found !== "one") return undefined;
  try {
    const { title } = await until(client.invoke(caller, actionReferenceOf(reader.view), { subject_id: one.id })) as { title?: unknown };
    return typeof title === "string" ? title.trim() : undefined;
  } catch (error) { return readerOutcome(String(errorCode(error) ?? "")) === "missing" ? null : undefined; }
}
/** What things in one project are called now. One nobody can tell of, there or in time, is left out. */
async function titlesNow<One extends Thing>(ports: Pick<NamesPorts, "home" | "localHost">, project_id: string | null, things: readonly One[], within: AbortSignal): Promise<Map<One, string | null>> {
  const titles = new Map<One, string | null>();
  await whileOpen(ports, project_id, within, open => Promise.all(things.map(async one => { const title = await titleNow(open, one); if (title !== undefined) titles.set(one, title); })));
  return titles;
}

/** The runtime's id of a plugin's conversation, told by that plugin. Undefined: nothing of this kind is a conversation of its. False: it cannot be told which it is. */
export async function sessionNamed(invoke: Pick<ActionClient, "invoke">, caller: ActionCallContext, binds: readonly ActionView[], { by, kind, id, project_id }: Pick<MemoryNameGiven, "kind" | "id"> & { by: string; project_id: string | null }): Promise<string | undefined | false> {
  const own = binds.filter(view => isMemorySessionBindingAction(view) && view.provider.plugin_id === by && view.action.subject_kinds.includes(kind));
  // An Issue, a document.
  if (!own.length) return undefined;
  if (own.length > 1) return false;
  const { session_id, project_id: place, runtime } = await invoke.invoke(caller, actionReferenceOf(own[0]!), { session_id: id }) as { session_id: string; project_id: string; runtime: { session_id: string } | null };
  return !!runtime && session_id === id && place === project_id && runtime.session_id;
}
/** What one thing is called now, and which conversation it is if it is one. Undefined: nobody can tell, or it is gone. */
export async function calledNow(ports: Pick<NamesPorts, "home" | "localHost">, thing: Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">, within: AbortSignal): Promise<{ title: string; session_id?: string } | undefined> {
  let now: { title: string; session_id?: string } | undefined;
  await whileOpen(ports, thing.project_id, within, async open => {
    const title = await titleNow(open, thing), session_id = title ? await open.until(sessionNamed(open.client, open.caller, open.views, { ...thing, by: thing.by! })) : false;
    if (title && session_id !== false) now = { title, ...(session_id ? { session_id } : {}) };
  });
  return now;
}
interface ThingText { title: string; text: string; /** What an AI did to it by what it `wrote`, and what it was given to do that. */ did: "all" | readonly TextChange[]; given: readonly string[] }
/**
 * The text of one thing as it stands, laid out as its plugin gives it out, and what it is called. Undefined: it is none that is read whole, is a
 * conversation, is kept from AI, or nobody can tell. `wrote`: what an AI has just done to it, each told by the plugin itself as text before and after.
 */
export async function writtenNow(ports: Pick<NamesPorts, "home" | "localHost">, thing: Pick<MemoryNameGiven, "by" | "project_id" | "kind" | "id">, within: AbortSignal, wrote: readonly AiWrote[] = []): Promise<ThingText | undefined> {
  const made = wrote.some(one => one.lines === "all"), did: TextChange[] = [];
  let now: Pick<ThingText, "title" | "text"> | undefined;
  await whileOpen(ports, thing.project_id, within, async ({ client, caller, views, until }) => {
    const own = views.filter(view => view.availability.available && view.provider.plugin_id === thing.by);
    if (own.some(view => isMemorySessionBindingAction(view) && view.action.subject_kinds.includes(thing.kind))) return;
    for (const { lines: one } of made ? [] : wrote) if (one !== "all") {
      const view = own.find(view => view.capability_id === one.reference.capability_id);
      if (!view) return;
      did.push(...(await until(client.invoke(caller, actionReferenceOf(view), one.input)) as ActionChangeText).changes);
    }
    now = await wholeText(client, caller, own, thing, until);
  });
  return now && { ...now, did: made ? "all" : did, given: wrote.flatMap(one => one.given ?? []) };
}
async function wholeText(client: ActionClient, caller: ActionCallContext, own: readonly ActionView[], thing: Pick<MemoryNameGiven, "kind" | "id">, until: Open["until"]): Promise<Pick<ThingText, "title" | "text"> | undefined> {
  // A file has its headings, lists and breaks; what a model is told of an object may leave them out.
  const file = own.filter(view => isFileContentSource(view.action) && view.action.file_source?.kinds.some(one => one.kind === thing.kind));
  if (file.length === 1) {
    const { title, media_type, encoding, data, truncated, sensitive } = await until(client.invoke(caller, actionReferenceOf(file[0]!), { subject: { kind: thing.kind, id: thing.id } })) as FileContent;
    return encoding === "utf8" && media_type.startsWith("text/") && !truncated && !sensitive ? { title, text: data } : undefined;
  }
  const reader = findSubjectReader(own, thing.kind);
  if (reader.found !== "one") return undefined;
  for (let text = "", cursor: string | undefined; text.length <= LAYOUT_TEXT_CHARS;) {
    const page = await until(client.invoke(caller, actionReferenceOf(reader.view), { subject_id: thing.id, ...(cursor ? { cursor } : {}) })) as ActionSubjectContext;
    text += page.content;
    if (!page.next_cursor) return page.truncated ? undefined : { title: page.title, text };
    cursor = page.next_cursor;
  }
  return undefined;
}

/**
 * Of the names that went by a memory, the latest whose things still have them: an answer may never have been used, or the person has called it
 * otherwise since. A name nobody can tell of is shown as it was given.
 */
export async function namesStanding(ports: NamesPorts, given: readonly MemoryNameGiven[], signal?: AbortSignal): Promise<MemoryNameGiven[]> {
  const { localHost, assistantSources } = ports, latest = given.slice(0, LOOKED_AT), other = new Set<MemoryNameGiven>();
  const within = AbortSignal.any([AbortSignal.timeout(WAIT_MS), ...(signal ? [signal] : [])]);
  for (const one of latest) if (one.by === null) {
    try { if (assistantSources && assistantSources.choiceOf(LOCAL_PERSON_ACTOR_ID, one.id).title !== one.name) other.add(one); } catch { other.add(one); }
  }
  const plugins = latest.filter(one => one.by !== null);
  // One that does not answer is not waited for, also by what holds the Home open meanwhile.
  await localHost.quietly(() => withObservationSource("system_check", () => Promise.all([...new Set(plugins.map(one => one.project_id))].map(async project_id => {
    for (const [one, title] of await titlesNow(ports, project_id, plugins.filter(item => item.project_id === project_id), within)) if (title !== one.name) other.add(one);
  }))));
  signal?.throwIfAborted();
  return latest.filter(one => !other.has(one)).slice(0, SHOWN);
}
