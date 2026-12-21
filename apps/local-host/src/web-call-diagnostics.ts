import type { MolisWorkSettingsView } from "@molis-ai/molis-work-app-workbench";
import { platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { MIN_CALL_ID_PREFIX, type ActionCallLog, type ActionCallRecord } from "./action-call-log.js";
import { localizeWebErrorMessage } from "@molis-ai/molis-work-host-base";
import { localizeCallRecords } from "./action-words.js";
import { pluginRaised } from "@molis-ai/molis-work-plugin-runtime";

const RECENT = 20;

/**
 * The kernel reports only a code and a developer diagnostic. A page reads the code in its own language: a plugin's action failed in the
 * plugin's code, so its row reads as its kind, never a sentence only the platform says for that code (an account or sync sentence).
 */
function callRowForPage<R extends ActionCallRecord>(row: R): R {
  if (row.ok || row.refused || row.operation !== "command") return row;
  const failure = { ...row, kind: platformErrorKind(row.code ?? "") ?? "internal" };
  return { ...row, message: localizeWebErrorMessage(row.words?.provider.kind === "plugin" ? pluginRaised(failure) : failure) };
}

export type CallWordReaders = Parameters<typeof localizeCallRecords>[1];

/** The rows as a page shows them: titles and a failure's code in the reader's language, never in the language they were recorded in. */
export function callRowsForPage<R extends ActionCallRecord>(rows: readonly R[], words: CallWordReaders): R[] {
  return localizeCallRecords(rows.map(callRowForPage), words);
}

/** The rows as the page shows them: the number that was asked for is the one on a row that holds several operations. */
function matched(row: ActionCallRecord, wanted: string): ActionCallRecord & { matched_call_id: string } {
  return { ...row, matched_call_id: [row.call_id, ...(row.call_ids ?? [])].find(id => id.toLowerCase().startsWith(wanted)) ?? row.call_id };
}

/**
 * What 设置 › 诊断 shows of the call log: the rows of the operation whose 诊断编号 (or its first six characters or more) is in `?call=`,
 * and, when none is asked for, the newest calls of any project that failed or were turned away. No input or result is kept.
 */
export function callDiagnosticsView(log: ActionCallLog | undefined, url: URL, words: CallWordReaders): Pick<MolisWorkSettingsView, "call_query" | "recent_calls"> {
  // What was pasted into the box is shown back as it is (decision 91); a text longer than an id simply matches nothing.
  const text = (url.searchParams.get("call") ?? "").trim();
  if (text === "") return { call_query: { text, min_length: MIN_CALL_ID_PREFIX }, recent_calls: callRowsForPage(log?.recent(RECENT, { failedOnly: true }) ?? [], words) };
  const wanted = text.toLowerCase();
  return { call_query: { text, min_length: MIN_CALL_ID_PREFIX,
    ...(text.length < MIN_CALL_ID_PREFIX ? {} : { matches: callRowsForPage((log?.find(wanted) ?? []).map(row => matched(row, wanted)), words) }) } };
}
