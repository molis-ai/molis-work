/**
 * The desktop app's own window, for browser tests: the same mark the app's Tauri `initialization_script` puts into the main
 * window before any page script runs (`NATIVE_WINDOW_MARK`, apps/desktop/adapters/tauri/src/main.rs). Addresses carry no desktop
 * flag; a page is the desktop's only because its window says so.
 */
export const NATIVE_WINDOW_MARK = 'globalThis.molisWorkNativeDesktop=true;if(document.documentElement)document.documentElement.dataset.nativeDesktop="true";';

type Command = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>;

/** From the next navigation on, this page session is the desktop app's window. */
export async function markNativeWindow(command: Command, sessionId?: string): Promise<void> {
  await command("Page.addScriptToEvaluateOnNewDocument", { source: NATIVE_WINDOW_MARK }, sessionId);
}
