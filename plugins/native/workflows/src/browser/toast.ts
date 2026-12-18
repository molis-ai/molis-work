import type { WorkflowsPage } from "./page.js";

/**
 * A line on the workbench's own toast queue (UXP-02), not one of the page's: a long name wraps instead of being cut, an undo stays
 * while pointed at, and it never sits over the workbench's other notices. `undo` puts 撤销 on it.
 */
export function toast(page: WorkflowsPage, message: string, undo?: () => void) {
  page.host.showToast(message, undo ? { undo } : undefined);
}
