import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { NodeHost } from "./prologue-node-kit.js";

// One send owns a shared task. Nested model calls only override their own action.
type BillingKind = "CHAT" | "TASK" | "DOCUMENT" | "SUMMARY" | "TITLE" | "MEMORY" | "REVIEW" | "SYSTEM" | "OTHER";
type BillingRoot = { id: string; type: BillingKind; detail?: string };
const billingTasks = new AsyncLocalStorage<{ root: BillingRoot; callType?: BillingKind; purpose?: string }>();
const actions = new Map<string, BillingKind>();
function register(type: BillingKind, ...keys: string[]): void {
  for (const key of keys) actions.set(key, type);
}
register("CHAT", "general.chat", "team-ai.reply");
register("TITLE", "assistant.work-title");
register("MEMORY", "memory.extractor", "memory.compactor");
register("SUMMARY", "shelf.summarize", "sessions.handoff.prepare");
register("DOCUMENT", "shelf.extract-structure", "shelf.extract-structure.source", "knowledge.organize", "sessions.organize", "knowledge.locate");
register("TASK", "skills.draft", "skills.revise", "skills.trial", "automation.fit");
register("REVIEW", "skills.trial-judge", "ending.review", "coding-reviewer");
register("SYSTEM", "contextual.next", "contextual.surface", "contextual.draft", "sessions.attribution.suggest", "calendar.recurrence-read", "computer.action-risk", "date.parse");
const purposes = new Set(["assistant.work-title", "memory.extractor", "memory.compactor",
  "computer.action-risk", "ending.review", "date.parse"]);

export function withManagedBillingTask<T>(run: () => T): T {
  return billingTasks.run({ root: { id: randomUUID(), type: "CHAT" } }, run);
}

// Only a curated work title may be passed here. Never use the initial message as a fallback.
export function describeManagedBillingTask(type: "CHAT" | "TASK" | "DOCUMENT", title?: string): void {
  const root = billingTasks.getStore()?.root;
  if (!root) return;
  root.type = type;
  const detail = title?.trim();
  if (detail && [...detail].length <= 80 && !/[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/u.test(detail)) root.detail = detail;
}

export function withManagedBillingPurpose<T>(key: string | undefined, run: () => T): T {
  const purpose = key === "memory.extract" || key === "memory.matter" ? "memory.extractor" : key === "memory.tidy" || key === "memory.patterns" || key === "memory.renames" || key === "memory.layouts" ? "memory.compactor" : key;
  const action = purpose && actions.get(purpose);
  const root = billingTasks.getStore()?.root ?? { id: randomUUID(), type: action || "OTHER" };
  return billingTasks.run({ root, callType: action || root.type,
    ...(purpose && purposes.has(purpose) ? { purpose } : {}) }, run);
}

type ModelRequest = Parameters<NodeHost["prepareModelNetwork"]>[0];
/** What a call of the Molis gateway is billed under, so the person can check it by the piece of work. Only the gateway is told. */
export function billedFor(request: ModelRequest): ModelRequest {
  const task = billingTasks.getStore();
  if (!task || request.method && request.method !== "POST") return request;
  return { ...request, extraHeaders: {
    ...request.extraHeaders,
    "X-Molis-Task-Id": task.root.id,
    "X-Molis-Task-Type": task.root.type,
    "X-Molis-Call-Type": task.callType ?? task.root.type,
    ...(task.root.detail && /^\/v1\/ai\/(personal|local)\//.test(new URL(request.endpoint).pathname)
      ? { "X-Molis-Task-Detail": encodeURIComponent(task.root.detail) } : {}),
    ...(task.purpose ? { "X-Molis-Usage-Purpose": task.purpose } : {}),
  } };
}
