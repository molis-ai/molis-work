import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginInvalidateTarget, PluginManifest, PluginStartContext, PluginUiClient } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  declaresOwner,
  type OwnedUiContribution,
  type TextRef,
  type UiAppearanceSelection,
  type UiContributionDescriptor,
  type UiDefinitionRef,
  type UiEnvironmentSnapshot,
  type UiHostApi,
  type UiMountRequest,
  type UiMountResult,
  type UiPageContribution,
  type UiRenderRequest,
  type UiSlotDescriptor,
} from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";

export {
  pluginNameWords,
  pluginTextForOwner,
  pluginTextOwnerOfPrefix,
  pluginTextReader,
  projectDirectoryWords,
  registerPlatformText,
  registerPluginText,
  type DirectoryView,
  type DirectoryViewToolbarAction,
  type DirectoryWordSource,
  type PluginDirectory,
  type PluginDirectoryEntry,
  type PluginNameWordSource,
  type PluginTextReader,
} from "./text-sources.js";
export {
  PLATFORM_SURFACES,
  PLATFORM_SURFACE_CLIENT_PATHS,
  platformSurface,
  type PlatformSurface,
  type PlatformSurfaceClient,
  type PlatformSurfaceClientPath,
  type PlatformSurfaceId,
} from "./platform-surfaces.js";
export {
  creatableKinds,
  directoryEntryEnabled,
  directoryRegistry,
  placedDirectoryViews,
  stageOnlyDirectoryViews,
  UiViewRegistry,
  type DirectoryRegistry,
  type PlacedDirectoryView,
  type UiPlacedView,
  type UiViewRegistryInput,
  type UiViewRegistryManifest,
} from "./view-registry.js";
export { FRAME_VISIBILITY_RELAY_SCRIPT, UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "./client-lifecycle.js";
export { createUiFailureView, createUiRequest, readRefusedResponse, UI_REQUEST_CLIENT_SCRIPT } from "./request-client.js";
export type { UiFailureViewPorts, UiFetchInit, UiRequestPorts, UiReadText, UiViewDocument, UiViewElement } from "./request-client.js";

const uiHostErrors = /* @__PURE__ */ defineErrorCodes("ui_host", {
  contribution_conflict: "conflict",
  contribution_not_found: "not_found",
  slot_incompatible: "invalid",
  surface_invalid: "invalid",
  plugin_denied: "forbidden",
});

/** The one call the shell's builders need of the UiHost: mount a surface of a registered contribution where it declares it. `UiHost` has it. */
export interface UiDeclaredMountHost {
  mountDeclared<TModel>(request: UiRenderRequest<TModel>, owner?: string): UiMountResult;
}

export interface WorkbenchAppearance {
  readonly snapshot: UiEnvironmentSnapshot;
  readonly selection: UiAppearanceSelection;
  readonly stylesheet: string | null;
}

interface NamedAppearance { readonly ref: UiDefinitionRef; readonly name: string; readonly name_ref: TextRef }
export interface WorkbenchAppearanceChoices {
  readonly baseline: { readonly skin: UiDefinitionRef; readonly font: UiDefinitionRef };
  readonly skins: readonly (NamedAppearance & { readonly recommended_font: UiDefinitionRef })[];
  readonly fonts: readonly NamedAppearance[];
  readonly stylesheet: string;
}

export interface WorkbenchAppearancePorts {
  current(): WorkbenchAppearance;
  choices(): WorkbenchAppearanceChoices;
}

/** The same words a review document carries. */
export type AssistantReviewWords = AgentReviewWords;
export interface FormattedReviewField { readonly label: AssistantReviewWords; readonly value: string; readonly format: "sh" | "diff" | "json" | "exact" }
export type AssistantReviewField =
  | { readonly label: AssistantReviewWords; readonly value: AssistantReviewWords; readonly format?: undefined; /** A text of this title that can be long: opened in full. */ readonly opens?: string }
  | FormattedReviewField;
export interface AssistantReviewDisplay { readonly summary: AssistantReviewWords; readonly fields: readonly AssistantReviewField[] }

/**
 * How the number of an operation (a UUID the Host hands out, one per page request, tool call, round or command) is shown to a person:
 * its first eight characters, called the 诊断编号 in the interface. That is also enough to look the operation up again, since the
 * call log takes six or more leading characters. How a number looks is for the pages that show it, so it lives here and not in the kernel.
 */
export const shortCallId = (id: string): string => id.slice(0, 8);

/** Host owns disposal; Plugin code receives only client. */
export function createPluginUiClient(
  host: UiHostApi,
  context: PluginStartContext,
  input: PluginManifest,
  /** The Host's side of `PluginUiClient.invalidate` for one activation (PG-061). */
  views: {
    /** Bumps the revision the pages of `context.plugin_id` watch; the Host ignores it while that plugin is not running. */
    invalidate(target?: PluginInvalidateTarget): void;
    /** False from the moment this activation stops, before its `stop` hook runs. */
    active(): boolean;
  },
): {
  client: PluginUiClient;
  dispose(): void;
} {
  if (input.plugin_uuid !== context.plugin_id) {
    throw uiHostErrors.plugin_denied("Manifest does not match the installation", { key: "common.error.forbidden" });
  }
  const canRegister = input.permissions.some(item => item.permission === "ui:register");
  const contributions = [...input.ui.contributions], hasViews = !!input.ui.views?.length;
  const registrations = new Set<string>();
  let disposed = false;
  const authorize = () => {
    if (disposed || !canRegister) {
      throw uiHostErrors.plugin_denied("Plugin UI permission is missing or the plugin has stopped", { key: "common.error.forbidden" });
    }
    context.requireGrant("ui:register");
  };
  return {
    client: {
      register(contribution: UiPageContribution) {
        authorize();
        // Whose it is comes from the Manifest the Host trusts, never from the contribution: one that names an owner is refused.
        if (declaresOwner(contribution.descriptor)) throw uiHostErrors.plugin_denied("UI contribution cannot supply its own plugin identity", { key: "common.error.forbidden" });
        const descriptor = structuredClone(contribution.descriptor);
        if (!contributions.includes(descriptor.contribution_id)) {
          throw uiHostErrors.plugin_denied("Plugin can register only its own declared UI contributions", { key: "common.error.forbidden" });
        }
        host.register({ descriptor: { ...descriptor, plugin_id: context.plugin_id } });
        registrations.add(descriptor.contribution_id);
      },
      unregister(contributionId) {
        authorize();
        if (!registrations.has(contributionId)) throw uiHostErrors.plugin_denied("Plugin cannot remove another plugin\u2019s UI contribution", { key: "common.error.forbidden" });
        host.unregister(contributionId);
        registrations.delete(contributionId);
      },
      invalidate(target) {
        // Its own pages only, so no permission: the plugin id is the activation's, and every page reads again as its reader.
        if (disposed || !views.active()) throw uiHostErrors.plugin_denied("Stopped plugin cannot request a page refresh", { key: "common.error.forbidden" });
        if (hasViews) {
          views.invalidate(target);
        } else if (target) {
          // No pages of its own: only the aggregate slices it names (home, overview, search, mainline, badges) read again. Which of its objects
          // changed is told all the same, for what waits for one of them and for the record of the call.
          const topics = (target.topics ?? []).filter(topic => topic !== "self" && !topic.startsWith("view:"));
          if (topics.length || target.subjects?.length) views.invalidate({ ...target, topics });
        }
      },
    },
    dispose() {
      disposed = true;
      for (const id of registrations) host.unregister(id);
      registrations.clear();
    },
  };
}

/**
 * Host-owned registry. It routes a surface to its owning Plugin but never
 * interprets Feed, Goal, Artifact, or other product state.
 */
export class UiHost implements UiHostApi {
  private readonly contributions = new Map<string, OwnedUiContribution<unknown>>();
  private readonly slots: ReadonlyMap<string, UiSlotDescriptor>;

  /** `slots` are the places this host offers. Each surface declares the slot it uses. */
  constructor(options: { readonly slots?: readonly UiSlotDescriptor[] } = {}) {
    this.slots = new Map((options.slots ?? []).map((slot) => [slot.slot_id, slot]));
  }

  register<TModel>(contribution: OwnedUiContribution<TModel>): void {
    const contributionId = contribution.descriptor.contribution_id.trim();
    if (!contributionId) {
      throw uiHostErrors.surface_invalid("UI contribution requires a stable ID", { key: "common.error.invalid" });
    }
    if (this.contributions.has(contributionId)) {
      throw uiHostErrors.contribution_conflict(`UI contribution ${contributionId} is already registered`, { key: "common.error.conflict" });
    }
    this.contributions.set(contributionId, contribution as OwnedUiContribution<unknown>);
  }

  unregister(contributionId: string): void {
    this.contributions.delete(contributionId);
  }

  list(): readonly UiContributionDescriptor[] {
    return [...this.contributions.values()]
      .map((contribution) => contribution.descriptor)
      .sort((left, right) => left.contribution_id.localeCompare(right.contribution_id));
  }

  render<TModel>(request: UiRenderRequest<TModel>): string {
    const contribution = this.contributions.get(request.contribution_id);
    if (!contribution) {
      throw uiHostErrors.contribution_not_found(`Unknown UI contribution ${request.contribution_id}`, { key: "common.error.not-found" });
    }
    const render = contribution.render;
    if (!render) throw uiHostErrors.surface_invalid("This view is drawn in its browser frame", { key: "common.error.invalid" });
    return render(request as UiRenderRequest<unknown>);
  }

  mount<TModel>(request: UiMountRequest<TModel>): UiMountResult {
    const contribution = this.contributions.get(request.contribution.contribution_id);
    if (!contribution) {
      throw uiHostErrors.contribution_not_found(`Unknown UI contribution ${request.contribution.contribution_id}`, { key: "common.error.not-found" });
    }
    const surface = contribution.descriptor.surfaces?.find(
      (candidate) => candidate.surface_id === request.contribution.surface,
    );
    if (!surface) {
      throw uiHostErrors.surface_invalid(`Undeclared surface ${request.contribution.surface} on ${request.contribution.contribution_id}`, { key: "common.error.invalid" });
    }
    if (
      surface.target_slot_id !== request.slot.slot_id ||
      !request.slot.accepts.includes(surface.format)
    ) {
      throw uiHostErrors.slot_incompatible(`Surface ${surface.surface_id} cannot mount in slot ${request.slot.slot_id}`, { key: "common.error.invalid" });
    }
    return {
      slot_id: request.slot.slot_id,
      contribution_id: contribution.descriptor.contribution_id,
      surface: surface.surface_id,
      html: this.render(request.contribution),
    };
  }

  /**
   * W5-06: mount a surface in the slot its contribution declares (`target_slot_id`), so a caller names only the
   * contribution and surface and keeps no surface→slot table. The same checks as `mount` then run. With `owner`, only that plugin's
   * own contributions mount (T-116): another plugin's is refused with `ui_host.plugin_denied`, so a page given this mount cannot draw
   * a surface another plugin owns.
   */
  mountDeclared<TModel>(request: UiRenderRequest<TModel>, owner?: string): UiMountResult {
    const contribution = this.contributions.get(request.contribution_id);
    if (!contribution) {
      throw uiHostErrors.contribution_not_found(`Unknown UI contribution ${request.contribution_id}`, { key: "common.error.not-found" });
    }
    if (owner !== undefined && contribution.descriptor.plugin_id !== owner) {
      throw uiHostErrors.plugin_denied(`UI contribution ${request.contribution_id} does not belong to ${owner}`, { key: "common.error.forbidden" });
    }
    const surface = contribution.descriptor.surfaces?.find((candidate) => candidate.surface_id === request.surface);
    if (!surface) {
      throw uiHostErrors.surface_invalid(`Undeclared surface ${request.surface} on ${request.contribution_id}`, { key: "common.error.invalid" });
    }
    const slot = this.slots.get(surface.target_slot_id);
    if (!slot) {
      throw uiHostErrors.slot_incompatible(`Slot ${surface.target_slot_id} for ${surface.surface_id} is missing from this host`, { key: "common.error.invalid" });
    }
    return this.mount({ slot, contribution: request });
  }
}
