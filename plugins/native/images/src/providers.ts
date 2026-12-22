import type { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginImageGenerationRequest as ImageProviderRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineErrorCodes } from "@molis-ai/molis-work-plugin-sdk";
import type { GeneratedImage } from "./contract.js";

export type { ImageProviderRequest };

/**
 * Images' own error codes, every one `images.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status (plugin SDK
 * `actionHttpStatus`), so Images keeps no status table of its own. Every status is the one the code was raised with before: what the vendor
 * did wrong 502, what has to be set up first 409, a wait that ran out 504, too many runs at once 429.
 */
export const imagesErrors = defineErrorCodes("images", {
  busy: "rate_limited",
  cancelled: "conflict",
  closed: "unavailable",
  connection_pending: "conflict",
  connection_changed: "conflict",
  /** Only the person, on the settings page, changes a saved service's address (user decision 108); anyone else saving one keeps it. */
  address_person_only: "forbidden",
  /** The Host's edge answers an unexpected failure with this and a plain sentence, never the failure's own text. */
  internal: "internal",
  invalid: "invalid",
  invalid_image: "upstream",
  invalid_url: "invalid",
  key_required: "conflict",
  no_image: "upstream",
  not_found: "not_found",
  request_conflict: "conflict",
  running: "conflict",
  sync_busy: "unavailable",
}, { key_required: "reconnect" });

/** Whether a failure is Images' own (read by its code, not its class: another copy of the contracts makes another class). */
export function isImagesFailure(error: unknown): error is ActionError {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && code.startsWith("images.");
}

interface ProviderImage { bytes: Buffer; mime: GeneratedImage["mime_type"] }

export function normalizeImageBaseUrl(value: string): string {
  const url = safeUrl(value);
  if (url.search || url.hash) throw imagesErrors.invalid("Image base URL contains a query or fragment", { key: "images.error.service-address-extra" });
  return url.href.replace(/\/+$/u, "");
}

function safeUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw imagesErrors.invalid_url("Invalid image service URL", { key: "images.failure.invalid_url" }); }
  if (url.username || url.password || url.protocol !== "https:") {
    throw imagesErrors.invalid_url("Image service URL requires HTTPS without credentials", { key: "images.failure.invalid_url" });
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
  if (!outputs.length) throw imagesErrors.no_image("Image provider returned no images", { key: "images.failure.no_image" });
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
  else throw imagesErrors.invalid_image("Unrecognized image signature", { key: "images.failure.invalid_image" });
  if (advertisedMime && advertisedMime !== "application/octet-stream" && advertisedMime.toLowerCase() !== mime) {
    throw imagesErrors.invalid_image("Image signature does not match the declared media type", { key: "common.error.upstream" });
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
  return isImagesFailure(signal.reason) ? signal.reason : imagesErrors.cancelled("Stopped waiting for the image provider", { key: "images.status.cancelled-help" });
}
