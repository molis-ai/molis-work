import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { StudioCapability } from "./uses.js";
import { nameable, type VerificationRoute } from "./verification.js";

// How the team means to meet each requirement, settled before any code (decision 164): where it is done, what of the platform it takes, where
// that is kept and what has to be there first. What the person asked for, what they will see and how it is checked are the requirement itself,
// which only they move. This is the team's own, put right whenever it was wrong; what was found before then counts no more.

/** Where what a requirement is about is kept: with the plugin, with one that `uses` names, or nowhere. */
export const STUDIO_KEEPS = ["plugin", "elsewhere", "nothing"] as const;

export interface StudioWay {
  /** The page and the control on it, or who asks for it. */
  readonly where: string;
  readonly keeps: (typeof STUDIO_KEEPS)[number];
  /** The actions of the platform's and of other plugins it takes. */
  readonly uses?: readonly string[];
  /** What has to be there before it can be tried. */
  readonly start?: string;
  /** The draft's own action it is about. */
  readonly capability_id?: string;
}

/** What one of the team writes: the creation assistant goes by `lead`. */
export interface StudioShare { readonly who: string; readonly files: readonly string[] }

type Entry = StudioWay & { readonly statement: string; readonly via: VerificationRoute };
const LANGUAGE_FILES = /^locales\//u;

/**
 * What in a list cannot come true as it is written, each said so that it can be put right at once. `offered`: what a plugin could call, by its id;
 * without it nobody can tell, and nothing is said of that. Whether a way is a good one is not judged here.
 */
export function wrongWays(entries: readonly Entry[], parts: readonly StudioShare[] | undefined, members: readonly string[], offered?: ReadonlyMap<string, Pick<StudioCapability, "untried">>): string[] {
  const wrong = entries.flatMap(({ statement, via, keeps, uses = [], capability_id }) => {
    const stays = via === "saved" || via === "page_saved", found: string[] = [];
    if (stays && keeps === "nothing") found.push(`it is checked by ${via}, so it has to be there after reopening, and keeps says that nothing is kept. Settle what keeps it. A choice made on a page is kept by an action of the plugin's as well, never in the browser alone`);
    if (stays && !capability_id) found.push(`it is checked by ${via}: name in capability_id the command of the draft's that writes it, by the name you settle for it now`);
    if (keeps === "elsewhere" && !uses.length) found.push("keeps says that something else keeps it: name in uses the actions that do");
    if (offered) for (const id of uses) {
      const one = offered.get(id);
      if (!one) found.push(`nothing here offers ${id}: look it up with plugin_builder.capabilities.find, or do without it`);
      else if (one.untried && via !== "person") found.push(`${id} cannot be tried in the sandbox, as what reaches an account, the network or this computer cannot: do without it, or check this by person and tell the person before you begin that it is theirs to try`);
    }
    return found.map(problem => `“${statement}”: ${problem}`);
  });
  if (!parts) return wrong;
  const files = parts.flatMap(({ files }) => files), twice = [...new Set(files.filter((file, at) => files.indexOf(file) !== at))];
  const unknown = parts.map(({ who }) => who).filter(who => who !== "lead" && !members.includes(who));
  return [...wrong,
    ...(unknown.length ? [`parts: nobody here goes by ${unknown.join(", ")}. There are lead, ${members.join(", ")}`] : []),
    ...(twice.length ? [`parts: ${twice.join(", ")} is given to more than one. Each file is one member's to write`] : []),
    ...(files.some(file => LANGUAGE_FILES.test(file)) ? [] : ["parts: nobody writes the language files. Give locales/ to whoever writes the pages"])];
}

/** What a build makes otherwise than the list says, as soon as it is built: a name that came to be another, or a call that its Manifest does not declare. */
export function unlikeWays(entries: readonly Entry[], manifest: PluginManifest): string[] {
  const declared = { ...(manifest.actions ? { actions: manifest.actions } : {}), ...(manifest.requires ? { requires: manifest.requires } : {}) };
  const required = new Set((manifest.requires ?? []).map(({ capability_id }) => capability_id));
  return entries.flatMap(({ statement, via, uses = [], capability_id }) => [
    ...(capability_id && via !== "layout" && via !== "person" && !nameable({ via }, capability_id, declared) ? [`“${statement}” is about ${capability_id}, which this build ${declared.actions?.some(one => one.capability_id === capability_id) ? `has, and not as ${via} needs it` : "has not"}`] : []),
    ...uses.filter(id => !required.has(id)).map(id => `“${statement}” takes ${id}, which the Manifest does not name in requires`),
  ]);
}
