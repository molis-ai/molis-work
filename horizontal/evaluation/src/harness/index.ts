// What an evaluation or an end-to-end test runs in instead of the person's own Home and model. A Host in ordinary use imports none of it.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { DEFAULT_HOME_DIRNAME, releaseHeldHomeSqlite, resolveHomeDirectory } from "@molis-ai/molis-work-storage";

/** An evaluation was about to run on, inside or around the person's own Home. Nothing was touched. */
export class EvaluationHomeRefused extends Error {
  override readonly name = "EvaluationHomeRefused";
  constructor(readonly path: string, why: string) { super(`REFUSED: ${path} ${why}`); }
}

const inside = (outer: string, path: string): boolean => {
  const step = relative(outer, path);
  return step === "" || (!step.startsWith("..") && !isAbsolute(step));
};

/** Refuses a path that is, holds or lies in the product's own Home, links resolved. Returns the path it stands for. */
export function refuseProductHome(path: string): string {
  const resolved = resolveHomeDirectory(path), product = resolveHomeDirectory(join(homedir(), DEFAULT_HOME_DIRNAME));
  if (inside(product, resolved)) throw new EvaluationHomeRefused(path, "is the product's own Home or lies in it; an evaluation runs in a directory of its own.");
  if (inside(resolved, product)) throw new EvaluationHomeRefused(path, "holds the product's own Home; give an evaluation an empty directory of its own.");
  return resolved;
}

export interface IsolatedEvalHome {
  readonly home: string;
  /** What a process that works on this Home is started with, so nothing in it falls back to the person's own Home or keychain. */
  readonly env: { readonly MOLIS_WORK_HOME: string; readonly MOLIS_WORK_SECRET_BACKEND: "file" };
  remove(): void;
}

/**
 * An empty Home for one evaluation: a new directory, or `at` when that is empty or not there yet. The caller removes it when the work on it has
 * ended; whatever it held, fixture content and a stand-in's token only, goes with it.
 */
export function isolatedEvalHome(at?: string): IsolatedEvalHome {
  let home: string;
  if (at === undefined) home = resolveHomeDirectory(mkdtempSync(join(tmpdir(), "molis-eval-home-")));
  else {
    home = refuseProductHome(at);
    if (existsSync(home) && readdirSync(home).length) throw new EvaluationHomeRefused(at, "is not empty; an evaluation never writes over what is there.");
    mkdirSync(home, { recursive: true, mode: 0o700 });
  }
  return {
    home, env: { MOLIS_WORK_HOME: home, MOLIS_WORK_SECRET_BACKEND: "file" },
    remove: () => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); },
  };
}

/** One request as the stand-in's script sees it: an OpenAI chat completion, taken apart. */
export interface StandInRequest {
  readonly model: string;
  readonly system: string;
  /** The last message of the person's side, as text. */
  readonly user: string;
  /** What the round's tools answered so far, in order. */
  readonly tool_results: readonly { readonly call_id: string; readonly text: string }[];
  readonly tools: readonly string[];
  readonly body: Readonly<Record<string, unknown>>;
}

/** What the stand-in answers: words, calls of the tools it was offered, or both. */
export interface StandInAnswer {
  readonly text?: string;
  readonly calls?: readonly { readonly name: string; readonly input: unknown }[];
  /** Absent: the provider reports none, and the platform must say so. */
  readonly usage?: { readonly input: number; readonly output: number; readonly cache_read?: number };
}

export interface StandInModelServer {
  /** What a model provider's address is set to; the port is this machine's and only this machine can reach it. */
  readonly baseUrl: string;
  readonly requests: readonly StandInRequest[];
  close(): Promise<void>;
}

const textOf = (content: unknown): string => typeof content === "string" ? content
  : Array.isArray(content) ? content.flatMap(part => typeof (part as { text?: unknown }).text === "string" ? [(part as { text: string }).text] : []).join("\n") : "";

