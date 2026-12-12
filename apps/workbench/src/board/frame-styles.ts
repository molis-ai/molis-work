// The workbench normally owns the whole viewport. In a catalog iframe a vertical
// gesture at either edge should continue into the board, even over an empty list.
export const CATALOG_FRAME_SCROLL = `
  html:root:has(> body.immersive-workbench),
  html:root body.immersive-workbench,
  html:root body.immersive-workbench :is(.assistant-thread, .info-pane, .info-details-body, .work-lists-body),
  .mw-cond-plugin[data-place=column] > .mw-cond-plugin__body > * {
    overscroll-behavior-y: auto;
  }
`;
