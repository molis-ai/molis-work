import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { requestEnvelope } from "../coding-request-data.js";
import { seedConfiguredModels } from "./configured-models.js";

/** What the model was sent for one draft: the system text, the material's own words (empty when it is long enough to be read on demand) and the fields it was asked for. */
export interface DraftRequest { system: string; material: string; paged: boolean; model: string; fields: string[] }
/** `value` answers with the fields asked for; `text` with words. A `status` is a provider's refusal. */
export type DraftReply = { value?: unknown; text?: string; truncated?: true; usage?: { input: number; output: number }; status?: number };

/**
 * A model for a Home a page-level test builds itself. The Home's own Agent service runs it, as in the app, and the provider answers on
 * 127.0.0.1: what a test sees here left through `services.model`, with the plugin's registered instruction and the Host's receipt.
 */
export async function draftModel(t: { after(fn: () => unknown): void }, home: string, answer: (draft: DraftRequest) => DraftReply | Promise<DraftReply>) {
  const drafts: DraftRequest[] = [];
  const endpoint = await loopbackModel(t, async (_url, init) => {
    const body = JSON.parse(init.body), content = body.messages.at(-1).content;
    const text = typeof content === "string" ? content : content.find((part: { type: string }) => part.type === "text").text;
    const sent = requestEnvelope(text, "draft") as { material?: unknown };
    const draft = { system: typeof body.system === "string" ? body.system : body.system.map((part: { text: string }) => part.text).join("\n"),
      material: typeof sent.material === "string" ? sent.material : "", paged: Boolean(body.tools?.some((tool: { name: string }) => tool.name === "read_text_material")), model: body.model,
      fields: Object.keys(body.tools?.find((tool: { name: string }) => tool.name === "submit_answer")?.input_schema.properties ?? {}) };
    drafts.push(draft);
    const reply = await answer(draft);
    if (reply.status) return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "controlled refusal" } }), { status: reply.status, headers: { "content-type": "application/json" } });
    const usage = reply.usage ?? { input: 12, output: 2 }, called = reply.value !== undefined;
    const frames = [
      { type: "message_start", message: { id: "d", type: "message", role: "assistant", model: body.model, content: [], usage: { input_tokens: usage.input, output_tokens: 0 } } },
      { type: "content_block_start", index: 0, content_block: called ? { type: "tool_use", id: "submit", name: "submit_answer", input: {} } : { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: called ? { type: "input_json_delta", partial_json: JSON.stringify(reply.value) } : { type: "text_delta", text: reply.text ?? "" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: reply.truncated ? "max_tokens" : called ? "tool_use" : "end_turn" }, usage: { output_tokens: usage.output } },
      { type: "message_stop" }];
    return new Response(frames.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  });
  await seedConfiguredModels(home, undefined, endpoint);
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: undefined });
  t.after(() => host.close());
  ensureSystemAgentService(host, home);
  return drafts;
}
