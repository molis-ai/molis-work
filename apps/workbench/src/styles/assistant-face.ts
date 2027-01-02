/** The Assistant's face takes the size of the mark it stands for (`renderAssistantFace`). */
export const ASSISTANT_FACE_STYLES = `
  .mw-assistant-face {
    display: inline-grid; place-items: center; flex: none; inline-size: 1.4em; block-size: 1.4em;
    & > svg { stroke: none; padding: 0; background: none; }
    & > :is(svg, img) { display: block; inline-size: 100%; block-size: 100%; }
    & > img { object-fit: cover; border-radius: 50%; }
  }
`;
