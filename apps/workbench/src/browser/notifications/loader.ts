import { settingsPath } from "../settings/assets.js";

type Program = typeof import("./entry.js");
let loading: Promise<Program> | undefined;

/** The list, the banner and 以后再说: one program, fetched the first time any of them is needed. A download that failed is tried again the next time. */
export const loadNotifications = (): Promise<Program> => loading ??= (import(settingsPath("notices")) as Promise<Program>).catch(() => {
  loading = undefined;
  throw new Error(globalThis.t.text("workbench.settings-directory.try-again-moment"));
});
