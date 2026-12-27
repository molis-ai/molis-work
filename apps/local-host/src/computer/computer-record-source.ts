/**
 * Computer records as a file source of the Assistant (the 文件 tab, specs/computer-use §5) and the Host's route that lists the
 * records never filed under a project. The records themselves are `ComputerRecords` in `@molis-ai/molis-work-service-computer`.
 */
import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  bindActionHandler,
  defineFileContentAction,
  defineFileEntriesAction,
  fileContentOf,
  type ActionCallContext,
  type ActionDefinition,
  type ActionHandlerBinding,
  type BoundActionClient,
  type FileEntry,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { bindFileEntriesHandler } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { writeNativePluginJsonResponse } from "../native-plugin-http.js";
import { sendLocalWebRefusal } from "../web-http.js";
import { COMPUTER_RECORD_KIND, ComputerRecords, computerErrors, presentComputerRecord, type ComputerRecord } from "@molis-ai/molis-work-service-computer";

/** Kept as a literal so this file does not import the Assistant (that file already imports this one). */
export const COMPUTER_RECORD_SOURCE_ID = "system.assistant.rules|computer.records.entries|1";

/** Records whose `project_id` is exactly the caller's project. No project selected lists only records with none. */
export function recordsOwnedBy(records: readonly ComputerRecord[], projectId: string | null): ComputerRecord[] {
  return records.filter(record => record.project_id === projectId);
}

const recordKinds = [{ kind: COMPUTER_RECORD_KIND, title: "Computer records", surface: "computer" }];

export const computerRecordActions = {
  entries: defineFileEntriesAction("computer.records.entries", recordKinds, "Computer records", [], "home"),
  content: defineFileContentAction("computer.records.content", recordKinds, "Computer records", [], "home"),
} as const;

const STEP_LABEL: Record<string, string> = { look: "workbench.computer-record.look", act: "workbench.computer-record.act", asked: "workbench.computer-record.ask", allowed: "workbench.computer-record.allowed", declined: "workbench.computer-record.declined", refused: "workbench.computer-record.refused", failed: "workbench.computer-record.failed", note: "workbench.computer-record.note" };
const OUTCOME_LABEL: Record<string, string> = { completed: "workbench.computer-record.completed", failed: "workbench.computer-record.failed", stopped: "workbench.computer-record.stopped" };
const RECEIPT_STATE_LABEL: Record<string, string> = {
  completed: "workbench.computer-record.completed",
  failed: "workbench.computer-record.failed",
  stopped: "workbench.computer-record.stopped",
  refused: "workbench.computer-record.refused",
  declined: "workbench.computer-record.declined",
  allowed: "workbench.computer-record.allowed",
  "in-progress": "workbench.computer-record.in-progress",
};
const date = (iso: string) => dateArg(iso, "datetime");

function titleOf(record: ComputerRecord): string {
  const goal = record.goal.trim();
  return goal ? uiText.text("workbench.computer-record.titled-record", { goal, date: date(record.started_at) })
    : uiText.text("workbench.computer-record.untitled-record", { date: date(record.started_at) });
}

function receiptOf(receipt: NonNullable<ComputerRecord["steps"][number]["receipt"]>): string {
  const state = RECEIPT_STATE_LABEL[receipt.state] ? uiText.text(RECEIPT_STATE_LABEL[receipt.state]!) : receipt.state;
  const args = { state, count: receipt.actions };
  return receipt.refusal ? uiText.text("workbench.computer-record.receipt-refused", { ...args, reason: receipt.refusal })
    : uiText.text("workbench.computer-record.receipt", args);
}

