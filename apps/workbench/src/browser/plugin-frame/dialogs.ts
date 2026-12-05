import type { UiConfirmOptions, UiPageDialogs } from "@molis-ai/molis-work-contracts/platform/ui";
import { openPageDialog } from "../page-dialog.js";
import type { FrameScope, Translate } from "./types.js";

function normalizeConfirmInput(input: unknown): UiConfirmOptions | null {
  if (typeof input === "string") {
    return { title: input };
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  if (typeof record.title !== "string") {
    return null;
  }
  const body = typeof record.body === "string" && record.body.trim() ? record.body : undefined;
  const confirmLabel = typeof record.confirmLabel === "string" && record.confirmLabel.trim() ? record.confirmLabel.trim() : undefined;
  const cancelLabel = typeof record.cancelLabel === "string" && record.cancelLabel.trim() ? record.cancelLabel.trim() : undefined;
  const tone = record.tone === "danger" ? "danger" : "default";
  return { title: record.title, body, confirmLabel, cancelLabel, tone };
}

/** Ordinary dialogs stay inside the page. Host confirmations additionally require a real submission while visible. */
export function pageDialogs(scope: FrameScope, _L: Translate, trusted = false): UiPageDialogs {
  let pending: Promise<unknown> = Promise.resolve();
  const show = (input: string | UiConfirmOptions, initial?: string): Promise<string | boolean | null> => {
    const options = normalizeConfirmInput(input);
    if (!options) {
      return Promise.resolve(null);
    }
    const result = pending.then(() => {
      if (!scope.alive || trusted && !scope.visible) {
        return null;
      }
      return openPageDialog(options, {
        initial,
        hold: dismiss => {
          const dispose = scope.own(dismiss);
          const visibility = trusted ? scope.whenVisible(() => dismiss) : undefined;
          return () => {
            dispose();
            visibility?.();
          };
        },
        accepts: (event, trustedClick) => !trusted || trustedClick && event.isTrusted && scope.visible,
      });
    });
    pending = result.catch(() => undefined);
    return result;
  };
  return {
    confirm: async message => await show(message) === true,
    prompt: async (message, initial = "") => {
      const value = await show(message, initial);
      return typeof value === "string" ? value : null;
    },
  };
}
