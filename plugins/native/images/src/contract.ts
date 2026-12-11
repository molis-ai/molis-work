import type { ImageModelApiFormat } from "@molis-ai/molis-work-contracts/modules/model-providers";
/** Image generation is personal configuration with project-scoped local jobs. */
export const IMAGES_PLUGIN_ID = "9be7b865-e8f0-45b5-9a69-56d79237ad94";
export const IMAGES_PROJECT_PLUGIN_ID = "images";
export type ImageApiFormat = ImageModelApiFormat;
export interface ImageConnection {
  id: string;
  name: string;
  api_format: ImageApiFormat;
  base_url: string;
  model: string;
  has_key: boolean;
  available?: boolean;
  unavailable_reason?: string;
  auth_connection_id?: string;
  created_at: string;
  updated_at: string;
}
export interface ImageConnectionInput {
  id?: string;
  /** Stable UUID for retrying creation after a lost response. */
  create_id?: string;
  name: string;
  api_format: ImageApiFormat;
  base_url: string;
  model: string;
}
export interface ImageGenerateInput {
  request_id: string;
  connection_id: string;
  prompt: string;
  /** OpenAI/compatible only. Empty omits it and uses the provider default. */
  size?: string;
  /** Gemini only. Empty omits it. */
  aspect_ratio?: string;
}
export type ImageJobStatus = "running" | "succeeded" | "failed" | "cancelled" | "interrupted";
/**
 * Why a generation ended without images, as a reason code and never words: the page and the task row put it into the reader's language
 * (`images.failure.<reason>`), so a stored record carries no localized text.
 */
export const IMAGE_JOB_FAILURES = ["interrupted", "timeout", "no_image", "invalid_image", "invalid_url", "connection_changed", "provider_failed", "runtime_unavailable", "failed"] as const;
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
  connection_id: string;
  connection_name: string;
  api_format: ImageApiFormat;
  model: string;
  prompt: string;
  size: string;
  aspect_ratio: string;
  status: ImageJobStatus;
  images: GeneratedImage[];
  /** The reason code of a failed or interrupted run; empty otherwise. */
  error: ImageJobFailure | "";
  created_at: string;
  finished_at: string | null;
}
