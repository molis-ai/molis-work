import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineFileContentAction, defineFileEntriesAction, fileContentOf, LOCAL_PERSON_ACTOR_ID,
  type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionHandlerBinding, type FileEntry, type FileContentInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindFileEntriesHandler, actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { dateArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { writeNativePluginJsonResponse } from "../native-plugin-http.js";
import { computerErrors } from "./computer-errors.js";
import { ComputerRecords, type ComputerRecord } from "./computer-records.js";

/**
 * The per-round computer operation record as a file in the 文件 tab (specs/computer-use §5): the goal, the steps in
 * time order, the outcome and what was left undone, previewed as text. It is home-scoped and not registered for search
 * or memory (§6); keeping it as a 成果 is the person's separate choice through the 成果库. The redacted screenshots are
 * served by the computer HTTP endpoint, not inlined here.
 */
const COMPUTER_RECORD_KIND = "computer_record";
/**
 * The id the 文件 tab sees once this source is folded into the Assistant's provider.
 * Kept as a literal so this file does not import the Assistant (that file already imports this one).
 */
export const COMPUTER_RECORD_SOURCE_ID = "system.assistant.rules|computer.records.entries|1";

/** Records whose `project_id` is exactly the caller's project. No project selected lists only records with none. */
export function recordsOwnedBy(records: readonly ComputerRecord[], projectId: string | null): ComputerRecord[] {
  return records.filter(record => record.project_id === projectId);
}

const kinds = [{ kind: COMPUTER_RECORD_KIND, title: "电脑操作记录", surface: "computer" }];

export const computerRecordActions = {
  entries: defineFileEntriesAction("computer.records.entries", kinds, "电脑操作记录", [], "home"),
  content: defineFileContentAction("computer.records.content", kinds, "电脑操作记录", [], "home"),
} as const;

const STEP_LABEL: Record<string, string> = { look: "workbench.computer-record.look", act: "workbench.computer-record.act", asked: "workbench.computer-record.ask", allowed: "workbench.computer-record.allowed", declined: "workbench.computer-record.declined", refused: "workbench.computer-record.refused", failed: "workbench.computer-record.failed", note: "workbench.computer-record.note" };

const OUTCOME: Record<string, string> = { completed: "workbench.computer-record.completed", failed: "workbench.computer-record.failed", stopped: "workbench.computer-record.stopped" };

const date = (iso: string) => dateArg(iso, "datetime");

/** The record's goal is the round's request, whole (decision 91): a list may shorten the line it shows, the title does not. */
function titleOf(record: ComputerRecord): string {
  const goal = record.goal.trim();
  return goal ? uiText.text("workbench.computer-record.titled-record", { goal, date: date(record.started_at) })
    : uiText.text("workbench.computer-record.untitled-record", { date: date(record.started_at) });
}

function receiptOf(receipt: NonNullable<ComputerRecord["steps"][number]["receipt"]>): string {
  const args = { state: receipt.state, count: receipt.actions };
  return receipt.refusal ? uiText.text("workbench.computer-record.receipt-refused", { ...args, reason: receipt.refusal })
    : uiText.text("workbench.computer-record.receipt", args);
}

function renderMarkdown(record: ComputerRecord): string {
  const outcome = uiText.text(OUTCOME[record.outcome ?? ""] ?? "workbench.computer-record.in-progress");
  const lines = [
    "# " + uiText.text("workbench.computer-record.title"),
    record.goal ? uiText.text("workbench.computer-record.goal", { goal: record.goal }) : "",
    uiText.text("workbench.computer-record.timing", { start: date(record.started_at), end: record.ended_at ? date(record.ended_at) : uiText.text("workbench.computer-record.not-ended"), outcome }),
    record.unfinished.length ? "\n" + uiText.text("workbench.computer-record.unfinished") + "\n" + record.unfinished.map(one => "- " + one).join("\n") : "",
    "\n## " + uiText.text("workbench.computer-record.steps"),
  ];
  for (const [index, step] of record.steps.entries()) {
    const app = step.app ? `［${step.app.name}］` : "";
    const receipt = step.receipt ? " " + receiptOf(step.receipt) : "";
    const shot = step.shot ? " " + uiText.text("workbench.computer-record.screenshot", { shot: step.shot }) : "";
    const label = STEP_LABEL[step.kind] ? uiText.text(STEP_LABEL[step.kind]!) : step.kind;
    lines.push(`${index + 1}. ${uiText.text("workbench.computer-record.step", { at: date(step.at), label, app, summary: step.summary, receipt, shot })}`);
  }
  if (!record.steps.length) lines.push(uiText.text("workbench.computer-record.no-steps"));
  if (record.shots_removed_at) lines.push("\n" + uiText.text("workbench.computer-record.screenshots-expired", { date: date(record.shots_removed_at) }));
  return lines.filter(line => line !== "").join("\n");
}

/**
 * The record file-source's definitions and handlers, to be folded into an existing system provider's registration (the
 * Assistant's): the Host does not hand-register a new provider for it. `records` is read by home directory, so the file
 * source and the desk can hold their own instances of the same on-disk records.
 */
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
    { capability_id: computerRecordActions.content.capability_id, handle: async (caller, input) => {
      const subject = (input as FileContentInput).subject;
      const record = records.get(subject.id);
      if (!record || record.project_id !== caller.project_id) throw computerErrors.not_found(uiText.text("workbench.computer-record.not-found"));
      return fileContentOf({ subject, ...file(record), media_type: "text/markdown" });
    } },
  ];
  return { definitions: Object.values(computerRecordActions), handlers };
}

/** The project list has no project, so the 文件 tab reads computer records that were never filed under one. */
export async function handleUnscopedComputerFiles(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string): Promise<boolean> {
  const route = /^\/api\/side\/files\/(sources|entries|content)$/u.exec(url.pathname)?.[1];
  if (!route) return false;
  const json = (status: number, body: unknown) => writeNativePluginJsonResponse(response, { status, body });
  if (request.method !== "GET") { json(405, { error: uiText.text("workbench.computer-record.method") }); return true; }
  const source = computerRecordFileSource(homeDirectory);
  const caller: ActionExecutionContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} };
  const described = { id: COMPUTER_RECORD_SOURCE_ID, plugin_id: "system.assistant.rules", title: uiText.text("workbench.computer-record.title"), kinds: [{ ...kinds[0], title: uiText.text("workbench.computer-record.title") }] };
  try {
    if (route === "sources") { json(200, { sources: [described] }); return true; }
    if (url.searchParams.get("source") !== COMPUTER_RECORD_SOURCE_ID) { json(404, { error: uiText.text("workbench.computer-record.source-missing") }); return true; }
    const entries = source.handlers.find(handler => handler.capability_id === computerRecordActions.entries.capability_id);
    const read = source.handlers.find(handler => handler.capability_id === computerRecordActions.content.capability_id);
    if (route === "entries") {
      const page = await entries!.handle(caller, { cursor: url.searchParams.get("cursor") || null, limit: 500 });
      json(200, { page });
      return true;
    }
    const kind = url.searchParams.get("kind") ?? "", id = url.searchParams.get("id") ?? "";
    if (kind !== COMPUTER_RECORD_KIND || !id) { json(400, { error: uiText.text("workbench.computer-record.file-required") }); return true; }
    const content = await read!.handle(caller, { subject: { kind, id } });
    json(200, { content, via: "content" });
    return true;
  } catch (error) {
    const answer = actionErrorResponse(error);
    json(answer.status, answer.body);
    return true;
  }
}
