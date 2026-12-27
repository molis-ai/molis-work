import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { TestContext } from "node:test";
import { sendUnhandledWebError, type WebLocale } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import type { ActionErrorBody } from "@molis-ai/molis-work-plugin-sdk";

/** Read the status and JSON the Host writes for this error, without opening a listener. */
export function hostErrorResponse(t: TestContext, error: Error, locale: WebLocale) {
  const response = new ServerResponse(new IncomingMessage(new Socket()));
  const end = t.mock.method(response, "end");
  runWithLocale(locale, () => sendUnhandledWebError(response, error));
  return { status: response.statusCode, body: JSON.parse(String(end.mock.calls[0]!.arguments[0])) as ActionErrorBody };
}
