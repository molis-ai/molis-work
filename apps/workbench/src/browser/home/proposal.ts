import type { PresentationBlockLook } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { HomeBlock, HomeLayout, HomeRowOverride, SurfaceBlockOffer } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeArrangement, HomePlace } from "@molis-ai/molis-work-design-system";
import { widthOf } from "./layout.js";

// An arrangement the assistant suggests, as the page holds it: what could stand here, what the answer makes of it, and each change by itself,
// so the person can leave any one of them out. The answer only picks and orders what the page listed. Nothing here draws or saves.

/** Something a figure can be about, or `undefined` for one that is about nothing in particular. */
export interface Offered { offer: SurfaceBlockOffer; name: string; looks: readonly PresentationBlockLook[]; about?: { id: string; label: string } }
export interface Standing { block: HomeBlock; title: string; holds: string; empty: boolean }
export interface Places { places: HomePlace[]; block(ref: string): HomeBlock | undefined; stood(id: string): boolean }

const formLook = { row: "list", card: "card" } as const;

/** What the page tells the assistant: every block on it or put away, then what the plugins offer and is not there. */
export function placesOf(standing: readonly Standing[], offered: readonly Offered[]): Places {
  const blocks = new Map<string, HomeBlock>(), places: HomePlace[] = [];
  standing.forEach(({ block, title, holds, empty }, index) => {
    if (block.kind === "kept") return;
    const ref = `b${index + 1}`, looks = block.kind === "plugin" ? ["list", "card"] : block.kind === "figure" ? offered.find(({ offer }) => offer.plugin_id === block.plugin_id && offer.block_id === block.block_id)?.looks : undefined;
    const look = block.kind === "plugin" ? block.form && formLook[block.form] : block.kind === "figure" ? block.look : undefined, count = block.kind === "plugin" || block.kind === "platform" ? block.count : undefined;
    blocks.set(ref, block);
    places.push({ ref, name: title, kind: block.kind === "platform" ? block.block : block.kind, stands: !block.hidden && !empty, width: widthOf(block), ...(looks ? { looks: [...looks] } : {}), ...(look ? { look } : {}), ...(count ? { count } : {}), ...(holds ? { holds } : {}), ...(block.kind === "figure" && block.subject ? { about: block.subject } : {}) });
  });
  offered.forEach(({ offer, name, looks, about }, index) => {
    const ref = `o${index + 1}`;
    blocks.set(ref, { id: crypto.randomUUID(), width: 3, kind: "figure", plugin_id: offer.plugin_id, block_id: offer.block_id, ...(about && offer.of ? { subject: { kind: offer.of, id: about.id }, name: about.label } : {}) });
    places.push({ ref, name, kind: "figure", stands: false, width: 3, looks: [...looks], ...(about && offer.of ? { about: { kind: offer.of, id: about.id } } : {}) });
  });
  const stood = new Set(standing.map(({ block }) => block.id));
  return { places, block: ref => blocks.get(ref), stood: id => stood.has(id) };
}

const changedBlock = (block: HomeBlock, { width, look, count }: HomeArrangement["blocks"][number]): HomeBlock => {
  const { hidden: _hidden, width: held, ...rest } = block, wide = width ?? held;
  const next = { ...rest, ...(wide && wide !== 6 ? { width: wide } : {}) } as HomeBlock;
  if (look && next.kind === "figure") next.look = look as PresentationBlockLook;
  if (look && next.kind === "plugin") next.form = look === "card" ? "card" : "row";
  if (count && (next.kind === "plugin" || next.kind === "platform")) next.count = count;
  return next;
};

/** The page as the answer would have it. What it does not name keeps its place, and what the person did since it was asked stays: a block is taken as it is now, and one they removed does not come back. */
export function arrangedBlocks(blocks: readonly HomeBlock[], answer: HomeArrangement, places: Places): HomeBlock[] {
  // Only what the person sees standing there can be put away: the rest would be a change with nothing to show for it.
  const away = new Set(places.places.flatMap(place => place.stands && answer.away.includes(place.ref) ? places.block(place.ref)!.id : []));
  const named = answer.blocks.flatMap(asked => { const then = places.block(asked.ref), block = then && (blocks.find(held => held.id === then.id) ?? (places.stood(then.id) ? undefined : then)); return block ? [changedBlock(block, asked)] : []; }), byId = new Map(named.map(block => [block.id, block]));
  const kept = blocks.map(block => away.has(block.id) ? { ...block, hidden: true as const } : block);
  if (!answer.in_order) return [...kept.map(block => byId.get(block.id) ?? block), ...named.filter(block => !blocks.some(held => held.id === block.id))];
  return [...named, ...kept.filter(block => !byId.has(block.id))];
}

export type ProposedChange = { kind: "added" | "away" | "changed"; id: string } | { kind: "moved"; id: "" };
const plain = (block: HomeBlock) => JSON.stringify({ ...block, hidden: undefined });
const orderOf = (blocks: readonly HomeBlock[], among: ReadonlySet<string>) => blocks.filter(block => among.has(block.id)).map(block => block.id).join("\n");

/** What is different, one thing at a time. */
export function changesBetween(before: readonly HomeBlock[], after: readonly HomeBlock[]): ProposedChange[] {
  const held = new Map(before.map(block => [block.id, block])), changes: ProposedChange[] = after.flatMap((block): ProposedChange[] => {
    const was = held.get(block.id);
    if (!was || was.hidden && !block.hidden) return [{ kind: "added", id: block.id }];
    if (block.hidden && !was.hidden) return [{ kind: "away", id: block.id }];
    return plain(was) === plain(block) ? [] : [{ kind: "changed", id: block.id }];
  });
  // Only what stands before and after can have moved; the rest has a change of its own.
  const both = new Set(after.filter(block => !block.hidden && held.get(block.id) && !held.get(block.id)!.hidden).map(block => block.id));
  if (orderOf(before, both) !== orderOf(after, both)) changes.push({ kind: "moved", id: "" });
  return changes;
}

/** The suggestion without one of its changes. */
export function withoutChange(before: readonly HomeBlock[], after: readonly HomeBlock[], change: ProposedChange): HomeBlock[] {
  const was = before.find(block => block.id === change.id);
  if (change.kind !== "moved") return was ? after.map(block => block.id === change.id ? was : block) : after.filter(block => block.id !== change.id);
  const now = new Map(after.map(block => [block.id, block])), stayed = before.flatMap(block => now.get(block.id) ?? []);
  return [...stayed, ...after.filter(block => !before.some(held => held.id === block.id))];
}

export const proposedLayout = (blocks: HomeBlock[], rows: readonly HomeRowOverride[]): HomeLayout => rows.length ? { blocks, row_overrides: [...rows] } : { blocks };
