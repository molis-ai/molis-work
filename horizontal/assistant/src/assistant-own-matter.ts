import { PERSONAL_SPACE_PROJECT_ID, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { MAINLINE_PROVIDER_ID, mainlineActions, mainlineItemActions, WORK_ITEM_KIND, type MainlineHoldRequest, type MainlineReadResult, type ObjectOpenResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { actionReferenceOf, createExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import { assistantErrors } from "./assistant-errors.js";
import type { PersonActions } from "./assistant-executor.js";
import { ASSISTANT_RULES_PROVIDER } from "./assistant-line-actions.js";
import { workPartition } from "./assistant-service-shared.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { ASSISTANT_WORK_KIND, ASSISTANT_WORK_LINE_ACTIONS, putAlone } from "./assistant-work-line.js";
import { actionKey, undoOf } from "./change-undos.js";

/**
 * A new conversation goes by itself into the open work item it belongs to (decision 151). The call that names it is given what those items
 * are called and says which one, or none; the platform puts it there as the person would, and the conversation says so and takes it back.
 * No item is ever made here, and where nobody can tell it stays on the line by itself (decision 142).
 */
export interface OpenMatter { readonly item_id: string; readonly name: string }

export interface OwnMatter {
  /** What the model may choose from; nothing where this conversation is not to be put anywhere. */
  open(): Promise<readonly OpenMatter[]>;
  put(matter: OpenMatter): Promise<void>;
}

interface OwnMatterPorts {
  store: Pick<AssistantStore, "get" | "saveUndo" | "undos" | "policies">;
  actorId: string;
  now(): Date;
  /** The person's own actions in the work's project. */
  person(signal?: AbortSignal): Promise<PersonActions>;
  /** Whether the person refused their Assistant this action there. */
  refused(work: StoredWork, view: Omit<ActionView, "availability">): boolean;
  /** Whether what the person chose lets their Assistant make this change there without asking (decision 143). */
  runsUnasked(work: StoredWork, view: Omit<ActionView, "availability">): boolean;
  /** 无痕 of the work now; `undefined` where nobody can tell. */
  remembering(work: StoredWork): { incognito: boolean; ended_at?: string } | undefined;
  /** What the person keeps from AI is not named to a model. */
  keptFromAi(subject: ActionSubject): boolean;
}

const mainline = (capability_id: string) => ({ capability_id, provider_id: MAINLINE_PROVIDER_ID });
const FOR_MODEL = { for_model: true } as const;
const system = (provider_id: string, title: string) => ({ provider_id, title, kind: "system" as const });
const JOIN = { ...ASSISTANT_WORK_LINE_ACTIONS.join, provider: { ...system(ASSISTANT_RULES_PROVIDER, "Assistant"), title_text: { owner: "workbench", key: "workbench.provider.assistant" } } };
/** What this does for the Assistant: refused either, or to be asked before the second, it is told no name and puts nothing anywhere. */
const READS = { ...mainlineItemActions.read, provider: system(MAINLINE_PROVIDER_ID, "") } as unknown as Omit<ActionView, "availability">;
const PUTS = JOIN as unknown as Omit<ActionView, "availability">;
/** How long the names may take: the conversation is named without them after that. */
const NAMES_WITHIN_MS = 5_000;

export function ownMatter(workId: string, ports: OwnMatterPorts): OwnMatter {
  const { store, actorId } = ports;
  const projectId = workPartition(store.get(actorId, workId));
  const reading = store.policies.hold(actorId, actionKey(actionReferenceOf(READS)), false, { projectId, effect: READS.action.effect });
  const putting = store.policies.hold(actorId, actionKey(actionReferenceOf(PUTS)), true, { projectId, effect: PUTS.action.effect });
  /** In a project, in no item yet, never in 无痕, and with nothing the person said against putting it somewhere unasked. */
  const free = (): StoredWork | undefined => {
    const work = store.get(actorId, workId), memory = ports.remembering(work);
    return work.archived || work.work_item_id || work.opened_by || workPartition(work) === PERSONAL_SPACE_PROJECT_ID
      || !memory || memory.incognito || memory.ended_at !== undefined
      || ports.refused(work, READS) || ports.refused(work, PUTS) || !ports.runsUnasked(work, PUTS) ? undefined : work;
  };
  // A join can finish recording its receipt while the item's owner is still answering. Undo keeps that receipt.
  const superseded = () => store.undos(actorId, workId).some(({ action }) => action.provider_id === JOIN.provider.provider_id && action.capability_id === JOIN.capability_id);
  const assertCurrent = () => {
    reading(); putting();
    if (!free() || superseded()) throw assistantErrors.action_revoked("Automatic placement no longer applies", { key: "workbench.assistant.error.approval-outdated" });
  };
  const names = async (signal: AbortSignal): Promise<readonly OpenMatter[]> => {
    const client = await ports.person(signal);
    const read = (input: object) => client.invoke(mainline(mainlineItemActions.read.capability_id), input, FOR_MODEL) as Promise<MainlineReadResult>;
    const { mainline: { items, completed } } = await read({}), open = items.filter(item => !completed.includes(item.item_id));
    // Only a plugin's own object can be done without the person having put the item away: its plugin is asked where there is one.
    const counts = open.some(item => item.source) ? (await read({ counts: true })).counts : undefined;
    const closed = new Set([...(counts?.done ?? []), ...(counts?.unread ?? [])]);
    const named = await Promise.all(open.map(async ({ item_id, name, source }): Promise<OpenMatter[]> => {
      if (closed.has(item_id) || ports.keptFromAi({ kind: WORK_ITEM_KIND, id: item_id }) || source && ports.keptFromAi(source)) return [];
      // One whose owner does not give its name to a model has none to choose it by.
      const said = source ? await client.invoke(mainline(mainlineActions.open.capability_id), { subject: source }, FOR_MODEL).then(found => (found as ObjectOpenResult).title, () => undefined) : name;
      return said?.trim() ? [{ item_id, name: said }] : [];
    }));
    // Asked again: 无痕 may have been turned on while they were read.
    return free() ? named.flat() : [];
  };
  return {
    async open() {
      if (!free()) return [];
      const signal = AbortSignal.timeout(NAMES_WITHIN_MS), lifetime = createExecutionLifetime({ signal });
      try { return await lifetime.wait(names(signal)); } finally { lifetime.dispose(); }
    },
    async put({ item_id, name }) {
      const client = await ports.person();
      await putAlone(workId, async () => {
        // Only the first message is named. Any join in this work supersedes its suggestion, even during or after undo.
        const work = free();
        if (!work || superseded()) return;
        const result = await client.invoke(mainline(mainlineItemActions.holdsBind.capability_id), {
          subject: { kind: ASSISTANT_WORK_KIND, id: workId }, target: { kind: WORK_ITEM_KIND, id: item_id }, when: "unplaced_and_open",
        } satisfies MainlineHoldRequest, { assertCurrent }) as { undo?: unknown[] };
        if (!result.undo?.length) return;
        const undo = undoOf({ ...JOIN, availability: { available: true } } as unknown as ActionView,
          { work_id: workId, item_id, name, created: false }, ports.now(), { what: name });
        if (undo) store.saveUndo(work, { ...undo, put_in: { item_id, name } });
      });
    },
  };
}
