import { outsideWebSessionRequest } from "@molis-ai/molis-work-host-base";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";

/** Autonomous work gets neither the page request nor the action that happened to wake it. */
export function outsideCaller<T>(run: () => T): T {
  return outsidePluginAction(() => outsideWebSessionRequest(run));
}
