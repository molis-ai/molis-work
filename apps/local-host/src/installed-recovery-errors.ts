import { refusingActivation } from "@molis-ai/molis-work-plugin-runtime";
import { ACTION_ERROR_CODE, ActionError, isSharedRefusalTextKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { resolveActionErrorText, readWorkbenchText } from "@molis-ai/molis-work-host-base";

const UNREADABLE = "plugin.package_invalid";
type RecoveryFailure = Pick<ActionError, "code" | "text_key" | "text_args">;

/** A retained failure no longer has the plugin activation that could vouch for its private words. */
export function storedPluginFailureText(error: unknown): Pick<ActionError, "text_key" | "text_args"> {
  if (!(error instanceof ActionError) || !error.text_key || (refusingActivation(error) && !isSharedRefusalTextKey(error.text_key))) return {};
  return { text_key: error.text_key, text_args: error.text_args };
}

/** Remember a failed installation by code. A page may open in another language long after startup. */
export class RecoveryErrors {
  private readonly failures = new Map<string, RecoveryFailure>();

  set(pluginId: string, reason: unknown): void {
    const code = reason && typeof reason === "object" && "code" in reason ? reason.code : undefined;
    this.failures.set(pluginId, {
      code: typeof code === "string" && ACTION_ERROR_CODE.test(code) ? code : UNREADABLE,
      ...storedPluginFailureText(reason),
    });
  }

  has(pluginId: string): boolean { return this.failures.has(pluginId); }
  delete(pluginId: string): void { this.failures.delete(pluginId); }
  code(pluginId: string): string | undefined { return this.failures.get(pluginId)?.code; }

  get(pluginId: string): string | undefined {
    const failure = this.failures.get(pluginId);
    if (!failure) return undefined;
    return resolveActionErrorText(failure) ?? readWorkbenchText(isPackageReadFailure(failure.code)
      ? "workbench.installed.error.unreadable" : "workbench.installed.error.restore-failed");
  }
}

export const isPackageReadFailure = (code?: string) => code === UNREADABLE || code === "plugin.package_missing";
