import { parentPort, workerData } from "node:worker_threads";
import { extractMaterialHtml, extractMaterialTextRaw, materialWorkerRefusal } from "./material-text-core.js";

try {
  const result = workerData.kind === "document" ? extractMaterialHtml(workerData.html, true)
    : extractMaterialTextRaw(workerData.bytes, workerData.format, workerData.markdown, workerData.limits);
  parentPort!.postMessage({ result });
} catch (error) { parentPort!.postMessage(materialWorkerRefusal(error)); }
