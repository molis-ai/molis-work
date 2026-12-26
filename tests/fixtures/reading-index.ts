import { mkdir, writeFile } from "node:fs/promises";
import type { openGoalBrowser } from "./goal-browser.js";
import { reviewEvidenceUrl, shouldSaveReviewScreenshots } from "./review-evidence.js";

export async function captureIndex(page: Pick<NonNullable<Awaited<ReturnType<typeof openGoalBrowser>>>, "command" | "sessionId">, name: string) {
  if (!shouldSaveReviewScreenshots()) return;
  const dir = reviewEvidenceUrl("reading-index/");
  await mkdir(dir, { recursive: true });
  const { data } = await page.command<{ data: string }>("Page.captureScreenshot", { format: "png" }, page.sessionId);
  await writeFile(new URL(name + ".png", dir), Buffer.from(data, "base64"));
}
