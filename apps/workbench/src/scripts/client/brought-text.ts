import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * Text brought to the Assistant (a page's message, a text file on the composer): one rule for every way in. Within `max` UTF-16
 * units (the Host counts units too) it goes as it is; a longer one keeps its beginning, cut on a whole character by the SDK's one
 * cut, and its title says so, so nothing is left out in silence. `more` says the text given is already only a beginning (a file read
 * in part). Sent as page script: `(title, text, max, more) => { title, text }`.
 */
export const BROUGHT_TEXT_SCRIPT = String.raw`((cut) => (title, text, max, more) => text.length <= max && !more ? { title, text }
    : { title: globalThis.t.text("workbench.brought-text.beginning-only", { title: cut(title, 180) }), text: cut(text, max) })(${cutHead})`;
