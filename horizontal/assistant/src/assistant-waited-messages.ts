import type { ActionAccount } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import type { ConnectorFailureKind, ConnectorMessage } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { StoredWork } from "./assistant-store.js";

/** One kind of thing of an outside service that can be waited for, as its own plugin declares it (`PluginMessageDeclaration`). */
export interface ServiceKind {
  readonly plugin_uuid: string;
  readonly integration_id: string;
  readonly kind: string;
  /** One of them is waited for by its name there, and only that one is asked about. */
  readonly target?: true;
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
  /** Nothing is heard of it until the person sees to the account, and they were told so. */
  readonly cut_off?: true;
}
/** What of outside services can be waited for (S-97). Nothing is asked of a service while nobody waits. */
export interface ServiceMessages {
  kinds(): readonly ServiceKind[];
  /** The account it is waited for with: the one named, or the one it would be read with. Refused as reading it would be. */
  account(work: StoredWork, of: ServiceKind, account?: string): Promise<string>;
  /** What is new of it since `cursor`, along with everybody else who takes it. Refused where the Assistant may not use that account for it, also while the service is asked. */
  pull(work: StoredWork, of: ServiceKind, from: Pick<HearsFrom, "connection_id" | "target">, at: { readonly cursor: unknown; readonly by: string; readonly first?: true }, signal: AbortSignal): Promise<ConnectorPullReceipt>;
}

/** Read at once at most; what is left is heard the next time. */
const PAGES_AT_ONCE = 20;
export interface Heard { readonly from: HearsFrom; readonly messages: readonly (ConnectorMessage & { readonly revision: string })[]; readonly failed?: ConnectorFailureKind;
  /** Where the one thing stood that was asked about, as the service said it last. */
  readonly stands?: string }

/** What has come of it since it was last asked. `by`: the wait. */
export async function hearOf(services: ServiceMessages, work: StoredWork, of: ServiceKind, from: HearsFrom, by: string, now: () => Date, signal: AbortSignal): Promise<Heard> {
  const { connection_id, target, first, since } = from, began = now().toISOString(), messages: (ConnectorMessage & { revision: string })[] = [];
  let { cursor } = from, stands: string | undefined;
  for (let page = 0; page < PAGES_AT_ONCE; page += 1) {
    const { result } = await services.pull(work, of, { connection_id, ...(target === undefined ? {} : { target }) }, { cursor, by, ...(first ? { first } : {}) }, signal);
    if (!result.ok) return { from: result.failure === "stale_history" ? { ...from, cursor: null, first: true } : { ...from, cursor }, messages, failed: result.failure };
    for (const { message, occurred_at, raw_event_id } of result.events) {
      if (message?.kind !== of.kind || target !== undefined && message.id !== target) continue;
      if (target !== undefined) stands = message.state ?? stands;
      // Without a version of its own, each time it is told of is one: told twice it is the same.
      if (!first || occurred_at !== null && Date.parse(occurred_at) >= Date.parse(since)) messages.push({ ...message, revision: message.revision ?? raw_event_id });
    }
    cursor = result.cursor_after;
    if (!result.more) { const { first: _first, cut_off: _cut_off, ...rest } = from; return { from: { ...rest, cursor, since: began }, messages, ...(stands === undefined ? {} : { stands }) }; }
  }
  return { from: { ...from, cursor }, messages };
}
