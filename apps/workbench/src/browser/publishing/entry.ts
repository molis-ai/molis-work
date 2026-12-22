import { mountReferencePages, openSent } from "./reference.js";
import { mountPublishWindow } from "./window.js";

/** Colours, heights and type are the shell's tokens; only what these three places arrange is here. */
const STYLES = `
  .bar-panel--publish { width: 340px; padding: 13px 16px 14px; }
  :is(.bar-panel--publish, .publish-sent) { font-size: 13px;
    h2 { margin: 0 0 6px; font-size: 14px; font-weight: var(--weight-title, 600); line-height: 1.45; }
    h3 { display: flex; align-items: baseline; gap: 6px; margin: 12px 0 4px; color: var(--muted); font-size: 12px; font-weight: 400; > small { font-size: inherit; } }
    .mw-btn--icon-only { width: 26px; min-width: 26px; height: 26px; min-height: 26px; margin-inline-end: -5px; color: var(--muted); > svg { width: 12px; height: 12px; } }
  }
  .publish-row { display: flex; align-items: center; gap: 9px; box-sizing: border-box; width: 100%; min-height: 32px; margin: 0; padding: 3px 0; border: 0; background: none; color: var(--ink); font: inherit; text-align: start;
    > svg { flex: none; width: 15px; height: 15px; color: var(--muted); }
    &[data-state="missing"] > svg, .publish-sent & > svg { color: var(--amber); }
    &[data-state="refused"] > svg { color: var(--red); }
  }
  /* A name and what is said of it share a line while both fit; the note goes under the name rather than cutting it short. */
  .publish-words { display: flex; flex: 1 1 auto; flex-wrap: wrap; align-items: baseline; gap: 0 8px; min-width: 0; line-height: 1.4;
    > span { flex: 1 1 auto; max-width: 100%; overflow-wrap: anywhere; }
    > small { flex: none; max-width: 100%; color: var(--muted); font-size: 11.5px; }
    > .publish-also { flex: 0 0 100%; }
  }
  .publish-name { flex: 1 1 auto; min-width: 0; padding: 0; border: 0; border-radius: 5px; background: none; color: inherit; font: inherit; text-align: start; cursor: pointer;
    &:hover > .publish-words > span { text-decoration: underline; text-underline-offset: 3px; }
    &:focus-visible { outline: var(--focus-stroke); outline-offset: 2px; }
  }
  .publish-project { margin: 0 -8px; padding: 3px 8px; width: calc(100% + 16px); border-radius: 8px; cursor: pointer; &:hover { background: var(--nav-hover); } &[data-done] { color: var(--muted); cursor: default; background: none; } > .mw-check { flex: none; min-height: 0; height: 16px; margin: 0; } }
  .publish-candidate { margin: 0 -8px; padding: 5px 8px; width: calc(100% + 16px); border-radius: 8px; cursor: pointer; &:is(:hover, :focus-visible) { background: var(--nav-hover); outline: none; } }
  .publish-quiet { display: inline-flex; align-items: center; gap: 7px; min-height: 30px; margin: 0 -8px; padding: 0 8px; border: 0; border-radius: 8px; background: none; color: var(--muted); font: inherit; font-size: 12.5px; cursor: pointer;
    svg { width: 13px; height: 13px; }
    &:is(:hover, :focus-visible) { background: var(--nav-hover); color: var(--ink); }
  }
  .publish-find { margin: 4px 0 8px; > div { max-height: 200px; margin-top: 4px; overflow: auto; } }
  .bar-panel--publish form { margin: 6px 0; }
  .publish-note { margin: 8px 0 0; color: var(--muted); font-size: 12px; line-height: 1.55; }
  .publish-sk { display: block; height: 14px; margin: 13px 0; }
  .bar-panel--publish > footer { position: sticky; bottom: -14px; margin: 0 -16px -14px; padding: 14px 16px; background: linear-gradient(transparent, var(--popover) 12px); > .mw-btn--primary { width: 100%; } }

  :is(.publish-sent, .publish-versions) { position: fixed; inset: auto; margin: 0; }
  .publish-sent { box-sizing: border-box; width: min(330px, calc(100vw - 20px)); padding: 12px 16px 14px; overflow: auto;
    section + section { margin-top: 14px; }
    header { display: flex; align-items: center; gap: 8px; min-height: 28px; > small { flex: 1; color: var(--muted); font-size: 12px; } > .mw-btn { margin-inline-end: -10px; } &[data-gone] { color: var(--muted); font-weight: 400; } }
  }
  .publish-ask { margin: 4px -4px; padding: 11px 12px; border-radius: 12px; background: var(--rail); line-height: 1.55; font-size: 12.5px;
    p { margin: 0 0 7px; } p + p { color: var(--muted); }
    .mw-btn { margin-inline-end: 6px; }
  }

  .system-work-surface > .publish-page { display: flex; flex-direction: column; height: 100%; min-height: 0; container: publish-page / inline-size; background: var(--paper);
    > header { display: flex; flex: none; align-items: center; gap: 4px; min-height: 46px; padding: 0 12px 0 20px; color: var(--muted); font-size: 12px; > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .mw-btn svg { width: 13px; height: 13px; } }
  }
  .publish-page__body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain;
    > article { box-sizing: border-box; width: min(760px, 100%); margin: 0 auto; padding: 20px 40px 120px; > h1:empty { display: none; } }
    h1 { margin: 10px 0 18px; font-size: 26px; font-weight: 650; line-height: 1.35; letter-spacing: -.02em; overflow-wrap: anywhere; }
  }
  .publish-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; margin: 0 0 22px; padding: 10px 12px 10px 16px; border-radius: 12px; background: var(--rail); font-size: 13.5px; > p { flex: 1 1 160px; min-width: 0; margin: 0; } small { color: var(--muted); font-size: inherit; } .mw-check-row { color: var(--muted); font-size: 13px; } }
  .publish-text { line-height: 1.75; font-size: 15px;
    ins { border-radius: 3px; background: var(--green-soft); color: var(--green); text-decoration: none; }
    del { border-radius: 3px; background: var(--red-soft); color: var(--red); text-decoration: line-through; }
    .publish-came { background: var(--green-soft); }
    .publish-went { background: var(--red-soft); color: var(--red); text-decoration: line-through; }
  }
  .publish-gone { margin-top: 6px; padding: 16px 18px; border-radius: 12px; background: var(--rail); line-height: 1.7; h2 { margin: 0; font-size: 14px; font-weight: 600; } p { margin: 2px 0 12px; color: var(--muted); } p:last-child { margin-bottom: 0; } }
  .publish-related { margin-top: 32px; h2 { margin: 0 0 6px; color: var(--muted); font-size: 12px; font-weight: 400; } button { cursor: pointer; border-radius: 6px; &:hover { text-decoration: underline; text-underline-offset: 3px; } &:focus-visible { outline: var(--focus-stroke); } } }
  @container publish-page (max-width: 560px) { .publish-page__body > article { padding-inline: 20px; } .publish-page__body h1 { font-size: 22px; } .publish-copy [data-slot="button-label"] { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); } }
`;

const client = { mountPublishWindow, openSent, mountReferencePages };
export type PublishingClient = typeof client;
const style = document.createElement("style");
style.textContent = STYLES;
document.head.append(style);
globalThis.molisWorkPublishing = client;
