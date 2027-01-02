import type { ActionAccount } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorFailureKind, ConnectorMessage } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isDeepStrictEqual } from "node:util";
import type { StoredWork } from "./assistant-store.js";

/** One kind of thing of an outside service that can be waited for, as its own plugin declares it (`PluginMessageDeclaration`). */
export interface ServiceKind {
  readonly plugin_uuid: string;
  readonly integration_id: string;
  /** What the service is called, in its own word. */
  readonly service: string;
  readonly kind: string;
  /** One of them is waited for by its name there, and only that one is asked about. */
  readonly target?: true;
  /** What its source is pulled with for who waits. */
  readonly settings?: Readonly<Record<string, string>>;
  /** The words for where one can stand. */
  readonly states?: readonly string[];
  /** What it is read with, and what the account must have granted for it to be heard of. */
  readonly use: Pick<ActionAccount, "service_id" | "methods" | "scopes">;
  /** What it must have granted besides for one that is not open to everybody. */
  readonly private_scopes?: readonly string[];
}
/** What one wait hears of, with which account, and how far it has heard. Its name there, and nothing of what is in it or who sent it. */
export interface HearsFrom {
  readonly integration_id: string;
  readonly connection_id: string;
  readonly target?: string;
  readonly cursor: unknown;
  /** What was there already is being read: only what happened from `since` on is news. */
  readonly first?: true;
  /** From when that is; afterwards, when it last heard of all there was. */
  readonly since: string;
  /**
   * Where the one thing stands that is asked about, as the service said it last (`gone`: it is not there), and when it was asked as it first said so. `anew`: it said so of
   * another version since (the checks of another commit), and that counted from then; not each time, or it would never count of one that changes all the time.
   */
  readonly stands?: { readonly state: string; readonly at: string; readonly revision?: string; readonly anew?: true };
  /** The person was told that they have to see to the account: nothing is heard with it (`account`), or one that was heard of is not shown to it (`thing`). */
  readonly cut_off?: "account" | "thing";
}
/** Where a service says for the first time that one thing stands may be over the next moment (the checks that are there so far have passed, and more are yet to begin): it counts once it still says so the next time. */
export const unsettled = (from: HearsFrom | undefined): boolean => !!from?.stands && from.since <= from.stands.at;
/** What of outside services can be waited for (S-97). Nothing is asked of a service while nobody waits. */
export interface ServiceMessages {
  kinds(): readonly ServiceKind[];
  /** The account it is waited for with: the one named, or the one it would be read with. Refused as reading it would be. */
  account(work: StoredWork, of: ServiceKind, account?: string): Promise<string>;
  /**
   * What is new of it since `cursor`, along with everybody else who takes it. Refused where the Assistant may not use that account for it, also while the service is asked:
   * `forbidden` where this conversation is to use another, and `service.…` where the person has to see to the account.
   */
  pull(work: StoredWork, of: ServiceKind, from: Pick<HearsFrom, "connection_id" | "target">, at: { readonly cursor: unknown; readonly by: string; /** It begins to wait: only what happened from then on is news to it. */ readonly first?: string }, signal: AbortSignal): Promise<ConnectorPullReceipt>;
}

/** Read at once at most; what is left is heard the next time. */
const PAGES_AT_ONCE = 20;
export interface Heard { readonly from: HearsFrom; /** What became of each thing, as it stands by now. */ readonly messages: readonly (ConnectorMessage & { readonly revision: string })[]; readonly failed?: ConnectorFailureKind }

/** What has come of it since it was last asked. `by`: the wait. */
export async function hearOf(services: ServiceMessages, work: StoredWork, of: ServiceKind, from: HearsFrom, by: string, now: () => Date, signal: AbortSignal): Promise<Heard> {
  const { connection_id, target, first, since } = from, began = now().toISOString(), messages = new Map<string, ConnectorMessage & { readonly revision: string }>(), latest = new Map<string, number>();
  let { cursor, stands } = from;
  const all = () => [...messages.values()], so_far = () => ({ cursor, ...(stands ? { stands } : {}) });
  for (let page = 0; page < PAGES_AT_ONCE; page += 1) {
    const { result } = await services.pull(work, of, { connection_id, ...(target === undefined ? {} : { target }) }, { cursor, by, ...(first ? { first: since } : {}) }, signal);
    if (!result.ok) return { from: result.failure === "stale_history" ? { ...from, cursor: null, first: true } : { ...from, ...so_far() }, messages: all(), failed: result.failure };
    for (const { message, occurred_at, raw_event_id } of result.events) {
      if (message?.kind !== of.kind || target !== undefined && message.id !== target) continue;
      const state = target === undefined ? undefined : message.what === "gone" ? "gone" : message.state;
      const so = stands?.state === state ? stands : undefined, { revision } = message;
      if (state !== undefined && (!so || so.revision !== revision && !so.anew)) stands = { state, at: began, ...(revision === undefined ? {} : { revision }), ...(so ? { anew: true } : {}) };
      // Without a version of its own, each time it is told of is one: told twice it is the same.
      if (first && !(occurred_at !== null && Date.parse(occurred_at) >= Date.parse(since))) continue;
      // As it stands by now: some list what came last first.
      const at = occurred_at === null ? Number.POSITIVE_INFINITY : Date.parse(occurred_at), before = messages.get(message.id), one = before && at < latest.get(message.id)! ? before : message;
      latest.set(message.id, Math.max(at, latest.get(message.id) ?? at));
      messages.set(message.id, { ...one, ...((before?.what === "made" || message.what === "made") && !one.what ? { what: "made" } : {}), revision: one === before ? before.revision : message.revision ?? raw_event_id });
    }
    const over = !result.more || isDeepStrictEqual(cursor, result.cursor_after);
    cursor = result.cursor_after;
    if (over) { const { first: _first, ...rest } = from; return { from: { ...rest, ...so_far(), since: began }, messages: all() }; }
  }
  return { from: { ...from, ...so_far() }, messages: all() };
}
