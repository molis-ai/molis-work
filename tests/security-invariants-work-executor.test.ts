import assert from "node:assert/strict";
import test from "node:test";
import { bench, HAND } from "./fixtures/assistant-bench.js";
import { dueClock } from "./fixtures/due-clock.js";

// S-51: a timed round is the Assistant's, and what it hands to another plugin goes there under the checks of any other hand-out, made anew when it
// acts. A follow-up set while the plugin could take work hands nothing out once it was turned off, or once the person let no more go there.

for (const how of ["the plugin it hands work to is turned off", "the person takes back that work may go there"] as const) test(`S-51 a follow-up scheduled before ${how} hands nothing out when due, and none of that plugin's actions runs`, { timeout: 90_000 }, async t => {
  const clock = dueClock({ live: true }), told: string[] = [];
  t.after(() => clock.close());
  const b = await bench(t, { assistant: [() => HAND, () => "交出去了。", () => "收到。", () => HAND, () => "到点又交出去了。", () => "收到。", () => HAND, said => { told.push(JSON.stringify((JSON.parse(said) as unknown[]).at(-1))); return "这次没交出去。"; }], maker: [() => "蓝色好了。", () => "又好了。"] }, { due: clock.port });
  assert.equal(await b.service.notices.attachSchedule(), true);
  const id = await b.say("把按钮改成蓝色"), later = (text: string) => b.service.followUps.save({ work_id: id, text, label: text, at: new Date(Date.now() + 400).toISOString(), time_zone: "UTC" });
  await b.allow(id);
  await b.ended(id, 2);

  // While both stand, the timed round hands its part out without anybody there.
  await later("到点再改一次");
  await b.ended(id, 4);
  assert.deepEqual([b.taker.opened.length, b.taker.started.length], [2, 2]);

  await later("到点改第三次");
  if (how === "the plugin it hands work to is turned off") b.taker.on = false; else await b.takeBack();
  const reached: string[] = [], looks: string[] = [];
  b.taker.looked = () => { looks.push("read"); };
  b.taker.before = async what => { reached.push(what); };
  if (how === "the plugin it hands work to is turned off") {
    await b.ended(id, 5);
    assert.match(told[0]!, /Choose a role by its exact ID|unavailable/u);
    assert.deepEqual(looks, [], "nor is anything read there");
  } else {
    // Nobody is there to say yes: it is asked, and waits.
    await b.card(id);
    const [review] = (await b.read(id)).reviews;
    await b.service.outcomes.decide(id, { review_id: review!.review_id, version: review!.version, decision: "reject" });
    await b.ended(id, 5);
    assert.match(told[0]!, /did not let this part go/u);
  }
  assert.deepEqual([reached, b.taker.opened.length, b.taker.started.length, (await b.read(id)).delegated?.length], [[], 2, 2, 2]);
});
