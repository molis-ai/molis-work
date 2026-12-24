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

/** Each request is answered with a `Response`, built the way a `fetch` stand-in would build it. */
export type LoopbackModelAnswer = (url: string, init: LoopbackModelRequest) => Response | Promise<Response>;

/**
 * A fake model on 127.0.0.1 at a random port: the runtime reaches it through its real transport, so nothing global is
 * replaced and nothing can leave the machine. Returns the endpoint (`http://127.0.0.1:<port>` + `path`); the server
 * closes when the test ends.
 */
export async function loopbackModel(t: { after(fn: () => unknown): void }, answer: LoopbackModelAnswer, path = "/v1/messages"): Promise<string> {
  let firstFailure: AssertionError | undefined;
  const server = createServer(async (request, response) => {
    const dropped = new AbortController();
    response.on("close", () => { if (!response.writableFinished) dropped.abort(new DOMException("The runtime dropped the request", "AbortError")); });
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const headers = Object.fromEntries(Object.entries(request.headers).flatMap(([name, value]) => value === undefined ? [] : [[name, String(value)]]));
      const origin = `http://${request.headers.host ?? "127.0.0.1"}`;
      const reply = await answer(new URL(request.url ?? "/", origin).href, { method: request.method ?? "POST", headers, body: Buffer.concat(chunks).toString("utf8"), signal: dropped.signal });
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
