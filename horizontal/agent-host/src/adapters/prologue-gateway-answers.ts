import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelAnswerFields, ModelAnswerReader } from "@prologue/sdk";
import type { PrologueGatewayErrorMetadata } from "../inference.js";

const EFFECTIVE_MAX_OUTPUT = "x-molis-effective-max-output-tokens";
const FEES = ["settledCredits", "billedUnits", "chargedCredits", "fee", "feeUnits"] as const;
const REJECTION = ["", "error."] as const;
const FIELDS: ModelAnswerFields = { headers: [EFFECTIVE_MAX_OUTPUT],
  rejection: REJECTION.flatMap(at => ["code", "retryable", ...FEES].map(name => at + name)) };

/** What the Molis gateway said to the latest send of one single call. */
export interface GatewayAnswer {
  error?: PrologueGatewayErrorMetadata;
  effectiveMaxOutputTokens?: string;
}

const heard = new AsyncLocalStorage<GatewayAnswer>();

/** Runs one single call and keeps what the gateway says to it. A round needs none of it: the runtime tells how a send went. */
export function hearGateway<T>(run: (answer: GatewayAnswer) => Promise<T>): Promise<T> {
  const answer: GatewayAnswer = {};
  return heard.run(answer, () => run(answer));
}
export const gatewayError = (): PrologueGatewayErrorMetadata | undefined => heard.getStore()?.error;

/**
 * The Molis gateway bills the person's credits, so only it knows whether a refused request may be sent again without being billed twice: it
 * says so in the refusal, and nothing else counts, no status code and no fee it does not call zero. How long to wait, how often, and what
 * the person sees of it are the runtime's, as for every other service.
 */
export function gatewayAnswers(isGateway: (credentialRef: { readonly id: string }) => boolean): ModelAnswerReader {
  return {
    fieldsFor({ credentialRef }) {
      const answer = heard.getStore();
      // Asked before each send: what an earlier one was told is not said of this one.
      if (answer) { delete answer.error; delete answer.effectiveMaxOutputTokens; }
      return credentialRef && isGateway(credentialRef) ? FIELDS : undefined;
    },
    read({ status, headers, rejection }) {
      const answer = heard.getStore();
      if (status < 400) {
        const most = headers[EFFECTIVE_MAX_OUTPUT];
        if (answer && most !== undefined && /^(?:0|[1-9][0-9]*)$/u.test(most)) answer.effectiveMaxOutputTokens = most;
        return undefined;
      }
      const said = (name: string) => REJECTION.map(at => rejection[at + name]);
      const code = said("code").find(value => typeof value === "string"), retryable = said("retryable").find(value => typeof value === "boolean");
      if (answer && (code !== undefined || retryable !== undefined)) answer.error = { ...(code === undefined ? {} : { code }), ...(retryable === undefined ? {} : { retryable }) };
      const fees = FEES.flatMap(said).filter(fee => fee !== undefined);
      const allowed = said("retryable").every(flag => flag === undefined || flag === true);
      const stopped = said("code").some(value => value === "CLIENT_CANCELLED" || value === "TEAM_AI_CANCELLED" || value === "UPSTREAM_CHARGED");
      return { sendAgain: !stopped && status !== 499 && allowed && retryable === true && fees.length > 0 && fees.every(fee => fee === "0" || fee === 0) };
    },
  };
}

/** HTTP 200 can end in a gateway error before any assistant delta. Read only the
 * structured error event, across transport chunks, without retaining the answer. */
export function gatewayStreamErrors(): ((chunk: string) => void) | undefined {
  const answer = heard.getStore();
  if (!answer) return undefined;
  let tail = "";
  return chunk => {
    const events = (tail + chunk).split(/\r?\n\r?\n/u);
    tail = events.pop()!.slice(-4096);
    for (const event of events) {
      if (!event.startsWith("event: error")) continue;
      const lines = event.split(/\r?\n/u);
      if (lines[0] !== "event: error") continue;
      const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5)).join("\n");
      try {
        const detail = JSON.parse(data);
        if (detail?.code === "UPSTREAM_CHARGED" && detail.retryable === false) {
          answer.error = { code: "UPSTREAM_CHARGED", retryable: false };
        }
      } catch { /* The runtime handles malformed provider frames. */ }
    }
  };
}
