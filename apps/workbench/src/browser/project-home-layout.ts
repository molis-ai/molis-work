import { homeBlocks, replaceHomePage } from "@molis-ai/molis-work-contracts/services/home-blocks";
import type { HomeBlock, HomeLayout, HomeLayoutSave, HomeRowOverride } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { rowOverridesOf } from "./home/layout.js";

const proposedLayout = (blocks: HomeBlock[], rows: readonly HomeRowOverride[]): HomeLayout => rows.length ? { blocks, row_overrides: [...rows] } : { blocks };

/** Remember explicit fields as well as the decision. Typing the initial wording again is still a new edit. */
export interface TextChoice { fields?: readonly string[]; copy?: string | null }
type Recovered =
  | { kind: "saved" }
  | { kind: "superseded" }
  | { kind: "save"; value: HomeLayoutSave }
  | { kind: "text"; id: string; position: number; removed: boolean }
  | { kind: "check" };

// Compare the block fields, independent of the order in which the page and store add them.
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function differences(a: HomeBlock, b: HomeBlock): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(key => !same(Reflect.get(a, key), Reflect.get(b, key)));
}

function copyFields(target: HomeBlock, source: HomeBlock, fields: readonly string[]): HomeBlock {
  const next = { ...target };
  for (const key of fields) {
    if (Object.hasOwn(source, key)) Reflect.set(next, key, Reflect.get(source, key));
    else Reflect.deleteProperty(next, key);
  }
  return next;
}

/** The person discarded what was visible at the click. Overlay only later typing on the freshly read page.
 * Keep the original values of those fields for the usual conflict check, including blocks removed in the meantime. */
export function textAfterDiscard(
  before: HomeLayout | null, draft: HomeLayout, latest: HomeLayout | null, plugins: readonly string[], typed: ReadonlyMap<string, TextChoice>,
): { base: HomeLayout; layout: HomeLayout } {
  const original = new Map(homeBlocks(before, plugins).map(block => [block.id, block]));
  const baseline = new Map(homeBlocks(latest, plugins).map(block => [block.id, block]));
  const display = new Map(baseline), order = [...baseline.keys()], rows = rowOverridesOf(latest);
  for (const [index, block] of draft.blocks.entries()) {
    const id = block.id, fields = typed.get(id)?.fields;
    if (block.kind !== "text" || !fields) continue;
    const prior = original.get(id), current = baseline.get(id);
    const old: HomeBlock = prior?.kind === "text" ? prior : { id, kind: "text", body: "" };
    if (!current) {
      order.splice(index, 0, id);
      baseline.set(id, old);
    } else if (prior?.kind === "text" && current.kind === "text") baseline.set(id, copyFields(current, prior, fields));
    else baseline.delete(id);
    display.set(id, copyFields(current?.kind === "text" ? current : old, block, fields));
  }
  return { base: proposedLayout(order.flatMap(id => baseline.get(id) ?? []), rows), layout: proposedLayout(order.map(id => display.get(id)!), rows) };
}

/** Only after an uncertain write. Reapply just what changed in this window to the arrangement now on disk.
 * A receipt lost after the write must not add a second undo step. Never replace another window's words. */
export function recoverLayout(
  before: HomeLayout | null, draft: HomeLayoutSave, latest: HomeLayout | null, plugins: readonly string[], choices: ReadonlyMap<string, TextChoice>,
): Recovered {
  if (draft.replacing) {
    const page = draft.layout.blocks.find(block => block.id === draft.replacing!.block_id);
    const layout = page && replaceHomePage(latest, draft.replacing, page);
    if (!layout) return { kind: "superseded" };
    if (layout === latest) return { kind: "saved" };
    return { kind: "save", value: { layout, pieces: draft.pieces, replacing: draft.replacing } };
  }
  const original = homeBlocks(before, plugins), wanted = homeBlocks(draft.layout, plugins), current = homeBlocks(latest, plugins);
  const was = new Map(original.map(block => [block.id, block])), here = new Map(wanted.map(block => [block.id, block]));
  const merged = new Map(current.map(block => [block.id, block]));
  const oldRows = rowOverridesOf(before), newRows = rowOverridesOf(draft.layout), savedRows = rowOverridesOf(latest);
  const rows = same(oldRows, newRows) ? savedRows : newRows;
  if (!same(rows, savedRows) && !same(oldRows, savedRows)) return { kind: "check" };
  for (const block of original) {
    if (here.has(block.id)) continue;
    const found = merged.get(block.id);
    if (found && differences(block, found).length) return { kind: "check" };
    merged.delete(block.id);
  }
  for (const [index, block] of wanted.entries()) {
    const { id } = block, prior = was.get(id), found = merged.get(id);
    const choice = choices.get(id);
    // A choice is about this draft. A later undo elsewhere cannot turn either decision into an edit of the original.
    if (block.kind === "text" && choice?.copy !== undefined) {
      if (choice.copy) merged.set(choice.copy, { ...block, id: choice.copy });
      continue;
    }
    if (!prior && !found) { merged.set(id, block); continue; }
    if (!prior && found && !differences(found, block).length) continue;
    const edits = prior ? [...new Set([...differences(prior, block), ...(choice?.fields ?? [])])] : [];
    if (prior && !edits.length) continue;
    const competing = !prior || !found || found.kind !== block.kind || edits.some(key => {
      const now = Reflect.get(found, key);
      return !same(now, Reflect.get(prior, key)) && !same(now, Reflect.get(block, key));
    });
    if (!found || competing) {
      if (block.kind !== "text") return { kind: "check" };
      return { kind: "text", id, position: index + 1, removed: !found };
    }
    merged.set(id, copyFields(found, block, edits));
  }
  // Keep unrelated additions, and keep the newer order unless this window moved a block.
  const order = (list: HomeBlock[]) => list.map(block => block.id).filter(id => was.has(id) && here.has(id) && merged.has(id));
  const initial = order(original), local = order(wanted), remote = order(current);
  const moved = !same(local, initial);
  if (moved && !same(remote, initial) && !same(local, remote)) return { kind: "check" };
  // New cells follow their neighbour, including a picture dropped before an existing cell.
  const primary = moved ? wanted : current, other = moved ? current : wanted;
  const blocks = primary.flatMap(block => merged.get(block.id) ?? []);
  const placed = new Set(blocks.map(block => block.id));
  let beforeId: string | undefined;
  for (const { id } of [...other].reverse()) {
    const cell = merged.get(id);
    if (!cell) continue;
    if (!placed.has(id)) {
      const at = beforeId ? blocks.findIndex(item => item.id === beforeId) : -1;
      blocks.splice(at < 0 ? blocks.length : at, 0, cell);
      placed.add(id);
    }
    beforeId = id;
  }
  for (const [id, cell] of merged) if (!placed.has(id)) blocks.push(cell);
  if (same(rows, savedRows) && blocks.length === current.length && blocks.every((block, i) => !differences(block, current[i]!).length)) return { kind: "saved" };
  const ids = new Set(blocks.flatMap(block => block.kind === "piece" ? [block.piece_id] : []));
  const pieces = draft.pieces?.filter(piece => ids.has(piece.piece_id));
  // A mixed draft must keep the person's other edits too. Only save the merge against the version just read.
  const drawing = pieces?.some(piece => piece.content.kind === "page");
  return { kind: "save", value: { layout: proposedLayout(blocks, rows), ...(pieces?.length ? { pieces } : {}), ...(drawing ? { reviewed_layout: latest } : {}) } };
}
