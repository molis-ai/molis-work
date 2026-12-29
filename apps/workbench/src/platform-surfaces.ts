import { errorCode } from "@molis-ai/molis-work-contracts/platform/action-errors-and-client";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { PLATFORM_SURFACES } from "@molis-ai/molis-work-ui-host";
import { workbenchPlatformText } from "./language-resource.js";

/** Read a platform navigation label from the active UI text context, falling back to the default workbench pack when outside a request scope. */
export function workbenchNavigationLabel(key: string, read: () => string): string {
  try {
    return read();
  } catch (error) {
    if (errorCode(error) === "ui.text_no_context") {
      const value = workbenchPlatformText.pack(workbenchPlatformText.default)?.messages[key];
      return typeof value === "string" ? value : key;
    }
    throw error;
  }
}

/** A platform tab can open from a personal menu or a link without a place in the plugin picker. */
export const PLATFORM_NAVIGATION = PLATFORM_SURFACES.filter(surface => "navigation" in surface).map(surface => ({
  id: surface.id, accepts_objects: surface.accepts_objects, ...surface.navigation,
  search_row: "search_row" in surface ? surface.search_row : undefined,
}));
export const PLATFORM_PICKER = PLATFORM_NAVIGATION.filter(entry => "picker" in entry);

type NavigationId = typeof PLATFORM_NAVIGATION[number]["id"];
const navigation = (id: NavigationId) => PLATFORM_NAVIGATION.find(entry => entry.id === id)!;

export function platformNavigationLabel(id: NavigationId): string {
  const { label } = navigation(id);
  return workbenchNavigationLabel(label.key, () => say.text(label));
}

export const platformPickerHints = () => Object.fromEntries(PLATFORM_PICKER.map(({ id, picker }) => [id, say.text(picker.hint)]));
