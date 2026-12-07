/**
 * Syntax highlighting token colours derived from the active theme's CSS tokens,
 * shared by both the workbench shell (Assistant code blocks) and framed plugins (plugin-base sheet).
 */
export const CODE_TOKEN_STYLES = `
.tok-comment { color:var(--faint); font-style:italic; }
.tok-string { color:var(--green); }
.tok-number { color:var(--amber); }
.tok-keyword { color:var(--blue-dark,var(--blue)); font-weight:500; }
.tok-type { color:color-mix(in srgb,var(--green) 55%,var(--blue)); }
.tok-function { color:var(--blue); }
.tok-property { color:color-mix(in srgb,var(--blue) 70%,var(--ink)); }
.tok-operator { color:var(--muted); }
.tok-tag { color:var(--blue-dark,var(--blue)); }
.tok-attribute { color:var(--amber); }
.tok-inserted { color:var(--green); }
.tok-deleted { color:var(--red,#c0392b); }
.tok-meta { color:var(--muted); }
`;
