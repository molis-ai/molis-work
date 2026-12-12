import { Buffer } from "node:buffer";
import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { issueError } from "./errors.js";

export const ISSUE_IMAGE_LIMIT = 6;
export const ISSUE_IMAGE_BYTES = 2 * 1024 * 1024;
const DATA_URL_LENGTH = Math.ceil(ISSUE_IMAGE_BYTES / 3) * 4 + 32;
export const issueImage = object({ name: { type: "string", minLength: 1 },
  data_url: { type: "string", maxLength: DATA_URL_LENGTH, pattern: "^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$" } });
export type IssueImage = InferActionInput<typeof issueImage>;
const ISSUE_IMAGES_BYTES = 8 * 1024 * 1024;
/**
 * A request that carries an issue's pictures: all of them as base64, plus the text beside them. Declared on the routes that take pictures,
 * since a partition's plugin routes otherwise read at most the Host's small default (batch 108: Issues left the Home, whose routes read more).
 */
export const ISSUE_BODY_BYTES = Math.ceil(ISSUE_IMAGES_BYTES / 3) * 4 + 512 * 1024;

/** Images are owned by the issue, never external URLs or executable SVG/HTML. */
export function validateIssueImages(images: IssueImage[]): void {
  const invalid = (key: string): never => { throw issueError("actions.input_invalid", key); };
  if (!Array.isArray(images) || images.length > ISSUE_IMAGE_LIMIT) invalid("issues.error.images-limit");
  let total = 0;
  for (const image of images) {
    if (!image || typeof image.name !== "string" || !image.name.trim()
      || Object.keys(image).some(key => key !== "name" && key !== "data_url")
      || typeof image.data_url !== "string" || image.data_url.length > DATA_URL_LENGTH) invalid("issues.error.image-name-size");
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/u.exec(image.data_url);
    if (!match) invalid("issues.error.image-type");
    const bytes = Buffer.from(match![2]!, "base64");
    const valid = match![1] === "png" ? bytes.length >= 33 && bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      && bytes.toString("ascii", 12, 16) === "IHDR" && bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0
      : match![1] === "jpeg" ? bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
        && bytes.at(-2) === 255 && bytes.at(-1) === 217
        : bytes.length >= 20 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" && bytes.readUInt32LE(4) === bytes.length - 8;
    if (!valid || bytes.toString("base64") !== match![2] || bytes.length > ISSUE_IMAGE_BYTES) invalid("issues.error.image-content");
    total += bytes.length;
  }
  if (total > ISSUE_IMAGES_BYTES) invalid("issues.error.images-total");
}
