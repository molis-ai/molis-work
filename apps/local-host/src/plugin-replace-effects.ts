import { AGENT_RUN_PERMISSION, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginReplaceEffects } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { actionsChanged, partsGone, partsOf, type StudioUsedBy, usesPart } from "@molis-ai/molis-work-plugin-studio";
import { homeInstallationDirectory } from "./effective-plugin-manifests.js";
import { artifactReadViews } from "./installed-stage-identity.js";
import { memoryAsked } from "./memory/memory-cards.js";
import { countsEntries } from "./plugin-earlier.js";
import { packageWords } from "./plugin-studio/package-words.js";
import { declarationText } from "./ui-text-provider.js";

/** What uses their AI's allowance. One that had either had it before. */
const AI_USE = ["model:invoke", AGENT_RUN_PERMISSION];
const declares = ({ permissions }: PluginManifest, name: string) => permissions.some(({ permission }) => permission === name);

/**
 * What the sheet says besides that a package takes the installed one's place: what it has no more, who of the person's places minds, and which of their
 * spaces it is for. Told by what both declare and by the owners of saved references, never by what either version answers. Where nobody could be asked that
 * is said, and it holds up no sheet.
 */
export async function replaceEffects(home: string, next: PluginManifest, call: { readonly locale: string | null; readonly goesBack: boolean; readonly again: boolean }, usedBy: () => Promise<StudioUsedBy>): Promise<PluginReplaceEffects | undefined> {
  const entry = homeInstallationDirectory(home).get(next.plugin_uuid), installed = entry?.manifest;
  if (!entry || !installed) return undefined;
  const parts = partsOf(installed, packageWords(installed, declarationText(entry, home), call.locale)), gone = partsGone(parts, next), changed = actionsChanged(installed, next);
  const used = await usedBy().catch((error: unknown) => { hostLog.warn("plugins", "usages_unread", error, { plugin_id: next.plugin_uuid }); return undefined; });
  const asks = memoryAsked(next), had = memoryAsked(installed), local = next.local_access, files = (manifest: PluginManifest) => artifactReadViews(manifest).map(one => JSON.stringify(one));
  const added = (now: readonly string[], before: readonly string[]) => now.flatMap((one, at) => before.includes(one) ? [] : [at]), jobs = new Set(installed.background?.jobs?.map(({ job_id }) => job_id));
  return {
    more: {
      ...(local?.files && !installed.local_access?.files ? { files: true as const } : {}), ...(local?.network && !installed.local_access?.network ? { network: true as const } : {}),
      ...(AI_USE.some(permission => declares(next, permission)) && !AI_USE.some(permission => declares(installed, permission)) ? { ai: true as const } : {}),
      reads: added(asks.reads, had.reads), goes_by: added(asks.goes_by, had.goes_by), artifact_reads: added(files(next), files(installed)), jobs: (next.background?.jobs ?? []).flatMap(({ job_id }) => jobs.has(job_id) ? [] : [job_id]),
    },
    removed: gone.map(({ kind, name, of_name }) => ({ kind, name, ...(of_name === undefined ? {} : { of: of_name }) })),
    affected: (used?.places ?? []).flatMap(({ title, detail, href, space, enabled, uses, when_gone }) => {
      if (!enabled) return [];
      const hit = gone.filter(part => usesPart({ title, enabled, uses }, part)), how = hit.some(({ of }) => of === undefined) ? "gone" as const : hit.length || uses?.some(({ kind, id }) => kind === "action" && changed.has(id)) ? "changed" as const : null;
      return how ? [{ title, how, ...(detail ? { detail } : {}), ...(href ? { href } : {}), ...(space ? { space } : {}), ...(how === "gone" && when_gone ? { when_gone } : {}) }] : [];
    }),
    spaces: used?.spaces ?? [], not_open: used?.not_open ?? [], unknown: used?.unknown ?? [readWorkbenchText("workbench.plugin-update.uses-unread", call.locale)],
    ...(call.again ? { again: true as const } : {}),
    ...(call.goesBack && countsEntries(installed) || call.again && countsEntries(next) ? { numbered: true as const } : {}),
  };
}
