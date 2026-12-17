/** The search palette's content results: scope switch, status line, snippets and "more" (specs/archive/system-search §9). */
export const GLOBAL_SEARCH_CONTENT_STYLES = `
  .global-search-scopes { padding: 8px 12px 0; }
  .global-search-scopes[hidden] { display: none; }
  .global-search-scope[hidden] { display: none; }
  .global-search-hit.is-content { align-items: flex-start; }
  .global-search-hit-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1; }
  .global-search-hit-main .global-search-hit-title { flex: none; }
  .global-search-hit-snippet { font-size: 12px; line-height: 1.45; color: var(--muted); overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
  .global-search-hit-snippet mark { background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; border-radius: 2px; padding: 0 1px; }
  .global-search-more { display: block; margin: 4px auto 8px; font-size: 12px; }
  .global-search-ask { display: block; margin: -8px 12px 12px; font-size: 13px; }
`;
