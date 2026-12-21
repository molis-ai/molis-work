import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_ERROR_CODE, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginRouteBinding, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { imagesActions } from "./actions.js";
import { imagesErrors } from "./providers.js";

export function imagesRoutes(context: PluginStartContext): PluginRouteBinding[] {
  context = routeContext(context);
  const body = (request: PluginRouteRequest): Record<string, unknown> => {
    if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) throw imagesErrors.invalid("Image request body must be a JSON object", { key: "common.error.invalid" });
    return request.body as Record<string, unknown>;
  };
  const route = (action: ActionDefinition, input: (request: PluginRouteRequest) => unknown, routeId = action.capability_id) =>
    bindPluginActionRoute(context, action, input, routeId);
  const id = (request: PluginRouteRequest) => ({ id: request.params.id });
  const imageInput = (request: PluginRouteRequest) => ({ id: request.params.id!, image_id: request.params.image_id! });
  const image = bindPluginActionRoute(context, imagesActions.image, imageInput);
  const start = route(imagesActions.start, body);
  const page = ({ query }: PluginRouteRequest) => ({
    cursor: query.cursor ?? null, ...(query.page_size === undefined ? {} : { page_size: Number(query.page_size) }),
  });
  const connections = bindPluginActionRoute(context, imagesActions.connections, page);
  return [{ ...connections, async handle(request) {
    const result = await connections.handle(request);
    if (result.status !== 200 || request.query.cursor) return result;
    return { ...result, body: { ...result.body as object, templates: context.services!.imageGeneration!.templates() } };
  } }, route(imagesActions.saveConnection, body), route(imagesActions.deleteConnection, id),
    bindPluginActionRoute(context, imagesActions.list, page), route(imagesActions.get, id), route(imagesActions.cancel, id), route(imagesActions.delete, id),
    route(imagesActions.editCopy, request => ({ id: request.params.id, prompt: body(request).prompt })),
    { ...start, async handle(request) { const result = await start.handle(request); return result.status === 200 ? { ...result, status: 202 } : result; } },
    { ...image, async handle(request) {
      const result = await image.handle(request);
      if (result.status !== 200) return result;
      const file = result.body as { base64: string; mime_type: string; filename: string };
      return { status: 200, bytes: Buffer.from(file.base64, "base64"), mime: file.mime_type, filename: downloadName(request, file.filename),
        disposition: request.query.download === "1" ? "attachment" as const : "inline" as const };
    } },
    route(imagesActions.saveCopy, request => {
      const input = body(request);
      return { id: request.params.id!, image_id: request.params.image_id!, ...(typeof input.filename === "string" && input.filename.trim() ? { filename: input.filename.trim() } : {}) };
    }, "images.images.shelf"),
  ];
}

function downloadName(request: PluginRouteRequest, stored: string): string {
  if (request.query.download !== "1") return stored;
  // 80 whole characters, not UTF-16 units: unit 80 can fall inside an emoji, and encodeURIComponent on the Content-Disposition name throws on half of one.
  const name = [...(request.query.name ?? "").replace(/[\u0000-\u001f\u007f"\\/:*?<>|]+/gu, " ").trim()].slice(0, 80).join("");
  const extension = /\.[a-z0-9]{2,5}$/iu.exec(stored)?.[0] ?? "";
  return name ? name.toLowerCase().endsWith(extension.toLowerCase()) ? name : name + extension : stored;
}

/** Unexpected failures keep the Images code without exposing the original exception. */
function routeContext(context: PluginStartContext): PluginStartContext {
  const actions = context.services?.actions;
  if (!actions) return context;
  return { ...context, services: { ...context.services, actions: { ...actions, async invoke(definition, input, control, transport) {
    try { return await actions.invoke(definition, input, control, transport); }
    catch (error) {
      if (error && typeof error === "object" && "code" in error && typeof error.code === "string" && ACTION_ERROR_CODE.test(error.code)) throw error;
      throw imagesErrors.internal("Unexpected image action failure", { key: "common.error.internal" });
    }
  } } } };
}
