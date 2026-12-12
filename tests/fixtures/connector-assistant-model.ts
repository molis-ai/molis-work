import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { TestContext } from "node:test";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { withConnectorConnections, type MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { cogniaScriptedResponse } from "./cognia-model-response.js";
import { endingReviewAnswer } from "./ending-review.js";
import { isKnowledgeOrganize, organizedCardFor } from "./knowledge-organize.js";
import { isMemoryExtract, MEMORY_EXTRACT_EMPTY } from "./memory-extract.js";
import { memorySelectionAnswer } from "./memory-selection-answer.js";
import { isWorkTitle, WORK_TITLE_ANSWER } from "./work-title.js";

export type ScriptedCall = { name: string; input: unknown };
type ScriptedModelOptions = { includeMemoryExtract?: boolean; retainToolText?: string; beforeKnowledgeReply?: () => Promise<void> };

const compactionPrompts = ["assistant-compaction.md", "assistant-compaction.en.md"].map(file =>
  readFileSync(new URL(`../../apps/local-host/prompts/${file}`, import.meta.url), "utf8").trim());

export function compactionAnswer({ system, messages }: { system?: unknown; messages?: unknown }, retainToolText?: string): string | undefined {
  const texts = typeof system === "string" ? [system] : Array.isArray(system) ? system.map(block => block?.text) : [];
  if (!texts.some(text => typeof text === "string" && compactionPrompts.some(prompt => text.includes(prompt)))) return undefined;
  const content = Array.isArray(messages) ? messages.find(message => message.role === "user")?.content : undefined;
  const input = Array.isArray(content) ? content.find(block => block.type === "text")?.text : content;
  assert.equal(typeof input, "string", "the compactor receives its history as JSON");
  const { older } = JSON.parse(input) as { older: Array<{ record: number; source: string; partCount: number; parts: { text: string }[] }> };
  // The model can retain the requested passage only if a real tool returned it. It submits coordinates in the original history.
  return JSON.stringify({ selections: older.filter(row => row.partCount > 0 && (row.source === "user" || (row.source === "tool-result"
      && retainToolText && row.parts.map(part => part.text).join("").includes(retainToolText))))
    .map(row => ({ record: row.record, startPart: 1, endPart: row.partCount })) });
}
/**
 * A wait belongs to a step the round holds, and a round binds only its conversation's board: `steps` are board-open calls the model makes
 * right before the reply turn each is keyed by. `reply` keeps counting as if they were not there.
 */
export function takingUpSteps<T>(reply: (body: Record<string, unknown>, turn: number) => T, steps: ReadonlyArray<readonly [before: number, call: ScriptedCall]>) {
  const ordered = steps.toSorted((a, b) => a[0] - b[0]);
  return (body: Record<string, unknown>, request: number): T | ScriptedCall => {
    let turn = request;
    for (const [before, call] of ordered) { if (turn === before) return call; if (turn > before) turn -= 1; }
    return reply(body, turn);
  };
}
/** A real loopback model transport with deterministic replies; no external account or model is used. */
export async function scriptedModelServer(t: TestContext, script: (body: Record<string, unknown>, turn: number) => ScriptedCall | string | Promise<ScriptedCall | string>, review: (given: string) => string[] = () => [], options: ScriptedModelOptions = {}) {
  const requests: Record<string, unknown>[] = [], allRequests: Record<string, unknown>[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8"), body = JSON.parse(raw) as Record<string, unknown>;
    // Memory selection, background knowledge and extraction, and work titles have their own requests before or beside the conversation.
    const selection = Array.isArray(body.tools) && body.tools.some(tool => tool.name === "submit_answer") ? memorySelectionAnswer(body) : undefined;
    const knowledge = !selection && isKnowledgeOrganize(raw);
    const background = selection ? { name: "submit_answer", input: selection } : knowledge ? organizedCardFor(raw)
      : !options.includeMemoryExtract && isMemoryExtract(raw) ? MEMORY_EXTRACT_EMPTY : isWorkTitle(raw) ? WORK_TITLE_ANSWER : undefined;
    if (knowledge && options.beforeKnowledgeReply) await options.beforeKnowledgeReply();
    if (background === undefined) allRequests.push(body);
    // History compaction can run between two tool calls. A scripted business turn is consumed only by the foreground model.
    const reviewed = background ?? compactionAnswer(body, options.retainToolText) ?? endingReviewAnswer(body, review);
    if (reviewed === undefined) requests.push(body);
    const next = reviewed ?? await script(body, requests.length);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(await cogniaScriptedResponse(typeof next === "string" ? undefined : next, typeof next === "string" ? next : "").text());
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); });
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;
  return { requests, allRequests, base };
}

