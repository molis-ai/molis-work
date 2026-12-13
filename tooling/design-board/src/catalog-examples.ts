import { renderContextToolbarExample } from './context-toolbar-example.js';
import { renderInputReceiptsExample } from './input-receipts-example.js';
import { renderInteractionExample } from './interaction-example.js';
import { resolveCatalogSay, type CatalogSay } from './catalog-parts.js';

/**
 * The component board's worked examples, composed here so the board's own module does not grow: the AI
 * interaction parts, the context toolbar, and the receipt under a supplement. `section` is the board's section renderer, so each one joins its index.
 */
export function renderCatalogExamples(
  section: (id: string, read: CatalogSay, body: string) => string,
  say: CatalogSay = resolveCatalogSay(),
): string {
  return section("interaction", say, renderInteractionExample(say))
    + section("context-toolbar", say, renderContextToolbarExample(say))
    + section("input-receipts", say, renderInputReceiptsExample(say));
}