function renderMarkdown(source: ComputerRecord): string {
  const record = presentComputerRecord(source);
  const outcome = uiText.text(record.outcome && OUTCOME_LABEL[record.outcome] ? OUTCOME_LABEL[record.outcome]! : "workbench.computer-record.in-progress");
  const lines = [
    "# " + uiText.text("workbench.computer-record.title"),
    record.goal ? uiText.text("workbench.computer-record.goal", { goal: record.goal }) : "",
    uiText.text("workbench.computer-record.timing", { start: date(record.started_at), end: record.ended_at ? date(record.ended_at) : uiText.text("workbench.computer-record.not-ended"), outcome }),
    record.unfinished.length ? "\n" + uiText.text("workbench.computer-record.unfinished") + "\n" + record.unfinished.map(one => "- " + one).join("\n") : "",
    "\n## " + uiText.text("workbench.computer-record.steps"),
  ];
  for (const [index, step] of record.steps.entries()) {
    const app = step.app ? uiText.text("workbench.side-panel-computer.app-quote", { name: step.app.name }) + " " : "";
    const receipt = step.receipt ? " " + receiptOf(step.receipt) : "";
    const shot = step.shot ? " " + uiText.text("workbench.computer-record.screenshot", { shot: step.shot }) : "";
    const label = STEP_LABEL[step.kind] ? uiText.text(STEP_LABEL[step.kind]!) : step.kind;
    lines.push(`${index + 1}. ${uiText.text("workbench.computer-record.step", { at: date(step.at), label, app, summary: step.summary, receipt, shot })}`);
  }
  if (!record.steps.length) lines.push(uiText.text("workbench.computer-record.no-steps"));
  if (record.shots_removed_at) lines.push("\n" + uiText.text("workbench.computer-record.screenshots-expired", { date: date(record.shots_removed_at) }));
  return lines.filter(line => line !== "").join("\n");
}

/** The record file-source's definitions and handlers, to be folded into the Assistant's system provider registration. */
export function computerRecordFileSource(homeDirectory: string): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  const records = new ComputerRecords(homeDirectory);
  const file = (record: ComputerRecord) => {
    const title = titleOf(record), text = renderMarkdown(record);
    const revision = createHash("sha256").update(JSON.stringify([title, text])).digest("hex");
    return { title, text, revision };
  };
  const entries = (caller: ActionCallContext): FileEntry[] => recordsOwnedBy(records.list(), caller.project_id).map(record => {
    const { title, text, revision } = file(record);
    return {
      subject: { kind: COMPUTER_RECORD_KIND, id: record.id },
      revision, title, folder: [], media_type: "text/markdown", size: Buffer.byteLength(text),
      updated_at: record.shots_removed_at ?? record.ended_at ?? record.steps.at(-1)?.at ?? record.started_at,
      open: null,
    };
  });
  const handlers: ActionHandlerBinding[] = [
    bindFileEntriesHandler(computerRecordActions.entries, entries),
    bindActionHandler(computerRecordActions.content, async ({ subject }, caller) => {
      const record = records.get(subject.id);
      if (!record || record.project_id !== caller.project_id) throw computerErrors.not_found("Computer record not found", { key: "workbench.computer-record.not-found" });
      return fileContentOf({ subject, ...file(record), media_type: "text/markdown" });
    }),
  ];
  return { definitions: Object.values(computerRecordActions), handlers };
}

/** The project list has no project, so the 文件 tab reads computer records that were never filed under one, as the person in their Home. */
export async function handleUnscopedComputerFiles(request: IncomingMessage, response: ServerResponse, url: URL, home: BoundActionClient): Promise<boolean> {
  const route = /^\/api\/side\/files\/(sources|entries|content)$/u.exec(url.pathname)?.[1];
  if (!route) return false;
  const json = (status: number, body: unknown) => writeNativePluginJsonResponse(response, { status, body });
  if (request.method !== "GET") { json(405, { error: "Method not allowed" }); return true; }
  const described = { id: COMPUTER_RECORD_SOURCE_ID, plugin_id: "system.assistant.rules", title: uiText.text("workbench.computer-record.title"), kinds: [{ ...recordKinds[0], title: uiText.text("workbench.computer-record.title") }] };
  try {
    if (route === "sources") { json(200, { sources: [described] }); return true; }
    if (url.searchParams.get("source") !== COMPUTER_RECORD_SOURCE_ID) throw computerErrors.not_found("Computer record source missing", { key: "workbench.computer-record.source-missing" });
    if (route === "entries") {
      const page = await home.invoke(computerRecordActions.entries, { cursor: url.searchParams.get("cursor") || null, limit: 500 });
      json(200, { page });
      return true;
    }
    const kind = url.searchParams.get("kind") ?? "", id = url.searchParams.get("id") ?? "";
    if (kind !== COMPUTER_RECORD_KIND || !id) throw computerErrors.invalid("Invalid computer record reference", { key: "workbench.computer-record.file-required" });
    const content = await home.invoke(computerRecordActions.content, { subject: { kind, id } });
    json(200, { content, via: "content" });
    return true;
  } catch (error) {
    sendLocalWebRefusal(response, error);
    return true;
  }
}
