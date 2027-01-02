import { randomUUID } from "node:crypto";
import { defineErrorCodes, ActionError, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { createContinuityLocalizer, readContinuityAsset, renderContinuityPage, type ContinuityLocales } from "./continuity/page.js";
import { Identity, type Session } from "./identity.js";
import { collaborationRefusal, ImError, readJsonBody, textInput, writeJson } from "./errors.js";
import { ContinuityService, progressInput } from "./continuity/service.js";
import { ServerEvents } from "./events.js";
import { DEFAULT_LOCAL_SERVICE_PORTS, isLoopbackHostname, LOOPBACK_BIND_HOST } from "@molis-ai/molis-work-contracts/platform/loopback";

const httpErrors = defineErrorCodes("im", { invalid_path: "invalid" });
function pathId(value: string): string {
  try { return decodeURIComponent(value); }
  catch (error) { if (error instanceof URIError) throw httpErrors.invalid_path("Invalid URL path encoding", { key: "common.error.invalid" }); throw error; }
}
interface ImDomain {
  handleImRequest(input: {request:IncomingMessage;response:ServerResponse;url:URL;session:Session}): Promise<boolean>;
  assertRoomMember(roomId: string, memberId: string): void;
}
export interface ServerOptions {
  identity: Identity; continuity: ContinuityService; events: ServerEvents;
  hostname?: string; port?: number; publicOrigin?: string; tls?: {key:string;cert:string};
  pageLocale?(request: IncomingMessage): string;
  locales?: ContinuityLocales;
  im?: ImDomain; imAssets?: {html:string | ((request: IncomingMessage) => string);css:string;script:string};
}
const body = (request: IncomingMessage) => readJsonBody(request, {
  maxBytes: 65536,
  contentTypeError: () => new ImError("im.server.content_type", "Expected a JSON request", 415, { text_key: "common.error.invalid" }),
  tooLargeError: () => new ImError("im.server.too_large", "Continuity request exceeds the size limit", 413, { text_key: "common.error.too-large" }),
  invalidJsonError: () => new ImError("im.server.invalid_json", "Expected a JSON request object", 400, { text_key: "common.error.invalid" }),
});

export async function startServer(options: ServerOptions) {
  const {events} = options;
  const hostname = options.hostname ?? LOOPBACK_BIND_HOST, port = options.port ?? DEFAULT_LOCAL_SERVICE_PORTS.collaboration;
  if (!isLoopbackHostname(hostname,{numeric:true}) && (!options.tls || !options.publicOrigin)) throw new ImError("im.server.https_required", "LAN access requires TLS and a public origin", 400, { text_key: "common.error.invalid" });
  if (options.publicOrigin) {
    let parsedOrigin: URL;
    try { parsedOrigin = new URL(options.publicOrigin); }
    catch { throw new ImError("im.server.invalid_origin", "Expected an absolute public origin without a path", 400, { text_key: "common.error.invalid" }); }
    if (parsedOrigin.origin !== options.publicOrigin) throw new ImError("im.server.invalid_origin", "Expected an absolute public origin without a path", 400, { text_key: "common.error.invalid" });
    if (parsedOrigin.protocol !== (options.tls ? "https:" : "http:")) throw new ImError("im.server.invalid_origin", "Public origin protocol does not match the server", 400, { text_key: "common.error.invalid" });
  }
  let origin = options.publicOrigin ?? "";
  const listener = createServerRequestHandler(options,()=>origin);
  const server = options.tls ? createSecureServer(options.tls,listener) : createServer(listener);
  await new Promise<void>((resolve,reject) => {server.once("error",reject);server.listen(port,hostname,()=>{server.removeListener("error",reject);resolve();});});
  const address = server.address();
  if (!origin && address && typeof address === "object") origin = `${options.tls ? "https" : "http"}://${hostname === "::1" ? "[::1]" : hostname}:${address.port}`;
  const cleanupTimer = setInterval(() => { try { options.identity.purgeExpiredAnonymousSessions(); } catch { /* Best-effort background sweep. */ } }, 10 * 60 * 1000);
  cleanupTimer.unref();
  return {server,origin,close:async()=>{clearInterval(cleanupTimer);events.close();server.closeAllConnections();await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}};
}
/** Same protected routes for standalone and same-origin desktop embedding. */
export function createServerRequestHandler(options: ServerOptions, getOrigin: () => string) {
  const {identity,continuity,events} = options;
  return async (request: IncomingMessage, response: ServerResponse) => {
    const requestId = randomUUID();
    response.setHeader("cache-control","no-store"); response.setHeader("x-content-type-options","nosniff");
    response.setHeader("referrer-policy","no-referrer"); response.setHeader("content-security-policy","default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'");
    try {
      const origin = getOrigin();
      let url: URL, expectedHost: string;
      try {
        url = new URL(request.url ?? "/",origin);
        expectedHost = new URL(origin).host;
      } catch {
        throw new ImError("im.server.invalid_url", "Invalid collaboration request URL", 400, { text_key: "common.error.invalid" });
      }
      if (request.headers.host !== expectedHost || url.origin !== origin) throw new ImError("im.server.host_denied", "Collaboration host mismatch", 403, { text_key: "common.error.forbidden" });
      if (!["GET","POST"].includes(request.method ?? "")) {
        response.setHeader("allow", "GET, POST");
        throw new ImError("im.server.method_not_allowed", "Method not allowed", 405, { text_key: "common.error.method-not-allowed" });
      }
      if (request.method === "POST" && request.headers.origin !== origin) throw new ImError("im.server.origin_denied", "Unexpected POST origin", 403, { text_key: "common.error.forbidden" });
      if (request.headers["sec-fetch-site"] === "cross-site") throw new ImError("im.server.origin_denied", "Cross-site request rejected", 403, { text_key: "common.error.forbidden" });
      const path = url.pathname;
      if (request.method === "GET") {
        if (path === "/continuity" || path === "/continuity/") {
          const locale = options.pageLocale?.(request);
          response.setHeader("content-type", "text/html; charset=utf-8");
          response.end(await renderContinuityPage(locale, request.headers["accept-language"], options.locales));
          return;
        }
        const files:Record<string,["client.js" | "style.css",string]> = {"/continuity/style.css":["style.css","text/css"],"/continuity/client.js":["client.js","text/javascript"]};
        if (files[path]) {const [file,mime]=files[path]!;response.setHeader("content-type",mime+"; charset=utf-8");response.end(await readContinuityAsset(file));return;}
        if (path === "/") {response.writeHead(302,{location:"/continuity"});response.end();return;}
        const imPage = options.imAssets?.html;
        const imHtml = typeof imPage === "function" ? (path === "/im" ? imPage(request) : undefined) : imPage;
        const imFiles:Record<string,[string|undefined,string]>={"/im":[imHtml,"text/html"],"/im/styles.css":[options.imAssets?.css,"text/css"],"/im/client.js":[options.imAssets?.script,"text/javascript"]};
        if (imFiles[path]?.[0] !== undefined) {response.setHeader("content-type",imFiles[path]![1]+"; charset=utf-8");response.end(imFiles[path]![0]);return;}
      }
      if (path.startsWith("/im/api/") || path.startsWith("/continuity/api/")) identity.renew(request,response,!!options.tls);
      if (path === "/continuity/api/connect" && request.method === "POST") {
        const value = await body(request);
        const session = identity.connect(
          {code:value.code,display_name:value.display_name,device_label:value.device_label},
          request,
          response,
          !!options.tls,
          revokedId => continuity.deviceRevoked(revokedId),
        );
        writeJson(response,200,{member:identity.member(session)});events.notify();return;
      }
      if (path === "/continuity/api/session" && request.method === "GET") {
        const session = identity.session(request);
        writeJson(response,200,session?.member_id ? {member:identity.member(session),projects:continuity.projects(session),devices:identity.devices(session)} : {member:null,projects:[],devices:[]});return;
      }
      if (path.startsWith("/im/api/") && options.im) {
        const session = path === "/im/api/session" ? identity.ensure(request,response,!!options.tls) : identity.require(request);
        const stream = path.match(/^\/im\/api\/rooms\/([^/]+)\/events$/);
        if (stream && request.method === "GET") {
          const roomId = pathId(stream[1]!);
          events.open(response,"room",roomId,eventCursor(request,url),() => {identity.requireMember(session);options.im!.assertRoomMember(roomId,session.member_id!);},session.member_id!);return;
        }
        if (await options.im.handleImRequest({request,response,url,session})) return;
      }
      if (!path.startsWith("/continuity/api/")) throw new ImError("im.server.not_found", "Continuity route not found", 404, { text_key: "common.error.endpoint-not-found" });
      const session = identity.require(request);
      if (path === "/continuity/api/pair" && request.method === "POST") {await body(request);writeJson(response,200,identity.code("pair",session.member_id!,{session}));return;}
      if (path === "/continuity/api/logout" && request.method === "POST") {
        await body(request);identity.revokeDevice(session,session.id);continuity.deviceRevoked(session.id);writeJson(response,200,{ok:true});return;
      }
      if (path === "/continuity/api/devices/revoke" && request.method === "POST") {
        const input = await body(request), id = textInput(input.device_id,"id",128);
        if (!identity.revokeDevice(session,id)) throw new ImError("im.identity.device_denied", "Device belongs to another member", 403, { text_key: "workbench.local-collab.error.device-denied" });
        continuity.deviceRevoked(id);writeJson(response,200,{ok:true});return;
      }
      const match = path.match(/^\/continuity\/api\/projects\/([^/]+)(?:\/(progress|invite|revoke|assets|events))?$/);
      if (!match) throw new ImError("im.server.not_found", "Continuity route not found", 404, { text_key: "common.error.endpoint-not-found" });
      const projectId = pathId(match[1]!), operation = match[2];
      if (!operation && request.method === "GET") {writeJson(response,200,await continuity.read(session,projectId));return;}
      if (operation === "assets" && request.method === "GET") {writeJson(response,200,await continuity.assets(session,projectId));return;}
      if (operation === "events" && request.method === "GET") {events.open(response,"project",projectId,eventCursor(request,url),()=>identity.access(session,projectId),session.member_id!);return;}
      if (request.method !== "POST") {
        response.setHeader("allow", "POST");
        throw new ImError("im.server.method_not_allowed", "Method not allowed", 405, { text_key: "common.error.method-not-allowed" });
      }
      const value = await body(request);
      if (operation === "progress") {writeJson(response,200,await continuity.progress(session,progressInput(value,projectId)));return;}
      if (operation === "invite") {writeJson(response,200,await continuity.invite(session,projectId,value.role));return;}
      if (operation === "revoke") {continuity.revoke(session,projectId,textInput(value.member_id,"id",128));writeJson(response,200,{ok:true});return;}
      throw new ImError("im.server.not_found", "Continuity route not found", 404, { text_key: "common.error.endpoint-not-found" });
    } catch (error) {
      if (response.headersSent) {response.end();return;}
      const localize = createContinuityLocalizer(options.pageLocale?.(request), request.headers["accept-language"], options.locales);
      if (error instanceof ImError || error instanceof ActionError) {
        const failure = collaborationRefusal(error, localize);
        if (failure.status === 429) response.setHeader("retry-after", "60");
        return writeJson(response, failure.status, failure.body);
      }
      const candidate = errorCode(error) ?? "";
      const code = /^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+$/.test(candidate) ? candidate : "im.server.unavailable";
      // The injected IM domain owns its error class; translate known access failures without leaking arbitrary messages.
      if (code === "im.forbidden" || code === "im.unauthenticated") {
        const failure = collaborationRefusal(code === "im.forbidden"
          ? new ImError(code, "Group access denied", 403, { text_key: "common.error.forbidden" })
          : new ImError(code, "Device connection required", 401, { text_key: "workbench.local-collab.error.device-required" }), localize);
        return writeJson(response, failure.status, failure.body);
      }
      // D0017: the request can be correlated without logging inputs, paths, stacks or credentials.
      process.stderr.write(JSON.stringify({event:"server.request_failed",request_id:requestId,code}) + "\n");
      const failure = collaborationRefusal(new ImError(code, "Collaboration request failed", 503, { text_key: "common.error.unavailable" }), localize);
      writeJson(response, failure.status, { ...failure.body, call_id: requestId, request_id: requestId });
    }
  };
}
function eventCursor(request: IncomingMessage,url: URL): number {
  const value = Number(request.headers["last-event-id"] ?? url.searchParams.get("after") ?? 0);
  if (!Number.isSafeInteger(value) || value < 0) throw new ImError("im.server.cursor_invalid", "Invalid event cursor", 400, { text_key: "common.error.invalid" });
  return value;
}
