import type { ServerResponse } from "node:http";

export const cachedAnswer = (text: string): (response: ServerResponse) => void => response => {
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send("message_start", { message: { id: "sample", type: "message", role: "assistant", model: "b-model", content: [],
    usage: { input_tokens: 30, cache_read_input_tokens: 8, cache_creation_input_tokens: 2, output_tokens: 0 } } });
  send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  send("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } });
  send("message_stop", {});
  response.end();
};
