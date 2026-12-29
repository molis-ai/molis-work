import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, defineSubjectContextAction, type ActionDefinition, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { definePresentationBlockAction, type PresentationBlockAnswer, type PresentationBlockDeclaration, type PresentationBlockInput, type PresentationBlockSeries } from "@molis-ai/molis-work-contracts/platform/presentation";
import { presentationBlockLooks, presentationBlockProblems, validatePresentationDeclaration } from "@molis-ai/molis-work-plugin-sdk/presentation";
import { shippedPack } from "./fixtures/shipped-language-file.js";
import { installTextForTest, pluginTextOwner, presentationBlockSubject, renderPresentationBlock } from "@molis-ai/molis-work-plugin-sdk/ui";
import { listBlocks, readBlocks, type SurfaceBlockPorts, type SurfacePlugin } from "@molis-ai/molis-work-service-surfaces";

// Decision 132: a plugin says which figures, series and pictures it gives, the platform says how they can be drawn and draws them.
const WEATHER = "5d0f2b0e-6a51-4a7b-9f0e-2a7f0f1d9c33", locales = { default: "en", available: ["en"], text_prefix: "weather" };
const days = definePresentationBlockAction("weather.block.days", "series", "Days", ["weather:read"]);
const now = definePresentationBlockAction("weather.block.now", "value", "Now", ["weather:read"], { of: "city" });
const sky = definePresentationBlockAction("weather.block.sky", "media", "Sky", ["weather:read"]);
const city = defineSubjectContextAction("weather.city.read", "city", "City", ["weather:read"]);
const blocks: PresentationBlockDeclaration[] = [
  { id: "days", title: { key: "weather.block.days" }, gives: "series", capability_id: days.capability_id, look: "trend" },
  { id: "now", title: { key: "weather.block.now" }, gives: "value", capability_id: now.capability_id, of: "city" },
  { id: "sky", title: { key: "weather.block.sky" }, gives: "media", capability_id: sky.capability_id },
];
const manifest = (declared: readonly unknown[] = blocks, actions: readonly unknown[] = [days, now, sky, city]) =>
  ({ plugin_uuid: WEATHER, actions, ui: { locales }, presentation: { objects: [], blocks: declared } });
const problems = (...args: Parameters<typeof manifest>) => validatePresentationDeclaration(manifest(...args)).join("\n");
const as_of = "2026-12-27T08:00:00.000Z";
const point = (name: string, value: number | null, at?: string) => ({ name: { literal: name }, value, ...(at ? { at } : {}) });
const series = (points: PresentationBlockSeries["points"], rest: Partial<PresentationBlockSeries> = {}): PresentationBlockSeries => ({ as_of, points, ...rest });

test("a block is refused at install unless it names a free read of its own that gives what it says", () => {
  assert.equal(problems(), "");
  const block = blocks[0]!;
  for (const [declared, said] of [
    [{ ...block, id: "Days" }, /blocks\[0\]\.id/], [{ ...block, gives: "chart" }, /gives must be one of value, series, media/], [{ ...block, look: "wall" }, /look must be one of columns/],
    [{ ...block, capability_id: "other.read" }, /own actions/], [{ ...block, gives: "value", look: undefined }, /definePresentationBlockAction for value/], [{ ...block, of: "planet" }, /of must be an object kind/],
    [{ ...blocks[1], of: undefined }, /definePresentationBlockAction for value/], [{ ...block, title: { literal: "Days" } }, /blocks\[0\]\.title/], [{ ...block, title: { key: "todo.name" } }, /own text prefix/],
    [{ ...block, html: "<b>" }, /does not accept these fields: html/],
  ] as const) assert.match(problems([declared]), said);
  assert.match(problems([block, block]), /id days is repeated/);
  for (const change of [{ execution: { cost: "metered" } }, { external: true }, { permissions: ["model:invoke"] }, { effect: "local_write" }, { scope: "home" }, { audiences: ["agent"] }]) {
    assert.match(problems([block], [{ ...days, action: { ...days.action, ...change } }]), /not call a model, send anything out or charge/);
  }
  assert.deepEqual([now.action.input_schema.required, days.action.input_schema.required], [["subject"], undefined]);
  assert.match(problems([blocks[1]], [{ ...now, action: { ...now.action, input_schema: days.action.input_schema } }, city]), /about city: take a required subject/, "a read about an object that does not ask for one");
  assert.match(problems([block], [{ ...days, action: { ...days.action, input_schema: now.action.input_schema } }]), /take nothing it requires/);
  // A block cannot bring an object kind of its own: `city` is known by the plugin's reader, not by the block's action.
  assert.match(problems([blocks[1]], [now]), /of must be an object kind/);
});

