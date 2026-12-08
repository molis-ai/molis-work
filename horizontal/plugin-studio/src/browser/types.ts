import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { UiPackageInstallOutcome, UiPackageInstallTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import type { StudioBuildResult } from "../build.js";
import type { StudioDraft } from "../drafts.js";
import type { StudioSandboxCall, StudioSandboxPreview } from "../sandbox.js";

export interface StudioClientScope {
  readonly signal: AbortSignal;
  listen<K extends keyof HTMLElementEventMap>(target: EventTarget, type: K, listener: (event: HTMLElementEventMap[K]) => void): void;
  own(dispose: () => void): void;
}

export interface StudioHost {
  readonly root: HTMLElement;
  readonly scope: StudioClientScope;
  invokeAction<Output = unknown>(reference: ActionReference, input: unknown): Promise<Output>;
  packageInstall(element: HTMLElement, target: UiPackageInstallTarget): Promise<UiPackageInstallOutcome>;
  confirm(message: string, options?: { danger?: boolean; confirmLabel?: string }): Promise<boolean>;
  showToast(message: string, toneOrError?: boolean | string): void;
}

export type StudioDraftsListResult = { readonly drafts: readonly StudioDraft[] };
export type StudioDraftCreateResult = { readonly draft: StudioDraft };
export type StudioDraftDeleteResult = { readonly removed: boolean };
export type StudioPackageResult = { readonly bundle: unknown; readonly build_ok: boolean };
export type { StudioBuildResult, StudioDraft, StudioSandboxCall, StudioSandboxPreview };
