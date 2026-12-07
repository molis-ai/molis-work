import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";

export const IMAGES_DIRECTORY_TOPIC = "view:directory";
export const IMAGE_JOB_TOPICS = [IMAGES_DIRECTORY_TOPIC, "overview", "search", "mainline"] as const satisfies readonly InvalidateTopic[];
