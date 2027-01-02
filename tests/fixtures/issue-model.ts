import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import type { CleanupScope } from "./ordered-cleanup.js";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { runWithMolisWorkHome, resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { asideReply } from "./background-calls.js";
import { requestAsWorkTitle } from "./work-title.js";
import { pluginPromptBody, systemTextOf } from "./prompt-body.js";

const namingInstructions = pluginPromptBody("issues", "issues.name");
const ISSUE_ASK = "你在哪个页面做了什么，出现了什么问题？也可以补充截图。";

function reply(tool?: { name: string; input: unknown }, text = "已记录「切换页面后输入内容丢失」（Bug）。"): string {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: randomUUID(), type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: tool ? { type: "tool_use", id: randomUUID(), name: tool.name, input: {} } : { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: tool ? { type: "input_json_delta", partial_json: JSON.stringify(tool.input) } : { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {}); return events.join("");
}

export const FIXTURE_TITLE = "切换页面后输入内容丢失";
export type ScriptedStep = { name: string; input: unknown } | { text: string };
export interface IssueModelBehavior {
  /** Reply with words only (no tool): an Assistant round ends without a record, and Issue's naming call gets no JSON. */
  replyText?: string;
  /** Issue's naming call: answered with a title Issue refuses, so nothing is saved. */
  unusable?: boolean;
  /** Issue's naming call is held until resolved: the capture stays "organizing" meanwhile. */
  firstReply?: Promise<void>;
  /** Issue's naming call: too little to go on, so the one question comes back. The Assistant can also ask a multi-field question. */
  question?: "free-text" | { why: string; questions: readonly object[] };
  /** A structured ask-user card on the next ordinary Assistant call, before the scripted reply. */
  folderQuestion?: string;
  unavailable?: boolean;
  title?: string;
  type?: "bug" | "experience" | "feature";
  /** Ask the Assistant's memory to keep this, quoting the person (`said`); then end in words. */
  remember?: { text: string; said: string };
  /** After the free-text question, state how it handles the supplement the round was given (by the id the runtime showed). */
  /** The first `times` Assistant calls are refused with 429 and `Retry-After` (seconds): the runtime waits and tries again. */
  rateLimited?: { times: number; retryAfterSeconds: number };
  /** The Assistant's calls answered in this order, each a tool call or words (`text`); a function reads the request first. Past the end: `replyText`. */
  script?: Array<ScriptedStep | ((body: { messages: unknown[] }) => ScriptedStep)>;
  /** The open work item a new conversation is said to belong to when it is named, by its name. */
  belongs?: string;
  /** Assistant calls are held until this settles: a round stays running meanwhile. */
  held?: Promise<void>;
}

/**
 * One local model for a Home. Issue's naming call (its own registered instruction, the words fenced after it) is answered
 * with the JSON Issue asks for; Assistant rounds are scripted one tool call per turn. Issue, the Assistant, vision intake,
 * the action directory and undo stay real. `requests` are the Assistant's rounds, `namings` the text of each naming call.
 */
export async function issueModel(t: CleanupScope, home: string, behavior: IssueModelBehavior = {}, withCatalog: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]> = withMolisWorkProjectCatalog) {
  const previous = process.env.MOLIS_WORK_SECRET_BACKEND; process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  const requests: unknown[] = [], namings: string[] = [];
  let turn = 0, limited = 0;
  const model = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    // A new work's automatic title (decision 91 ④) is the request itself here, so a test finds each work by what was asked.
    const raw = Buffer.concat(chunks).toString("utf8"), review = requestAsWorkTitle(raw, behavior.belongs) ?? asideReply(raw);
    // The ending review (D1②) and knowledge's background cards are answered aside, so neither spends a scripted turn or counts as a request.
    if (review) { response.writeHead(200, { "content-type": "text/event-stream" }); response.end(reply(undefined, review)); return; }
    const body = JSON.parse(raw);
    if (behavior.unavailable) { response.writeHead(503); response.end('{"error":{"message":"fixture model unavailable"}}'); return; }
    if (systemTextOf(body).includes(namingInstructions)) {
      namings.push(JSON.stringify(body)); await behavior.firstReply;
      const answer = behavior.replyText ?? JSON.stringify(behavior.question ? { status: "needs_input", question: ISSUE_ASK }
        : behavior.unusable ? { status: "named", title: "", type: "question" } : { status: "named", title: behavior.title ?? FIXTURE_TITLE, type: behavior.type ?? "bug" });
      response.writeHead(200, { "content-type": "text/event-stream" }); response.end(reply(undefined, answer)); return;
    }
    if (behavior.rateLimited && limited < behavior.rateLimited.times) {
      limited++;
      response.writeHead(429, { "content-type": "application/json", "retry-after": String(behavior.rateLimited.retryAfterSeconds) });
      response.end('{"type":"error","error":{"type":"rate_limit_error","message":"fixture rate limit"}}'); return;
    }
    await behavior.held;
    requests.push(body);
    const next = behavior.script?.shift(), scripted = typeof next === "function" ? next(body) : next;
    if (scripted) { response.writeHead(200, { "content-type": "text/event-stream" }); response.end("text" in scripted ? reply(undefined, scripted.text) : reply(scripted)); return; }
    const ask = { name: "ask-user", input: typeof behavior.question === "object" ? behavior.question : { why: ISSUE_ASK } };
    // One planned tool call per model turn; after the plan, the round ends in words.
    const folder = behavior.folderQuestion;
    if (folder) delete behavior.folderQuestion;
    const plan = behavior.replyText ? [] : behavior.remember ? [{ name: "remember", input: { ...behavior.remember, scope: "personal" } }]
      : behavior.question ? [ask] : [];
    response.writeHead(200, { "content-type": "text/event-stream" }); response.end(reply(folder ? { name: "ask-user", input: { why: folder,
      questions: [{ id: "project-folder", type: "text", prompt: folder, required: false }] } } : plan[turn++], behavior.replyText));
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve()));
    if (previous === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = previous; resetSecretStoreCache(); });
  const address = model.address(); if (!address || typeof address === "string") throw new Error("Fixture model did not listen");
  await runWithMolisWorkHome(home, () => withCatalog({ homeDirectory: home }, catalog => {
    const base = `http://127.0.0.1:${address.port}`;
    const connection = withConnectorConnections(home, store => { const item = store.createToken({ serviceId: "model-api", displayName: "Issue fixture", token: "fixture-local-model-key" });
      store.assertTarget(item.connection_id, "model-api", base); return item; });
    catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "issue-fixture", display_name: "Issue 本机测试", base_url: base,
      api_format: "anthropic-messages", models: [{ model_id: "fixture", enabled: true, vision: true }] });
  }));
  return { requests, namings };
}
