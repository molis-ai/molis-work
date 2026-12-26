/** The Markdown parser `/rich-text` and `/visible-text` read with. The build puts it into this file (`tooling/bundle-parsers.mjs`): a plugin that uses them installs nothing for it. */
export { compile, micromark, parse, postprocess, preprocess } from "micromark";
export { gfm, gfmHtml } from "micromark-extension-gfm";
