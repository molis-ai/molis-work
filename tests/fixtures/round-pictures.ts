import type { AgentRunPicture, AgentRuntimeAdapter } from "@molis-ai/molis-work-contracts/services/agent-host";

/** Every round `adapter` reads back says it took this picture, as one that looked at a page does; `bytes` is what is kept of it. */
export function roundsWithPicture(adapter: AgentRuntimeAdapter, bytes = new Uint8Array()): AgentRunPicture {
  const picture: AgentRunPicture = { picture_id: "picture-1", call_id: "call-1", media_type: "image/png", site: "https://bank.example", at: "2026-12-24T00:00:00.000Z" };
  const read = adapter.read.bind(adapter);
  adapter.read = async run => ({ ...await read(run), pictures: [picture] });
  adapter.readPicture = async () => ({ media_type: picture.media_type, bytes });
  return picture;
}
