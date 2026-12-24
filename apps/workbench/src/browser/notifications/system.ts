/**
 * Whether the system shows the person's banners (125-3b). `on`: it does, so no window does; it is also what keeps quiet while Do Not Disturb is
 * on, which no page can see. `off`: the person turned the app off in System Settings. `unasked`: they were never asked. `waiting`: they were
 * and have not answered. `none`: it takes none.
 */
export type SystemDelivery = "on" | "off" | "unasked" | "waiting" | "none";

declare global {
  /** Only in the desktop app's own window (`apps/desktop/src/shell.ts`). */
  var molisWorkSystemNotices: {
    state(): Promise<SystemDelivery>;
    /** Has the system show its fixed sample, and answers what it was before; asks the person first when they were never asked. */
    sample(): Promise<SystemDelivery>;
    openSettings(): Promise<void>;
    /** The notification the person pressed outside the app, once. */
    pressed(): Promise<string | null>;
    onPressed(listener: () => void): Promise<() => void>;
  } | undefined;
}

/** In a browser, and when the shell does not answer, the windows show their own banners. */
export const systemDelivery = (ask: "state" | "sample" = "state"): Promise<SystemDelivery> => globalThis.molisWorkSystemNotices?.[ask]().catch(() => "none" as const) ?? Promise.resolve("none");
