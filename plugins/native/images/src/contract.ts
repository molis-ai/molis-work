import type { PluginImageModel } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ImageModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
/** Project-scoped local jobs, made with the image models the person set up in the platform's model settings. */
export const IMAGES_PLUGIN_ID = "9be7b865-e8f0-45b5-9a69-56d79237ad94";
export type ImageApiFormat = ImageModelApiFormat;
/** An image model of Settings › Models, as the platform lists it: no address, no key. */
export type ImageModel = PluginImageModel;
export type ImageJobStatus = "running" | "succeeded" | "failed" | "cancelled" | "interrupted" | "saved";
/**
 * Why a generation ended without images, as a reason code and never words: the page and the task row put it into the reader's language
 * (`images.failure.<reason>`), so a stored record carries no localized text.
 */
export const IMAGE_JOB_FAILURES = ["interrupted", "timeout", "no_image", "invalid_image", "connection_changed", "provider_failed", "runtime_unavailable", "failed"] as const;
export type ImageJobFailure = (typeof IMAGE_JOB_FAILURES)[number];
/** The stored reason when it is one of ours; anything else (an empty field, a peer's unknown value) is no reason. */
export function imageJobFailure(value: unknown): ImageJobFailure | "" {
  return (IMAGE_JOB_FAILURES as readonly unknown[]).includes(value) ? value as ImageJobFailure : "";
}
export interface GeneratedImage {
  id: string;
  mime_type: "image/png" | "image/jpeg" | "image/webp";
  byte_length: number;
  /** Server-owned filename, never a provider URL. */
  filename: string;
}
export interface ImageJob {
  id: string;
  project_id: string;
  request_id: string;
  /** The service that was asked, by its id in the model settings, and its name when the job started. Empty for a saved or synced record. */
  connection_id: string;
  connection_name: string;
  /** A saved copy has no provider. Its prompt is editable, or a caption for a picture saved by itself. */
  api_format: ImageApiFormat | "";
  model: string;
  prompt: string;
  /** The subject revision of a saved copy, to check before editing its text or deleting it. */
  revision?: string;
  size: string;
  aspect_ratio: string;
  status: ImageJobStatus;
  images: GeneratedImage[];
  /** The reason code of a failed or interrupted run; empty otherwise. */
  error: ImageJobFailure | "";
  created_at: string;
  finished_at: string | null;
}
