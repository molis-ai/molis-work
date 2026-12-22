import type { SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import type { ContextApi, MadeOne } from "./api.js";

/** What was made, for the card that says so. */
export interface MadeReport {
  readonly title: string;
  readonly detail: string;
  readonly made: readonly MadeOne[];
  /** Opens the panel again on the same words, to put them somewhere else instead. Absent for what was added to an existing object. */
  readonly elsewhere?: () => void;
}

export type MakeRect = Pick<DOMRect, "left" | "top" | "bottom">;
/** Where a creation starts: a choice on the bar, with the words in hand, or a plugin page's own control, with a sentence to write. */
export interface MakeRequest {
  readonly api: ContextApi;
  /** Where on the page it opens from, read again when the page moves; null once that is gone. */
  rect(): MakeRect | null;
  /** Focus goes back to where it was; with `selection`, so does what was selected (it was put away, not used). */
  back(selection: boolean): void;
  done(report: MadeReport): void;
  readonly from: { readonly focus: SurfaceFocus; readonly landing?: SurfaceLanding; readonly key: string }
    | { readonly plugin_id: string; readonly intake_id: string; readonly text: string };
  /** What this replaces (「改放到」): taken back once the new one is made. */
  readonly instead?: readonly string[];
}

export interface MakeClient { open(request: MakeRequest): void }
declare global { var molisWorkMake: MakeClient | undefined }

let loading: Promise<MakeClient> | undefined;
/** The panel is fetched the first time something is made from a page. */
export function loadMake(): Promise<MakeClient> {
  return loading ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/assets/molis-work-make.js";
    script.onload = () => resolve(globalThis.molisWorkMake!);
    script.onerror = () => {
      script.remove();
      loading = undefined;
      reject(new Error("Creation panel did not load"));
    };
    document.head.append(script);
  });
}
