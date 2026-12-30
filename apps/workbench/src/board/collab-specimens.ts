import { readFileSync } from "node:fs";
import type { AgentReviewDocument, AgentReviewRow } from "@molis-ai/molis-work-contracts/services/agent-host";
import { resolveCatalogSay, type CatalogSay } from "@molis-ai/molis-work-design-board";
import { SESSION_SOURCE_STYLES, WHO_STYLES, renderPermitRow, renderTranscript, type MwPermitNote, type MwTranscriptEntry, type MwTranscriptOptions } from "@molis-ai/molis-work-design-system";
import { escapeHtml, icon, renderBadge, renderButton, renderComposer, renderStatusMark, renderSubtaskConversation, renderSwitch, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { AGENT_REVIEW_STYLES, assistantComposerLabels, renderAgentReviewSurface, subtaskConversationLabels } from "@molis-ai/molis-work-app-workbench/board-parts";
import { subtaskSpecimenView, subtaskStateLabel, type SubtaskSpecimenState } from "./subtask-specimen-view.js";

/**
 * The component board's 协作零件 section: the parts the four Molis Work introduction demos (a bad review fixed the same day,
 * a passing wish turned into a plugin, a daily topic list, a trending post published) all draw — who is a person and who an
 * AI, a goal's completion requirements with their evidence, a discussion's topics, what an AI brings and the answers that can
 * be tapped, the sources that say the same thing and the rule that raised them, and a per-platform review before sending.
 * They are proposals for review (定样), not shipped parts: the markup and styles live on the board until they are approved
 * and moved into the design system. The demo copy is sample data, written through the board's translator (`say`, as the
 * conditions and service-connection sections are); the sample person names are data, not UI words.
 */

type Say = (text: string, values?: Record<string, string | number>) => string;
type Kind = "person" | "ai";
interface Who { readonly name: string; readonly kind: Kind; readonly mark?: string; readonly assistant?: boolean }

const YOU: Who = { name: "", kind: "person" };
const ZHE: Who = { name: "workbench.catalog-board.wb.collab-zhe", kind: "person", mark: "workbench.catalog-board.wb.collab-zhe-mark" };
const CODEX: Who = { name: "Codex", kind: "ai" };
const CLAUDE: Who = { name: "Claude Code", kind: "ai" };
const ASSISTANT: Who = { name: "workbench.collab-specimens.assistant", kind: "ai", assistant: true };

/** A person is round, an AI is square; the Assistant carries its spark instead of an initial. UI role names (“你”, the
 * Assistant) are words of the interface and go through the translator. */
const nameOf = (say: Say, who: Who) => who === YOU ? say("workbench.collab-specimens.you")
  : who === ZHE ? say("workbench.catalog-board.wb.collab-zhe")
  : who.assistant ? say("workbench.collab-specimens.assistant") : who.name;
function who(say: Say, entry: Who, size: "sm" | "lg" = "sm"): string {
  const name = nameOf(say, entry);
  const face = entry.assistant ? icon("sparkles")
    : entry === ZHE ? say("workbench.catalog-board.wb.collab-zhe-mark")
    : (entry.mark ?? Array.from(name)[0]!);
  return `<span class="mw-who${size === "lg" ? " mw-who--lg" : ""}" data-kind="${entry.kind}"${entry.assistant ? " data-assistant" : ""} role="img" aria-label="${name}${entry.kind === "ai" ? say("workbench.collab-specimens.ai") : say("workbench.collab-specimens.person")}">${face}</span>`;
}

/** Who has it: the person's round face, and the AI they handed it to stacked behind. */
function owner(say: Say, label: string, ...faces: Who[]): string {
  return `<span class="mw-owner"><span class="mw-owner__faces">${faces.map((face) => who(say, face)).join("")}</span><span>${label ? say(label) : faces[0] ? nameOf(say, faces[0]) : ""}</span></span>`;
}

function specimen(caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${caption}</figcaption>${body}</figure>`;
}

function requirement(say: Say, state: "done" | "open" | "none", title: string, evidence: string, extra: string): string {
  const checked = state === "done";
  const label = state === "none" ? say("workbench.collab-specimens.title-no-evidence-yet-so-it-cannot", { title: say(title) })
    : say(checked ? "workbench.collab-specimens.title-verified-tap-to-uncheck" : "workbench.collab-specimens.title-check-it-once-verified", { title: say(title) });
  return `<li class="mw-req" data-state="${state}"><button type="button" class="mw-req__check" aria-pressed="${checked}" aria-label="${label}"${state === "none" ? " disabled" : ""}><span class="mw-req__mark">${icon("check")}</span></button>`
    + `<div class="mw-req__body"><span class="mw-req__title">${say(title)}</span><span class="mw-req__evidence">${say(evidence)}</span>${extra}</div></li>`;
}

function requirementsSpecimen(say: Say): string {
  const rows = [
    requirement(say, "done", "workbench.collab-specimens.paying-inside-wechat-works", "workbench.collab-specimens.evidence-notices-moved-to-https-tests-16", owner(say, "workbench.collab-specimens.you-codex", YOU, CODEX)),
    requirement(say, "open", "workbench.collab-specimens.orders-made-up-for-23-users", "workbench.collab-specimens.evidence-21-orders-made-up-2-refunded", `<span class="mw-decision">${say("workbench.collab-specimens.you-decided-the-2-re-ordered-ones")}</span>${owner(say, "workbench.collab-specimens.zhe-claude-code", ZHE, CLAUDE)}`),
    requirement(say, "none", "workbench.collab-specimens.pay-once-on-a-real-device", "workbench.collab-specimens.no-evidence-yet-waiting-for-zhe-to", owner(say, "workbench.collab-specimens.zhe-accepts", ZHE)),
  ].join("");
  return `<div class="mw-reqs" data-collab-reqs><p class="mw-reqs__head"><span>${say("workbench.collab-specimens.completion")}</span><b data-reqs-count>1/3</b><span class="mw-reqs__bars" aria-hidden="true"><i data-on></i><i></i><i></i></span></p><ul>${rows}</ul></div>`;
}

const topics = (say: Say): readonly { name: string; status: string; tone: "progress" | "done" | "quiet"; unread?: boolean; concluded?: boolean; current?: boolean }[] => [
  { name: say("workbench.collab-specimens.main-group"), status: say("workbench.collab-specimens.value-4-members-last-09-20"), tone: "quiet" },
  { name: say("workbench.collab-specimens.friday-release"), status: say("workbench.collab-specimens.discussing-zhe-09-40"), tone: "progress", unread: true },
  { name: say("workbench.collab-specimens.new-home-page"), status: say("workbench.collab-specimens.discussing-xiaolin-yesterday-18-02"), tone: "progress" },
  { name: say("workbench.collab-specimens.payment-failing"), status: say("workbench.collab-specimens.concluded-you-confirmed-15-12"), tone: "done", concluded: true, current: true },
];

function topicsSpecimen(say: Say): string {
  const all = topics(say);
  const current = all.find((topic) => topic.current)!;
  const chips = all.map((topic) => `<button type="button" class="mw-topic" aria-pressed="${Boolean(topic.current)}" data-status="${topic.status}" data-tone="${topic.tone}"${topic.unread ? " data-unread" : ""}>${topic.name}${topic.concluded ? icon("check") : ""}${topic.unread ? `<span class="mw-sr-only">${say("workbench.collab-specimens.unread")}</span>` : ""}</button>`).join("");
  return `<div class="mw-thread-head" data-collab-topics><div class="mw-topics" role="group" aria-label="${say("workbench.collab-specimens.project-discussion-topics")}">${chips}</div>`
    + `<p class="mw-thread-status" data-tone="${current.tone}" data-topic-status>${current.status}</p>`
    + `<label class="mw-thread-compose"><span data-topic-to>${say("workbench.collab-specimens.to-name", { name: current.name })}</span><input class="mw-thread-compose__input" placeholder="${say("workbench.collab-specimens.write-a-message")}" aria-label="${say("workbench.collab-specimens.messages")}"></label></div>`;
}

function conversationSpecimen(say: Say): string {
  return `<div class="mw-convo"><p class="mw-said">${say("workbench.collab-specimens.no-rush-heard", { heard: `<mark class="mw-heard">${say("workbench.collab-specimens.if-only-every-release-could-be-rehearsed")}</mark>` })}</p>`
    + `<p class="mw-preparing" data-collab-preparing>${who(say, ASSISTANT)}<span class="mw-preparing__line" data-preparing-line>${say("workbench.collab-specimens.read-zhe-s-document")}</span></p></div>`;
}

function broughtSpecimen(say: Say): string {
  const rows = [[say("workbench.collab-specimens.paying-inside-wechat-works"), owner(say, "workbench.collab-specimens.you", YOU)], [say("workbench.collab-specimens.orders-made-up-for-23-users"), owner(say, "", ZHE)], [say("workbench.collab-specimens.pay-once-on-a-real-device"), owner(say, "workbench.collab-specimens.zhe-accepts", ZHE)]]
    .map(([title, face], index) => `<li><span class="mw-brought__n">${index + 1}</span><span>${title}</span>${face}</li>`).join("");
  return `<article class="mw-brought" data-collab-brought><p class="mw-brought__by">${who(say, ASSISTANT)}<b>${say("workbench.collab-specimens.assistant")}</b><span>09:14</span></p>`
    + `<div class="mw-brought__card"><p class="mw-brought__note">${icon("history")}${say("workbench.collab-specimens.read-2-project-memories-july-s-payment")}</p>`
    + `<div class="mw-brought__fold"><div><div class="mw-brought__body"><h4>${say("workbench.collab-specimens.start-a-goal-one-owner-each-for")}</h4><ol>${rows}</ol></div>`
    + `<div class="mw-brought__answers">${renderButton({ label: say("workbench.collab-specimens.start-the-goal"), variant: "primary", size: "sm", attrs: { "data-answer": say("workbench.collab-specimens.goal-started-you-agree") } })}${renderButton({ label: say("workbench.collab-specimens.think-it-over"), variant: "secondary", size: "sm", attrs: { "data-answer": say("workbench.collab-specimens.left-aside-you-said-think-it-over") } })}</div></div></div>`
    + `<p class="mw-brought__result" data-brought-result hidden>${icon("check")}<span data-brought-said></span>${renderButton({ label: say("workbench.collab-specimens.withdraw"), variant: "ghost", size: "sm", attrs: { "data-brought-undo": true } })}</p></div></article>`;
}

function source(say: Say, glyph: "star" | "mail" | "git-branch", meta: string, text: string, span: "start" | "mid" | "end", joined: boolean): string {
  return `<li class="mw-source" data-span="${span}"${joined ? " data-joined" : ""}><span class="mw-source__icon">${icon(glyph)}</span><span><span class="mw-source__meta">${meta}</span>${say(text)}</span>${joined ? `<span class="mw-urgent">${say("workbench.collab-specimens.urgent")}</span>` : ""}</li>`;
}

function sourcesSpecimen(say: Say): string {
  return `<div class="mw-joined"><ul class="mw-sources" aria-label="${say("workbench.collab-specimens.three-sources-on-the-same-thing")}">${[
    source(say, "star", say("workbench.collab-specimens.app-store-review-08-41"), "workbench.collab-specimens.spinning-ever-since-i-paid-no-order", "start", true),
    source(say, "mail", say("workbench.collab-specimens.customer-email-three-stores-08-57"), "workbench.collab-specimens.all-3-of-our-clerks-fail-to", "mid", true),
    source(say, "star", say("workbench.collab-specimens.app-store-review-09-03"), "workbench.collab-specimens.the-new-interface-looks-much-better", "mid", false),
    source(say, "git-branch", escapeHtml("GitHub #331 · 09:10"), "workbench.collab-specimens.in-ios-wechat-the-payment-success-notice", "end", true),
  ].join("")}</ul>`
    + `<div class="mw-rule"><p class="mw-rule__head">${icon("circle-alert")}${say("workbench.collab-specimens.urgent-wechat-payments-failing-23-users")}</p>`
    + `<p class="mw-rule__line">${say("workbench.collab-specimens.your-rule")}<b>${say("workbench.collab-specimens.touches-payments")}</b><b>${say("workbench.collab-specimens.affects-more-than-10-people")}</b>${icon("arrow")}${say("workbench.collab-specimens.open-a-topic-the-owner")}</p>`
    + `<p class="mw-rule__done">${icon("message")}${say("workbench.collab-specimens.it-called-you-in-at-payment-failing")}</p></div></div>`;
}

function reviewSpecimen(say: Say): string {
  const row = (title: string, meta: string) => `<li class="mw-review__row"><span class="mw-source__icon">${icon("file")}</span><span><b>${say(title)}</b><span class="mw-source__meta">${say(meta)}</span></span>${renderButton({ label: say("workbench.collab-specimens.review"), variant: "secondary", size: "sm", attrs: { "data-review": true, "aria-pressed": "false" } })}</li>`;
  return `<div class="mw-review" data-collab-review><p class="mw-review__head"><span>${say("workbench.collab-specimens.two-platforms-you-review-both-before-it")}</span><b data-review-count>0/2</b></p>`
    + `<ul>${row("workbench.collab-specimens.wechat-article", "workbench.collab-specimens.drafted-by-your-claude-3-200-words")}${row("workbench.collab-specimens.xiaohongshu-6-pages", "workbench.collab-specimens.made-by-xiaolin-s-chatgpt-portrait")}</ul>`
    + `<div class="mw-review__send">${renderButton({ label: say("workbench.collab-specimens.send-it-out"), variant: "primary", size: "sm", disabled: true, attrs: { "data-review-send": true } })}</div></div>`;
}

export function renderCollabSection(say: Say): string {
  const faces = [YOU, ZHE, ASSISTANT, CODEX, CLAUDE].map((entry) => `<span class="mw-collab-face">${who(say, entry, "lg")}<span>${nameOf(say, entry)}</span></span>`).join("");
  return `<section class="mw-catalog__section" id="collab" data-primitive="collab"><h2>${say("workbench.collab-specimens.collaboration-parts")}</h2>
    <p class="mw-catalog__hint">${say("workbench.collab-specimens.proposals-for-review-not-shipped-yet-collaboration")}</p>
    <div class="mw-catalog__specimens">
      ${specimen(say("workbench.collab-specimens.who-a-person-is-round-an-ai"), `<div class="mw-collab-faces">${faces}</div>`)}
      ${specimen(say("workbench.collab-specimens.who-has-it-the-person-first-the"), `<div class="mw-collab-row">${owner(say, "workbench.collab-specimens.you-codex", YOU, CODEX)}${owner(say, "workbench.collab-specimens.zhe-claude-code", ZHE, CLAUDE)}${owner(say, "workbench.collab-specimens.zhe-accepts", ZHE)}</div>`)}
      ${specimen(say("workbench.collab-specimens.completion-requirements-the-ai-brings-evidence-a"), requirementsSpecimen(say))}
      ${specimen(say("workbench.collab-specimens.project-discussion-topics-status-who-it-goes"), topicsSpecimen(say))}
      ${specimen(say("workbench.collab-specimens.conversation-the-half-sentence-the-assistant-heard"), conversationSpecimen(say))}
      ${specimen(say("workbench.collab-specimens.what-the-ai-brings-tappable-answers-answering"), broughtSpecimen(say))}
      ${specimen(say("workbench.collab-specimens.the-same-thing-joined-and-the-rule"), sourcesSpecimen(say))}
      ${specimen(say("workbench.collab-specimens.review-each-tap-every-platform-once-before"), reviewSpecimen(say))}
    </div>
  </section>`;
}

export const COLLAB_SECTION_STYLES = `#collab svg{width:14px;height:14px;flex:none}` + WHO_STYLES
  + `#collab .mw-who svg{width:12px;height:12px}#collab .mw-who--lg svg{width:16px;height:16px}`
  + `.mw-collab-faces,.mw-collab-row{display:flex;flex-wrap:wrap;align-items:center;gap:16px}.mw-collab-row{gap:8px}.mw-collab-face{display:inline-flex;align-items:center;gap:8px;font-size:12px;color:var(--muted)}`
  + `.mw-owner{display:inline-flex;align-items:center;gap:6px;padding:2px 10px 2px 3px;border-radius:999px;background:var(--wash);font-size:12px;color:var(--ink-soft)}.mw-owner__faces{display:inline-flex}.mw-owner__faces .mw-who+.mw-who{margin-left:-6px;box-shadow:0 0 0 2px var(--wash)}`
  + `.mw-reqs{width:min(100%,400px);font-size:13px}.mw-reqs__head{display:flex;align-items:center;gap:8px;margin:0 0 6px;color:var(--muted)}.mw-reqs__head b{color:var(--ink);font-variant-numeric:tabular-nums}`
  + `.mw-reqs__bars{display:inline-flex;gap:4px}.mw-reqs__bars i{width:22px;height:4px;border-radius:2px;background:var(--line);transition:background-color var(--dur-move) var(--ease-quint)}.mw-reqs__bars i[data-on]{background:var(--green)}`
  + `.mw-reqs ul,.mw-sources,.mw-review ul,.mw-brought ol{list-style:none;margin:0;padding:0}`
  + `.mw-req{display:grid;grid-template-columns:32px minmax(0,1fr);gap:10px;padding:10px 0;border-top:1px solid var(--line)}`
  + `.mw-req__check{display:grid;place-items:center;width:32px;height:32px;margin-top:-7px;padding:0;border:0;border-radius:50%;background:none;cursor:pointer}`
  + `.mw-req__check:focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset,1px)}`
  + `.mw-req__mark{display:grid;place-items:center;width:20px;height:20px;border:1.5px solid var(--line-strong);border-radius:50%;color:transparent;transition:background-color var(--dur-move) var(--ease-quint),border-color var(--dur-move) var(--ease-quint)}`
  + `.mw-req__check[aria-pressed=true] .mw-req__mark{border-color:var(--green);background:var(--green);color:var(--on-accent)}#collab .mw-req__mark svg{width:12px;height:12px}.mw-req__check:disabled{cursor:not-allowed}.mw-req__check:disabled .mw-req__mark{border-style:dashed}`
  + `@media (max-width:600px),(pointer:coarse){.mw-req{grid-template-columns:44px minmax(0,1fr)}.mw-req__check{width:44px;height:44px;margin-top:-13px}}`
  + `.mw-req__body{display:grid;justify-items:start;gap:5px;min-width:0}.mw-req__title{color:var(--ink);font-weight:500}.mw-req__evidence{font-size:12px;color:var(--muted)}`
  + `.mw-decision{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:6px;background:var(--accent-soft);color:var(--accent-strong);font-size:12px}.mw-decision::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}`
  + `.mw-thread-head{width:min(100%,360px)}.mw-topics{display:flex;flex-wrap:wrap;gap:8px}`
  + `.mw-topic{position:relative;display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 10px;border:0;border-radius:999px;background:var(--wash);color:var(--ink-soft);font:inherit;font-size:12px;cursor:pointer}`
  + `.mw-topic[aria-pressed=true]{background:var(--ink);color:var(--paper)}#collab .mw-topic svg{width:12px;height:12px}.mw-topic[data-unread]::after{content:"";position:absolute;top:2px;right:2px;width:6px;height:6px;border-radius:50%;background:var(--blue)}`
  + `.mw-thread-status{margin:8px 0 0;font-size:12px;color:var(--muted)}.mw-thread-status[data-tone=done]{color:var(--green)}`
  + `.mw-thread-compose{display:grid;gap:4px;margin-top:10px;padding:8px 12px;border:1px solid var(--line);border-radius:12px;background:var(--paper);font-size:11px;color:var(--muted)}.mw-thread-compose__input{border:0;padding:0;background:none;color:var(--ink);font:inherit;font-size:13px;outline:none}`
  + `.mw-thread-compose__input:focus-visible{outline:var(--focus-stroke);outline-offset:1px}`
  + `.mw-convo{display:grid;gap:10px;width:min(100%,360px)}.mw-said{justify-self:end;max-width:85%;margin:0;padding:8px 14px;border-radius:16px 16px 4px 16px;background:var(--wash);font-size:13px;line-height:1.6}`
  + `.mw-heard{background:none;color:inherit;text-decoration:underline 2px var(--accent);text-underline-offset:4px}.mw-preparing{display:flex;align-items:center;gap:8px;margin:0;font-size:12px;color:var(--muted)}`
  + `.mw-preparing__line{animation:craft-rise var(--dur-move) var(--ease-quint)}`
  + `.mw-brought{display:grid;gap:6px;width:min(100%,380px);font-size:13px}.mw-brought__by{display:flex;align-items:center;gap:6px;margin:0;font-size:12px;color:var(--muted)}.mw-brought__by b{color:var(--ink);font-weight:500}`
  + `.mw-brought__card{overflow:hidden;border-radius:12px;background:var(--paper);box-shadow:0 0 0 1px var(--line)}.mw-brought__note{display:flex;align-items:flex-start;gap:6px;margin:0;padding:6px 12px;background:var(--accent-soft);color:var(--accent-strong);font-size:12px;line-height:18px}#collab .mw-brought__note svg{margin-top:2px}`
  + `.mw-brought__fold{display:grid;grid-template-rows:1fr;transition:grid-template-rows var(--dur-move) var(--ease-quint)}.mw-brought__fold>div{min-height:0;overflow:hidden}.mw-brought[data-answered] .mw-brought__fold{grid-template-rows:0fr}`
  + `.mw-brought__body{padding:10px 12px 0}.mw-brought h4{margin:0 0 8px;font-size:13px;font-weight:600}.mw-brought li{display:grid;grid-template-columns:16px minmax(0,1fr) auto;align-items:center;gap:8px;padding:4px 0}.mw-brought__n{color:var(--faint);font-variant-numeric:tabular-nums}`
  + `.mw-brought__answers{display:flex;gap:8px;padding:10px 12px 12px}.mw-brought__result{display:flex;align-items:center;gap:6px;margin:0;padding:8px 12px;color:var(--green);font-size:12px}.mw-brought__result .mw-btn{margin-left:auto}`
  + `.mw-joined{display:grid;gap:12px;width:min(100%,400px)}.mw-sources{display:grid;gap:6px;padding-left:18px}`
  + `.mw-source,.mw-review__row{position:relative;display:grid;grid-template-columns:28px minmax(0,1fr) auto;align-items:center;gap:10px;padding:8px 10px;border-radius:10px;background:var(--paper);box-shadow:0 0 0 1px var(--line);font-size:13px}`
  + `.mw-source__icon{display:grid;place-items:center;width:28px;height:28px;border-radius:8px;background:var(--wash);color:var(--muted)}.mw-source__meta{display:block;font-size:11px;color:var(--muted)}`
  + `.mw-source[data-span]::before{content:"";position:absolute;left:-12px;width:1.5px;background:var(--accent)}.mw-source[data-span=start]::before{top:50%;bottom:-6px}.mw-source[data-span=mid]::before{top:-6px;bottom:-6px}.mw-source[data-span=end]::before{top:-6px;bottom:50%}`
  + `.mw-source[data-joined]::after{content:"";position:absolute;left:-12px;top:50%;width:12px;height:1.5px;background:var(--accent)}`
  + `.mw-urgent{padding:1px 6px;border-radius:6px;background:var(--amber-soft);color:var(--amber);font-size:11px}`
  + `.mw-rule{display:grid;gap:6px;padding:10px 12px;border-radius:12px;background:var(--amber-soft);color:var(--ink-soft);font-size:12px}.mw-rule p{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0}.mw-rule__head{color:var(--ink);font-size:13px;font-weight:600}`
  + `.mw-rule__line b{padding:1px 8px;border-radius:6px;background:var(--paper);box-shadow:0 0 0 1px var(--line);font-weight:400}.mw-rule__done{color:var(--muted)}`
  + `.mw-review{display:grid;gap:8px;width:min(100%,380px);font-size:13px}.mw-review__head{display:flex;justify-content:space-between;margin:0;color:var(--muted)}.mw-review__head b{color:var(--ink);font-variant-numeric:tabular-nums}.mw-review ul{display:grid;gap:6px}.mw-review__row b{font-weight:500}`
  + `.mw-review__row [aria-pressed=true]{color:var(--green)}.mw-review__send{display:flex;justify-content:flex-end}`
  + `@media (prefers-reduced-motion:reduce){.mw-preparing__line{animation:none}.mw-brought__fold,.mw-req__mark,.mw-reqs__bars i{transition:none}}`;

/** The section's program and the palette switch's, written in `src/browser/board/collab-section.ts` and bundled into `dist/`
 * when the package builds. */
export const COLLAB_SECTION_SCRIPT = readFileSync(new URL("./board-collab-section.js", import.meta.url), "utf8").trim();

const DEMO_WORD = {
  history: "workbench.subtask-conversation.demo-history",
  "read-error": "workbench.subtask-conversation.demo-read-error",
  reset: "workbench.subtask-conversation.demo-reset",
} as const;

export function renderSubtaskSpecimen(state: SubtaskSpecimenState): string {
  const view = subtaskSpecimenView(state);
  const input = renderComposer({ kind: "ai", labels: { ...assistantComposerLabels(t.text, true), input: t.text("workbench.subtask-conversation.input") }, add: false,
    receiver: { label: t.text("workbench.subtask-conversation.writer"), icon: "user" }, ...(view.running ? { state: "running" as const } : {}),
    ...(view.inputUnavailable ? { disabled: { caption: view.status.label, reason: view.inputUnavailable } } : {}) });
  return renderSubtaskConversation({ view, labels: subtaskConversationLabels(), composerHtml: input }).replace('<section class=', `<section data-subtask-demo-state="${state}" class=`);
}
export function renderSubtaskConversationSection(): string {
  const states: readonly SubtaskSpecimenState[] = ["running", "round-ended", "answer", "approval", "stopped", "failed", "interrupted", "unavailable"];
  const tools = `<div class="mw-subtask-demo-tools">${(["history", "read-error", "reset"] as const).map(key => renderButton({ label: t.text(DEMO_WORD[key]), variant: "secondary", size: "sm", attrs: { "data-subtask-demo": key } })).join("")}</div>`;
  const figures = states.map(state => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(subtaskStateLabel(state))}</figcaption><div class="mw-subtask-specimen">${renderSubtaskSpecimen(state)}</div></figure>`).join("");
  const unreadable = renderSubtaskSpecimen("running").replace('<div class="mw-subtask__feedback" data-subtask-feedback role="status"></div>',
    `<div class="mw-subtask__feedback" data-subtask-feedback role="status">${escapeHtml(t.text("common.conversation.read-failed"))} ${renderButton({ label: t.text("common.conversation.read-again"), variant: "link", attrs: { "data-subtask-retry": true } })}</div>`);
  return `<section class="mw-catalog__section" id="subtask-conversation" data-primitive="subtask-conversation"><h2>${escapeHtml(t.text("workbench.subtask-conversation.title"))}</h2>`
    + `<p class="mw-catalog__hint">${escapeHtml(t.text("workbench.subtask-conversation.specimen-note"))}</p><div class="mw-catalog__specimens mw-subtask-specimens">${figures}`
    + `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(t.text("common.conversation.read-failed"))}</figcaption><div class="mw-subtask-specimen">${unreadable}</div></figure></div>${tools}</section>`;
}
export const SUBTASK_SPECIMEN_STYLES = `
  .mw-subtask-specimens { grid-template-columns: repeat(auto-fit, minmax(min(100%, 330px), 1fr)); }
  .mw-subtask-demo-tools { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 16px; }
  .mw-subtask-specimen { width: min(100%, 330px); height: 570px; min-width: 0; }
`;

/**
 * The component board's 外部会话 section: the two parts the external-sessions designs added (docs/design/sessions-sources/README.md
 * 「组件板新增」, batch 22), drawn from the design system (`renderPermitRow`, `renderTranscript`) in their normal and failing states.
 * The projects, paths and the conversation are sample data, written through the board's words; nothing is read from a Home and
 * no tool is called.
 */

function sessionFigure(caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption>${body}</figure>`;
}

interface Row { readonly id: string; readonly name: string; readonly line: string; readonly on: boolean; readonly note?: MwPermitNote; readonly badges?: string; readonly current?: boolean }

function permitRow(row: Row): string {
  const described = `catalog-permit-${row.id}`;
  const control = renderSwitch({ checked: row.on, attrs: { "aria-label": t.text("workbench.session-source-specimens.let-ai-read", { project: row.name }), "aria-describedby": described } });
  return renderPermitRow({ project: { id: row.id, name: row.name }, badges: row.badges, description: row.line, descriptionId: described, control, note: row.note, current: row.current, attrs: { "aria-busy": row.note?.kind === "saving" ? "true" : undefined } });
}

const onNote = (): MwPermitNote => ({ kind: "on", status: t.text("workbench.session-source-specimens.on"), text: t.text("workbench.session-source-specimens.on-note") });
const offNote = (): MwPermitNote => ({ kind: "off", status: t.text("workbench.session-source-specimens.off"), text: t.text("workbench.session-source-specimens.off-note") });

function statesSpecimen(): string {
  return `<div class="mw-permits">${[
    permitRow({ id: "project-demo", name: t.text("workbench.session-source-specimens.project-demo"), line: t.text("workbench.session-source-specimens.line-filed", { dir: "~/code/molis-work", n: 12 }), on: true, note: { kind: "saving", label: t.text("workbench.session-source-specimens.saving") }, badges: renderBadge({ label: t.text("workbench.session-source-specimens.current") }), current: true }),
    permitRow({ id: "project-growth", name: t.text("workbench.session-source-specimens.project-growth"), line: t.text("workbench.session-source-specimens.line-readable", { dir: "~/work/growth", n: 8 }), on: true, note: onNote() }),
    permitRow({ id: "project-research", name: "Research", line: t.text("workbench.session-source-specimens.line-filed", { dir: "~/research", n: 5 }), on: false, note: offNote() }),
    permitRow({ id: "project-brand", name: t.text("workbench.session-source-specimens.project-brand"), line: t.text("workbench.session-source-specimens.line-filed", { dir: "~/brand", n: 3 }), on: false, note: { kind: "failed", text: t.text("workbench.session-source-specimens.not-saved-still-off"), retry: t.text("workbench.session-source-specimens.retry") } }),
  ].join("")}</div>`;
}

function edgesSpecimen(): string {
  const team = renderPermitRow({
    project: { id: "project-team", name: t.text("workbench.session-source-specimens.project-team") }, badges: renderBadge({ label: t.text("workbench.session-source-specimens.team") }), description: t.text("workbench.session-source-specimens.line-team", { dir: "~/team/site", n: 6 }), action: true,
    control: renderStatusMark({ label: t.text("workbench.session-source-specimens.not-open-yet"), tone: "quiet", plain: true }) + renderButton({ label: t.text("workbench.session-source-specimens.view-sessions"), variant: "secondary", size: "sm" }),
  });
  const long = permitRow({ id: "project-long", name: t.text("workbench.session-source-specimens.project-long"), line: t.text("workbench.session-source-specimens.line-filed", { dir: "~/Documents/Clients/2026/Q4/very-long-folder-name-for-the-annual-review-and-planning", n: 214 }), on: false });
  const empty = permitRow({ id: "project-empty", name: "Onboarding", line: t.text("workbench.session-source-specimens.line-none", { dir: "~/onboarding" }), on: false });
  return `<div class="mw-permits">${team}${long}${empty}</div>`;
}

const people = (): Pick<MwTranscriptOptions, "you" | "tool" | "label"> => ({
  label: t.text("workbench.session-source-specimens.conversation"),
  you: { name: t.text("workbench.session-source-specimens.you"), mark: t.text("workbench.session-source-specimens.you-mark"), label: t.text("workbench.session-source-specimens.you-person") },
  tool: { name: "Claude Code", mark: "C", label: t.text("workbench.session-source-specimens.tool-ai", { tool: "Claude Code" }) },
});

function conversation(): MwTranscriptEntry[] {
  return [
    { kind: "note", text: t.text("workbench.session-source-specimens.started", { when: t.text("workbench.session-source-specimens.started-when"), dir: "~/code/molis-work" }) },
    { kind: "you", time: "13:02", text: t.text("workbench.session-source-specimens.say-1") },
    { kind: "tool", time: "13:03", text: t.text("workbench.session-source-specimens.say-2") },
    { kind: "step", icon: "file", action: t.text("workbench.session-source-specimens.read-file"), object: "apps/workbench/src/assistant-island.ts", result: t.text("workbench.session-source-specimens.lines-read", { n: 412 }) },
    { kind: "step", icon: "search", action: t.text("workbench.session-source-specimens.search"), object: "mw-receipt", result: t.text("workbench.session-source-specimens.matches-in-files", { n: 8, files: 3 }) },
    { kind: "tool", time: "13:05", text: t.text("workbench.session-source-specimens.say-3") },
    { kind: "step", icon: "edit", action: t.text("workbench.session-source-specimens.edit-file"), object: "packages/design-system/src/receipts.ts", result: "+38 −21" },
    { kind: "you", time: "13:20", text: t.text("workbench.session-source-specimens.say-4") },
    { kind: "tool", time: "13:21", text: t.text("workbench.session-source-specimens.say-5") },
    { kind: "step", icon: "terminal", action: t.text("workbench.session-source-specimens.run-command"), object: "node scripts/run-tests.mjs tests/input-receipts.test.ts", result: t.text("workbench.session-source-specimens.passed", { n: 14 }) },
  ];
}

function logSpecimen(): string {
  const entries = [...conversation(), { kind: "you", time: "14:18", text: t.text("workbench.session-source-specimens.say-6") } as const, { kind: "tool", time: "14:20", text: t.text("workbench.session-source-specimens.say-7"), status: t.text("workbench.session-source-specimens.running") } as const];
  return renderTranscript({ ...people(), entries, earlier: { label: t.text("workbench.session-source-specimens.load-earlier", { n: 73 }) } });
}

function searchSpecimen(): string {
  const entries = conversation().slice(6).map((entry, index) => (index === 1 && entry.kind === "you" ? { ...entry, focus: true } : entry));
  return `<div class="mw-session-board__search"><span>${escapeHtml(t.text("workbench.session-source-specimens.hits", { n: 3, term: t.text("workbench.session-source-specimens.search-term") }))}</span>${renderButton({ label: t.text("workbench.session-source-specimens.previous-hit"), variant: "ghost", size: "sm", icon: "chevron-up", iconOnly: true })}${renderButton({ label: t.text("workbench.session-source-specimens.next-hit"), variant: "ghost", size: "sm", icon: "chevron-down", iconOnly: true })}</div>`
    + renderTranscript({ ...people(), entries, highlight: t.text("workbench.session-source-specimens.search-term"), earlier: { label: t.text("workbench.session-source-specimens.loading-earlier", { n: 74 }), loading: true } });
}

function longSpecimen(): string {
  return renderTranscript({ ...people(), entries: [
    { kind: "you", time: "09:41", text: t.text("workbench.session-source-specimens.say-long") },
    { kind: "step", icon: "terminal", action: t.text("workbench.session-source-specimens.run-command"), object: "pnpm --filter @molis-ai/molis-work-design-system run build && node scripts/run-tests.mjs tests/ui-baseline.test.ts tests/soft-workbench-refinement.test.ts --jobs 1", result: t.text("workbench.session-source-specimens.passed", { n: 31 }) },
    { kind: "tool", time: "09:44", text: t.text("workbench.session-source-specimens.say-url") },
    { kind: "note", text: t.text("workbench.session-source-specimens.ended", { when: "09:52" }) },
  ] });
}

export function renderSessionSourceSection(): string {
  return `<section class="mw-catalog__section" id="session-sources" data-primitive="session-sources"><h2>${escapeHtml(t.text("workbench.session-source-specimens.title"))}</h2>
    <div class="mw-catalog__specimens">
      ${sessionFigure(t.text("workbench.session-source-specimens.permit-states"), statesSpecimen())}
      ${sessionFigure(t.text("workbench.session-source-specimens.permit-edges"), edgesSpecimen())}
      ${sessionFigure(t.text("workbench.session-source-specimens.log-normal"), logSpecimen())}
      ${sessionFigure(t.text("workbench.session-source-specimens.log-search"), searchSpecimen())}
      ${sessionFigure(t.text("workbench.session-source-specimens.log-long"), longSpecimen())}
    </div>
  </section>`;
}

/** The parts' look is the design system's; the board only lays the specimens out. */
export const SESSION_SOURCE_SECTION_STYLES = SESSION_SOURCE_STYLES
  + "#session-sources .mw-catalog__specimens{grid-template-columns:minmax(0,1fr)}#session-sources .mw-permits{width:min(640px,100%)}"
  + "#session-sources .mw-transcript{max-width:760px}"
  + ".mw-session-board__search{display:flex;align-items:center;gap:4px;color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}.mw-session-board__search>span{margin-right:4px}";

/**
 * The component board's 一轮待批 section: the parts 105-1b scheme D added (docs/design/batch-review-105-1b/README.md 「组件板新增」):
 * the round's group with its head and fold, the one-question card, the summary that submits the round together, and the card a
 * submission handed back because its content changed. Drawn by the product's own `renderAgentReviewSurface`; the page script
 * (browser/agent-review/) lays the person's choices on, so a state the script draws is set here the way it sets it.
 * The paths and commands are sample data; nothing is read from a Home and nothing is submitted.
 */

const AT = "2026-12-15T09:00:00.000Z";
const later = (seconds: number) => new Date(Date.parse(AT) + seconds * 1000).toISOString();

function reviewRow(run: string, id: string, document: AgentReviewDocument, requested_at: string): AgentReviewRow {
  return {
    decisions: { approve: { available: true }, reject: { available: true }, ...(document.kind === "command" && !document.grants ? { keep: ["permanent"] as const } : {}) },
    request: { review_id: `${run}:${id}`, reference: { owner: { kind: "agent-review", project_id: "board-sample", plugin_id: "board-plugin", install_id: "board-install" }, id: `${run}:${id}`, version: "sample-1" },
      run: { run_id: run, session_id: "board-session" }, project_id: "board-sample", plugin_id: "board-plugin", kind: document.kind, document, requested_at },
  } as AgentReviewRow;
}

const edit = (): AgentReviewDocument => ({ kind: "text-edit", target_path: "src/parser.ts", exists: true, before_text: "export const limit = 1;\nexport const retry = 0;\n", after_text: "export const limit = 1;\nexport const retry = 3;\nexport const backoff = 200;\n" });
const check = (): AgentReviewDocument => ({ kind: "command", command: "pnpm", args: ["test", "--", "parser.test.ts"], cwd: ".", timeout_ms: 120000, env_allowlist: ["PATH"], escalate: false });
const install = (args: string[]): AgentReviewDocument => ({ kind: "command", command: "npm", args: ["install", ...args], cwd: ".", timeout_ms: 120000, env_allowlist: ["PATH"], escalate: false, grants: { paths: [], network: true } });

const deck = (rows: readonly AgentReviewRow[]) => renderAgentReviewSurface({ rows, primitives: { escape: escapeHtml, icon, formatDate: value => value } });

function reviewDeckFigure(caption: string, body: string): string {
  return `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(caption)}</figcaption><div class="mw-review-deck-specimen">${body}</div></figure>`;
}

/** The summary page, as the page script shows it after the last card: the cards' sheet put away, the summary shown. */
const onSummary = (html: string) => html.replace(" data-deck-sheet>", " data-deck-sheet hidden>").replace(/(data-deck-summary[^>]*?) hidden>/, "$1>");

/** The first card as a submission handed it back: what it was, what it is now (the page script fills these from the Host's answer). */
function handedBack(html: string, was: string, now: string): string {
  return html.replace('data-deck-returned role="note" hidden><p data-deck-returned-text></p><dl data-deck-returned-diff hidden>',
    `data-deck-returned role="note"><p data-deck-returned-text>${escapeHtml(t.text("workbench.agent-review.deck-returned-changed"))}</p><dl data-deck-returned-diff>`)
    .replace("<dd translate=\"no\" data-deck-was></dd>", `<dd translate="no" data-deck-was>${escapeHtml(was)}</dd>`)
    .replace("<dd translate=\"no\" data-deck-now></dd>", `<dd translate="no" data-deck-now>${escapeHtml(now)}</dd>`);
}

export function renderReviewDeckSection(explicitSay?: CatalogSay): string {
  const say = resolveCatalogSay(explicitSay);
  const round = (run: string) => [reviewRow(run, "edit", edit(), later(0)), reviewRow(run, "check", check(), later(1)), reviewRow(run, "install", install(["zod"]), later(2))];
  const figures = [
    reviewDeckFigure(say("workbench.catalog-review-deck.first"), deck(round("board-round-first"))),
    reviewDeckFigure(say("workbench.catalog-review-deck.summary"), onSummary(deck(round("board-round-summary")))),
    reviewDeckFigure(say("workbench.catalog-review-deck.returned"), handedBack(deck([reviewRow("board-round-returned", "install", install(["zod@4"]), later(0)), reviewRow("board-round-returned", "check", check(), later(1))]), "npm install zod", "npm install zod@4")),
    reviewDeckFigure(say("workbench.catalog-review-deck.single"), deck([reviewRow("board-round-single", "check", check(), later(0))])),
  ].join("");
  return `<section class="mw-catalog__section" id="review-deck" data-primitive="review-deck"><h2>${escapeHtml(say("workbench.catalog-review-deck.title"))}</h2>`
    + `<p class="mw-catalog__hint">${escapeHtml(say("workbench.catalog-review-deck.note"))}</p><div class="mw-catalog__specimens mw-review-deck-specimens">${figures}</div></section>`;
}

export const REVIEW_DECK_SECTION_STYLES = `${AGENT_REVIEW_STYLES}
  .mw-review-deck-specimens { grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr)); }
  .mw-review-deck-specimen { width: min(100%, 480px); min-width: 0; }
`;
