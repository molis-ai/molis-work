import { parentPort, workerData } from "node:worker_threads";
import { extractMaterialHtml, extractMaterialText, materialWorkerRefusal } from "./material-text.js";

try {
  const result = workerData.kind === "document" ? extractMaterialHtml(workerData.html, true)
    : extractMaterialText(workerData.bytes, workerData.format, workerData.markdown, workerData.limits);
  parentPort!.postMessage({ result });
} catch (error) { parentPort!.postMessage(materialWorkerRefusal(error)); }
