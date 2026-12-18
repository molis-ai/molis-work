import { uiHostErrors } from "./ui-errors.js";
import type {
  OwnedUiContribution,
  UiContributionDescriptor,
  UiHostApi,
  UiMountRequest,
  UiMountResult,
  UiRenderRequest,
  UiSlotDescriptor,
} from "@molis-ai/molis-work-contracts/platform/ui";

export { createPluginUiClient } from "./plugin-client.js";
export { pluginTextForOwner, pluginTextOwnerOfPrefix, pluginTextReader, registerPlatformText, registerPluginText, type PluginTextReader } from "./text-sources.js";
export { pluginNameWords, projectDirectoryWords, type PluginNameWordSource, type DirectoryView, type DirectoryViewToolbarAction, type DirectoryWordSource, type PluginDirectory, type PluginDirectoryEntry } from "./plugin-directory-words.js";
export { PLATFORM_SURFACES, PLATFORM_SURFACE_CLIENT_PATHS, platformSurface, type PlatformSurface, type PlatformSurfaceClient, type PlatformSurfaceClientPath, type PlatformSurfaceId } from "./platform-surfaces.js";
export type { AssistantReviewDisplay, AssistantReviewField, AssistantReviewWords, FormattedReviewField } from "./assistant-review-words.js";
export type { WorkbenchAppearance, WorkbenchAppearanceChoices, WorkbenchAppearancePorts } from "./appearance-view.js";
export type { UiDeclaredMountHost } from "./declared-mount-host.js";
export { UiViewRegistry } from "./view-registry.js";
export { creatableKinds, directoryEntryEnabled, directoryRegistry, placedDirectoryViews, stageOnlyDirectoryViews, type DirectoryRegistry, type PlacedDirectoryView } from "./directory-placement.js";
export { FRAME_VISIBILITY_RELAY_SCRIPT, UI_CLIENT_LIFECYCLE_FACTORY_SCRIPT } from "./client-lifecycle.js";
export { shortCallId } from "./call-id.js";
export { createUiFailureView, createUiRequest, readRefusedResponse, UI_REQUEST_CLIENT_SCRIPT } from "./request-client.js";
export type { UiFailureViewPorts, UiFetchInit, UiRequestPorts, UiReadText, UiViewDocument, UiViewElement } from "./request-client.js";
export type { UiPlacedView, UiViewRegistryInput, UiViewRegistryManifest } from "./view-registry.js";



/**
 * Host-owned registry. It routes a surface to its owning Plugin but never
 * interprets Feed, Goal, Artifact, or other product state.
 */
export class UiHost implements UiHostApi {
  private readonly contributions = new Map<string, OwnedUiContribution<unknown>>();
  private readonly slots: ReadonlyMap<string, UiSlotDescriptor>;
  private readonly drawingAs: (owner: string, draw: () => string) => string;

  /**
   * `slots` are the places this host offers; `mountDeclared` puts a surface in the one its contribution names. `drawingAs` wraps
   * each contribution's rendering with the plugin that owns it (the platform filled that in from the Manifest), so the page can
   * apply that plugin's own settings to what the plugin draws and to nothing else.
   */
  constructor(options: { readonly slots?: readonly UiSlotDescriptor[]; readonly drawingAs?: (owner: string, draw: () => string) => string } = {}) {
    this.slots = new Map((options.slots ?? []).map((slot) => [slot.slot_id, slot]));
    this.drawingAs = options.drawingAs ?? ((_owner, draw) => draw());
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
    return this.drawingAs(contribution.descriptor.plugin_id, () => render(request as UiRenderRequest<unknown>));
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
