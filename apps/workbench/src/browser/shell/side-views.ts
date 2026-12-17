/**
 * The views the page offers on its right side, as the server drew them: a tool in the bottom bar and a block in the column, one
 * pair per view. A plugin added or taken out in place brings the next page; its pairs join or leave here, and no block that is
 * already on the page is replaced, so nothing open loses its document.
 */
export function createSideViews(tools: HTMLElement, panel: HTMLElement) {
  const toolsIn = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>("[data-side-tool]")];
  const blockIn = (root: ParentNode, key: string) =>
    [...root.querySelectorAll<HTMLElement>("[data-side-block]")].find((node) => node.dataset.sideBlock === key);
  const all = () => toolsIn(tools);
  const tool = (key: string) => all().find((node) => node.dataset.sideTool === key);
  return {
    all,
    tool,
    block: (key: string) => blockIn(panel, key),
    adopt(next: Document) {
      const offered = toolsIn(next);
      for (const live of all()) {
        if (!live.dataset.sidePlugin || offered.some((node) => node.dataset.sideTool === live.dataset.sideTool)) continue;
        blockIn(panel, live.dataset.sideTool!)?.remove();
        live.remove();
      }
      offered.forEach((node, index) => {
        const key = node.dataset.sideTool!;
        if (tool(key)) return;
        const after = offered.slice(index + 1).map((other) => tool(other.dataset.sideTool!)).find(Boolean);
        tools.insertBefore(document.importNode(node, true), after ?? tools.querySelector("[data-side-more]"));
        const block = blockIn(next, key);
        if (block) {
          blockIn(panel, key)?.remove();
          panel.append(document.importNode(block, true));
        }
      });
    },
  };
}
