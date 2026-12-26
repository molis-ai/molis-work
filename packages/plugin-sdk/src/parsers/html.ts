/** What cleans HTML outside a page. The build puts it into this file (`tooling/bundle-parsers.mjs`): a plugin that uses `/rich-text` installs nothing for it. */
export { default as sanitizeHtml } from "sanitize-html";
