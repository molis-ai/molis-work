import { STUDIO_LAYOUT_WIDTHS, type StudioLayoutSample } from "@molis-ai/molis-work-plugin-studio";
import { askFramed, type BrowserHost, holdFramed } from "@molis-ai/molis-work-service-browser";

type Page = ReturnType<BrowserHost["page"]>;

/** Whether the draft's page says these words anywhere (`says`), where a person can read them (`shows`), or on the screen as it is scrolled now (`seen`). */
export const pageSays = async (page: Page, how: "says" | "shows" | "seen", words: string, current: () => void): Promise<boolean> => await askFramed(await page.session(current), how, words) === true;

/** Where a passage, which may be part of a line, begins and ends on the screen; null while either end is out of sight. */
export const passageOn = async (page: Page, passage: string, current: () => void) =>
  await askFramed(await page.session(current), "where", passage) as { readonly from: { readonly x: number; readonly y: number }; readonly to: { readonly x: number; readonly y: number } } | null;

/** Whether it comes to be `so` in time and, asked again and again, stays so for as long as `lasting` says. */
export async function comes(so: () => Promise<boolean>, current: () => void, within: number, lasting = 0): Promise<boolean> {
  const until = Date.now() + within;
  let since: number | undefined;
  do {
    current();
    since = await so() ? since ?? Date.now() : undefined;
    if (since !== undefined && Date.now() - since >= lasting) return true;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 50));
  } while (Date.now() < until);
  return false;
}

/** Each width in both themes, on QA's own page, which is as it was afterwards. Neither the text it reads, the place of a control nor a picture is answered. */
export async function measureLayout(page: Page, label: string, current: () => void): Promise<StudioLayoutSample[]> {
  const session = await page.session(current), results: StudioLayoutSample[] = [];
  // A width at which there is less to scroll moves what was scrolled, and the old width alone does not move it back.
  const putBack = await holdFramed(session);
  try {
    for (const width of STUDIO_LAYOUT_WIDTHS) {
      current();
      await page.layOut({ width, mobile: false }, current);
      for (const theme of ["light", "dark"] as const) {
        current();
        const result = await askFramed(session, "measure", label, theme) as StudioLayoutSample;
        if (result?.width !== width || result.theme !== theme || !Array.isArray(result.issues)) throw new Error("The requested layout was not applied");
        results.push(result);
      }
    }
    return results;
  } finally {
    await page.layOut(null);
    await putBack();
  }
}
