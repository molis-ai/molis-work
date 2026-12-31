/** The one-line card about the page or the computer of a round (115-4, `surface-card-view.ts`): the button is the shared one, only the line is here. */
export const SURFACE_CARD_STYLES = `
.mw-platform-area.surface-card-area{display:block;padding:0}
.surface-card{display:flex;flex-wrap:wrap;align-items:center;gap:8px 10px;box-sizing:border-box;padding:10px 12px 10px 14px;font-size:13px;line-height:1.5}
.surface-card__mark{display:grid;place-items:center;flex:none;width:18px;height:18px;color:var(--muted)}
.surface-card__mark svg{width:16px;height:16px}
.surface-card>p{flex:1 1 180px;min-width:0;margin:0;overflow-wrap:anywhere}
.surface-card>.mw-btn{flex:none;margin-inline-start:auto}
.surface-card>.surface-card__refused{flex-basis:100%;color:var(--danger);font-size:12px}
@media (pointer:coarse){.surface-card>.mw-btn{min-height:44px}}
`;
