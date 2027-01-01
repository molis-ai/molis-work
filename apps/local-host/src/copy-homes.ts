import { homeBinding } from "@molis-ai/molis-work-host-base";
import type { PluginPlatformHome } from "./home-side.js";

/** A temporary Home that holds a copy of what plugins keep in one of the person's spaces (S-studio-sandbox-contained, `plugin-studio/space-copy.ts`). */
export interface CopyHome {
  /** The person's own Home: the models that are asked from the copy are those they set up there. */
  readonly person: PluginPlatformHome;
  /** Throws in a call the person did not press for: in no other does a plugin there ask a model. */
  mayAskModel(): void;
}

/**
 * Bound before anything of theirs is put into the folder, until it is removed. Such a Home alone takes a project under the id another Home has it
 * by, and what the plugins in it print goes nowhere.
 */
export const copyHomes = homeBinding<CopyHome>("copy-homes", { lifetime: "process" });
