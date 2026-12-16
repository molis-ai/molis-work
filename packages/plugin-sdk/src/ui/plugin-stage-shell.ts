import { escapeHtml } from "./html.js";

/**
 * Host-owned plugin stage chrome. Plugins fill the list and workspace; they
 * do not invent a second shell.
 */
export function renderPluginStageShell(input: {
  surface: string;
  label: string;
  dataset: string;
  extraAttrs?: string;
  body: string;
}): string {
  const extra = input.extraAttrs ? ` ${input.extraAttrs}` : "";
  return `<section class="desktop-work-surface plugin-stage-shell" data-work-surface="${escapeHtml(input.surface)}" data-work-surface-label="${escapeHtml(input.label)}" hidden data-${escapeHtml(input.dataset)}="workbench" data-${escapeHtml(input.dataset)}-stage-shell data-expanded="false"${extra}>${input.body}</section>`;
}

/** Fill the frame's existing root once. The template belongs to this page. Escape any data inserted into it. */
export function mountPluginStage(root: HTMLElement, input: { label: string; dataset: string; body: string }): void {
  root.dataset.workSurfaceLabel = input.label;
  root.setAttribute("data-" + input.dataset, "workbench");
  root.setAttribute("data-" + input.dataset + "-stage-shell", "");
  root.dataset.expanded = "false";
  root.innerHTML = input.body;
}