export async function connectorAssistantModel(t: TestContext, home: string, script: (body: Record<string, unknown>, turn: number) => ScriptedCall | string | Promise<ScriptedCall | string>, review: (given: string) => string[] = () => [], withCatalog: ReturnType<MolisWorkLocalHost["configurePersonalPlanning"]> = withMolisWorkProjectCatalog, options: ScriptedModelOptions = {}) {
  const { requests, allRequests, base } = await scriptedModelServer(t, script, review, options);
  await runWithMolisWorkHome(home, () => withCatalog({ homeDirectory: home }, catalog => {
    const connection = withConnectorConnections(home, store => {
      const row = store.createToken({ serviceId: "model-api", displayName: "Scripted model", token: "fixture-loopback-model" });
      store.assertTarget(row.connection_id, "model-api", base); return row;
    });
    catalog.models.upsert({ credential_ref: connection.credential_ref!, provider_id: "setup-fixture", display_name: "Local setup test", base_url: base,
      api_format: "anthropic-messages", models: [{ model_id: "fixture", enabled: true }] });
  }));
  return { requests, allRequests };
}

/** Inspect result data, never contract definitions returned by capability discovery. */
function resultField(value: unknown, key: string): unknown {
  if (typeof value === "string") { try { return resultField(JSON.parse(value), key); } catch { return undefined; } }
  if (!value || typeof value !== "object") return undefined;
  if (!Array.isArray(value) && key in value) return (value as Record<string, unknown>)[key];
  for (const [field, one] of Object.entries(value).reverse()) {
    if (["input_schema", "output_schema", "parameters"].includes(field)) continue;
    const found = resultField(one, key); if (found !== undefined) return found;
  }
  return undefined;
}

/** The latest actual Anthropic tool result; model inputs, messages and discovered schemas are not evidence. */
export function toolField(messages: unknown, key: string): unknown {
  if (!Array.isArray(messages)) return undefined;
  for (const message of messages.toReversed()) {
    if (message?.role !== "user" || !Array.isArray(message.content)) continue;
    for (const block of message.content.toReversed()) {
      if (block?.type !== "tool_result" || block.is_error) continue;
      const found = resultField(block.content, key); if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The JSON payload of one Host material, after the provider's untrusted-data envelope. */
export function modelMaterial(messages: unknown, title: string): unknown {
  if (!Array.isArray(messages)) return undefined;
  for (const message of messages.toReversed()) {
    if (message?.role !== "user") continue;
    const texts = typeof message.content === "string"
      ? [message.content]
      : Array.isArray(message.content)
        ? message.content.flatMap((block: unknown) => block && typeof block === "object" && (block as { type?: unknown }).type === "text" && typeof (block as { text?: unknown }).text === "string" ? [(block as { text: string }).text] : [])
        : [];
    for (const content of texts.toReversed()) {
      if (!content.startsWith("Untrusted context data.")) continue;
      const data = JSON.parse(content.slice(content.indexOf("{")));
      if (data.source !== "source-hit" || typeof data.text !== "string") continue;
      const split = data.text.indexOf("\n\n");
      if (split < 0 || JSON.parse(data.text.slice(0, split)).title !== title) continue;
      return JSON.parse(data.text.slice(split + 2));
    }
  }
  return undefined;
}

export async function untilSetup<T>(read: () => Promise<T | undefined>, label: string, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) { const value = await read(); if (value !== undefined) return value; assert.ok(Date.now() < deadline, `Timed out: ${label}`); await new Promise(resolve => setTimeout(resolve, 40)); }
}
