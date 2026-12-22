import type { InvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";

/** Default size of a page of services or generation history. */
export const IMAGES_PAGE_SIZE = 30;

export const IMAGES_DIRECTORY_TOPIC = "view:directory";
export const IMAGE_JOB_TOPICS = [IMAGES_DIRECTORY_TOPIC, "overview", "search", "mainline"] as const satisfies readonly InvalidateTopic[];
