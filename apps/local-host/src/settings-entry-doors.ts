import { webEntryDoor } from "./web-entry-actions.js";

/**
 * The Host settings pages' own doors (S-77, S-94): each is a `webEntryDoor`, so a credential one issued is good for its own handlers only,
 * for the person, with the project its request named, and only while that request lasts. Each route builds the person's caller and calls
 * through `enter`.
 */

const homeSettingsOnly = () => "插件授权仅接受本人在「设置」中操作";

/** The Home settings' agreements (S-77): listing, taking back and agreeing to a default source. No project. */
export const pluginConsentSettingsDoor = webEntryDoor<null>("settings:plugin-consents", homeSettingsOnly);

/** The project settings' door for taking a plugin installed in that project off or repairing it (S-94, BL-915), and for removing a Skill of one's own. */
export const pluginPermissionSettingsDoor = webEntryDoor<null>("settings:plugin-permissions", () => "卸载或恢复插件仅接受本人在「项目设置」中操作");

/** The Host settings' list of the plugins that run as the Home's own instance (BL-700, S-94). No project. */
export const homePluginPermissionSettingsDoor = webEntryDoor<null>("settings:home-plugin-permissions", homeSettingsOnly);
