import { readEventStream } from "../event-stream.js";

/** Opens an SSE stream over the frame fetch bridge and releases unread bodies on refusal or abort. */
export async function readFrameEventStream(
  fetchFrame: typeof fetch,
  url: string,
  signal: AbortSignal,
  message: (data: string) => void,
): Promise<void> {
  const response = await fetchFrame(url, { signal, headers: { accept: "text/event-stream" } });
  if (!response.body) return;
  if (!response.ok || signal.aborted) {
    // Across the frame bridge, an unread error response still owns both ends of the request.
    await response.body.cancel();
    return;
  }
  await readEventStream(response.body, { message });
}
