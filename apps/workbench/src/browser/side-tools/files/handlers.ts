import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FileHandlerMode, FileHandlerTarget, MatchedFileHandler } from "../../../file-handlers.js";
import type { Entry } from "./types.js";

declare global {
  var molisFileHandlers: { match(file: FileHandlerTarget, mode: FileHandlerMode): MatchedFileHandler[]; open?(file: FileHandlerTarget, options?: {mode?:FileHandlerMode; surfaceId?:string}): Promise<unknown> } | undefined;
}

export const fileTargetOf = (item: Entry | null, content: (FileContent & { path?: string }) | null): FileHandlerTarget => {
  const name = (content?.title || item?.title || "").trim();
  const folder = Array.isArray(item?.folder) && item.folder.length ? item.folder.join("/") + "/" : "";
  const path = (content?.path || item?.path || (folder && name ? folder + name : name) || "").trim();
  const mime = (content?.media_type || item?.media_type || "").trim();
  const size = typeof item?.size === "number" ? item.size : undefined;
  const base64 = content?.encoding === "base64" && typeof content?.data === "string" ? content.data : undefined;
  return {
    ...(name ? { name } : {}),
    ...(path ? { path } : {}),
    ...(mime ? { mime_type: mime } : {}),
    ...(size !== undefined ? { size_bytes: size } : {}),
    ...(base64 ? { content_base64: base64 } : {}),
  };
};
const handlerLabel = (mode: string, plugin: string) => {
  if (mode === "import") return globalThis.t.text("workbench.file-handlers.import-with-plugin", { plugin });
  if (mode === "export") return globalThis.t.text("workbench.file-handlers.export-with-plugin", { plugin });
  return globalThis.t.text("workbench.file-handlers.open-in-plugin", { plugin });
};
export const paintFileHandlers = (handlersBox: HTMLElement | null, target: FileHandlerTarget | null) => {
  if (!handlersBox) return;
  const matched = target ? globalThis.molisFileHandlers?.match?.(target, "any") || [] : [];
  const seen = new Set<string>(),
    buttons: string[] = [];
  for (const entry of matched) {
    const plugin = entry.plugin_name || entry.surface_id;
    const modes = [
      ...(entry.handler.preview_view ? ["preview"] : []),
      ...(entry.handler.import_action ? ["import"] : []),
      ...(entry.handler.export_action ? ["export"] : []),
    ];
    for (const mode of modes) {
      const key = entry.surface_id + "\u0000" + mode;
      if (seen.has(key)) continue;
      seen.add(key);
      buttons.push(
        '<button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-side-files-handler data-handler-surface="' +
          esc(entry.surface_id) +
          '" data-handler-mode="' +
          esc(mode) +
          '">' +
          esc(handlerLabel(mode, plugin)) +
          "</button>",
      );
    }
  }
  handlersBox.innerHTML = buttons.join("");
  handlersBox.hidden = !buttons.length;
};
