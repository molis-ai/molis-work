import { isSubjectReader, type ActionUsage, type ActionUsagePart, type ActionUsagesInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { homeBlocks } from "@molis-ai/molis-work-contracts/services/home-blocks";
import type { HomeCardItem } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { referencesAction } from "@molis-ai/molis-work-plugin-sdk";
import { pluginTextOwner, resolveManifestText, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { createHomeLayouts } from "@molis-ai/molis-work-service-surfaces";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { manifestWordResolver, pluginPackageText } from "./ui-text-provider.js";

/** The plugin asked about, as this Home has it: absent once it is gone, when only what the person placed is left of it. */
interface AskedPlugin { readonly manifest: PluginManifest; readonly home: string; /** It is on in this project, so its own block stands on a home nobody arranged. */ readonly on: boolean }

/** Where the person's home shows something of a plugin, or keeps an action on a card. The page's own rule says what stands there (`homeBlocks`): a plugin's block does so without having been placed. */
export function homeUsages(asked: ActionUsagesInput, layouts: Pick<ReturnType<typeof createHomeLayouts>, "read" | "piece">, plugin: AskedPlugin | undefined, locale?: string | null): ActionUsage[] {
  const { manifest } = plugin ?? {}, resolve = plugin && manifestWordResolver(pluginPackageText(plugin.manifest, plugin.home), locale);
  const say = (key: string, args?: Record<string, string>) => readWorkbenchText(key, locale, args && textArgs(args));
  const name = manifest && pluginNameWords(manifest, resolve).name;
  const worded = (original: string | undefined, ref: TextRef | undefined) => manifest && resolveManifestText(pluginTextOwner(manifest), original ?? name!, ref, resolve);
  const figure = (id: string) => { const block = manifest?.presentation?.blocks?.find(one => one.id === id); return block ? worded(undefined, block.title) : name; };
  const view = (id: string) => { const found = manifest?.ui.views?.find(one => one.view_id === id); return found ? worded(found.title, found.title_text) : name; };
  // An object on a card names no plugin: it is told by the kinds the plugin reads for others, or shows as its own.
  const kinds = new Set(asked.plugin_id ? [...manifest?.presentation?.objects.map(one => one.kind) ?? [], ...manifest?.actions?.flatMap(({ action }) => isSubjectReader(action) ? action.subject_kinds : []) ?? []] : []);
  /** What one item of a kept card has of it, and what the card calls that. */
  const onCard = (item: HomeCardItem): { part: ActionUsagePart; title: string | undefined } | undefined => {
    if (item.kind === "action") return referencesAction(item.reference, asked) ? { part: { kind: "action", id: item.reference.capability_id }, title: item.title } : undefined;
    if (item.kind === "figure") return item.plugin_id === asked.plugin_id ? { part: { kind: "block", id: item.block_id }, title: figure(item.block_id) } : undefined;
    return kinds.has(item.subject.kind) ? { part: { kind: "object", id: item.subject.kind }, title: name } : undefined;
  };
  const stands = asked.plugin_id && plugin?.on && manifest?.presentation?.overview && manifest.ui.views?.length ? [asked.plugin_id] : [];
  return homeBlocks(layouts.read().layout, stands).flatMap((block): ActionUsage[] => {
    // Whatever cannot be shown leaves its place on the page; an action on a card can still be read there.
    const placed = (usage_id: string, key: string, shown: string | undefined, uses: ActionUsagePart[] | undefined, off?: boolean): ActionUsage => ({
      usage_id, title: shown ? say(key, { block: shown }) : say("workbench.action-usages.home.unnamed"), enabled: !block.hidden && !off,
      ...(block.hidden || off ? { detail: say("workbench.action-usages.home.hidden") } : {}), ...(uses ? { uses } : {}),
      when_gone: say(uses?.some(({ kind }) => kind === "action") ? "workbench.action-usages.home.action-gone" : "workbench.action-usages.home.gone") });
    if (block.kind === "piece") {
      const content = layouts.piece(block.piece_id)?.content;
      return content?.kind !== "card" ? [] : content.items.flatMap((item, index) => {
        const found = onCard(item);
        return found ? [placed(`${block.id}:${index}`, "workbench.action-usages.home.card", found.title, [found.part], item.off)] : [];
      });
    }
    if (!asked.plugin_id || !("plugin_id" in block) || block.plugin_id !== asked.plugin_id) return [];
    const own = block.kind === "figure" ? { title: figure(block.block_id), uses: [{ kind: "block" as const, id: block.block_id }] }
      : block.kind === "view" ? { title: view(block.view_id), uses: [{ kind: "view" as const, id: block.view_id }] } : { title: name, uses: undefined };
    return [placed(block.id, "workbench.action-usages.home.block", block.name ?? own.title, own.uses)];
  });
}
