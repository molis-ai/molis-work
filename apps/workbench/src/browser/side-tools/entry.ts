import { mountBrowser } from "./browser/entry.js";
import { mountComputer } from "./computer/entry.js";

// Keep both entries in one bundle. Each mount creates the state and subscriptions for its own panel.
export const sideTools = {
  mountBrowser,
  mountComputer,
  mountBoth() {
    mountBrowser();
    mountComputer();
  },
};
