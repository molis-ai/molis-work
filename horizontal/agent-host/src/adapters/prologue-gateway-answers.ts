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
      return { sendAgain: retryable === true && FEES.flatMap(said).every(fee => fee === undefined || fee === "0" || fee === 0) };
    },
  };
}
