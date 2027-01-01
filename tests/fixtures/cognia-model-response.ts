export function cogniaModelResponse(text: string, outputTokens = 15, stopReason: "end_turn" | "max_tokens" = "end_turn") {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "msg_cognia", type: "message", role: "assistant", model: "fixture-model", content: [], stop_reason: null, usage: { input_tokens: 50, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: outputTokens } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

/** `cut`: the reply reaches its output limit halfway through this call. */
type ToolCall = { name: string; input: unknown; cut?: true };

export function cogniaScriptedResponse(tool?: ToolCall | Array<ToolCall | undefined>, text = "Done."): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  const parts = Array.isArray(tool) ? tool : [tool];
  for (const [index, call] of parts.entries()) {
    emit("content_block_start", { index, content_block: call ? { type: "tool_use", id: `call-${Math.random().toString(36).slice(2)}`, name: call.name, input: {} } : { type: "text", text: "" } });
    emit("content_block_delta", { index, delta: call ? { type: "input_json_delta", partial_json: JSON.stringify(call.input).slice(0, call.cut ? -4 : undefined) } : { type: "text_delta", text } });
    emit("content_block_stop", { index });
  }
  emit("message_delta", { delta: { stop_reason: parts.some(call => call?.cut) ? "max_tokens" : tool ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

/** A planner sends the proposed data once, then finishes its turn in normal prose. */
export function planningResponse(plan: Record<string, unknown>) {
  let submitted = false;
  return async () => {
    if (submitted) return cogniaModelResponse("Submitted for review.");
    submitted = true;
    return cogniaScriptedResponse({ name: "submit-result", input: plan });
  };
}