test("only the looks the data carries are offered", () => {
  const week = [point("Mon", 3, "2026-12-21"), point("Tue", null, "2026-12-22"), point("Wed", 5, "2026-12-23")];
  assert.deepEqual(presentationBlockLooks("series", series(week)), ["columns", "trend", "list"]);
  assert.deepEqual(presentationBlockLooks("series", series([point("a", 1), point("b", 3)])), ["columns", "list"], "parts of no named whole are no shares");
  assert.deepEqual(presentationBlockLooks("series", series([point("a", 0.1), point("b", 0.2)], { total: 0.3 })), ["columns", "share", "total", "list"]);
  assert.deepEqual(presentationBlockLooks("series", series([point("a", 3), point("b", 3)], { total: 4 })), ["columns", "total", "list"], "answers that overlap");
  assert.deepEqual(presentationBlockLooks("series", series([point("a", -1), point("b", 3)])), ["list"]);
  assert.deepEqual(presentationBlockLooks("value", { as_of, value: 3 }), ["figure"]);
  assert.deepEqual(presentationBlockLooks("value", { as_of, value: 3, max: 5 }), ["figure", "progress"]);
  assert.deepEqual(presentationBlockLooks("value", { as_of, value: null, max: 5 }), ["figure"]);
});

test("an answer that goes beyond its schema's shape is named by its place", () => {
  const ask = (gives: PresentationBlockDeclaration["gives"], answer: PresentationBlockAnswer, input: PresentationBlockInput = {}) => presentationBlockProblems({ gives }, input, answer).join("\n");
  assert.equal(ask("series", series([point("a", 1, "2026-12-01"), point("b", 1, "2026-12-02")])), "");
  assert.match(ask("series", series([point("a", 1, "2026-12-01"), point("b", 1)])), /all have a day or none/);
  assert.match(ask("series", series([point("a", 1, "2026-12-02"), point("b", 1, "2026-12-01")])), /earliest day to the latest/);
  const choices = [{ id: "x", label: { literal: "X" } }, { id: "y", label: { literal: "Y" } }];
  assert.equal(ask("value", { as_of, value: 1, choices, choice: "x" }, { choice: "x" }), "");
  assert.match(ask("value", { as_of, value: 1, choices, choice: "x" }, { choice: "y" }), /not the one that was asked for/);
  assert.match(ask("value", { as_of, value: 1, choices }), /one of choices/);
  for (const path of ["//elsewhere/1.png", "/pictures/../../secret", "/pictures/%2e%2E/secret"]) assert.match(ask("media", { as_of, items: [{ path, alt: { literal: "a" } }] }), /items\[0\]\.path/, path);
});

const english = () => installTextForTest({ locale: "en", packs: [shippedPack(new URL("../apps/workbench/resources/locales/en.json", import.meta.url))] });
test("an answer that is not what the block gives is refused by its place, whatever a plugin hands over", () => {
  const ask = (gives: PresentationBlockDeclaration["gives"], answer: unknown) => presentationBlockProblems({ gives }, {}, answer as PresentationBlockAnswer).join("\n");
  for (const [gives, answer, said] of [
    ["value", null, /must be an object/], ["value", { as_of }, /^value is missing/], ["value", { as_of, value: "3" }, /^value/], ["value", { as_of: "soon", value: 3 }, /^as_of/], ["value", { as_of, value: 1, max: 0 }, /^max/],
    ["series", { as_of }, /^points/], ["series", { as_of, points: [null] }, /points\[0\]/], ["series", { as_of, points: [{ name: { literal: "a" } }] }, /points\[0\]/],
    ["series", { as_of, points: [{ name: "a", value: 1 }] }, /points\[0\]/], ["series", { as_of, points: [point("a", 1, "2026-02-30")] }, /points\[0\]/], ["media", { as_of, items: [{ path: "/a" }] }, /items\[0\]/],
    ["value", { as_of: "Dec 3 2026", value: 3 }, /^as_of/], ["value", { as_of, value: 3, choice: "x", choices: [{ id: "x", label: { literal: "X" } }] }, /^choices/], ["value", { as_of, value: 3, unit: { key: "" } }, /^unit/],
    ["value", { as_of, value: 3, previous: { value: 1, label: { literal: "a" }, better: "sideways" } }, /^previous/],
  ] as const) assert.match(ask(gives, answer), said, JSON.stringify(answer));
  for (const path of ["https://elsewhere.example/1.png", "/a\\..\\..\\api/x", "\\\\elsewhere/1.png", "a.png", "/a?token=1"]) assert.match(ask("media", { as_of, items: [{ path, alt: { literal: "a" } }] }), /items\[0\]\.path/, path);
});

