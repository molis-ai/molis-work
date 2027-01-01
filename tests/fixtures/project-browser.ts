import type { TestContext } from "node:test";
import { seedBoard } from "./goal-application.js";
import { openGoalBrowser, sharedGoalChrome } from "./goal-browser.js";

const chrome = sharedGoalChrome();
type Options = Omit<NonNullable<Parameters<typeof openGoalBrowser>[6]>, "chrome">;

/** A fresh Home, project and browser context per call. Only Chrome is shared within the test file. */
export function openProject(t: TestContext, completion?: Parameters<typeof openGoalBrowser>[3], options?: Options) {
  return openGoalBrowser(t, "user", seedBoard, completion, undefined, undefined, { ...options, chrome });
}
