import { AsyncLocalStorage } from "node:async_hooks";
import type { IncomingMessage } from "node:http";
import { shellPageRead } from "@molis-ai/molis-work-host-base";
import type { PersonalAccountLease } from "./personal-auth.js";
import { castTeamApproval, type TeamApprovalBallot } from "./team-spaces.js";
import { requestHost } from "./web-http.js";

/** Whose workbench a request came to. */
interface WorkbenchAccount { readonly request: IncomingMessage; readonly lease: PersonalAccountLease; assertCurrent?(): void }
const served = new AsyncLocalStorage<WorkbenchAccount | undefined>();

/** Serves one request of a workbench that an account is signed in to. */
export const withWorkbenchAccount = <T>(account: WorkbenchAccount | undefined, serve: () => T): T => served.run(account, serve);

/** Casts the person's vote on a team's pending decision, and says how many there are now. */
export type WorkbenchVote = (team: string, ballot: TeamApprovalBallot, signal?: AbortSignal) => Promise<number>;

/**
 * The vote of the person whose own workbench page is asking now, wherever in the workbench they decide: the approval dialog, the platform's
 * cards, the acceptance column or the line. None for a plugin's page, a command line, an external tool, or work that goes on by itself.
 */
export function workbenchVote(assertCurrent: () => void): WorkbenchVote | undefined {
  const account = served.getStore();
  if (!account || !shellPageRead(account.request, "http://" + requestHost(account.request))) return undefined;
  const current = () => { account.assertCurrent?.(); assertCurrent(); };
  return (team, ballot, signal) => { current(); return castTeamApproval(account.lease, team, ballot, current, signal); };
}
