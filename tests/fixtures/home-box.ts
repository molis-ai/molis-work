import type { openGoalBrowser } from "./goal-browser.js";

type Browser = NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>;
export const BAR = "[data-assistant-island][data-receiver=page] [data-assistant-composer]", BAR_FIELD = `${BAR} .mw-composer__input`;

/** Says something about the home where the person says it: in the workbench's one input, once it is the home's. `to` is who its tag names. */
export async function sayBelow(b: Browser, to: string, words: string): Promise<void> {
  await b.waitFor(`document.querySelector('${BAR} [data-composer-receiver]')?.textContent.includes(${JSON.stringify(to)}) && !document.querySelector('${BAR_FIELD}').readOnly`, 15_000);
  await b.click(BAR_FIELD);
  await b.command("Input.insertText", { text: words }, b.sessionId);
  await b.waitFor(`document.querySelector('${BAR_FIELD}').value === ${JSON.stringify(words)}`);
}
export const sendBelow = (b: Browser): Promise<unknown> => b.click(`${BAR} [data-composer-send]`);
