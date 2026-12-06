import type { GeneratedImage } from "./contract.js";
import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { imagesErrors, isImagesFailure } from "./error.js";

interface ProviderImage { bytes: Buffer; mime: GeneratedImage["mime_type"] }
export type { PluginImageGenerationRequest as ImageProviderRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginImageGenerationRequest as ImageProviderRequest } from "@molis-ai/molis-work-contracts/platform/plugin";

export function normalizeImageBaseUrl(value: string): string {
  const url = safeUrl(value);
  if (url.search || url.hash) throw imagesErrors.invalid("API 基址不能包含查询参数、密钥或片段。请在 API Key 字段填写凭据。");
  return url.href.replace(/\/+$/u, "");
}

function safeUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw imagesErrors.invalid_url("服务或图片地址无效。"); }
  if (url.username || url.password || url.protocol !== "https:") {
    throw imagesErrors.invalid_url("地址必须使用 HTTPS，且不能内嵌凭据。");
  }
  return url;
}

/** Only the Host may provide model execution. This plugin validates returned assets. */
export type ImageGeneration = (input: ImageProviderRequest, signal: AbortSignal) => Promise<readonly { bytes: Uint8Array; mime?: string }[]>;

export async function generateProviderImages(input: ImageProviderRequest, signal: AbortSignal, generate: ImageGeneration): Promise<ProviderImage[]> {
  signal.throwIfAborted();
  normalizeImageBaseUrl(input.base_url);
  const outputs = await abortable(generate(input, signal), signal);
  signal.throwIfAborted();
  if (!outputs.length) throw imagesErrors.no_image("厂商已响应，但没有返回图片。请检查模型是否支持生图、提示词限制及所选 API 协议。");
  // Every real picture that came back is kept, however large, and as what its bytes are: one file that is not a PNG, JPEG or WebP
  // is left out alone, it does not take the others with it (113-6 ③ C15). Only a batch with no real picture at all fails.
  const kept: ProviderImage[] = [];
  let refused: unknown;
  for (const image of outputs) {
    try { kept.push(checkedImage(Buffer.from(image.bytes))); } catch (error) { refused ??= error; }
  }
  if (!kept.length) throw refused;
  return kept;
}

export function checkedImage(bytes: Buffer, advertisedMime?: string): ProviderImage {
  let mime: GeneratedImage["mime_type"];
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString("ascii", 12, 16) === "IHDR") mime = "image/png";
  else if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mime = "image/jpeg";
  else if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") mime = "image/webp";
  else throw imagesErrors.invalid_image("仅接受真实的 PNG、JPEG 或 WebP 图片；厂商返回的文件格式不受支持。");
  if (advertisedMime && advertisedMime !== "application/octet-stream" && advertisedMime.toLowerCase() !== mime) {
    throw imagesErrors.invalid_image("厂商返回的图片类型与文件内容不一致。");
  }
  return { bytes, mime };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void promise.catch(() => undefined);
    return Promise.reject(abortReason(signal));
  }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortReason(signal));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function abortReason(signal: AbortSignal): ActionError {
  return isImagesFailure(signal.reason) ? signal.reason : imagesErrors.cancelled("已停止本机等待；厂商可能仍在生成或计费。");
}
