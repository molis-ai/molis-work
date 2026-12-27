import { randomUUID } from "node:crypto";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { TextArgs } from "@molis-ai/molis-work-contracts/platform/ui";
import type { NotificationKindRef, NotificationQuietInput, NotificationQuietRule } from "@molis-ai/molis-work-contracts/services/notifications";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What a quiet time may name now, as the Host knows it: the pages there are, and the kinds anyone says something under. */
export interface QuietChoices {
  readonly pages: readonly string[];
  readonly kinds: readonly NotificationKindRef[];
}

export const refuseQuiet = (kind: "actions.input_invalid" | "actions.missing", message: string, key: `workbench.notification.${string}`, args?: TextArgs) =>
  new ActionError(kind, message, { text_key: key, ...(args ? { text_args: args } : {}) });

/** The quiet time as it is kept, or why it cannot be: what is written is applied exactly as written afterwards. */
export function checkedQuiet(input: NotificationQuietInput, { pages: installed, kinds: known }: QuietChoices, existing: NotificationQuietRule | undefined, now: Date): NotificationQuietRule {
  const { kind } = input, label = input.label?.trim(), until = input.until ? new Date(input.until) : undefined;
  if (until && !(until.getTime() > now.getTime())) throw refuseQuiet("actions.input_invalid", "A quiet time must end in the future", "workbench.notification.error-quiet-past");
  if (kind === "pause" && !until) throw refuseQuiet("actions.input_invalid", "A pause needs an end", "workbench.notification.error-pause-end");
  if (kind === "hours" && (!input.from || !input.to || input.from === input.to)) throw refuseQuiet("actions.input_invalid", "Quiet hours need a start and another end", "workbench.notification.error-quiet-hours");
  const surfaces = kind === "places" ? [...new Set(input.surfaces)] : [], missing = surfaces.filter(page => !installed.includes(page) && !existing?.surfaces?.includes(page));
  if (missing.length) throw refuseQuiet("actions.input_invalid", "Quiet time names pages that are not installed", "workbench.notification.error-pages-missing", { missing: listArg(missing), pages: listArg([...installed].sort()) });
  const same = (one: NotificationKindRef) => (other: NotificationKindRef) => one.owner_id === other.owner_id && one.channel_id === other.channel_id;
  const except = input.except ?? [];
  if (except.some(one => !known.some(same(one)) && !existing?.except.some(same(one)))) throw refuseQuiet("actions.input_invalid", "Unknown notification kind in except", "workbench.notification.error-kind-missing");
  return { rule_id: existing?.rule_id ?? randomUUID(), kind, except: except.map(({ owner_id, channel_id }) => ({ owner_id, channel_id })), ...(surfaces.length ? { surfaces } : {}),
    ...(kind !== "hours" && until ? { until: until.toISOString() } : {}), ...(kind === "hours" ? { from: input.from!, to: input.to! } : {}), ...(label ? { label } : {}),
    enabled: input.enabled ?? true, created_at: existing?.created_at ?? now.toISOString() };
}

/** Whether a quiet time holds banners back at `now`, with this page in front. */
export function quietNow(rule: NotificationQuietRule, surface: string | null, now: Date): boolean {
  if (!rule.enabled || rule.until !== undefined && rule.until <= now.toISOString()) return false;
  if (rule.kind === "pause") return true;
  if (rule.kind === "places") return !rule.surfaces?.length || surface !== null && rule.surfaces.includes(surface);
  const { from = "", to = "" } = rule, clock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return from <= to ? from <= clock && clock < to : from <= clock || clock < to;
}
