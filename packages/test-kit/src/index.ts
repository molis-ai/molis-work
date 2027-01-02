import { AssertionError } from "node:assert";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export {
  APP_IMPORT_ALLOWLIST,
  PLUGIN_MODULE_IMPORT_ALLOWLIST,
  PRIVATE_UI_EXEMPT_PLUGINS,
  evaluateImportBoundary,
  extractImportSpecifiers,
  findDependencyCycles,
  unusedLayerExceptions,
} from "./boundaries.js";
export type {
  BoundaryPackage,
  BoundaryPackageKind,
  BoundaryViolation,
  BoundaryViolationCode,
  ImportObservation,
} from "./boundaries.js";

export {
  IsolatedHostBoundaryError,
  actionViewFor,
  createIsolatedPluginHarness,
  fakeActionClient,
  fakeBoundActionClient,
} from "./isolated-plugin-host.js";
export type {
  IsolatedActionStub,
  IsolatedPluginDefinition,
  IsolatedPluginHarness,
  IsolatedPluginHarnessOptions,
  IsolatedPluginRuntime,
} from "./isolated-plugin-host.js";

/** What a fake model sees of one request: the same pieces a `fetch` stand-in reads, the body already text. */
export interface LoopbackModelRequest {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  /** Aborts when the runtime drops the connection before the answer is sent, as a `fetch` stand-in's signal would. */
  readonly signal: AbortSignal;
}

/** How the platform opens what it asks of another AI that looks over a round's changes, and the tool that AI hands its result in with. */
const LOOKS_OVER = "You look over changes another AI has just made", HANDS_IN = "submit-result";
/** The answer to such a look: nothing found, and then the end of its turn. Undefined for any other request. */
export function secondLookAnswer(body: string): Response | undefined {
  if (!body.includes(LOOKS_OVER) || !body.includes(HANDS_IN)) return undefined;
  const { tools, messages } = JSON.parse(body) as { tools?: readonly { name?: string }[]; messages?: readonly { role: string; content: unknown }[] };
  if (!tools?.some(tool => tool.name === HANDS_IN)) return undefined;
  const over = messages?.some(({ role, content }) => role === "assistant" && JSON.stringify(content).includes(HANDS_IN)), block = over ? { type: "text", text: "" } : { type: "tool_use", id: "look-result", name: HANDS_IN, input: {} };
  const delta = over ? { type: "text_delta", text: "Done." } : { type: "input_json_delta", partial_json: JSON.stringify({ findings: [], covered: "The changed files.", unverified: [] }) };
  const events: [string, object][] = [["message_start", { message: { id: "look", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 1, output_tokens: 0 } } }],
    ["content_block_start", { index: 0, content_block: block }], ["content_block_delta", { index: 0, delta }], ["content_block_stop", { index: 0 }],
    ["message_delta", { delta: { stop_reason: over ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 1 } }], ["message_stop", {}]];
  return new Response(events.map(([type, value]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

/** Each request is answered with a `Response`, built the way a `fetch` stand-in would build it. */
export type LoopbackModelAnswer = (url: string, init: LoopbackModelRequest) => Response | Promise<Response>;

/**
 * A fake model on 127.0.0.1 at a random port: the runtime reaches it through its real transport, so nothing global is
 * replaced and nothing can leave the machine. Returns the endpoint (`http://127.0.0.1:<port>` + `path`); the server
 * closes when the test ends.
 */
export async function loopbackModel(t: { after(fn: () => unknown): void }, answer: LoopbackModelAnswer, path = "/v1/messages", { looks }: {
  /** The test answers the second look at a round's changes itself (`agent.conversation.second_look`). Otherwise it is answered here with nothing found, so that a script holds only what the round is to say. */
  readonly looks?: "scripted" } = {}): Promise<string> {
  let firstFailure: AssertionError | undefined;
  const server = createServer(async (request, response) => {
    const dropped = new AbortController();
    response.on("close", () => { if (!response.writableFinished) dropped.abort(new DOMException("The runtime dropped the request", "AbortError")); });
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const headers = Object.fromEntries(Object.entries(request.headers).flatMap(([name, value]) => value === undefined ? [] : [[name, String(value)]]));
      const origin = `http://${request.headers.host ?? "127.0.0.1"}`;
      const body = Buffer.concat(chunks).toString("utf8"), look = looks ? undefined : secondLookAnswer(body);
      const reply = look ?? await answer(new URL(request.url ?? "/", origin).href, { method: request.method ?? "POST", headers, body, signal: dropped.signal });
      if (reply.type === "error") { response.destroy(); return; }
      response.writeHead(reply.status, Object.fromEntries(reply.headers));
      // As it comes: a reply that is held half-way is half-way for the runtime too.
      for await (const part of reply.body ?? []) response.write(part);
      response.end();
    } catch (error) {
      // The SDK can retry an HTTP 500. Keep the first test assertion across those retries.
      // Intentional transport failures still reach the caller as ordinary simulated failures.
      if (error instanceof AssertionError) firstFailure ??= error;
      if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain" });
      response.end(String(error));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    await new Promise<void>(resolve => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
    if (firstFailure) throw firstFailure;
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`;
}

/** F2 created the package boundary; F3 adds the first real, business-neutral capability; the `./browser` subpath adds the Chrome driver and `./local-host-http` the Host HTTP client. */
