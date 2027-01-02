import { escapeHtml, READING_INDEX_STYLES, renderButton, renderEndList, renderMadeList, renderMaterialList, renderProcessLine, renderProcessTail, renderOutcomes, renderTurnEnd, renderUnsettled } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readTurn, renderTurn, type ReadingTurn } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { CONVERSATION_READING_STYLES } from "@molis-ai/molis-work-design-system";
import { sampleDiff } from "./catalog-display.js";
import { mark, section, specimen, type CatalogSay } from "./catalog-parts.js";
import { readingChecked, readingTurns, type ReadingEnd } from "./reading-turns.js";

// The parts one turn of a conversation is read with (docs/design/conversation-reading/README.md, decision 120), in the states a page meets.
// The story is the sample's: a handover note, a reminder the person refused, an email that lost its connection, a fix with one check not run.

export const READING_BOARD_STYLES = CONVERSATION_READING_STYLES + READING_INDEX_STYLES.headings + `
  #reading-index .mw-catalog__row { display: block; min-width: 0; }
  .mw-index-sample { position: relative; display: flex; flex-direction: column; height: 340px; min-width: 0; max-width: 880px; margin: auto; }
  .mw-index-sample[data-narrow] { max-width: 390px; }
  .mw-index-sample__text { min-height: 0; overflow: auto; overscroll-behavior: contain; flex: 1; padding-inline: 20px 48px; }
  .mw-index-sample__text h3, .mw-index-sample__text h4 { color: var(--ink); margin: 16px 0 6px; font-weight: 600; }
  .mw-index-sample__text h3 { font-size: 20px; }
  .mw-index-sample__text h4 { font-size: 16px; }
  .mw-index-sample__text p { font-size: 14px; line-height: 1.8; margin: 0 0 25px; }
  .mw-index-sample__text p:last-child { margin-bottom: 240px; }
  .mw-index-sample__text[data-index-turns] { padding-inline: 50px 14px; }
  .mw-index-sample__text[data-index-turns] section { padding: 8px 0; }
  .mw-index-sample__text[data-index-turns] section:last-child { padding-bottom: 190px; }
  .mw-index-sample__text[data-index-turns] p { margin: 4px 0 16px; }
  .mw-index-sample__text[data-index-turns] strong { font-weight: 550; line-height: 1.6; }
  #conversation-reading .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
  #conversation-reading .mw-catalog__row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; justify-items: stretch; min-width: 0; }
  #conversation-reading .mw-reading-turn { display: grid; gap: 10px; min-width: 0; padding-block: 6px 14px; }
  #conversation-reading .mw-reading-turn > p { margin: 0; font-size: 13px; line-height: 1.7; }
  #conversation-reading .mw-reading-turn > .is-asked { justify-self: end; max-width: 86%; padding: 9px 15px; border-radius: 16px 16px 4px 16px; background: var(--control-fill); }
  #conversation-reading [data-reading-after] { display: grid; gap: 8px; }
  #conversation-reading :is([data-reading-process], [data-reading-after]):empty { display: none; }
`;

/** One whole turn as each end reads it: what was asked, how it went, the answer, what came of it. */
function wholeTurn(turn: ReadingTurn & { readonly asked: string; readonly answer: string }, next: readonly ReadingTurn[] = []): string {
  const { process, after } = renderTurn(readTurn(turn));
  return `<div class="mw-reading-turn" data-reading-turn="${turn.id}"><p class="is-asked">${escapeHtml(turn.asked)}</p><div data-reading-process>${process}</div>${turn.answer ? `<p>${escapeHtml(turn.answer)}</p>` : ""}`
    + `<div data-reading-after>${after}</div>${next.map(one => `<template data-reading-next>${renderTurn(readTurn(one)).after}</template>`).join("")}</div>`;
}

export function readingIndexSection(say: CatalogSay): string {
  const part = (level: number, title: string, text: string) =>
    `<h${level}>${escapeHtml(title)}</h${level}><p>${escapeHtml(text)}</p>`;
  const article = part(3, say("workbench.catalog-reading.dispatch"), say("workbench.catalog-reading.dispatch-note"))
    + part(4, say("workbench.catalog-reading.recount"), say("workbench.catalog-reading.recount-note"))
    + part(4, say("workbench.catalog-reading.handover"), say("workbench.catalog-reading.handover-note"))
    + part(3, say("workbench.catalog-reading.notify"), say("workbench.catalog-reading.notify-note"))
    + part(3, say("workbench.catalog-reading.evening"), say("workbench.catalog-reading.evening-note"));
  const documentSample = (narrow: boolean) => `<div class="mw-index-sample"${narrow ? " data-narrow" : ""}><div class="mw-index-sample__text" data-index-headings>${article}</div></div>`;
  const scenes = readingTurns(say, "assistant");
  const turns = [scenes.declined, scenes.made, scenes.mixed, scenes.plain].map(turn =>
    `<section><strong>${escapeHtml(turn.asked)}</strong><div><p>${escapeHtml(turn.answer)}</p></div></section>`).join("");
  return section("reading-index", say, `<div class="mw-catalog__specimens">
    ${specimen(escapeHtml(say("workbench.catalog-reading.headings")), documentSample(false))}
    ${specimen(escapeHtml(say("workbench.catalog-reading.narrow")), documentSample(true))}
    ${specimen(escapeHtml(say("workbench.catalog-reading.turns")), `<div class="mw-index-sample"><div class="mw-index-sample__text" data-index-turns>${turns}</div></div>`)}
  </div>`);
}

