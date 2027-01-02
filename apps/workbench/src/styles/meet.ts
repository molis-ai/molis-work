import { LOOK_PICKER_STYLES } from "./names.js";

/**
 * The first meeting (docs/design/DESIGN.md Motion; docs/design/whole-product, 117-6): one plain ground that takes a little of the Assistant's
 * colour, words as large as the opening's, and nothing drawn around them. Shapes move by transform and opacity; the spark that leaves the
 * line is the one thing whose place and size are animated, once.
 */
export const MEET_STYLES = `${LOOK_PICKER_STYLES}
.meet {
  --meet-tint: var(--ink); --meet-share: 0%; --look-paper: var(--paper); --look-ink: var(--ink); --look-quiet: var(--muted);
  position: fixed; inset: 0; z-index: 70; container-type: size; overflow: hidden; color: var(--ink);
  background-color: color-mix(in srgb, var(--meet-tint) var(--meet-share), var(--paper)); transition: background-color 1.2s ease; animation: meet-in .5s both;
  &.is-tinted { --meet-share: 9%; }
  :root[data-resolved-theme="dark"] &.is-tinted { --meet-share: 11%; }
}
@keyframes meet-in { from { opacity: 0; } }
.meet-inner { --letter: clamp(56px, 11cqw, 150px); --figure: clamp(200px, 43cqh, 360px); position: absolute; inset: 0; inline-size: min(1120px, calc(100% - 88px)); margin-inline: auto; }
/* On the stage nothing is drawn around the words (the caret says where the keyboard is), and a shape has no line. */
.meet.meet.meet :is(input, textarea):is(*, :focus, :focus-visible) { border: 0; border-radius: 0; outline: none; background: none; box-shadow: none; }
.meet.meet svg :is(path, rect) { stroke: none; }
.meet button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
.meet-skip { position: absolute; inset-block-start: 34px; inset-inline-end: 0; z-index: 3; min-block-size: 28px; font-size: 13.5px !important; color: var(--muted) !important; transition: color var(--dur-hover), opacity .5s; &:hover { color: var(--ink) !important; } }
.meet .meet-go { position: absolute; inset-inline-end: 0; inset-block-end: 60px; z-index: 3; max-inline-size: 100%; padding-inline: 14px; color: var(--on-primary, var(--paper)); background: var(--ink); transition: opacity .5s, background-color var(--dur-hover); }
.meet .meet-go > [data-slot=button-label] { min-inline-size: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.meet.is-quiet :is(.meet-skip, .meet-go, .meet-under), .meet.is-crossing .meet-go { opacity: 0; }
.meet-lower { position: absolute; inset-inline: 0; inset-block-end: 112px; z-index: 2; pointer-events: none; & :is(input, textarea, button) { pointer-events: auto; } }
.meet-slot { margin-block-start: 16px; transition: opacity .22s, transform .22s; &.is-leaving { opacity: 0; transform: translateY(-10px); } }
.meet-refused { margin: 12px 0 0; color: var(--tone-blocked); font-size: 13.5px; }

.meet-says { position: relative; min-block-size: 1.45em; margin: 0; font-size: clamp(21px, 2.5cqw, 30px); line-height: 1.45; letter-spacing: -.01em; color: var(--ink-soft); transition: transform .9s var(--ease-quint); }
.meet-line { position: absolute; inset-inline-start: 0; inset-block-end: 0; max-inline-size: min(680px, 100%); & > [aria-hidden] > span { opacity: 0; filter: blur(5px); animation: meet-letter .46s calc(var(--at) * 36ms) ease-out forwards; } &.is-going { opacity: 0; transition: opacity .24s; } }
@keyframes meet-letter { to { opacity: 1; filter: none; } }

.meet-giant {
  position: relative; block-size: calc(var(--letter) * 1.14); font-size: var(--letter); font-weight: 700; line-height: 1.14; letter-spacing: -.045em; transform-origin: 0 100%; transition: transform .9s var(--ease-quint);
  & > .meet-letters { position: absolute; inset-inline-start: 0; inset-block-end: 0; display: inline-block; white-space: pre; transform: scale(var(--fit, 1)); transform-origin: 0 100%; }
  & i { font-style: normal; }
  & i.is-new { animation: meet-typed .34s var(--ease-quint) backwards; }
  & > input { position: absolute; inset: 0; inline-size: 100%; padding: 0; border: 0; outline: 0; background: none; color: transparent; caret-color: transparent; font: inherit; letter-spacing: inherit; &::selection { background: transparent; } }
  &.is-set .meet-caret { animation: none; }
  &.is-small { transform: scale(.5); & .meet-caret { display: none; } }
}
.meet-lower:has(.is-small) .meet-says { transform: translateY(calc(var(--letter) * .57)); }
@keyframes meet-typed { from { opacity: 0; transform: translateY(.12em); } }
.meet-caret { display: inline-block; inline-size: .5em; block-size: .118em; margin-inline-start: .06em; background: currentColor; vertical-align: -.11em; animation: meet-blink 1.1s steps(1) infinite; }
@keyframes meet-blink { 50% { opacity: 0; } }
.meet-under { display: flex; align-items: center; gap: 18px; min-block-size: 28px; margin-block-start: 12px; font-size: 13.5px; color: var(--muted); transition: opacity .4s; &.is-gone { opacity: 0; pointer-events: none; } & button { min-block-size: 28px; text-decoration: underline; text-decoration-color: var(--line-strong, var(--line)); text-underline-offset: 5px; &:hover { color: var(--ink); } } }

.meet-spark { position: absolute; z-index: 4; background: var(--ink); }
.meet-figure {
  position: absolute; inset-block-start: max(76px, 11cqh); left: calc(100% - var(--figure) - 26px); z-index: 1; inline-size: var(--figure); block-size: var(--figure); transition: transform 1s var(--ease-quint);
  &[hidden] { display: block; visibility: hidden; }
  & svg { display: block; inline-size: 100%; block-size: 100%; overflow: visible; }
  & img { position: absolute; inset: 3%; inline-size: 94%; block-size: 94%; border-radius: 50%; object-fit: cover; }
  &.has-picture svg { visibility: hidden; }
  & path { fill: var(--meet-tint); transition: fill .7s; }
  & .meet-body { transform-origin: 0 var(--meet-eyes-at, 0); transform: scale(0); transition: transform .82s cubic-bezier(.3, 1.42, .5, 1); }
  & .meet-eyes { opacity: 0; transform: translate(var(--look-x, 0), calc(var(--meet-eyes-at, 0px) + var(--look-y, 0px))); transition: transform .42s var(--ease-quint); }
  & rect { fill: var(--ink); transition: transform .5s cubic-bezier(.3, 1.5, .5, 1), fill .5s; }
  &.has-eyes .meet-eyes { opacity: 1; }
  &.is-two .is-left { transform: translateX(-21px); }
  &.is-two .is-right { transform: translateX(21px); }
  &.is-whole { & .meet-body { transform: none; } & rect { fill: var(--meet-eye); } & .meet-lids { animation: meet-lids 5.4s 1.2s infinite; } & .meet-breath { animation: meet-breath 4.8s ease-in-out infinite alternate; } }
}
@keyframes meet-lids { 0%, 95%, 100% { transform: none; } 97.5% { transform: scaleY(.08); } }
@keyframes meet-breath { to { transform: scale(1.02); } }
.meet[data-act=voice] .meet-figure { transform: translateY(7cqh); &[data-manner=gentle] .meet-breath { animation: meet-sway 5.2s ease-in-out infinite alternate; } &[data-manner=lively] .meet-breath { animation: meet-hop 1.5s cubic-bezier(.3, 0, .4, 1) infinite; } }
@keyframes meet-sway { from { transform: rotate(-4deg); } to { transform: rotate(4deg); } }
@keyframes meet-hop { 0%, 55%, 100% { transform: none; } 12% { transform: translateY(5px) scale(1.03, .95); } 30% { transform: translateY(-16px) scale(.98, 1.03); } 46% { transform: translateY(2px) scale(1.02, .98); } }
.meet:is([data-act=you], [data-act=about], [data-act=keep]) .meet-figure { transform: translate(8%, 5cqh) scale(.74); }
.meet[data-act=end] .meet-figure { transform: translate(calc(26px + var(--figure) / 2 - min(1120px, 100cqw - 88px) / 2), -2cqh) scale(.6); }
.meet-figure.is-bowing .meet-breath { animation: meet-bow 1.3s .5s cubic-bezier(.4, 0, .3, 1) !important; }
@keyframes meet-bow { 0%, 100% { transform: none; } 45% { transform: translateY(16px) rotate(5deg) scale(1.02, .95); } }

.meet-picker { position: absolute; inset-block-start: calc(max(76px, 11cqh) + var(--figure) + 34px); left: calc(100% - var(--figure) / 2 - 26px); z-index: 3; inline-size: 460px; margin-inline-start: -230px; opacity: 0; transform: translateY(8px); transition: opacity .5s, transform .6s var(--ease-quint); &.is-open { opacity: 1; transform: none; } & > * { justify-content: center; } }
.meet.is-crossing .meet-picker { opacity: 0; }

/* One column for the three words, as wide as the longest of them in any language. */
.meet-voices { display: grid; grid-template-columns: minmax(46px, max-content) minmax(0, 1fr); gap: clamp(8px, 1.8cqh, 18px) 22px; inline-size: min(640px, 58%); }
.meet .meet-voices > button {
  display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: baseline; text-align: start; font-size: clamp(20px, 2.5cqw, 30px); line-height: 1.4; letter-spacing: -.01em;
  color: color-mix(in srgb, var(--ink) 42%, var(--paper)); filter: blur(.9px); transition: color .6s, filter .6s, letter-spacing .8s var(--ease-quint); animation: meet-up .6s var(--ease-quint) backwards;
  &:nth-child(2) { animation-delay: .09s; } &:nth-child(3) { animation-delay: .18s; }
  & > small { font-size: 13px; letter-spacing: .03em; text-align: end; white-space: nowrap; }
  &:hover { filter: none; } &[aria-checked=true] { color: var(--ink); filter: none; letter-spacing: .02em; }
}
/* The chosen one is the only line in full ink: that is where the keyboard is. */
.meet.meet.meet .meet-voices > button:focus-visible { outline: none; box-shadow: none; }
@keyframes meet-up { from { opacity: 0; transform: translateY(12px); } }
.meet-about { display: block; inline-size: min(640px, 58%); min-block-size: 1lh; max-block-size: 42cqh; padding: 0; border: 0; outline: 0; resize: none; background: none; color: var(--ink); caret-color: var(--ink); font: inherit; font-size: clamp(21px, 2.4cqw, 29px); line-height: 1.6; letter-spacing: -.005em; scrollbar-width: none; &::placeholder { color: color-mix(in srgb, var(--ink) 34%, var(--paper)); opacity: 1; } }
.meet-noted { display: grid; justify-items: start; gap: clamp(6px, 1.4cqh, 14px); inline-size: min(660px, 60%); max-block-size: 44cqh; overflow-y: auto; scrollbar-width: none; pointer-events: auto; }
.meet .meet-noted > button { text-align: start; font-size: clamp(20px, 2.4cqw, 29px); font-weight: 560; line-height: 1.45; letter-spacing: -.012em; background: linear-gradient(currentColor, currentColor) no-repeat 0 54% / 0 1.5px; transition: color .3s, background-size .42s var(--ease-quint); animation: meet-up .62s calc(.12s + var(--at) * .13s) var(--ease-quint) backwards; &[aria-pressed=false] { color: color-mix(in srgb, var(--ink) 40%, var(--paper)); background-size: 100% 1.5px; } }

.meet[data-act=end] { & .meet-lower { inset-block: 47cqh auto; } & .meet-says { display: none; } }
.meet-credits { display: grid; gap: clamp(6px, 1.6cqh, 16px);
  & > div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); column-gap: 30px; align-items: baseline; animation: meet-credit .95s calc(.5s + var(--at) * .42s) ease-out backwards; }
  & small { justify-self: end; font-size: 14px; letter-spacing: .04em; color: var(--muted); }
  & span { font-size: clamp(26px, 4.2cqw, 50px); font-weight: 620; line-height: 1.3; letter-spacing: -.02em; overflow-wrap: anywhere; }
  & > div:last-child span { font-size: clamp(17px, 1.8cqw, 21px); font-weight: 450; letter-spacing: 0; }
}
@keyframes meet-credit { from { opacity: 0; filter: blur(8px); letter-spacing: .08em; } }
.meet :is(.meet-skip, .meet-under button, .meet-noted button):focus-visible { outline: var(--focus-stroke); outline-offset: 3px; border-radius: 8px; }
.meet-stand-in { pointer-events: none; z-index: 90; & > .mw-assistant-face { inline-size: 100%; block-size: 100%; } }

@container (max-width: 760px) {
  .meet-inner { --letter: clamp(56px, 21cqw, 92px); --figure: min(52cqw, 27cqh); inline-size: calc(100% - 44px); }
  .meet-skip { inset-block-start: 20px; min-block-size: 44px; }
  .meet .meet-go { inset-block-end: 26px; min-block-size: 44px; }
  .meet-lower { inset-block-end: 88px; }
  .meet-figure { inset-block-start: 72px; left: calc(50% - var(--figure) / 2); }
  .meet-picker { inset-block-start: calc(72px + var(--figure) + 18px); left: 0; right: 0; inline-size: auto; margin: 0; }
  .meet-voices, .meet-about, .meet-noted { inline-size: 100%; }
  .meet-voices { grid-template-columns: minmax(36px, max-content) minmax(0, 1fr); column-gap: 14px; }
  .meet .meet-voices > button { min-block-size: 44px; }
  .meet:is([data-act=you], [data-act=about], [data-act=keep]) .meet-figure { transform: scale(.8); }
  .meet[data-act=end] .meet-figure { transform: translateY(3cqh) scale(.8); }
  .meet[data-act=voice] .meet-figure { transform: none; }
  .meet-under button { min-block-size: 44px; }
}
:root[data-still] .meet, :root[data-still] .meet * { animation: none !important; transition-duration: .01s !important; }
:root[data-still] .meet-line [aria-hidden] > span { opacity: 1; filter: none; }
@media (prefers-reduced-motion: reduce) {
  .meet, .meet * { animation: none !important; transition-duration: .01s !important; }
  .meet-line [aria-hidden] > span { opacity: 1 !important; filter: none !important; }
}
`;
