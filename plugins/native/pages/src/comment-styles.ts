/** The outer block already supplies a title, close button and sheet. The plugin owns the inset and scroll area. */
export const PAGES_COMMENT_STYLES = `
  .pages-comments {
    container: page-comments / size;
    box-sizing: border-box; width: 100%; height: 100dvh; min-width: 0;
    display: flex; flex-direction: column; overflow: auto;
    color: var(--ink); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere;
    [hidden] { display: none !important; }
    :is(p, h2, figure, blockquote) { margin: 0; }
    .pages-comment-context { display: contents; }
    .pages-comment-context > header { flex: none; display: grid; gap: 12px; padding: 4px 18px 10px; }
    .pages-comment-document {
      display: flex; align-items: center; gap: 7px; min-width: 0; color: var(--ink-soft);
      svg { width: 15px; height: 15px; flex: none; color: var(--muted); }
      h2 { font: inherit; font-weight: var(--weight-control); white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
    }
    .mw-toggle-group { display: flex; min-width: 0; }
    .mw-toggle-group > button { flex: 1 1 0; min-width: 0; font-family: inherit; cursor: pointer; }
    :is([data-comment-discussion], [data-comment-notes]) {
      flex: 1 1 0; min-height: 86px; overflow: auto; padding: 0 18px 12px;
    }
    [data-comment-start] { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 8px; }
    [data-comment-start][data-empty=true], [data-comment-notes]:has(> .pages-comment-empty) {
      min-height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 10px;
    }
    [data-comment-notes]:has(> .pages-comment-empty) { min-height: 86px; }
    [data-comment-start]:not([data-empty=true]) .pages-comment-empty { display: none; }
    .pages-comment-empty {
      display: grid; gap: 5px; justify-items: center; text-align: center;
      max-width: 18em; padding-top: 8px; color: var(--muted); font-size: 12px; line-height: 1.65;
      > svg { width: 25px; height: 25px; margin-bottom: 7px; stroke-width: 1.6; }
      strong { color: var(--ink); font-size: 14px; font-weight: var(--weight-title); }
    }
    .mw-btn--link { min-height: 28px; font-size: 12px; gap: 4px; white-space: normal; }
    [data-comment-new] { margin-inline-start: auto; }
    [data-empty=true] [data-comment-new] { margin: 0; }
    [data-comment-picker] {
      min-width: 0; max-width: 100%;
      summary {
        display: flex; align-items: center; gap: 6px; width: fit-content; min-height: 28px;
        color: var(--ink-soft); font-size: 12px; font-weight: var(--weight-control); cursor: pointer;
        svg { width: 13px; height: 13px; }
        &::-webkit-details-marker { display: none; }
      }
      &[open] { flex-basis: 100%; }
      &[open] summary svg { transform: rotate(180deg); }
      nav { display: grid; gap: 2px; padding-block: 4px; }
      nav .mw-btn {
        justify-content: flex-start; display: block; padding: 6px 10px; min-width: 0; text-align: start;
        text-overflow: ellipsis; overflow: hidden; white-space: nowrap; color: var(--ink-soft);
        &:hover { background: var(--nav-hover); text-decoration: none; }
        &[aria-current="true"] { color: var(--ink); background: var(--nav-active); }
      }
    }
    [data-comment-anchor], [data-comment-notes] label > span, article blockquote {
      display: block; padding-inline-start: 10px; border-inline-start: 2px solid var(--line-strong);
      color: var(--muted); font-size: 12px; line-height: 1.55;
    }
    [data-comment-quote], [data-comment-notes] label > span { white-space: pre-wrap; }
    [data-comment-anchor] {
      margin: 10px 0 6px; border-color: var(--accent);
      blockquote { max-height: 7.75em; overflow: auto; color: var(--ink-soft); }
      figcaption:has(> :not([hidden])) { margin-top: 4px; }
    }
    [data-comment-messages] { color: var(--muted); }
    [data-comment-messages] article {
      padding: 12px 0; color: var(--ink);
      header { display: flex; align-items: center; gap: 8px; font-size: 12px; }
      time { flex: 1; color: var(--muted); font-size: 11px; }
      blockquote { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin: 4px 0; }
      p { white-space: pre-wrap; line-height: 1.65; }
    }
    article + article { border-top: 1px solid var(--line); }
    [data-comment-run]:not(:empty), [data-comment-scope], [data-comment-unsaved], [data-comment-failure] {
      color: var(--muted); font-size: 12px; padding-bottom: 8px;
    }
    [data-comment-failure] { margin: 0 18px; color: var(--red); }
    [data-comment-form] { flex: none; padding: 6px 16px 16px; }
    :is([data-comment-scope], [data-comment-unsaved]) { flex: none; margin-inline: 16px; }
    [data-comment-discussion][hidden] ~ :is([data-comment-scope], [data-comment-unsaved]) { display: none; }
    [data-comment-unsaved] { display: flex; align-items: center; gap: 6px; }
    .pages-comment-composer {
      background: var(--paper); border-radius: var(--r-composer); box-shadow: var(--lift-2);
      padding: 10px 9px 8px;
      &:has([data-comment-draft]:focus) { outline: var(--focus-stroke); }
      [data-comment-draft] {
        display: block; width: 100%; box-sizing: border-box; min-height: 3.2em; max-height: min(26cqh, 13em);
        padding: 0 4px; background: transparent;
        font: inherit; line-height: 1.6; color: inherit; border: 0;
        /* The whole composer carries the focus ring. */
        &:focus { outline: none; box-shadow: none; background: transparent; }
        &::placeholder { color: var(--muted); }
      }
      [data-comment-replying] {
        display: flex; align-items: center; gap: 6px; margin-bottom: 6px; padding-inline-start: 8px;
        background: var(--surface-soft); border-radius: var(--r-control); color: var(--ink-soft); font-size: 12px;
        strong { flex: none; font-weight: var(--weight-control); }
        span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        button { width: 28px; height: 28px; min-height: 28px; }
      }
      footer { display: flex; gap: 6px; align-items: center; margin-top: 6px; }
      [data-comment-ai] {
        flex: none; padding: 0 7px; color: var(--ink-soft); white-space: nowrap;
        &:hover { background: var(--nav-hover); text-decoration: none; }
        &[aria-pressed=true] { color: var(--accent); background: var(--nav-active); }
      }
      [data-comment-shortcut] { flex: 1; color: var(--muted); text-align: end; font-size: 11px; }
      [data-comment-send] { margin-inline-start: auto; border-radius: 50%; width: 32px; height: 32px; min-height: 32px; min-width: 32px; padding: 0; }
    }
    [data-comment-notes] article {
      padding: 12px 0;
      label { display: grid; gap: 10px; }
      textarea { width: 100%; min-height: 4.6em; --fit-max: 16em; font-size: 13px; line-height: 1.6; }
      footer { display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
      .mw-btn { font-size: 12px; min-height: 30px; }
    }
  }
  @container page-comments (width < 300px) {
    .pages-comments :is(.pages-comment-context > header, [data-comment-discussion], [data-comment-notes], [data-comment-form]) { padding-inline: 12px; }
    .pages-comments [data-comment-shortcut]:not([data-waiting=true]) { display: none; }
  }
  @container page-comments (height < 360px) {
    .pages-comments {
      .pages-comment-context > header { gap: 6px; padding-block: 0 5px; }
      .pages-comment-empty > svg { display: none; }
      [data-comment-discussion], [data-comment-notes] { min-height: 44px; padding-bottom: 4px; }
      [data-comment-form] { padding-block: 4px 10px; }
      .pages-comment-composer [data-comment-draft] { min-height: 1.6em; }
    }
  }
  /* On failure keep the draft and recovery visible together. Let the heading scroll
     with the thread instead of pushing the editor below a short stacked panel. */
  @container page-comments (height < 360px) {
    .pages-comments:has(:is([data-comment-failure], [data-comment-scope]):not([hidden])):has([data-comment-form]:not([hidden])) {
      .pages-comment-context { display: block; flex: 1 1 0; min-height: 44px; overflow: auto; }
      [data-comment-failure] { flex: none; margin-inline: 12px; padding: 0; max-height: max(44px, 28cqh); overflow: auto; }
      [data-comment-error] { display: flex; align-items: center; gap: 6px; }
      .mw-failure-actions { flex: none; max-width: 50%; margin-top: 0; }
    }
  }
  /* A stacked panel can leave only 184px below the workbench title. Keep sending within reach. */
  @container page-comments (height < 300px) {
    .pages-comments {
      .pages-comment-context > header { grid-template-columns: minmax(0, 1fr) auto; align-items: center; }
      .pages-comment-document svg, .pages-comment-empty p { display: none; }
      .mw-toggle-group > button { padding-inline: 7px; flex: auto; }
      [data-comment-anchor] { display: flex; align-items: start; gap: 6px; margin-block: 5px; }
      [data-comment-anchor] figcaption { flex: none; max-width: 40%; }
      [data-comment-scope] { padding-bottom: 4px; }
      .pages-comment-composer {
        display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; padding: 4px 5px 4px 8px;
        [data-comment-replying] { grid-column: 1 / -1; }
        [data-comment-draft] { max-height: 2lh; }
        footer { margin-top: 0; gap: 3px; }
        [data-comment-shortcut]:not([data-waiting=true]) { display: none; }
      }
    }
  }
  @media (pointer: coarse) {
    .pages-comments[data-pages-comments] :is(button, summary, [data-comment-unsaved], [data-comment-replying] button) { min-height: 44px; min-width: 44px; }
    .pages-comments .pages-comment-composer [data-comment-send] { min-height: 44px; height: 44px; width: 44px; }
    .pages-comments[data-pages-comments] textarea[data-fit] { font-size: 16px; min-height: 44px; }
    /* Four touch rows fit in the shortest stack: mode, recovery, reply and send.
       Spend the remaining height on the thread, keeping each target at 44px. */
    @container page-comments (height < 230px) {
      .pages-comments:has([data-comment-replying]:not([hidden])) {
        .pages-comment-context { display: block; flex: 1 1 0; min-height: 44px; overflow: auto; }
        .mw-toggle-group, .pages-comment-composer { padding-block: 0; }
        [data-comment-form] { padding-block: 2px 4px; }
        [data-comment-replying] { margin-bottom: 0; }
        [data-comment-draft] { max-height: 44px; line-height: 1.35; }
      }
    }
  }
`;
