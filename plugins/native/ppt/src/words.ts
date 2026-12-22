import { activeUiIntlLocale, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ChartWords } from "./visuals.js";

/** What a chart says, in the language of whoever asked for the file or the text. */
export const chartWords = (): ChartWords => ({ locale: activeUiIntlLocale(), blank: t.text("ppt.chart.blank"), rows: t.text("ppt.chart.rows"),
  rest: count => t.text("ppt.chart.rest", { count }) });