export function conversationReadingSection(say: CatalogSay): string {
  const process = [
    renderProcessLine({ state: "live", text: say("workbench.catalog-reading.live"), tail: ["✔ " + say("workbench.catalog-reading.tail-1"), "✔ " + say("workbench.catalog-reading.tail-2")], steps: [{ icon: "file", text: say("workbench.catalog-reading.step-files") }, { icon: "terminal", text: say("workbench.catalog-reading.live"), state: "running" }] }),
    renderProcessLine({ state: "waiting", text: say("workbench.catalog-reading.waiting"), steps: [{ icon: "calendar", text: say("workbench.catalog-reading.step-schedule") }] }),
    renderProcessLine({ state: "ended", text: say("workbench.catalog-reading.ended"), declined: say("workbench.catalog-reading.declined"), time: say("workbench.catalog-reading.seconds", { n: 5 }), open: true, steps: [
      { icon: "calendar", text: say("workbench.catalog-reading.step-schedule") }, { icon: "bell", text: say("workbench.catalog-reading.step-remind"), note: say("workbench.catalog-reading.step-declined") }] }),
    renderProcessLine({ state: "ended", text: say("workbench.catalog-reading.ended-checks"), time: say("workbench.catalog-reading.minutes", { m: 4, s: 12 }), open: true, steps: [
      { icon: "terminal", text: say("workbench.catalog-reading.step-check"), state: "failed", note: say("workbench.catalog-reading.step-check-failed"), detail: renderProcessTail(["Error: listen EADDRINUSE: address already in use :::4173"]) },
      { icon: "mail", text: say("workbench.catalog-reading.step-mail"), state: "verify", note: say("workbench.catalog-reading.step-unconfirmed") }] }),
  ].join("");
  const more = { label: say("workbench.catalog-reading.more") }, open = { "data-specimen": true };
  const made = [
    renderMadeList({ label: say("workbench.catalog-reading.made"), rows: [
      { verb: say("workbench.catalog-reading.created"), icon: "note", name: say("workbench.catalog-reading.doc"), meta: say("workbench.catalog-reading.kind-document"), open, more },
      { verb: say("workbench.catalog-reading.updated"), icon: "note", name: say("workbench.catalog-reading.doc"), meta: say("workbench.catalog-reading.one-edit"), open, more,
        changes: { id: "reading-specimen-changes", label: say("workbench.catalog-reading.see-changes"), closeLabel: say("workbench.catalog-reading.hide-changes"), open: true, html: sampleDiff(say, "unified") } },
      { verb: say("workbench.catalog-reading.updated"), icon: "note", name: say("workbench.catalog-reading.doc-long"), meta: say("workbench.catalog-reading.gone"), attention: true }] }),
    renderMadeList({ label: say("workbench.catalog-reading.made"), rows: [{ verb: say("workbench.catalog-reading.changed"), icon: "code", name: say("workbench.catalog-reading.files", { n: 2 }), counts: { added: 12, removed: 4 }, meta: "draft-store.ts, composer.ts", more },
      { verb: say("workbench.catalog-reading.changed"), icon: "code", name: say("workbench.catalog-reading.doc-long"), counts: { added: 128, removed: 45 }, meta: "a3f19c2", more }] }),
    renderMadeList({ label: say("workbench.catalog-reading.checks"), rows: [
      { mark: "done", name: say("workbench.catalog-reading.unit-tests"), meta: say("workbench.catalog-reading.unit-passed", { n: 6 }) },
      { mark: "failed", name: say("workbench.catalog-reading.browser-check"), meta: say("workbench.catalog-reading.step-check-failed"), attention: true, actions: [{ variant: "secondary", label: say("workbench.catalog-reading.other-port") }] }] }),
  ].join("");
  const unsettled = [
    renderUnsettled({ state: "open", text: say("workbench.catalog-reading.mail-unknown"), action: { label: say("workbench.catalog-reading.check") } }),
    renderUnsettled({ state: "checking", text: say("workbench.catalog-reading.checking") }),
    renderUnsettled({ state: "settled", happened: true, text: say("workbench.catalog-reading.mail-sent") }),
    renderUnsettled({ state: "settled", happened: false, text: say("workbench.catalog-reading.push-missed"), action: { label: say("workbench.catalog-reading.push-again") } }),
  ].join("");
  const counts = { added: 12, removed: 4 }, files = renderEndList([{ name: "draft-store.ts", counts: { added: 9, removed: 4 }, behind: { id: "reading-specimen-file", html: sampleDiff(say, "unified") } }, { name: "composer.ts", counts: { added: 3, removed: 0 } }]);
  const turnEnd = [
    renderTurnEnd({ label: say("workbench.catalog-reading.made"), facts: [{ name: say("workbench.catalog-reading.files", { n: 2 }), counts, behind: { id: "reading-specimen-files", html: files } }, { name: say("workbench.catalog-reading.unit-tests"), value: say("workbench.catalog-reading.unit-passed", { n: 6 }) }] }),
    renderTurnEnd({ label: say("workbench.catalog-reading.made"), left: [{ name: say("workbench.catalog-reading.browser-check"), meta: say("workbench.catalog-reading.step-check-failed"), failed: true, behind: { id: "reading-specimen-left", html: renderProcessTail(["Error: listen EADDRINUSE: address already in use :::4173"]) } }],
      act: { label: say("workbench.catalog-reading.other-port") }, facts: [{ name: say("workbench.catalog-reading.files", { n: 2 }), counts }, { name: say("workbench.catalog-reading.unit-tests"), value: say("workbench.catalog-reading.unit-passed", { n: 6 }) }] }),
  ].join("");
  const outcomes = renderOutcomes({ title: say("workbench.catalog-reading.cut-off"), items: [
    { outcome: "unknown", text: say("workbench.catalog-reading.mail") }, { outcome: "completed", text: say("workbench.catalog-reading.doc") },
    { outcome: "failed", text: say("workbench.catalog-reading.list") }, { outcome: "not-dispatched", text: say("workbench.catalog-reading.guide") }],
    actions: renderButton({ variant: "secondary", size: "sm", label: say("workbench.catalog-reading.check") }) });
  const turn = (n: number) => ({ label: say("workbench.catalog-reading.turn", { n }), title: say("workbench.catalog-reading.turn-title") });
  const materials = renderMaterialList({ label: say("workbench.catalog-reading.materials"), groups: [
    { title: say("workbench.catalog-reading.group-made"), rows: [{ icon: "note", name: say("workbench.catalog-reading.doc"), meta: say("workbench.catalog-reading.updated-at"), open, turn: turn(2) }] },
    { title: say("workbench.catalog-reading.group-attached"), rows: [
      { icon: "text", name: say("workbench.catalog-reading.messages"), meta: say("workbench.catalog-reading.messages-count", { n: 3 }), open, turn: turn(1) },
      { icon: "database", name: say("workbench.catalog-reading.list"), meta: say("workbench.catalog-reading.list-today"), open, turn: turn(1) },
      { icon: "database", name: say("workbench.catalog-reading.list"), meta: say("workbench.catalog-reading.list-yesterday"), open, turn: turn(1) }] },
    { title: say("workbench.catalog-reading.group-linked"), rows: [{ icon: "note", name: say("workbench.catalog-reading.guide"), meta: say("workbench.catalog-reading.guide-unused"), open }, { icon: "note", name: say("workbench.catalog-reading.doc-long"), meta: say("workbench.catalog-reading.turn-unknown") }] },
  ], foot: renderButton({ variant: "ghost", icon: "tune", label: say("workbench.catalog-reading.display-settings") }) });
  const turns = (end: ReadingEnd) => { const scenes = readingTurns(say, end); return wholeTurn(scenes.declined) + wholeTurn(scenes.made) + wholeTurn(scenes.mixed, [readingChecked(say, end, "checking"), readingChecked(say, end, "settled")]) + wholeTurn(scenes.plain); };
  return section("conversation-reading", say, `<div class="mw-catalog__specimens" data-reading-specimens>
    ${mark("reading-turns", specimen(escapeHtml(say("workbench.catalog-reading.specimen-assistant")), turns("assistant")))}
    ${mark("reading-turns-coding", specimen(escapeHtml(say("workbench.catalog-reading.specimen-coding")), turns("coding")))}
    <template data-reading-changes>${sampleDiff(say, "unified")}</template>
    ${mark("process-line", specimen(escapeHtml(say("workbench.catalog-reading.specimen-process")), process))}
    ${mark("made-list", specimen(escapeHtml(say("workbench.catalog-reading.specimen-made")), made))}
    ${mark("turn-end", specimen(escapeHtml(say("workbench.catalog-reading.specimen-turn-end")), turnEnd))}
    ${mark("unsettled", specimen(escapeHtml(say("workbench.catalog-reading.specimen-unsettled")), unsettled))}
    ${mark("outcomes", specimen(escapeHtml(say("workbench.catalog-reading.specimen-outcomes")), outcomes))}
    ${mark("material-list", specimen(escapeHtml(say("workbench.catalog-reading.specimen-materials")), materials))}
  </div>`);
}
