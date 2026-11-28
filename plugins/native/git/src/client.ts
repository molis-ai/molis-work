import GIT_CLIENT_BUNDLE from "./git-client-bundle.js";

/**
 * The Git directory and result panel's client, as the workbench mounts it, and as Coding's bundle takes it for its panel: a factory `(host) => …` that returns
 * what it mounted. Its code is the type-checked TypeScript in `src/browser/` (tsconfig.browser.json), bundled by esbuild when the package builds,
 * wrapped as a factory by the build, and emitted as `dist/git-client-bundle.js`, a module whose default export is the script text
 * (`scripts/client-module.mjs`), so Git imports it rather than reading a file (109-2: no `node:fs` in Git). The already authorized document supplies its words.
 */
export const GIT_CLIENT_FACTORY_SCRIPT: string = GIT_CLIENT_BUNDLE;
