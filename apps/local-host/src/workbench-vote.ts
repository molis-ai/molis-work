import type { IncomingMessage } from "node:http";
import { currentWebRequest, shellCardRequest, shellPageRead } from "@molis-ai/molis-work-host-base";
import type { PersonalAccountLease } from "./personal-auth.js";
import { castTeamApproval, type TeamApprovalBallot } from "./team-spaces.js";
import { requestHost } from "./web-http.js";

/** Whose workbench a request came to. */
interface WorkbenchAccount { readonly lease: PersonalAccountLease; assertCurrent?(): void }
const accounts = new WeakMap<IncomingMessage, WorkbenchAccount>();

/** Notes the account signed in to the workbench that serves this request. */
export function noteWorkbenchAccount(request: IncomingMessage, account: WorkbenchAccount): void { accounts.set(request, account); }

/** Casts the person's vote on a team's pending decision, and says how many there are now. */
export type WorkbenchVote = (team: string, ballot: TeamApprovalBallot, signal?: AbortSignal) => Promise<number>;

/**
 * The vote of the person whose own workbench page is asking now, wherever in the workbench they decide: the approval dialog, the acceptance
 * column, the line, or the platform's own card over a plugin page (`card`), whose route has checked that page. None for what a plugin's page
 * asks itself, a command line, an external tool, or work that goes on by itself.
 */
export function workbenchVote(assertCurrent: () => void, card: boolean): WorkbenchVote | undefined {
  const request = currentWebRequest(), account = request && accounts.get(request);
  if (!account || !(card ? shellCardRequest : shellPageRead)(request, "http://" + requestHost(request))) return undefined;
  const current = () => { account.assertCurrent?.(); assertCurrent(); };
  return (team, ballot, signal) => { current(); return castTeamApproval(account.lease, team, ballot, current, signal); };
}
