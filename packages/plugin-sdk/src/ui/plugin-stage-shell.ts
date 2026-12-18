/** Fill the frame's existing root once. The template belongs to this page. Escape any data inserted into it. */
export function mountPluginStage(root: HTMLElement, input: { label: string; dataset: string; body: string }): void {
  root.dataset.workSurfaceLabel = input.label;
  root.setAttribute("data-" + input.dataset, "workbench");
  root.setAttribute("data-" + input.dataset + "-stage-shell", "");
  root.dataset.expanded = "false";
  root.innerHTML = input.body;
}
