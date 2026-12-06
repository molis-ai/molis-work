/**
 * A project's 「目录」 (src/project-directories-section.ts), on the settings page and in the workbench's settings. A folder is one
 * row of this page's own (a setting row's height, padding and line, and nothing else of it) that never wraps: glyph, name with its marks,
 * the whole path cut at the end (its title holds it all), and its read-write switch and buttons on the right; narrow, they go under the
 * words. What a folder stands in for is a quiet line under it.
 */
export const PROJECT_DIRECTORIES_STYLES = `
  .project-directory {
    display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; align-items: center; gap: 4px 12px;
    min-width: 0; min-height: 60px; margin: 0; padding: 12px 0; border-bottom: 1px solid var(--line); box-sizing: border-box;
  }
  .project-directory__glyph { display: grid; place-items: center; align-self: start; height: 22px; color: var(--ink-soft); }
  .project-directory__glyph svg { width: 16px; height: 16px; }
  .project-directory__copy { display: grid; gap: 4px; min-width: 0; color: var(--ink); }
  .project-directory__head { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; font-weight: var(--weight-control, 500); line-height: 1.4; }
  .project-directory__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-directory__roles { display: inline-flex; flex: none; gap: 4px; }
  .project-directory__path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 12px/1.5 var(--font-mono); color: var(--muted); }
  .project-directory__note { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .project-directory__note > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-directory__note svg { flex: none; width: 14px; height: 14px; }
  .project-directory__note.is-warning { color: var(--amber); }
  .project-directory__acts { display: flex; align-items: center; justify-content: flex-end; gap: 8px; max-width: 100%; }
  .project-directory__acts .mw-check-row { flex: none; font-size: 13px; white-space: nowrap; }
  .project-directory-link { display: grid; grid-template-columns: 16px minmax(0, 1fr) auto; align-items: center; gap: 8px; margin: -4px 0 0 32px; padding: 0 0 12px; border-bottom: 1px solid var(--line); color: var(--muted); font-size: 13px; }
  .project-directory:has(+ .project-directory-link) { border-bottom: 0; }
  .project-directory-link > svg { width: 14px; height: 14px; color: var(--ink-soft); }
  .project-directory-link__copy { display: grid; min-width: 0; }
  .project-directory-link__copy > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .project-directory-link__copy > span { color: var(--ink); }
  .project-directory-link__copy > small { font-size: 12px; }
  .project-directory-link__acts { display: inline-flex; gap: 4px; }
  .project-directories-add input { width: 240px; min-width: 0; }
  .project-directories :is(.project-directory__acts, .mw-setting-row__control) .mw-btn { white-space: nowrap; }
  .project-directories [data-directories-default] .project-directory__path { display: block; max-width: 100%; }
  /* POLISH-29: a status line with nothing to say takes no room, so the sections keep their 32px apart. */
  .project-directories__status { margin: 8px 0 0; color: var(--muted); font-size: 13px; line-height: 20px; }
  .project-directories__status:empty { display: none; }
  .project-directories__status[data-tone=error] { color: var(--red); }
  @media (max-width: 760px) {
    .project-directory { grid-template-columns: 20px minmax(0, 1fr); }
    .project-directory__acts { grid-column: 2; justify-content: flex-start; }
    .project-directory-link { grid-template-columns: 16px minmax(0, 1fr); margin-left: 0; }
    .project-directory-link__acts { grid-column: 2; }
    .project-directories-add input { width: auto; flex: 1; }
    .project-directories-add .mw-setting-row__control { flex: 1 1 100%; flex-wrap: nowrap; }
  }
`;
