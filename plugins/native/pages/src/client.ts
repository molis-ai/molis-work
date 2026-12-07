import { readFileSync } from "node:fs";

const EDITOR = readFileSync(new URL("./pages-editor.js", import.meta.url), "utf8").trim();
const CLIENT = readFileSync(new URL("./pages-client.js", import.meta.url), "utf8").trim();

/**
 * The Pages page's self-contained client bundle, as the workbench mounts it: evaluates the ProseMirror editor
 * kernel (`dist/pages-editor.js`, from `src/editor-browser.ts`), exposes `globalThis.MolisWorkPagesEditor`, and
 * returns the `(host) => …` factory (`dist/pages-client.js`, from `src/browser/factory.ts`).
 */
export const PAGES_CLIENT_FACTORY_SCRIPT = `(() => { const MolisWorkPagesEditor = globalThis.MolisWorkPagesEditor ?? (typeof window !== "undefined" ? window.MolisWorkPagesEditor : undefined) ?? (() => { ${EDITOR}; return MolisWorkPagesEditor; })(); globalThis.MolisWorkPagesEditor = MolisWorkPagesEditor; return ${CLIENT}; })()`;
