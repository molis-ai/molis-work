import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { format, icon, listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { buildCodeIntelligenceHtml, missingLanguages } from "../../page/code-intelligence-parts.js";
import { buildEnvironmentChecklistHtml, buildRoundMaterialsHtml, environmentAttention, roundMaterialTally } from "../../page/recovery-parts.js";
import { el } from "../dom.js";
import { skillLine } from "../run-parts.js";
import type { Page } from "./page.js";
import type { RunView } from "./shapes.js";

type Readiness = Page["s"]["state"]["environment_readiness"];

/**
 * What a round was prepared with — its environment, what it could understand, its materials and Skills — folds into one line once nothing in it
 * waits on the person, so the answer is what the reader meets first (screen-polish §6.2, §6.3; POLISH-24). The cards stay
 * inside, one click away. Something to handle opens the fold and marks its line amber (POLISH-26: amber only where the
 * person is asked for something).
 */
function setOpen(fold: HTMLDetailsElement, open: boolean): void {
  if (fold.open === open) return;
  fold.dataset.expectedOpen = String(open);
  fold.open = open;
}

function foldOf(parent: Element): HTMLDetailsElement {
  let fold = parent.querySelector<HTMLDetailsElement>(":scope > [data-coding-prep]");
  if (fold) return fold;
  fold = el("details", "", "coding-prep mw-disclosure");
  fold.dataset.codingPrep = "";
  const summary = el("summary", "", "coding-prep-line");
  const mark = el("span", "", "coding-prep-mark");
  mark.setAttribute("aria-hidden", "true");
  summary.append(mark, el("span", "", "coding-prep-text"));
  summary.insertAdjacentHTML("beforeend", icon("chevron-down"));
  // Once the person (or Chromium ⌘F auto-open) opens or closes it, the fold is theirs: later draws leave it as they left it.
  fold.addEventListener("toggle", () => {
    if (fold!.dataset.expectedOpen === String(fold!.open)) { delete fold!.dataset.expectedOpen; return; }
    delete fold!.dataset.expectedOpen;
    fold!.dataset.chosen = "true";
  });
  fold.append(summary);
  return fold;
}

type Card = readonly [mark: "codingEnvChecklist" | "codingCodeIntel" | "codingRoundMaterials" | "codingSkills", className: string, html: string];

/** One card inside the fold, kept across draws so an open disclosure or a focused button in it survives polling. */
function card(fold: HTMLElement, after: Element, [mark, className, html]: Card): Element {
  let box = [...fold.children].find((node): node is HTMLElement => node instanceof HTMLElement && node.dataset[mark] !== undefined);
  if (!html) { box?.remove(); return after; }
  if (!box) {
    box = el("div", "", className);
    box.dataset[mark] = "";
    after.after(box);
  }
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; }
  return box;
}

function draw(fold: HTMLDetailsElement, line: string, attention: number, limited: boolean, cards: readonly Card[]) {
  fold.dataset.attention = String(attention > 0);
  const mark = fold.querySelector<HTMLElement>(".coding-prep-mark")!, text = fold.querySelector<HTMLElement>(".coding-prep-text")!;
  mark.dataset.mwState = attention > 0 ? "verify" : limited ? "idle" : "done";
  if (text.textContent !== line) text.textContent = line;
  // In the order the round met them: where it worked, what it could understand, what it took in, the methods it used.
  let after: Element = fold.querySelector(":scope > summary")!;
  for (const one of cards) after = card(fold, after, one);
  // Something new to handle opens it again even after the person closed it; otherwise their choice stands.
  if (attention > 0 && fold.dataset.asked !== "true") { setOpen(fold, true); fold.dataset.asked = "true"; }
  else if (attention === 0) { delete fold.dataset.asked; if (fold.dataset.chosen !== "true") setOpen(fold, false); }
}

const workspaceName = (readiness: NonNullable<Readiness>) => readiness.canonical_path?.split("/").filter(Boolean).at(-1) ?? "";

/** What the line says when the environment asks for something: the inspection could not be finished, or how many rows wait. */
const asks = (readiness: NonNullable<Readiness>, attention: number) =>
  readiness.status === "unavailable" ? uiText.text("coding.env.unavailable") : uiText.text("coding.env.status.attention", { count: attention });

/** The languages a round can not look definitions and errors up in, in words. */
const limited = (languages: readonly string[]): string[] => languages.length ? [uiText.text("coding.prep.limited", { languages: listArg(languages) })] : [];

/** The welcome of a session with no round yet: the environment the first round would start in. */
export function drawWelcomePrep(page: Page, readiness: Readiness, matches: boolean): void {
  const { turns } = page, html = matches ? buildEnvironmentChecklistHtml(readiness) : "";
  if (!html || !readiness) { turns.querySelector(":scope > [data-coding-prep]")?.remove(); return; }
  const fold = foldOf(turns), attention = environmentAttention(readiness);
  if (!fold.isConnected) turns.append(fold);
  const limits = readiness.status === "unavailable" ? [] : limited(missingLanguages(readiness));
  const line = readiness.status === "unavailable" || attention > 0
    ? uiText.text("coding.env.title") + " · " + asks(readiness, attention)
    : [limits.length ? uiText.text("coding.env.title") : uiText.text("coding.prep.env-ready"), workspaceName(readiness), ...limits].filter(Boolean).join(" · ");
  draw(fold, line, attention, limits.length > 0, [["codingEnvChecklist", "coding-env-checklist", html]]);
}

