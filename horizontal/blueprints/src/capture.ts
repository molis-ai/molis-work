import type { ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlueprintPart, BlueprintProposal } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { BlueprintLibraryPack, BlueprintMissedKind, BlueprintSetup, BlueprintSetupCaptureResult } from "@molis-ai/molis-work-contracts/services/blueprints";
import { assertCurrent, ownerOf, scopeOf } from "./adopt.js";
import { PART_ORDER, type AdoptionAccess } from "./owners.js";
import { pluginsOpened } from "./store.js";

/*
 * Reading a space as a setup another space could start from (118-4). It asks the same table of owners that adopts a scene, the other way round,
 * so a new kind of part is added in one place. Nothing is written, and what an owner does not offer is never in it.
 */

const partId = (proposal: BlueprintProposal, count: number) => proposal.kind === "plugin" ? proposal.plugin_uuid : `${proposal.kind}-${count}`;

/** The page names it and says how its panes stand; only the page knows either. */
export async function captureSpace(access: AdoptionAccess, caller: ActionExecutionContext): Promise<BlueprintSetupCaptureResult> {
  const parts: BlueprintPart[] = [], missed: BlueprintMissedKind[] = [];
  const scope = scopeOf(access, { source: { kind: "saved", setup_id: "capture" }, target: { kind: "current_project" } });
  for (const kind of PART_ORDER) {
    const owner = await ownerOf(kind, scope, caller);
    if (!owner.offer) continue;
    try {
      const offered = await owner.offer();
      parts.push(...offered.proposals.map((proposal, index): BlueprintPart => ({ part_id: partId(proposal, index + 1), required: false, layer: "project", proposal })));
      missed.push(...(offered.missed ?? []).map(title => ({ kind, title })));
    } catch {
      // One owner that fails is said to be missing; the person still saves the rest.
      assertCurrent(caller);
      missed.push({ kind });
    }
  }
  assertCurrent(caller);
  return { blueprint: { title: { literal: "" }, parts, steps: [] }, missed };
}

/** A saved setup as a row of the library: what it holds, counted, since nobody wrote a sentence about it. */
export function setupRow({ source, blueprint }: BlueprintSetup, in_use: boolean): BlueprintLibraryPack {
  const holds = new Map<string, NonNullable<BlueprintLibraryPack["holds"]>[number]>();
  for (const { proposal } of blueprint.parts) {
    const name = proposal.kind === "content" ? proposal.kind_name : undefined, key = JSON.stringify([proposal.kind, name]), row = holds.get(key);
    if (row) row.count += 1;
    else holds.set(key, { kind: proposal.kind, ...(name && { name }), count: 1 });
  }
  return { source, title: blueprint.title, part_ids: blueprint.parts.map(part => part.part_id), plugins: pluginsOpened(blueprint), holds: [...holds.values()],
    ...(blueprint.opening && { opening: blueprint.opening }), ...(in_use && { in_use: true }) };
}
