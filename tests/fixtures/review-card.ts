/**
 * Until the review card `control` stands in has been there for as long as one press takes to count (S-47): the same card, in one place, with the same
 * words, and the page drawing all the while. A page that stalled looked at nothing, and the card is asked about again, as it should be. One that is
 * never left alone that long would have people asked again at random: then this fails.
 */
export const cardStands = (browser: { evaluate<T = unknown>(expression: string): Promise<T> }, control: string): Promise<unknown> => browser.evaluate(`new Promise((resolve, reject) => {
  const until = performance.now() + 10_000;
  let since = 0, last = "", card = null, drawn = 0;
  const look = () => {
    const now = performance.now(), found = document.querySelector(${JSON.stringify(control)})?.closest("[data-agent-review-item]") ?? null, box = found?.getBoundingClientRect(), seen = box ? [box.x, box.y, box.width, box.height, found.innerText].join() : "";
    if (!seen || found !== card || seen !== last || now - drawn > 200) { since = now; card = found; last = seen; }
    drawn = now;
    if (now - since > 900) resolve(true); else if (now > until) reject(new Error("The card did not stand still for 0.9 s within 10 s: " + seen)); else requestAnimationFrame(look);
  };
  look();
})`);
