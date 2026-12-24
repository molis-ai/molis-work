import assert from "node:assert/strict";

/** What is asked of the browser here; `click` presses as a person does. */
interface Browser {
  evaluate<T = unknown>(expression: string): Promise<T>;
  click(selector: string): Promise<void>;
  waitFor(expression: string): Promise<unknown>;
}

/** The Host's own question, asked where the press on the card did not count. */
const ASKED = "[data-page-dialog=confirm]";
/** The page looked at nothing for this long: shorter than the time after which the card is asked about again, for the looks are some way apart. */
const STALL_MS = 300;

/**
 * Until the review card `control` stands in has been there for as long as one press takes to count (S-47): the same card, in one place, with the same
 * words, and the page drawing all the while. A page that stalled looked at nothing, and the card is asked about again, as it should be. One that is
 * never left alone that long would have people asked again at random: then this fails. From there on it is watched until the next press has landed,
 * and `window.__cardStood.broke` says what took the card away in between.
 */
export const cardStands = (browser: Pick<Browser, "evaluate">, control: string): Promise<unknown> => browser.evaluate(`new Promise((resolve, reject) => {
  window.__cardStood?.stop();
  const until = performance.now() + 10_000;
  let since = 0, last = "", card = null, drawn = 0;
  const read = () => { const found = document.querySelector(${JSON.stringify(control)})?.closest("[data-agent-review-item]") ?? null, box = found?.getBoundingClientRect(); return { found, seen: box ? [box.x, box.y, box.width, box.height, found.innerText].join() : "" }; };
  const watch = () => {
    const watched = window.__cardStood = { broke: null, stop: () => { clearInterval(timer); removeEventListener("click", pressed, true); } };
    const check = () => {
      const now = performance.now(), { found, seen } = read();
      watched.broke ??= now - drawn > ${STALL_MS} ? "the page stood still for " + Math.round(now - drawn) + " ms" : found !== card ? "the card was drawn anew" : seen !== last ? "the card moved or said something else: " + seen : null;
      drawn = now;
    };
    const pressed = () => { check(); watched.stop(); }, timer = setInterval(check, 50);
    addEventListener("click", pressed, true);
  };
  const look = () => {
    const now = performance.now(), { found, seen } = read();
    if (!seen || found !== card || seen !== last || now - drawn > 200) { since = now; card = found; last = seen; }
    drawn = now;
    if (now - since > 900) { watch(); resolve(true); } else if (now > until) reject(new Error("The card did not stand still for 0.9 s within 10 s: " + seen)); else requestAnimationFrame(look);
  };
  look();
})`);

/** What took the card away between `cardStands` and the press that followed, or `null` where nothing did. */
export const cardBroke = (browser: Pick<Browser, "evaluate">): Promise<string | null> => browser.evaluate<string | null>("window.__cardStood?.broke ?? null");

/**
 * The person reads the card, which stands still, and presses once: the Host asks nothing more. On a slow machine the page can stall just between the
 * two, and then asking is right: the question is taken back and the press made again. A question on a card that did stand is never passed over.
 */
export async function pressCard(browser: Browser, control: string): Promise<void> {
  await browser.waitFor(`(() => { const control = document.querySelector(${JSON.stringify(control)}); return control?.checkVisibility({ visibilityProperty: true }) && !control.disabled; })()`);
  for (const broken: string[] = []; ; ) {
    await cardStands(browser, control);
    await browser.click(control);
    if (!await browser.evaluate<boolean>(`document.querySelector('${ASKED}') !== null`)) return;
    const broke = await cardBroke(browser);
    assert.ok(broke, "one press on the whole card is the decision");
    broken.push(broke);
    assert.ok(broken.length < 5, `the card never stood through a press: ${broken.join("; ")}`);
    await browser.click(`${ASKED} [type=button]`);
    await browser.waitFor(`!document.querySelector('${ASKED}')`);
  }
}
