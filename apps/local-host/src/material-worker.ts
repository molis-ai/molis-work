import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { Worker } from "node:worker_threads";
import { materialErrors } from "./material-text.js";

type MaterialWorker = "material-pdf-worker.js" | "material-documents-worker.js" | "material-html-worker.js" | "material-office-worker.js";
/** Production parsers use their packaged worker, including when a test imports Host source. */
export async function runMaterialWorker<T>(module: MaterialWorker, data: unknown,
  options: { signal?: AbortSignal; timeoutMs?: number }, _subject: string): Promise<T> {
  options.signal?.throwIfAborted();
  const timeoutMs = options.timeoutMs;
  if (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)) throw materialErrors.invalid_limits("Invalid extraction timeout", { key: "common.error.invalid" });
  const worker = new Worker(new URL(`./${module}`, import.meta.resolve("@molis-ai/molis-work-app-local-host")),
    { workerData: data, resourceLimits: { maxOldGenerationSizeMb: 256 } });
  let timer: ReturnType<typeof setTimeout> | undefined, abort: (() => void) | undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      abort = () => reject(options.signal!.reason);
      worker.once("message", (message: { result?: T; text?: ActionErrorText; passwordRequired?: boolean }) => {
        if (options.signal?.aborted) { reject(options.signal.reason); return; }
        if (message.result !== undefined) resolve(message.result);
        else if (module === "material-pdf-worker.js" && message.passwordRequired) reject(materialErrors.locked_pdf("PDF requires a password", { key: "workbench.material-native.error.locked-pdf" }));
        else reject(materialErrors.extraction_failed(`Extraction failed in ${module}`, message.text ?? { key: "workbench.material-native.error.extraction-failed" }));
      });
      worker.once("error", error => {
        const failure = materialErrors.extraction_failed("Material parser worker failed", { key: "workbench.material.error.split" });
        failure.cause = error; reject(failure);
      });
      worker.once("exit", () => reject(materialErrors.extraction_failed("Material worker exited before replying", { key: "workbench.material-native.error.extraction-failed" })));
      options.signal?.addEventListener("abort", abort, { once: true });
      if (timeoutMs !== undefined) timer = setTimeout(() => reject(materialErrors.timeout(`Extraction timed out in ${module}`, { key: "workbench.material-native.error.timeout" })), timeoutMs);
      if (options.signal?.aborted) abort();
    });
  } finally {
    clearTimeout(timer); if (abort) options.signal?.removeEventListener("abort", abort);
    await worker.terminate();
  }
}
