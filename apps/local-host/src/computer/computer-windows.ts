import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The app's Window menu, when it has one (specs/computer-use §9, CU-G09). macOS lists the app's open windows there;
 * choosing one with the existing typed `menu` action makes it the window the next look reads. Only titles that match
 * the app's own windows are offered, so commands such as Minimize are not mistaken for another window.
 */
type Helper = { call<T>(op: string, payload?: Record<string, unknown>): Promise<T> };

// R8 third-party format fallback: macOS AX often exposes only a localized menu title. Window titles must also match this app’s window list.
const WINDOW_MENU = /^(window|窗口|ウインドウ)$/iu;

export async function windowMenuHint(helper: Helper, pid: number, menus: readonly string[], windows: readonly string[]): Promise<string> {
  const menu = menus.find(title => WINDOW_MENU.test(title.trim()));
  const titles = new Set(windows.map(title => title.trim()).filter(title => title.length > 0));
  if (!menu || titles.size < 2) return "";
  const opened = await helper.call<{ items?: readonly { title?: string; enabled?: boolean }[] }>("observe.menus", { pid, path: [menu] }).catch(() => null);
  const items = (opened?.items ?? [])
    .filter((item): item is { title: string; enabled?: boolean } => item.enabled !== false && Boolean(item.title && titles.has(item.title)));
  if (items.length === 0) return "";
  // The menu path is matched exactly, so a window title in the example must not be shortened.
  const named = items.map(item => item.title);
  return "\n\n" + uiText.text("workbench.computer-record.windows", {
    menu, names: named.join(uiText.text("common.list.separator")), example: JSON.stringify([menu, named[0]]),
  });
}
