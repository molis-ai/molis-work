import type { TranslationSnapshot } from "../../tooling/translation-check/src/index.js";
export { checkPluginTranslations, repositoryProblems, scanFile, scanTree, summarise, isProductSource } from "../../tooling/translation-check/src/index.js";
export declare function workingTreeSnapshot(root: string): TranslationSnapshot;
