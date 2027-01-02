// Turns a browser test's pages to touch input, or back to a mouse.
//
// A narrow window is not a touch screen: controls grow to 44px only where the pointer is coarse, and a narrow desktop window
// keeps the compact ones. A plugin's page is a frame with a DevTools session of its own, so touch given to the workbench
// alone never reaches it. This sets the workbench and every frame named, and returns once each of them reports the pointer asked for.

type Command = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<unknown>;
interface Page { command: Command; sessionId?: string; waitFor(expression: string, timeout?: number): Promise<unknown> }
interface Frame { frameCommand(method: string, params?: Record<string, unknown>): Promise<unknown>; waitFor(expression: string, timeout?: number): Promise<unknown> }

export async function setTouchInput(page: Page, touch: boolean, ...frames: Frame[]): Promise<void> {
  const input = { enabled: touch, maxTouchPoints: 1 }, settled = `matchMedia("(pointer: coarse)").matches === ${touch}`;
  await page.command("Emulation.setTouchEmulationEnabled", input, page.sessionId);
  for (const frame of frames) await frame.frameCommand("Emulation.setTouchEmulationEnabled", input);
  await Promise.all([page, ...frames].map(target => target.waitFor(settled)));
}
