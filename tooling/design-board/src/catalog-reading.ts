import { escapeHtml, renderButton, renderMadeList, renderMaterialList, renderProcessLine, renderProcessTail, renderUnsettled } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CONVERSATION_READING_STYLES } from "@molis-ai/molis-work-design-system";
import { sampleDiff } from "./catalog-display.js";
import { mark, section, specimen, type CatalogSay } from "./catalog-parts.js";

// The parts one turn of a conversation is read with (docs/design/conversation-reading/README.md, decision 120), in the states a page meets.
// The story is the sample's: a handover note, a reminder the person refused, an email that lost its connection, a fix with one check not run.

export const READING_BOARD_STYLES = CONVERSATION_READING_STYLES + `
  #conversation-reading .mw-catalog__specimens { grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr)); align-items: start; }
  #conversation-reading .mw-catalog__row { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; justify-items: stretch; min-width: 0; }
`;

export function conversationReadingSection(say: CatalogSay): string {
  const word = (key: string, values?: Record<string, string | number>) => say(`workbench.catalog-conversation-reading.${key}`, values);
  const caption = (key: string) => escapeHtml(word(key));
  const process = [
    renderProcessLine({ state: "live", text: word("live"), tail: ["✔ " + word("tail-1"), "✔ " + word("tail-2")], steps: [{ icon: "file", text: word("step-files") }, { icon: "terminal", text: word("live"), state: "running" }] }),
    renderProcessLine({ state: "waiting", text: word("waiting"), steps: [{ icon: "calendar", text: word("step-schedule") }] }),
    renderProcessLine({ state: "ended", text: word("ended"), declined: word("declined"), time: word("seconds", { n: 5 }), open: true, steps: [
      { icon: "calendar", text: word("step-schedule") }, { icon: "bell", text: word("step-remind"), note: word("step-declined") }] }),
    renderProcessLine({ state: "ended", text: word("ended-checks"), time: word("minutes", { m: 4, s: 12 }), open: true, steps: [
      { icon: "terminal", text: word("step-check"), state: "failed", note: word("step-check-failed"), detail: renderProcessTail(["Error: listen EADDRINUSE: address already in use :::4173"]) },
      { icon: "mail", text: word("step-mail"), state: "verify", note: word("step-unconfirmed") }] }),
  ].join("");
  const more = { label: word("more") }, open = { "data-specimen": true };
  const made = [
    renderMadeList({ label: word("made"), rows: [
      { verb: word("created"), icon: "note", name: word("doc"), meta: "Pages", open, more },
      { verb: word("updated"), icon: "note", name: word("doc"), meta: word("one-edit"), open, more,
        changes: { id: "reading-specimen-changes", label: word("see-changes"), closeLabel: word("hide-changes"), open: true, html: sampleDiff(say, "unified") } },
      { verb: word("updated"), icon: "note", name: word("doc-long"), meta: word("gone"), attention: true }] }),
    renderMadeList({ label: word("made"), rows: [{ verb: word("changed"), icon: "code", name: word("files", { n: 2 }), counts: { added: 12, removed: 4 }, meta: "draft-store.ts, composer.ts", more }] }),
    renderMadeList({ label: word("checks"), rows: [
      { mark: "done", name: word("unit-tests"), meta: word("unit-passed", { n: 6 }) },
      { mark: "failed", name: word("browser-check"), meta: word("step-check-failed"), attention: true, actions: [{ variant: "secondary", label: word("other-port") }] }] }),
  ].join("");
  const unsettled = [
    renderUnsettled({ state: "open", text: word("mail-unknown"), action: { label: word("check") } }),
    renderUnsettled({ state: "checking", text: word("checking") }),
    renderUnsettled({ state: "settled", happened: true, text: word("mail-sent") }),
    renderUnsettled({ state: "settled", happened: false, text: word("push-missed"), action: { label: word("push-again") } }),
  ].join("");
  const turn = (n: number) => ({ label: word("turn", { n }), title: word("turn-title") });
  const materials = renderMaterialList({ label: word("materials"), groups: [
    { title: word("group-made"), rows: [{ icon: "note", name: word("doc"), meta: word("updated-at"), open, turn: turn(2) }] },
    { title: word("group-attached"), rows: [
      { icon: "text", name: word("messages"), meta: word("messages-count", { n: 3 }), open, turn: turn(1) },
      { icon: "database", name: word("list"), meta: word("list-today"), open, turn: turn(1) },
      { icon: "database", name: word("list"), meta: word("list-yesterday"), open, turn: turn(1) }] },
    { title: word("group-linked"), rows: [{ icon: "note", name: word("guide"), meta: word("guide-unused"), open }, { icon: "note", name: word("doc-long"), meta: word("turn-unknown") }] },
  ], foot: renderButton({ variant: "ghost", icon: "tune", label: word("display-settings") }) });
  return section("conversation-reading", say, `<div class="mw-catalog__specimens">
    ${mark("process-line", specimen(caption("specimen-process"), process))}
    ${mark("made-list", specimen(caption("specimen-made"), made))}
    ${mark("unsettled", specimen(caption("specimen-unsettled"), unsettled))}
    ${mark("material-list", specimen(caption("specimen-materials"), materials))}
  </div>`);
}