/** Whether the environment read for the session is the one this round ran in. */
function readinessMatchesRun(run: RunView, readiness: Readiness): boolean {
  if (!readiness) return false;
  if (run.frozen?.directories?.execution.kind === "worktree") return false;
  const runDir = run.frozen?.directory?.canonical_path;
  return !runDir || !readiness.canonical_path || runDir === readiness.canonical_path;
}

/**
 * What the round was prepared with, in one line (`shown`: the environment, when it is this round's). What the round could not do is its own
 * fact and stays on the line, the newest round's or not: the languages it could not look into, the settings it could not read, the materials
 * it was given only the beginning of.
 */
export function roundPrepLine(run: RunView, shown: Readiness | null): { readonly text: string; readonly limited: boolean } {
  const understood = run.frozen?.code_intelligence, environment = shown ? environmentAttention(shown) : 0, facts = shown && shown.status !== "unavailable" ? shown : null;
  const { count, clipped } = roundMaterialTally(run), ready = understood?.languages.filter(row => row.state === "ready").length ?? 0;
  const limits = [...(understood?.problem !== undefined ? [uiText.text("coding.code-intel.config-summary")] : []), ...limited(missingLanguages(understood ?? facts ?? undefined)),
    ...(clipped && isTerminalOrReconcilingAgentPhase(run.phase) ? [uiText.text("coding.prep.clipped", { count: clipped })] : [])];
  const parts = [...(facts ? [uiText.text(facts.is_git_repo ? "coding.prep.repo" : "coding.prep.folder")] : []), ...(count ? [uiText.text("coding.prep.materials", { count })] : []),
    ...(run.skill_picks?.length ? [uiText.text("coding.prep.skills", { count: run.skill_picks.length })] : [])];
  const had = shown && environment > 0 ? [asks(shown, environment)] : parts.length ? [format.list.text(parts)] : ready ? [uiText.text("coding.code-intel.ready", { count: ready })] : [];
  return { text: uiText.text("coding.prep.title", { details: [...had, ...limits].join(" · ") }), limited: limits.length > 0 };
}

/**
 * A round's fold: the environment (the newest round only: it is the session's environment now), which languages it could understand, the
 * materials it took in and the Skills it used, under its one line. Something to handle opens the newest round's. Null when the round has
 * none of them.
 */
export function runPrep(page: Page, block: HTMLElement, run: RunView, last: boolean): HTMLDetailsElement | null {
  const readiness = page.s.state.environment_readiness, shown = last && readinessMatchesRun(run, readiness) ? readiness : null, understood = run.frozen?.code_intelligence;
  const cards: Card[] = [["codingEnvChecklist", "coding-env-checklist", shown ? buildEnvironmentChecklistHtml(shown, { languages: !understood }) : ""],
    ["codingCodeIntel", "coding-code-intel", buildCodeIntelligenceHtml(understood)],
    ["codingRoundMaterials", "coding-round-materials", buildRoundMaterialsHtml(run)], ["codingSkills", "coding-round-skills", skillLine(run.ref.run_id, run.skill_picks)]];
  if (cards.every(([, , html]) => !html)) { block.querySelector(":scope > [data-coding-prep]")?.remove(); return null; }
  const fold = foldOf(block), line = roundPrepLine(run, shown);
  draw(fold, line.text, (shown ? environmentAttention(shown) : 0) + (last && understood?.problem !== undefined ? 1 : 0), line.limited, cards);
  return fold;
}

/**
 * The environment was read again. The newest round's fold says what it says now, and is made right under the task when the
 * round had nothing to fold until this read; a round that is no longer the newest gives the environment up (it is the
 * session's environment now, not that round's). `drawn` are the rounds this same pass has just drawn, fold included.
 */
export function refreshRunPrep(page: Page, drawn: ReadonlySet<string> = new Set()): void {
  const { s, turns } = page, newest = s.lastRun?.ref.run_id;
  for (const block of turns.querySelectorAll<HTMLElement>(":scope > [data-run]")) {
    const last = block.dataset.run === newest, had = block.querySelector(":scope > [data-coding-prep]");
    if (drawn.has(block.dataset.run ?? "") || (!last && !had?.querySelector(":scope > [data-coding-env-checklist]"))) continue;
    const run = last ? s.lastRun : s.allRuns.find(one => one.ref.run_id === block.dataset.run);
    const fold = run ? runPrep(page, block, run, last) : null;
    if (!fold || had) continue;
    let after = block.querySelector(":scope > [data-kind=user]");
    while (after?.nextElementSibling?.hasAttribute("data-coding-msg-more")) after = after.nextElementSibling;
    if (after) after.after(fold); else block.prepend(fold);
  }
}
