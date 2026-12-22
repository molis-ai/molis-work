import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { escapeHtml, NO_FAVICON_LINK } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderStudioSandboxPreviewSrcdoc } from "@molis-ai/molis-work-plugin-studio";
import { studioSandboxPreviewHandle } from "./plugin-studio-sandbox.js";
import { codeClientRequest } from "./project-plugin-http.js";
import { readLocalWebBody, requestAbortSignal, respondLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import { currentLocale, htmlLang } from "./web-locale.js";

/**
 * Dedicated HTTP routes for the Plugin Studio Isolated Test Sandbox preview (spec §5.5 Pillar 3, 3b `sandbox_preview`):
 *
 * - `GET /studio-sandbox/<build_uuid>/client.mjs?i=<instance>&v=<sha256>&k=<hmac>`:
 *   Guarded by `codeClientRequest` (`Origin: null` + `sec-fetch-dest: script`) + `timingSafeEqual` HMAC + SHA-256 (C-01).
 *   Responds `Access-Control-Allow-Origin: null` and `Cache-Control: no-store`.
 * - `GET /studio-sandbox/<build_uuid>?i=<instance>&k=<hmac>`:
 *   Dedicated sandbox-only host page openable by a browser or headless browser (Look-ahead ③), keyed by `build_uuid`,
 *   instance id, and Host HMAC. Mounts the preview ONLY inside `<iframe sandbox="allow-scripts allow-forms" srcdoc="...">`
 *   (C-10, never `allow-same-origin`).
 * - `POST /api/plugin-studio/sandbox-preview/<build_uuid>/invoke?i=<instance>&k=<hmac>`:
 *   Already behind `authorizeLocalWebRequest` (C-01 loopback Origin + session + idempotency key) + HMAC + live `instance_id`;
 *   routes action calls EXCLUSIVELY into `StudioSandbox.invokePreview`, never into the real `ActionService` (C-10, C-11).
 * - Resetting the sandbox or deleting the draft immediately invalidates `instance_id`, turning all three routes into 404 (C-09).
 */

const CLIENT_ROUTE = /^\/studio-sandbox\/([^/]+)\/client\.mjs$/u;
const PAGE_ROUTE = /^\/studio-sandbox\/([^/]+)$/u;
const INVOKE_ROUTE = /^\/api\/plugin-studio\/sandbox-preview\/([^/]+)\/invoke$/u;
/** A route of one draft: its build's UUID in the path, or not this route at all. */
const draftRoute = (route: RegExp, pathname: string): RegExpExecArray | null => {
  const match = route.exec(pathname);
  return match && isUuid(match[1]) ? match : null;
};

const safeJson = (value: unknown): string =>
  JSON.stringify(value).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026");

function sendNotFound(response: ServerResponse, varyOrigin = false): true {
  response.writeHead(404, { "cache-control": "no-store", ...(varyOrigin ? { vary: "Origin" } : {}) });
  response.end();
  return true;
}

/** The preview frame reads a StudioSandboxCall, with the localized refusal under error.text. */
function previewRefusal(response: ServerResponse, error: unknown, previewCode?: "sandbox-not-running"): true {
  respondLocalWebRefusal({ respond(status, { code, error: text, ...refusal }) {
    sendLocalWebJson(response, status, { ok: false, error: { code: previewCode ?? code, text, ...refusal }, invalidated: [] });
  } }, error);
  return true;
}

const missingPreview = (response: ServerResponse) => previewRefusal(response, new ActionError("actions.missing",
  "No active Studio preview for this instance", { text_key: "workbench.plugin-studio.error.sandbox-stopped" }), "sandbox-not-running");

export async function handlePluginStudioSandboxPreviewHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  homeDirectory: string | undefined,
  origin: string,
  pageSessionToken?: string,
): Promise<boolean> {
  const clientMatch = draftRoute(CLIENT_ROUTE, url.pathname);
  if (clientMatch) {
    if (request.method !== "GET") return sendNotFound(response, true);
    // Checked BEFORE probing sandbox state so non-frame callers cannot learn whether a draft is running (C-01).
    if (!codeClientRequest(request.headers) || !homeDirectory) return sendNotFound(response, true);
    const body = studioSandboxPreviewHandle(homeDirectory)?.readPreviewClient(
      clientMatch[1]!,
      url.searchParams.get("i"),
      url.searchParams.get("v"),
      url.searchParams.get("k"),
    );
    if (!body) return sendNotFound(response, true);
    response.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "content-length": body.byteLength,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "null",
      vary: "Origin",
    });
    response.end(body);
    return true;
  }

  const pageMatch = draftRoute(PAGE_ROUTE, url.pathname);
  if (pageMatch) {
    if (request.method !== "GET" || !homeDirectory) return sendNotFound(response);
    const buildUuid = pageMatch[1]!;
    const instanceId = url.searchParams.get("i");
    const key = url.searchParams.get("k");
    const meta = studioSandboxPreviewHandle(homeDirectory)?.readPreviewMeta(buildUuid, instanceId, key);
    if (!meta) return sendNotFound(response);
    const nonce = randomBytes(16).toString("base64");
    const challenge = randomUUID();
    const invokePath = `/api/plugin-studio/sandbox-preview/${encodeURIComponent(buildUuid)}/invoke?i=${encodeURIComponent(meta.instance_id)}&k=${encodeURIComponent(key!)}`;
    const lang = htmlLang();
    const clientExactPath = meta.client_url ? new URL(meta.client_url, origin).origin + new URL(meta.client_url, origin).pathname : "";
    const frameHtml = meta.client_url
      ? `<iframe id="sandbox-frame" data-studio-sandbox-frame sandbox="allow-scripts allow-forms" title="${escapeHtml(meta.title)}" srcdoc="${escapeHtml(renderStudioSandboxPreviewSrcdoc({
        origin,
        clientUrl: meta.client_url,
        challenge,
        buildUuid: meta.build_uuid,
        pluginUuid: meta.plugin_uuid,
        nonce,
        lang,
      }))}"></iframe>`
      : `<div id="sandbox-no-client" data-studio-sandbox-no-client="true">No client.mjs built for ${escapeHtml(meta.title)}.</div>`;
    const bridgeConfig = {
      challenge,
      invokePath,
      pageSessionToken: pageSessionToken ?? "",
      hasClient: meta.has_client,
    };
    const csp = [
      "default-src 'none'",
      `script-src 'nonce-${nonce}'${clientExactPath ? ` ${clientExactPath}` : ""}`,
      "style-src 'unsafe-inline'",
      "connect-src 'self'",
      "img-src data: blob:",
      "frame-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'self'",
    ].join("; ");
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": csp,
    });
    response.end(`<!doctype html><html lang="${escapeHtml(lang)}"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">${NO_FAVICON_LINK}`
      + `<title>${escapeHtml(meta.title)} · Sandbox Preview</title>`
      + `<style>html,body{margin:0;height:100%;width:100%;overflow:hidden;font:13px/1.6 system-ui,-apple-system,sans-serif;background:Canvas;color:CanvasText}#sandbox-frame{display:block;width:100%;height:100%;border:0}#sandbox-no-client{padding:24px;color:GrayText}</style>`
      + `</head><body data-studio-sandbox-host="${escapeHtml(meta.build_uuid)}" data-studio-sandbox-instance="${escapeHtml(meta.instance_id)}">${frameHtml}`
      + `<script nonce="${nonce}">`
      + `const CFG=${safeJson(bridgeConfig)};`
      + `const frame=document.getElementById("sandbox-frame");`
      + `let connected=false;`
      + `if(frame){window.addEventListener("message",(event)=>{if(connected||!event.isTrusted||event.source!==frame.contentWindow||event.origin!=="null")return;const data=event.data;if(!data||data.type!=="studio-sandbox-boot"||data.challenge!==CFG.challenge)return;connected=true;const channel=new MessageChannel();channel.port1.onmessage=async(msg)=>{const d=msg.data;if(!d)return;if(d.type==="ready"){document.body.dataset.studioSandboxReady=d.mounted?"mounted":"loaded";return;}if(d.type==="error"){document.body.dataset.studioSandboxError=String(d.message||"error");return;}if(d.type==="invoke"){try{const headers={"content-type":"application/json","x-molis-work-idempotency-key":crypto.randomUUID()};if(CFG.pageSessionToken)headers["x-molis-work-page-session"]=CFG.pageSessionToken;const res=await fetch(CFG.invokePath,{method:"POST",credentials:"same-origin",headers,body:JSON.stringify({capability_id:d.capability_id,input:d.input??{}})});const body=await res.json().catch(()=>({ok:false,error:{code:"http-error",text:"HTTP "+res.status},invalidated:[]}));channel.port1.postMessage({type:"invoke-result",id:d.id,ok:Boolean(res.ok&&body.ok),output:body.output,error:body.error||(res.ok?undefined:{code:"http-error",text:body.error||"HTTP "+res.status}),invalidated:Array.isArray(body.invalidated)?body.invalidated:[]});}catch(err){channel.port1.postMessage({type:"invoke-result",id:d.id,ok:false,error:{code:"network-error",text:err instanceof Error?err.message:String(err)},invalidated:[]});}}};channel.port1.start();frame.contentWindow.postMessage({type:"studio-sandbox-init",challenge:CFG.challenge},"*",[channel.port2]);});}`
      + `</script></body></html>`);
    return true;
  }

  const invokeMatch = draftRoute(INVOKE_ROUTE, url.pathname);
  if (invokeMatch) {
    if (request.method !== "POST" || !homeDirectory) return sendNotFound(response);
    const buildUuid = invokeMatch[1]!;
    const instanceId = url.searchParams.get("i");
    const key = url.searchParams.get("k");
    const handle = studioSandboxPreviewHandle(homeDirectory);
    if (!handle) return missingPreview(response);
    const abort = requestAbortSignal(request, response);
    try {
      const body = await readLocalWebBody(request);
      const capabilityId = typeof body.capability_id === "string" ? body.capability_id.trim() : "";
      if (!capabilityId) throw new ActionError("actions.input_invalid", "Preview call requires a capability ID", { text_key: "common.error.invalid" });
      const result = await handle.invokePreview(
        buildUuid,
        instanceId,
        key,
        currentLocale(),
        { capability_id: capabilityId, input: body.input ?? {} },
        abort.signal,
      );
      if (!result) return missingPreview(response);
      sendLocalWebJson(response, 200, result);
      return true;
    } catch (error) {
      return previewRefusal(response, error);
    } finally {
      abort.dispose();
    }
  }

  return false;
}
