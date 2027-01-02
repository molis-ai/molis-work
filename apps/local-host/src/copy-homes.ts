import { homeBinding } from "@molis-ai/molis-work-host-base";
import type { PluginPlatformHome } from "./home-side.js";

/**
 * The temporary Homes that hold a copy of what plugins keep in one of the person's spaces (S-studio-sandbox-contained,
 * `plugin-studio/space-copy.ts`), each with the person's own Home: the models that are asked from the copy are those they set up there. Bound
 * before anything of theirs is put into the folder, until it is removed. Such a Home alone takes a project under the id another Home has it by,
 * and what the plugins in it print goes nowhere.
 */
export const copyHomes = homeBinding<PluginPlatformHome>("copy-homes", { lifetime: "process" });