const draw = (answer: PresentationBlockAnswer, gives: PresentationBlockDeclaration["gives"], look?: Parameters<typeof renderPresentationBlock>[1]) =>
  renderPresentationBlock({ owner: WEATHER, owner_prefix: "weather", gives, answer } as Parameters<typeof renderPresentationBlock>[0], look, { locale: "en", title: "Rain", media: path => `/own${path}` });

test("a missing figure is said to be missing in every look and never drawn as 0", t => {
  t.after(english());
  const answer = series([point("Mon", 3, "2026-12-21"), point("Tue", null, "2026-12-22"), point("Wed", 5, "2026-12-23"), point("Thu", 4, "2026-12-24")]);
  const columns = draw(answer, "series", "columns");
  assert.equal(columns.match(/data-missing="true"/gu)?.length, 1);
  assert.match(columns, /aria-label="Tue[^"]*No data"/);
  // The line breaks: one run before the gap, one after it.
  assert.equal(draw(answer, "series", "trend").match(/<polyline/gu)?.length, 2);
  assert.match(draw(answer, "series", "list"), /<span>Tue<\/span><strong class="mw-num" data-missing="true">No data/);
  assert.match(draw({ as_of, value: null }, "value"), /No data/);
  assert.doesNotMatch(draw({ as_of, value: null, previous: { value: 4, label: { literal: "last week" } } }, "value"), /mw-figure__change/);
});

