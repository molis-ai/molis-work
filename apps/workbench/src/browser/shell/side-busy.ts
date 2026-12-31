/** The mark on a side tool's button while something goes on there that the panel need not be open for. */
export function markSideBusy(key: string, status: "running" | "attention" | null, tool = document.querySelector<HTMLElement>(`[data-side-tools] [data-side-tool="${CSS.escape(key)}"]`)): void {
  if (!tool) return;
  let ring = tool.querySelector<HTMLElement>(".side-busy-mark");
  if (!status) return ring?.remove();
  if (!ring) {
    ring = document.createElement("i");
    ring.className = "side-busy-mark";
    tool.append(ring);
  }
  ring.dataset.mwState = status === "attention" ? "answer" : "running";
}
