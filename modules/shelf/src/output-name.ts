/** `报价.pdf` + 「摘要」 → `报价-摘要.md`, shared by backend job steps and the browser confirmation sheet. */
export function shortcutOutputName(sourceName: string, actionName: string): string {
  const base = String(sourceName || "").replace(/\.[^.]+$/u, "") || "output";
  const action = String(actionName || "").replace(/[\\/:*?"<>|]/gu, "").trim() || "动作";
  return `${base}-${action}.md`;
}
