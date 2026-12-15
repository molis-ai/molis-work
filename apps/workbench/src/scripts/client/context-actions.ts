import { readFileSync } from "node:fs";
import { CONTEXT_TOOLBAR_CLIENT_SCRIPT } from "@molis-ai/molis-work-design-system";
import { SIDE_FRAME_FROM_SCRIPT } from "./pane-messages.js";

// Keep the original page entry points until the main shell can import the typed factories directly.
const main = readFileSync(new URL("../../../dist/contextual-client.js", import.meta.url), "utf8");
const pane = readFileSync(new URL("../../../dist/contextual-pane-client.js", import.meta.url), "utf8");

export const CONTEXT_ACTIONS_FACTORY_SCRIPT = `(host) => {
${main}
return globalThis.molisContextual.mount(host, (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}), (${SIDE_FRAME_FROM_SCRIPT}));
}`;

export const CONTEXT_PANE_FACTORY_SCRIPT = `(host) => {
${pane}
return contextPane.mount(host, (${CONTEXT_TOOLBAR_CLIENT_SCRIPT}));
}`;