test("shares of a whole they do not fill leave the rest empty, and days stand where they are in time", t => {
  t.after(english());
  const bar = (points: PresentationBlockSeries["points"], total: number) => [...draw(series(points, { total }), "series", "share").matchAll(/<i class="mw-share__(seg|rest)[^>]*flex-grow:([\d.]+)/gu)].map(([, part, grow]) => [part, Number(grow)]);
  assert.deepEqual(bar([point("a", 60), point("b", 60)], 240), [["seg", 25], ["seg", 25], ["rest", 50]]);
  assert.deepEqual(bar([point("a", 1), point("b", 1), point("c", 1)], 3).map(([part]) => part), ["seg", "seg", "seg"], "a rounding error is no remainder");
  const line = draw(series([point("a", 1, "2026-01-01"), point("b", 2, "2026-01-02"), point("c", 3, "2026-01-11")]), "series", "trend");
  assert.deepEqual([.../points="([^"]+)"/u.exec(line)![1]!.matchAll(/([\d.]+),/gu)].map(([, x]) => Number(x)), [0, 10, 100]);
});

test("a look the answer cannot take falls to one it can, and what a person wrote is text", t => {
  t.after(english());
  assert.match(draw({ as_of, value: 3 }, "value", "progress"), /data-look="figure"/);
  assert.doesNotMatch(draw(series([point("<img src=x onerror=1>", 2)]), "series", "list"), /<img/);
  assert.match(draw(series([]), "series", "columns"), /Nothing here yet/);
  const moved = draw({ as_of, value: 1500, unit: { literal: "mm" }, previous: { value: 1200, label: { literal: "last week" }, better: "down" } }, "value");
  assert.match(moved, /1,500/); assert.match(moved, /data-good="false"><i aria-hidden="true">↑<\/i>300 last week/);
  const picture = { as_of, items: [{ path: "/p/1", alt: { literal: "Clouds \"low\"" }, subject: { kind: "city", id: "c1" } }, { path: "/p/2", alt: { literal: "b" } }], rest: 3 };
  assert.match(draw(picture, "media"), /<button[^>]*data-presentation-open="0"><img src="\/own\/p\/1" alt="Clouds &quot;low&quot;"/);
  assert.match(draw(picture, "media", "wall"), /3 more/);
  assert.equal(draw(picture, "media", "single").match(/<img/gu)?.length, 1);
  assert.deepEqual(presentationBlockSubject("media", picture, 0), { kind: "city", id: "c1" });
  for (const state of ["forbidden", "deleted", "unreadable"] as const) assert.match(renderPresentationBlock({ state }, undefined, { locale: "en", title: "Rain", media: path => path }), /mw-status/);
});

const plugin = (changes: Partial<SurfacePlugin> = {}): SurfacePlugin => ({ plugin_id: WEATHER, text_owner: pluginTextOwner({ plugin_uuid: WEATHER, ui: { locales } }), install_id: "install-1", scope: "project",
  revision: "1", state: "running", presentation: { objects: [], blocks }, slots: [], ...changes });
const view = (definition: ActionDefinition, changes: Partial<ActionView> = {}): ActionView => ({ ...definition, availability: { available: true },
  provider: { provider_id: WEATHER, plugin_id: WEATHER, plugin_install_id: "install-1", title: "Weather", kind: "plugin", project_id: "p" }, ...changes });

function service(changes: { plugin?: Partial<SurfacePlugin>; views?: ActionView[]; answer?: (id: string, input: PresentationBlockInput) => unknown } = {}) {
  const asked: Array<[string, PresentationBlockInput]> = [], said: string[] = [];
  const ports: SurfaceBlockPorts = {
    caller: { actor_id: "person", audience: "user", project_id: "p", principal: { kind: "human", entry: "workbench" } },
    catalog: () => [plugin(changes.plugin)], current: () => undefined, beforeEffect: async () => undefined,
    discover: () => ({ views: changes.views ?? [days, now, sky].map(definition => view(definition as ActionDefinition)), retain: () => () => undefined }),
    diagnostic: (_event, details) => { said.push(details.reason ?? ""); },
    block: async (action, input) => { asked.push([action.capability_id, input]); return (changes.answer?.(action.capability_id, input) ?? { as_of, value: 1 }) as PresentationBlockAnswer; },
  };
  return { ports, asked, said };
}
const want = (block_id: string, rest: Partial<PresentationBlockInput> = {}) => ({ plugin_id: WEATHER, block_id, ...rest });

test("whatever a plugin declares is listed and read, with no plugin named by the platform", async () => {
  const h = service({ answer: id => id === days.capability_id ? series([point("Mon", 1), point("Tue", 2)], { total: 3 }) : { as_of, value: 4 } });
  assert.deepEqual((await listBlocks(h.ports)).map(({ block_id, gives, of }) => [block_id, gives, of]), [["days", "series", undefined], ["now", "value", "city"], ["sky", "media", undefined]]);
  const subject = { kind: "city", id: "c1" }, results = await readBlocks([want("now", { subject, choice: "high" }), want("days")], h.ports);
  assert.deepEqual(results.map(result => result.state === "ok" ? [result.gives, result.owner_prefix, result.looks] : result.state), [["value", "weather", ["figure"]], ["series", "weather", ["columns", "share", "total", "list"]]]);
  assert.deepEqual(h.asked.map(([, input]) => input), [{ subject, choice: "high" }, {}]);
  // The look its owner declared opens it, where the answer can take it.
  const opens = async (look: PresentationBlockDeclaration["look"]) => { const own = service({ plugin: { presentation: { objects: [], blocks: blocks.map(block => block.id === "days" ? { ...block, look } : block) } }, answer: () => series([point("Mon", 1), point("Tue", 2)]) });
    const [read] = await readBlocks([want("days")], own.ports); return read?.state === "ok" ? read.looks : read; };
  assert.deepEqual([await opens("list"), await opens("share")], [["list", "columns"], ["columns", "list"]]);
});

test("one block that cannot be shown says why and costs the others nothing", async () => {
  const fail = (kind: "forbidden" | "not_found" | "unavailable") => { throw new ActionError(`weather.${kind}`, kind, { kind, text_key: "common.error.unavailable" }); };
  const h = service({ answer: (id, { subject }) => id === sky.capability_id ? { as_of, items: [{ path: "/../x", alt: { literal: "a" } }] } : subject?.id === "gone" ? fail("not_found") : subject?.id === "secret" ? fail("forbidden") : id === days.capability_id ? fail("unavailable") : { as_of, value: 1 } });
  const of = (id: string) => want("now", { subject: { kind: "city", id } });
  const results = await readBlocks([of("gone"), of("ok"), of("secret"), want("days"), want("sky"), want("retired"), want("now"), want("days", { subject: { kind: "city", id: "ok" } })], h.ports);
  assert.deepEqual(results.map(result => result.state), ["deleted", "ok", "forbidden", "unreadable", "unreadable", "unoffered", "unreadable", "unreadable"]);
  assert.equal(h.asked.length, 5, "a block about an object is not asked without one, nor the other way round");
  assert.equal(h.said.length, 2);
  // The gateway hands over what does not fit an action's schema, so one plugin's nonsense stays its own.
  const odd = service({ answer: id => id === days.capability_id ? { as_of, points: [null] } : { as_of, value: 1 } });
  assert.deepEqual((await readBlocks([want("days"), of("ok")], odd.ports)).map(result => result.state), ["unreadable", "ok"]);
  const off = service({ plugin: { state: "disabled" } });
  assert.deepEqual([await listBlocks(off.ports), (await readBlocks([want("days")], off.ports)).map(result => result.state), off.asked], [[], ["disabled"], []]);
  // Another installation, another project's or one the person may not use now: not this block's reader.
  for (const change of [{ provider: { ...view(days as ActionDefinition).provider, plugin_install_id: "other" } }, { provider: { ...view(days as ActionDefinition).provider, project_id: "q" } }, { availability: { available: false, code: "actions.forbidden", reason: "no" } }] as Partial<ActionView>[]) {
    const other = service({ views: [view(days as ActionDefinition, change)] });
    assert.deepEqual([await listBlocks(other.ports), (await readBlocks([want("days")], other.ports))[0]!.state, other.asked], [[], "unreadable", []]);
  }
});

test("an exact figure preserves all digits and cannot be used for floating point progress or comparisons", t => {
  t.after(english());
  const problems = (answer: PresentationBlockAnswer) => presentationBlockProblems({ gives: "value" }, {}, answer);
  for (const decimal of ["9007199254740993", "0.0001", "-0.0001"]) {
    const exact = { as_of, value: { decimal } };
    assert.deepEqual(problems(exact), []);
    assert.deepEqual(presentationBlockLooks("value", exact), ["figure"]);
    assert.ok(draw(exact, "value").includes(decimal));
    assert.ok(problems({ ...exact, max: 4 }).length);
    assert.ok(problems({ ...exact, previous: { value: 1, label: { literal: "Prior" } } }).length);
  }
  for (const decimal of ["", "-", "1e3", "NaN", "3.4.5", "01", "1,000"]) assert.ok(problems({ as_of, value: { decimal } }).length);
});

test("P2-7 & P2-10: presentation declarations reject array-coerced enums and presentationBlockProblems enforces L5 bounds", () => {
  // Single-element arrays must not coerce to valid enum strings via String(x).
  assert.match(problems([{ ...blocks[0]!, gives: ["series"] }]), /gives must be one of value, series, media/);
  assert.match(problems([{ ...blocks[0]!, look: ["trend"] }]), /look must be one of columns/);
  assert.match(problems([{ ...blocks[1]!, look: ["figure"] }]), /look must be one of figure/);

  // L5 bounds on choices (<=200), points (<=500), items (<=100), and exact decimal length (<=100).
  const ask = (gives: PresentationBlockDeclaration["gives"], answer: unknown) => presentationBlockProblems({ gives }, {}, answer as PresentationBlockAnswer).join("\n");
  const makeChoices = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `c${i}`, label: { literal: `C${i}` } }));
  assert.equal(ask("value", { as_of, value: 1, choices: makeChoices(200), choice: "c0" }), "");
  assert.match(ask("value", { as_of, value: 1, choices: makeChoices(201), choice: "c0" }), /choices exceeds the maximum of 200/);

  const makePoints = (count: number) => Array.from({ length: count }, (_, i) => point(`p${i}`, i));
  assert.equal(ask("series", series(makePoints(500))), "");
  assert.match(ask("series", series(makePoints(501))), /points exceeds the maximum of 500/);

  const makeItems = (count: number) => Array.from({ length: count }, (_, i) => ({ path: `/p/${i}.png`, alt: { literal: `img ${i}` } }));
  assert.equal(ask("media", { as_of, items: makeItems(100) }), "");
  assert.match(ask("media", { as_of, items: makeItems(101) }), /items exceeds the maximum of 100/);

  assert.equal(ask("value", { as_of, value: { decimal: "1" + "0".repeat(99) } }), "");
  assert.match(ask("value", { as_of, value: { decimal: "1" + "0".repeat(100) } }), /value is missing or has the wrong type/);
});