/** A chat completion body as the stand-in reads it, for a test that serves the requests itself. */
export function standInRequest(body: Record<string, unknown>): StandInRequest {
  const messages = (Array.isArray(body.messages) ? body.messages : []) as { readonly role?: string; readonly content?: unknown; readonly tool_call_id?: string }[];
  return {
    model: String(body.model ?? "stand-in"), body,
    system: messages.filter(message => message.role === "system" || message.role === "developer").map(message => textOf(message.content)).join("\n\n"),
    user: textOf(messages.filter(message => message.role === "user").at(-1)?.content),
    tool_results: messages.filter(message => message.role === "tool").map(message => ({ call_id: message.tool_call_id ?? "", text: textOf(message.content) })),
    tools: ((Array.isArray(body.tools) ? body.tools : []) as { readonly function?: { readonly name?: string } }[]).flatMap(tool => tool.function?.name ?? []),
  };
}

function usageOf(usage: NonNullable<StandInAnswer["usage"]>) {
  return { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output,
    ...(usage.cache_read === undefined ? {} : { prompt_tokens_details: { cached_tokens: usage.cache_read } }) };
}

/**
 * A model that answers from a script, on a loopback port: an isolated Home reaches it through its real transport, so nothing global is replaced and
 * nothing leaves the machine. `answer` gets every request, the judge's included, and may throw to fail that one request.
 */
export async function startStandInModelServer(answer: (request: StandInRequest) => StandInAnswer | Promise<StandInAnswer>): Promise<StandInModelServer> {
  const requests: StandInRequest[] = [];
  let calls = 0;
  const server = createServer(async (incoming, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(Buffer.from(chunk as Buffer));
      const request = standInRequest(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
      requests.push(request);
      const given = await answer(request), id = `stand-in-${requests.length}`, usage = given.usage && usageOf(given.usage);
      const tool_calls = given.calls?.map((call, index) => ({ index, id: `call-${++calls}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.input) } }));
      const message = { role: "assistant", content: given.text ?? (tool_calls?.length ? null : ""), ...(tool_calls?.length ? { tool_calls } : {}) };
      const finish_reason = tool_calls?.length ? "tool_calls" : "stop";
      if (request.body.stream !== true) {
        response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        response.end(JSON.stringify({ id, object: "chat.completion", model: request.model, choices: [{ index: 0, message, finish_reason }], ...(usage ? { usage } : {}) }));
        return;
      }
      const frame = (choices: unknown[], more = {}) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: request.model, choices, ...more })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream; charset=utf-8" });
      response.end(`${frame([{ index: 0, delta: message, finish_reason: null }])}${frame([{ index: 0, delta: {}, finish_reason }], usage ? { usage } : {})}data: [DONE]\n\n`);
    } catch (error) {
      if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end(String(error));
    }
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests,
    close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

/** The name of the one tool a fixed-shape answer is asked through, whichever protocol the model speaks (decision 99). */
const SUBMIT = "submit_answer";

/** The data a fixed-shape answer is asked over, as the Host fenced it. */
function askedOver(request: StandInRequest): Readonly<Record<string, unknown>> | undefined {
  const open = request.user.indexOf("{"), close = request.user.lastIndexOf("}");
  return request.tools.includes(SUBMIT) && open >= 0 && close > open ? JSON.parse(request.user.slice(open, close + 1)) as Record<string, unknown> : undefined;
}

/** What a judge is asked, when this request is the judge's: the person's request, the delivered text and the points. */
export function judgedIn(request: StandInRequest): { readonly request: string; readonly text: string; readonly points: readonly { readonly point_id: string; readonly statement: string }[] } | undefined {
  const asked = askedOver(request);
  return Array.isArray(asked?.points) ? asked as unknown as ReturnType<typeof judgedIn> : undefined;
}

/** When this request asks which of the person's memories help with a round: all it was shown. */
export function everyMemoryAsked(request: StandInRequest): StandInAnswer | undefined {
  const candidates = askedOver(request)?.candidates;
  return Array.isArray(candidates) ? { calls: [{ name: SUBMIT, input: { positions: candidates.map((candidate: { readonly position: number }) => candidate.position) } }], usage: { input: 30, output: 12 } } : undefined;
}

/** A scripted judge's answer: `holds` says, point by point, whether its statement is true of the text. */
export function judgeAnswer(asked: NonNullable<ReturnType<typeof judgedIn>>, holds: (point: { readonly point_id: string; readonly statement: string }, text: string) => boolean): StandInAnswer {
  return { calls: [{ name: SUBMIT, input: { points: asked.points.map(point => ({ point_id: point.point_id, true_of_answer: holds(point, asked.text) ? "yes" : "no", quote: "" })) } }], usage: { input: 30, output: 12 } };
}
