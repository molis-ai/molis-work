import { accountCachePrefix, pageSessionScope } from "../../account-cache-key.js";

/** The directory resizer and first paint use the same bounds. */
export function directoryWidth(
  value: unknown,
  viewportWidth: number,
  immersive: boolean,
): { minimum: number; maximum: number; width: number } {
  const minimum = immersive ? 200 : 260;
  const maximum = immersive ? Math.min(520, viewportWidth - 360) : Math.min(520, Math.max(320, viewportWidth * 0.48));
  return { minimum, maximum, width: Math.round(Math.min(maximum, Math.max(minimum, Number(value) || 240))) };
}

export function restoreWidth(projectId: string, collection: string) {
  if (matchMedia("(max-width:600px)").matches) return;
  try {
    const scope = pageSessionScope(document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content);
    const key = (scope ? accountCachePrefix(scope) : "") + "molis-work-ui:" + projectId;
    const raw = sessionStorage.getItem(key + ":" + collection) || (collection === "current" ? sessionStorage.getItem(key) : null);
    if (!raw) return;
    const value = JSON.parse(raw)?.treeWidth;
    if (!value || !Number.isFinite(Number(value))) return;
    const { width } = directoryWidth(value, innerWidth, true);
    const style = document.createElement("style");
    style.textContent = "body.immersive-workbench .immersive-workspace[data-workspace]{--tree-width:" + width + "px}";
    document.head.append(style);
  } catch {
    /* Unreadable preferences follow the normal restore path. */
  }
}
