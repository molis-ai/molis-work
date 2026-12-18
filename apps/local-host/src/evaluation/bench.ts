import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EvaluationModelChoice, EvaluationSampleView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { EvaluationBenchFailure, type EvaluationBench, type EvaluationBenchRequest, type EvaluationBenchResult } from "@molis-ai/molis-work-service-evaluation";
import { isolatedEvalHome } from "@molis-ai/molis-work-service-evaluation/harness";
import { SYSTEM_PROXY_ENV_NAMES } from "../pinned-http.js";
import { evaluationHostErrors } from "./errors.js";
import type { RoomModel } from "./room.js";

export interface BenchOrder { readonly sample: EvaluationSampleView; readonly model: RoomModel }
export type BenchReply =
  | { readonly t: "done"; readonly result: EvaluationBenchResult }
  | { readonly t: "failed"; readonly reason: EvaluationBenchFailure["reason"]; readonly message: string };

/** How long a question that was told to stop has to close its Host before its process is ended. A Host gives its own steps 10 s. */
const LEAVE_MS = 12_000;
/** The names of a question's two folders. Its process deletes them itself when this process is gone first (`bench-process.ts`). */
export const ROOM_PREFIX = "molis-eval-room-", OWN_PREFIX = "molis-eval-user-";

/** What the process is started with: what a program needs to run at all, the machine's proxy, and an empty home directory that is not the person's. */
function environment(own: string): Record<string, string> {
  const passed = Object.fromEntries(["PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "SystemRoot", "ELECTRON_RUN_AS_NODE", ...SYSTEM_PROXY_ENV_NAMES].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []));
  return { ...passed, HOME: own, USERPROFILE: own };
}

async function run(order: BenchOrder, signal?: AbortSignal): Promise<EvaluationBenchResult> {
  signal?.throwIfAborted();
  const room = isolatedEvalHome(mkdtempSync(join(tmpdir(), ROOM_PREFIX))), own = mkdtempSync(join(tmpdir(), OWN_PREFIX));
  const child = spawn(process.execPath, [fileURLToPath(new URL("./bench-process.js", import.meta.url))],
    { cwd: own, stdio: ["ignore", "ignore", "pipe", "ipc"], serialization: "advanced", env: { ...environment(own), ...room.env } });
  let said = "", force: ReturnType<typeof setTimeout> | undefined;
  child.stderr!.setEncoding("utf8").on("data", (text: string) => { said = (said + text).slice(-2_000); });
  const stop = () => { child.kill("SIGTERM"); force ??= setTimeout(() => child.kill("SIGKILL"), LEAVE_MS); };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const reply = await new Promise<BenchReply | undefined>((resolve, reject) => {
      let given: BenchReply | undefined;
      child.once("error", reject);
      child.on("message", (message: BenchReply) => { given = message; });
      // Its Home can be deleted only once the process is gone.
      child.once("exit", () => resolve(given));
      child.send(order, error => { if (error) reject(error); });
    });
    signal?.throwIfAborted();
    if (reply?.t === "done") return reply.result;
    throw new EvaluationBenchFailure(reply?.reason ?? "failed", reply?.message ?? `The question's process ended without an answer: ${said}`);
  } finally {
    clearTimeout(force);
    signal?.removeEventListener("abort", stop);
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await new Promise(resolve => child.once("exit", resolve)); }
    room.remove();
    rmSync(own, { recursive: true, force: true });
  }
}

/** Questions done in processes of their own, with the model `resolve` gives each time: one the person has since removed is not used again. */
export function evaluationBench(resolve: (choice?: EvaluationModelChoice) => Promise<RoomModel | null>): EvaluationBench {
  const chosen = async (choice?: EvaluationModelChoice): Promise<RoomModel> => {
    const model = await resolve(choice);
    if (!model) throw evaluationHostErrors.model_required("No text model is set up", { key: "common.error.model-required" });
    return model;
  };
  return {
    do: async ({ sample, model, signal }: EvaluationBenchRequest) => {
      // A model removed since the round began is the same to a round as one that stopped answering.
      const given = await chosen(model).catch((error: unknown) => {
        throw error instanceof ActionError && error.code === "evaluation_host.model_required" ? new EvaluationBenchFailure("model_unavailable", error.message) : error;
      });
      return run({ sample, model: given }, signal);
    },
    resolveModel: async choice => {
      const { provider, model } = await chosen(choice);
      return { provider_id: provider.provider_id, model_id: model.model_id, provider_name: provider.display_name };
    },
  };
}
