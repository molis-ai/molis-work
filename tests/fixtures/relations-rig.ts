import type { TestContext } from "node:test";
import { AssistantStore, observationShellDoor } from "@molis-ai/molis-work-app-local-host/testing";
import { type ActionCallContext, type ActionExecutionContext, type ActionSubject, LOCAL_PERSON_ACTOR_ID, WORK_EXECUTOR_PROTOCOL } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineItemActions, WORK_ITEM_KIND } from "@molis-ai/molis-work-contracts/services/mainline";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import type { RelationsFindRequest, RelationSuggestRequest } from "@molis-ai/molis-work-contracts/services/relations";
import { openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { decideRelation, findRelations, inTheWay, suggestRelation, undoRelation, withdrawRelation } from "@molis-ai/molis-work-service-mainline";
import { ASSISTANT_HOME_TABLES } from "../../horizontal/assistant/dist/assistant-tables.js";
import { relationCheck, type RelationCheckPorts } from "../../apps/local-host/dist/relation-check.js";
import { relationPorts } from "../../apps/local-host/dist/relation-ports.js";
import { doneAgo } from "./observation-block.js";
import { mainlineRig, NOTES_PLUGIN_ID, notesPlugin } from "./mainline-items-plugin.js";
import { typedActionClient } from "./typed-actions.js";

const PERSON = LOCAL_PERSON_ACTOR_ID;
/** A project with matters, a plugin the platform has never heard of whose notes can be in them, and conversations that change those notes. */
export async function relationsRig(t: TestContext) {
  const notes = notesPlugin(), rig = await mainlineRig(t, { notes }, ["A", "B"]), project = rig.project("A"), store = new AssistantStore(openHomeBlockDatabase(rig.home, ASSISTANT_HOME_TABLES));
  t.after(() => { store.close(); });
  const client = typedActionClient(rig.host.actionClient(project)), layer = rig.host.observation!.layer;
  const person: ActionCallContext = { actor_id: PERSON, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["mainline:read", "mainline:arrange", "notes:read", "notes:write"] };
  const agent = (session?: string): ActionCallContext => ({ ...person, audience: "agent", principal: { kind: "assistant" }, ...(session ? { runtime_session_id: session } : {}) });
  /** The conversations with something under way: the only thing a Host without an Agent runtime cannot say. */
  const underWay = new Set<string>(), waits: { session_id: string; waits_for: string[] }[] = [];
  const above = new Map<string, string[]>();
  /** Conversations of a plugin that carries work on: its object for each is a memo. */
  const memoOf = new Map<string, string>(), maker = { plugin_uuid: "maker", actions: [{ action: { ...WORK_EXECUTOR_PROTOCOL["session.open"], subject_kinds: ["memo"] } }] };
  const agents = { runs: () => true, adapter: () => ({ projectBoard: { inHand: async () => [...underWay], read: async () => ({ items: waits, overlaps: [] }) } }), allAbove: async (session: string) => above.get(session) ?? [], conversation: (session: string) => memoOf.has(session) ? { owner: { plugin_id: "maker" }, item_id: memoOf.get(session) } : undefined };
  const relations = relationPorts({ observation: rig.host.observation!, works: () => store, agents: async () => agents as never, manifests: async () => [notes.definition.manifest, maker as never] });
  /** The notes' own plugin says which of them are done, as the Host has it from its Manifest. */
  const items = { homeDirectory: rig.home, declarations: async () => notes.definition.manifest.presentation!.objects.map(object => ({ ...object, owner: "notes", owner_prefix: "notes", provider_id: NOTES_PLUGIN_ID })) as never }, running = (caller: ActionCallContext) => ({ ...caller, beforeEffect: async () => {} }) as ActionExecutionContext;
  const matter = async (name: string) => (await client.invoke(person, mainlineItemActions.create, { name })).item.item_id;
  return {
    ...rig, notes, client, person, agent, underWay, above, memoOf, waits, matter, layer,
    /** A matter that is a note itself, and what its plugin then says of it. */
    bound: async (name: string) => { const { item } = await client.invoke(person, mainlineItemActions.create, { create_as: { kind: "note", name }, request_id: name }), note = item.source!.id; return { item_id: item.item_id, says: (status: "open" | "done") => { notes.state.notes.set(note, { ...notes.state.notes.get(note)!, status }); } }; },
    note: (id: string, title: string) => { notes.state.notes.set(id, { id, title, status: "open" }); return { kind: "note", id }; },
    put: (subject: ActionSubject, item_id: string) => client.invoke(person, mainlineItemActions.holdsBind, { subject, target: { kind: WORK_ITEM_KIND, id: item_id } }),
    talk: (title: string, item_id: string) => { const { work_id } = store.create({ actor_id: PERSON, scope: project.project_id, project_ref: project, origin: null, title, work_item_id: item_id } as never), session_id = `s-${work_id}`; store.update(PERSON, work_id, null, { session_id }); underWay.add(session_id); return session_id; },
    edit: (caller: ActionCallContext, id: string, title: string) => client.invoke(caller, { capability_id: "notes.edit", provider_id: NOTES_PLUGIN_ID } as never, { id, title } as never),
    /** The person had it before them, as the shell reports it: each `at` is a minute, looked at for that many seconds. */
    looked: async (id: string, at: readonly string[], { seconds = 30, surface = NOTES_PLUGIN_ID }: { seconds?: number; surface?: string } = {}) => {
      const { rejected } = await observationShellDoor.invoke({ host: rig.host, request: { headers: {} } as never, entry: null, reference: project }, observationActions.report,
        { facts: at.map(occurred_at => ({ fact: "ui.dwell", stage: "minute", outcome: "succeeded" as const, occurred_at, subjects: [{ kind: surface, id }], detail: { seconds, scrolled_seconds: 0 } })) });
      if (rejected.length) throw new Error(JSON.stringify(rejected));
    },
    /** What was done in the last hour was done that many hours ago. */
    ago: (hours: number) => doneAgo(layer, hours),
    /** What a round was given, as the Agent host keeps it. */
    gave: (session: string, subject: ActionSubject, version: string) => layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: PERSON, project_id: project.project_id }).record({ fact: "agent.materials", outcome: "succeeded", subjects: [{ kind: "agent_session", id: session }, { ...subject, version }] }),
    /** Another round of it began. */
    goesOn: (session: string) => layer.sink("agent").bind({ kind: "background", entry: "agent", actor_id: PERSON, project_id: project.project_id }).record({ fact: "agent.run", stage: "started", outcome: "succeeded", subjects: [{ kind: "agent_session", id: session }] }),
    find: (request: RelationsFindRequest = {}, caller = person) => findRelations(running(caller), client, items, relations, request),
    /** `beforeEffect`: what happens after it was looked at, and before it is written. */
    decide: (input: Parameters<typeof decideRelation>[4], beforeEffect?: () => Promise<void>) => decideRelation({ ...running(person), ...(beforeEffect ? { beforeEffect } : {}) }, client, items, relations, input),
    undo: (relation_id: string) => undoRelation(running(person), items, { relation_id }),
    suggest: (request: RelationSuggestRequest, caller = agent("s-1")) => suggestRelation(running(caller), client, items, request),
    /** What stands in the way of this conversation changing the thing. */
    asks: (session: string, subject: ActionSubject, beforeEffect?: () => Promise<void>) => inTheWay({ ...running(agent(session)), ...(beforeEffect ? { beforeEffect } : {}) }, client, items, relations, subject),
    withdraw: (relation_id: string, caller = agent("s-1")) => withdrawRelation(running(caller), items, { relation_id }),
    /** `answer`: what the model says when it is given the matters. `generation`: another model than that. */
    check: (answer: (prompt: string) => unknown, { keptFromAi = () => false, refusedAssistant = () => false, generation, ...call }: Partial<Pick<RelationCheckPorts, "keptFromAi" | "refusedAssistant">> & { generation?: Parameters<typeof relationCheck>[1] } & Partial<ActionCallContext> = {}) => relationCheck({ home: rig.home, items, relations, refusedAssistant, keptFromAi },
      generation ?? (() => (async (prompt: string, options: { beforeDispatch?(): Promise<void> }) => { await options.beforeDispatch?.(); return { structured: answer(prompt), validateResult() {} }; }) as never)).run(running({ ...person, ...call }), client),
  };
}
