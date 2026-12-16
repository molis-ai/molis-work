import { computerErrors } from "./computer-errors.js";
import type { TreeNode } from "./computer-driver.js";

/** AX sometimes supplies the protected role without the secure flag. Never expose its value or run OCR over it. */
export function secureField(node: TreeNode): boolean {
  return Boolean(node.secure || node.subrole === "AXSecureTextField" || node.role === "AXSecureTextField");
}

const CONTAINERS = new Set(["AXGroup", "AXScrollArea", "AXWindow", "AXToolbar", "AXList", "AXTable", "AXOutline", "AXWebArea"]);

/** A container with no name, value or secure text: indentation already says where its children sit. */
export function isUnnamedContainer(node: TreeNode): boolean {
  return CONTAINERS.has(node.role) && !node.name && !node.value && !node.secure;
}

/** A control the model can be asked to hit: a real frame, enabled, and not a label or a container. */
export function nodeIsClickable(node: TreeNode): boolean {
  const frame = node.frame;
  if (!frame || frame[2] <= 0 || frame[3] <= 0 || node.disabled) return false;
  if (node.role === "AXStaticText" || CONTAINERS.has(node.role)) return false;
  return true;
}

/** Why a window picture would be offered: the tree was cut, or nothing in it can be clicked. A complete tree offers none. */
export function modelImageReason(nodes: readonly TreeNode[], cut: boolean): "truncated" | "no-clickable" | null {
  if (cut) return "truncated";
  if (!nodes.some(nodeIsClickable)) return "no-clickable";
  return null;
}

type NodeTree = { nodes: TreeNode[] };

/**
 * `保存`, `AXButton:保存` (raw AX role), or `~保存` (the name contains it, case-insensitively): resolved on the tree
 * read at injection time. The selector comes from the model, which page text can steer, so it is never compiled into a
 * pattern: a plain substring test stays linear over the whole tree (S-25).
 */
function selector(trimmed: string): (node: TreeNode) => boolean {
  if (trimmed.startsWith("~")) {
    const fragment = trimmed.slice(1).trim().toLowerCase();
    if (!fragment) throw computerErrors.invalid("Empty control name fragment", { key: "workbench.computer.error.name-fragment" });
    return node => (node.name ?? "").toLowerCase().includes(fragment);
  }
  const colon = trimmed.indexOf(":");
  if (colon > 0) {
    const role = trimmed.slice(0, colon).trim();
    const name = trimmed.slice(colon + 1).trim();
    return node => (node.role === role || node.subrole === role) && (node.name ?? "").trim() === name;
  }
  return node => (node.name ?? "").trim() === trimmed;
}

/**
 * The center of node `[index]` in the tree just read, relative to the window's origin. A node can also be named by
 * its name (`保存`), role and name (`AXButton:保存`) or a part of its name (`~保存`); the tree read at injection is the one
 * resolved. A missing or ambiguous node is not clicked at an older coordinate.
 */
export function pointerFromNode(nodeId: string, tree: NodeTree, windowFrame: readonly [number, number, number, number]): { x: number; y: number } {
  const trimmed = nodeId.trim();
  if (!trimmed) throw computerErrors.invalid("Missing control or node", { key: "workbench.computer.error.target-required" });
  const index = Number(/^\[(\d+)\]$/u.exec(trimmed)?.[1] ?? "");
  let node: TreeNode | undefined;
  if (Number.isInteger(index) && index >= 1) node = tree.nodes[index - 1];
  else {
    const match = selector(trimmed);
    const matches = tree.nodes.filter(one => nodeIsClickable(one) && match(one));
    if (matches.length === 0) throw computerErrors.not_found("No matching clickable control", { key: "workbench.computer.error.control-missing", args: { name: trimmed } });
    if (matches.length > 1) throw computerErrors.invalid("Multiple matching clickable controls", { key: "workbench.computer.error.control-ambiguous", args: { name: trimmed, count: matches.length } });
    node = matches[0];
  }
  const frame = node?.frame;
  if (!frame || frame[2] <= 0 || frame[3] <= 0) throw computerErrors.not_found("Control no longer in the window", { key: "workbench.computer.error.control-changed" });
  const [ox, oy] = windowFrame;
  return { x: Math.round(frame[0] - ox + frame[2] / 2), y: Math.round(frame[1] - oy + frame[3] / 2) };
}
