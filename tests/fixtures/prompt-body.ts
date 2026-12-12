import { readFileSync } from "node:fs";
import { onlyAnswerTool } from "./structured-answer-request.js";

const ROOT = new URL("../../", import.meta.url);
const body = (path: string) => readFileSync(new URL(path, ROOT), "utf8").trim();

/** A shipped prompt's body, read where its owner keeps it, so a test that recognises a call by its prompt follows every change of wording. */
export const platformPromptBody = (prompt_id: string): string => body(`apps/local-host/prompts/${prompt_id}.md`);
export const pluginPromptBody = (plugin: string, prompt_id: string): string => body(`plugins/native/${plugin}/prompts/${prompt_id}.md`);

const textsOf = (content: unknown): string[] => typeof content === "string" ? [content]
  : Array.isArray(content) ? content.flatMap(block => typeof (block as { text?: unknown } | null)?.text === "string" ? [(block as { text: string }).text] : []) : [];

/** What the model is told in a request's instruction channel: Anthropic's `system`, a Responses request's `instructions`, or a system message. */
export function systemTextOf(request: { system?: unknown; instructions?: unknown; messages?: unknown }): string {
  const messages = Array.isArray(request.messages) ? request.messages as Array<{ role?: unknown; content?: unknown }> : [];
  return [...textsOf(request.system), ...textsOf(request.instructions), ...messages.filter(message => message?.role === "system").flatMap(message => textsOf(message.content))].join("\n\n");
}

/**
 * One direct model call in a request body: the instructions in the system channel and the data as the one user message, with no tools but
 * the answer's own. Undefined for anything else, an Agent round's request among them.
 */
export function directCallOf(raw: string): { system: string; user: string } | undefined {
  let request: { system?: unknown; instructions?: unknown; messages?: unknown; tools?: unknown } | null;
  try { request = JSON.parse(raw); } catch { return undefined; }
  if (!request || !onlyAnswerTool(request.tools) || !Array.isArray(request.messages)) return undefined;
  const said = (request.messages as Array<{ role?: unknown; content?: unknown }>).filter(message => message?.role !== "system");
  const [user, ...more] = said.flatMap(message => textsOf(message.content));
  return said.length === 1 && said[0]?.role === "user" && user !== undefined && !more.length ? { system: systemTextOf(request), user } : undefined;
}
