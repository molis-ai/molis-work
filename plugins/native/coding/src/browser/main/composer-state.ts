import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { Page } from "./page.js";

/** The way of working a round's role came from; a parallel round's is left out, its assignments being chosen anew each time. */
export const INTENT_BY_ROLE: Readonly<Record<string, string>> = { builder: "execute", writer: "edit", reader: "discuss", reviewer: "review", planner: "plan", coordinator: "collaborate" };

/** The ways of working whose round changes nothing, with what the empty box then asks for; never inferred from the words sent. */
const READ_ONLY_PROMPTS: Readonly<Record<string, string>> = {
  discuss: "coding.composer.placeholder-discuss", plan: "coding.composer.placeholder-plan", review: "coding.composer.placeholder-review",
};

/** A round of the session on show is under way (paused included): words go to it, and stop and pause are offered. */
export const roundActive = (page: Page) => Boolean(page.s.lastRun && !isTerminalOrReconcilingAgentPhase(page.s.lastRun.phase));

/** The way of working the words sent now go to: the round's own while one runs, else the one chosen for the next. */
export const wayNow = (page: Page): string | undefined => roundActive(page) ? INTENT_BY_ROLE[page.s.lastRun!.frozen.role_id] : page.s.intent;

export const changesNothing = (way: string | undefined) => way !== undefined && way in READ_ONLY_PROMPTS;

/** The empty box asks for what the way of working is for, and says first when it changes no files. */
export function promptOf(page: Page): string {
  const way = wayNow(page);
  return page.readText(!changesNothing(way) ? "coding.composer.placeholder" : roundActive(page) ? "coding.composer.placeholder-readonly-round" : READ_ONLY_PROMPTS[way!]!);
}

/**
 * The composer and what sets the next round (each a button by the box opening a dialog of that name) are shut while a session is
 * made, until its first read, and while sending.
 */
export function unread(page: Page): boolean {
  return page.s.creating || !page.refs.draft.owns(page.s.current);
}

export function sessionSending(page: Page, id = page.s.current): boolean {
  return page.s.sending || Boolean(id && page.s.sendingSessions?.has(id));
}

export function shut(page: Page): boolean {
  return sessionSending(page) || unread(page);
}
