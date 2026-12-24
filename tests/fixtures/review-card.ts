/**
 * Until the review card `control` stands in has been there for as long as one press takes to count (S-47): the same card, in one place, with the same
 * words, and the page drawing all the while. A page that stalled looked at nothing, and the card is asked about again, as it should be. One that is
 * never left alone that long would have people asked again at random: then this fails. From there on it is
 * watched until the press on it: `cardBroke` says what came in between.
 */
export const cardStands = (browser: { evaluate<T = unknown>(expression: string): Promise<T> }, control: string): Promise<unknown> => browser.evaluate(`new Promise((resolve, reject) => {
  const until = performance.now() + 10_000;
  let since = 0, last = "", card = null, drawn = 0;
  const read = () => { const found = document.querySelector(${JSON.stringify(control)})?.closest("[data-agent-review-item]") ?? null, box = found?.getBoundingClientRect(); return { found, seen: box ? [box.x, box.y, box.width, box.height, found.innerText].join() : "" }; };
  const watch = () => {
    window.__cardStood?.stop();
    const check = () => {
      const now = performance.now(), { found, seen } = read();
      stood.broke ??= now - drawn > 300 ? "the page stood still for " + Math.round(now - drawn) + " ms" : found !== card ? "the card was drawn anew" : seen !== last ? "the card was " + last + " and is " + seen : null;
      drawn = now;
    };
    const pressed = event => { if (event.isTrusted && card.contains(event.target)) { check(); stood.stop(); } }, timer = setInterval(check, 50);
    const stood = window.__cardStood = { broke: null, stop: () => { clearInterval(timer); removeEventListener("click", pressed, true); } };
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

/** What came between `cardStands` and the press that followed it: the page stalled, or the card did not stay as it was. */
export const cardBroke = async (browser: { evaluate<T = unknown>(expression: string): Promise<T> }): Promise<string> => await browser.evaluate<string | null>("window.__cardStood?.broke ?? null") ?? "the card stood there all the while";
