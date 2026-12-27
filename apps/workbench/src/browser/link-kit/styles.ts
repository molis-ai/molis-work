/** Only the Work-owned launcher, frame and confirmation UI. The canvas uses Kit styles in its own document. */
export const sheet = `
.mw-link-dialog{box-sizing:border-box;color:var(--ink);background:var(--paper);box-shadow:var(--lift-3);border:0;border-radius:var(--r-sheet);padding:18px;width:min(450px,calc(100vw - 24px));max-height:calc(100dvh - 24px);max-width:none;overscroll-behavior:contain}
.mw-link-dialog::backdrop{background:var(--scrim)}
.mw-link-dialog>header,.mw-link-dialog footer{display:flex;align-items:center;gap:8px}
.mw-link-dialog>header{margin-block-end:12px}
.mw-link-dialog h2{font-size:16px;line-height:1.35;font-weight:var(--weight-title);margin:0 auto 0 4px}
.mw-link-dialog .mw-menu__item{display:flex;gap:16px;width:100%;padding:12px;min-height:52px;text-align:start;white-space:normal}
.mw-link-dialog .mw-menu__item>svg{height:20px;width:20px;flex:none}
.mw-link-dialog .mw-menu__item>span{display:block;min-width:0}
.mw-link-dialog .mw-menu__item small{display:block;color:var(--muted);font-size:12px;margin-block-start:4px;line-height:1.5}
.mw-link-dialog p{color:var(--muted);line-height:1.55;overflow-wrap:anywhere;margin:8px 4px}
.mw-link-dialog footer{justify-content:flex-end;flex-wrap:wrap;margin-block-start:16px}
.mw-link-dialog blockquote{margin:0;padding:12px;max-height:40dvh;overflow:auto;overflow-wrap:anywhere;white-space:pre-wrap;background:var(--surface-soft);border-radius:var(--r-row)}
.mw-link-dialog .mw-link-status{margin:12px 4px 0;font-size:12px;line-height:1.45}
.mw-link-dialog .mw-link-status:empty{display:none}
.mw-link-dialog.mw-link-board[open]{display:grid;grid-template-rows:auto minmax(0,1fr) auto;width:min(1600px,calc(100vw - 24px));height:calc(100dvh - 24px);padding:12px}
.mw-link-board iframe,.mw-link-canvas{display:block;width:100%;height:100%;border:0}
.mw-link-board .mw-link-canvas{overflow:hidden;border-radius:var(--r-row)}
@media(max-width:600px){.mw-link-dialog.mw-link-board[open]{width:100vw;height:100dvh;max-height:100dvh;padding:8px;border-radius:0}.mw-link-dialog>header{flex-wrap:wrap;gap:4px;margin-block-end:8px}.mw-link-dialog h2{font-size:14px}}
@media(pointer:coarse){.mw-link-dialog .mw-btn{min-height:44px}}
`;
