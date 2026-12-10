import type { ActionSubject, WorkEventView, WorkEventWindow } from "@molis-ai/molis-work-contracts/platform/actions";
import type { FormKind, OwnedPresentationObject, PresentationValueItem } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { HomeCustomPageAsset, HomeLayoutState, SurfaceCorrectionInput, SurfaceDescription, SurfaceInstallationRef, SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { PresentationFormValues } from "@molis-ai/molis-work-plugin-sdk/ui";

/** Display data attached to the workbench HTTP response. The composition contract itself still carries references. */
export interface SurfaceHomeRowDisplay {
  owner: string;
  subject: ActionSubject;
  installation: SurfaceInstallationRef;
  declaration: OwnedPresentationObject;
  /** A title projected from the original reader for an object without a presentation declaration. */
  fallback?: true;
  read: Pick<PresentationValueItem, "revision" | "state" | "values" | "read_at"> | { state: "unreadable" };
}
/**
 * Which shown positions take their words from one exact source, by an opaque grant the shell reads only through the locale entry
 * (surface-composition §14.6). It is not a page, an action or a form credential.
 */
export interface SurfaceHomeText { ref: string; owner: string; positions: readonly string[]; partition_id?: string | null }
export interface HomeRecentOwner { plugin?: string; partition: string | null }
export interface SurfaceHomeDisplay extends SurfaceDescription {
  /** Source-declared events read by Home, with the same window used to recheck a click. Absent on other surfaces. */
  recent?: { window: WorkEventWindow; events: Array<HomeRecentOwner & Pick<WorkEventView, "id" | "event_id" | "source" | "origin" | "title" | "summary" | "occurred_at" | "open">>; issues: Array<HomeRecentOwner & { message: string }> };
  /** The actual installation partitions represented by the visible plugin cards. */
  slice_partitions?: Readonly<Record<string, readonly (string | null)[]>>;
  /** The unique overview reader, including one still finishing after the first screen. */
  overview_partitions?: Readonly<Record<string, string | null>>;
  surface_text?: readonly SurfaceHomeText[];
  position?: { kind: SurfaceSlot["kind"]; forms: readonly FormKind[]; pin: boolean; reasons?: readonly (OwnedTextRef | null | undefined)[] };
  object_restore_available?: true;
  /** The home only, on a whole read: the person's layout (`surfaces.home-layout.read@1`). A slice keeps the one the page has. */
  layout?: HomeLayoutState;
  /** The home only, on a whole read: actor-owned custom web block assets referenced by visible `custom_page` blocks. */
  custom_pages?: Readonly<Record<string, HomeCustomPageAsset>>;
  display: {
    owners: Record<string, PresentationFormValues["ownerDisplay"]>;
    /** Where each owner's own page is in the shell (the key of its row on the start page), for the owners that have one. */
    shell_keys?: Record<string, string>;
    rows: SurfaceHomeRowDisplay[];
  };
}

export type SurfaceDisplayCorrection = Omit<SurfaceCorrectionInput, "slot" | "position">;
