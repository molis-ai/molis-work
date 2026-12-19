import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/** The pull intervals a source's settings offer, in minutes. */
export const FEED_PULL_INTERVALS: readonly number[] = [15, 30, 60, 360, 720, 1440];

/**
 * How often a source is pulled, said the way people say it: 「每 15 分钟」「每小时」「每 6 小时」「每天」, never a count of minutes
 * that is really hours or days. The SDK formats dates, numbers and lists, not durations, so the words are Feed's own.
 */
export function pullFrequencyText(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? uiText.text("feed.ui.every-day") : uiText.text("feed.ui.every-days", { count: minutes / 1440 });
  if (minutes % 60 === 0) return minutes === 60 ? uiText.text("feed.ui.hourly") : uiText.text("feed.ui.every-hours", { count: minutes / 60 });
  return uiText.text("feed.stage-ui.every-count-count", { count: minutes });
}

/** The choices of a frequency menu: the offered intervals, and the source's own among them where it has another (an Agent may set any). */
export function pullFrequencyChoices(current: number | null): number[] {
  return current === null || FEED_PULL_INTERVALS.includes(current) ? [...FEED_PULL_INTERVALS] : [...FEED_PULL_INTERVALS, current].sort((a, b) => a - b);
}
