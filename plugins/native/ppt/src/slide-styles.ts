/** A single 16:9 drawing in the editor, filmstrip, player and print document. Visual boxes come from slideBoxes. */
export const SLIDE_STYLES = `
  :is(.ppt-thumb, .ppt-card, .ppt-present-slide) {
    box-sizing: border-box; display: block; position: relative; container-type: inline-size; aspect-ratio: 16 / 9; overflow: hidden;
    text-align: start; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", sans-serif;
    &:lang(ja) { font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Yu Gothic UI", "Meiryo", "Noto Sans JP", sans-serif; }
    > :is(h2, ul, p) {
      box-sizing: border-box; position: absolute; left: 6.875%; width: 86.25%; overflow: hidden; margin: 0; padding: 0;
      white-space: pre-wrap; overflow-wrap: anywhere; line-break: strict; text-align: start;
    }
    > h2 { top: 8.3%; height: 16%; font-size: 4.65cqi; line-height: 1.28; letter-spacing: .012em; color: var(--ppt-accent); font-weight: 680; }
    &::after { content: ""; position: absolute; top: 23%; left: 6.875%; width: 5.3%; height: .65%; background: var(--ppt-accent); }
    > :is(ul, p) {
      top: 26.667%; height: 63.333%; display: flex; flex-direction: column; justify-content: safe center; gap: 2.2cqi;
      font-size: 2.34cqi; line-height: 1.6; font-weight: 440;
    }
    > ul > li { list-style: none; padding-inline-start: 2.35cqi; position: relative; flex: none; }
    > ul > li::before { content: ""; position: absolute; top: .66em; inset-inline-start: .06em; width: .34em; height: .34em; border-radius: 50%; background: var(--ppt-accent); }
  }
  .ppt-placed { position: absolute; margin: 0; overflow: hidden; }
  .ppt-picture { object-fit: contain; }
  .ppt-chart svg { display: block; width: 100%; height: 100%; font-family: inherit; }
`;
