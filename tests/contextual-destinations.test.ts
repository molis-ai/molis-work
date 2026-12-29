import { SHELF_PLUGIN_ID } from "@molis-ai/molis-work-module-shelf/surface";
import { questionPort, selectionData, shippedQuestions } from "./fixtures/contextual-prompts.js";
import assert from "node:assert/strict";
import test from "node:test";
import { defineFragmentOffersAction, defineSubjectContextAction, defineSubjectOffersAction, type ActionView, type FragmentOfferChoice } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContextualCandidate, SurfaceFocus, SurfaceLanding } from "@molis-ai/molis-work-contracts/services/contextual";
import {
  contextualCandidates, judgedCandidates, judgmentQuestions, judgmentState, planContextualLayout, privateObjectKinds, readContextualJudgment,
} from "../apps/local-host/dist/contextual/ranking.js";
import { createContextualJudgmentService, readJudgeRequest } from "@molis-ai/molis-work-app-local-host/testing";

/** W1-5 (context-program §18): destinations are candidates derived from declarations, and only ever take a recommended slot. */
const provider = (id: string, title: string, plugin_id = id) => ({ provider_id: id, title, plugin_id }) as ActionView["provider"];
const todo = provider("e09bb1cc-e709-492a-a1f8-b27ed89514c8", "Todo"), pages = provider("94020ba8-1177-4976-a21a-f2ee58b702e2", "Pages"), shelf = provider("system.shelf", "Shelf");
const view = (p: ActionView["provider"], capability_id: string, action: Partial<ActionView["action"]> = {}, operation: ActionView["operation"] = "command", available = true): ActionView => ({
  capability_id, provider_id: p.provider_id, operation, provider: p,
  availability: available ? { available: true } : { available: false, code: "actions.disabled", reason: `${p.title} 已停用` },
  action: { title: capability_id, description: capability_id, kind: operation === "query" ? "query" : "operation", effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: ["user"], permissions: [],
    subject_kinds: [], input_schema: { type: "object", properties: { text: {}, expected_version: {} } }, ...action },
} as ActionView);
const intake = (id: string, over: Record<string, unknown> = {}) => ({ intake_id: id, item_kind: `${id}_item`, title: id, verb: `记成${id}`, describe: `${id} 装什么`, examples: ["一句话"], ...over });
const attach = (id: string, over: Partial<NonNullable<ActionView["action"]["attach"]>> = {}): NonNullable<ActionView["action"]["attach"]> => ({ attach_id: id, item_kind: "pages_document", title: id, verb: `放进${id}`, describe: `${id} 描述`, positions: ["cursor", "end"], ...over });
const directory = (extra: ActionView[] = []): ActionView[] => [
  view(todo, "todo.items.create", { intake: intake("todo"), subject_kinds: ["todo_item"] }),
  view(pages, "pages.create", { intake: intake("page", { effect: "creates" }), subject_kinds: ["pages_document"] }),
  view(pages, "pages.insert", { attach: attach("insert"), subject_kinds: ["pages_document"] }),
  view(pages, "pages.replace", { attach: attach("replace", { positions: ["selection"], verb: "替换选中的文字" }), subject_kinds: ["pages_document"] }),
  view(pages, "pages.link", { attach: attach("link", { positions: undefined, verb: "作为引用附上" }), subject_kinds: ["pages_document"] }),
  ...extra,
];
const hand = (over: Partial<SurfaceFocus> = {}): SurfaceFocus => ({
  context_id: "ctx-1", plugin_id: SHELF_PLUGIN_ID, activity: "selecting", granularity: "block", object: { kind: "shelf_item", id: "i1", title: "访谈" },
  targets: [{ kind: "block", role: "paragraph", text: "8 位受访者停在了导入数据这一步。" }], place: "side", ...over,
});
const landing = (over: Partial<SurfaceLanding> = {}): SurfaceLanding => ({
  pane_id: "main", plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", object: { kind: "pages_document", id: "d1", title: "计划" }, position: "cursor", version: 7,
  targets: [{ kind: "text_range", text: "", anchor: 42, head: 42 }], ...over,
});
const titles = (candidates: readonly ContextualCandidate[], origin?: string) => candidates.filter(item => !origin || item.origin === origin).map(item => item.title);

test("W1-05: a creation entry is a destination for what is in hand, whatever is selected, except the bare page", () => {
  const found = contextualCandidates(directory(), hand());
  assert.deepEqual(titles(found, "intake"), ["记成todo", "记成page"]);
  const first = found.find(item => item.origin === "intake")!;
  assert.match(first.key, /^intake\.[0-9a-f]{57}$/u);
  assert.ok(first.key.length <= 64);
  assert.deepEqual([first.apply, first.intent, first.offer_id, first.action.capability_id, first.provider_title], ["record", "capture", "todo", "todo.items.create", "Todo"]);
  for (const granularity of ["word", "range", "block", "blocks", "objects", "object"] as const) assert.equal(titles(contextualCandidates(directory(), hand({ granularity }), landing()), "intake").length, 2, granularity);
  assert.deepEqual(contextualCandidates(directory(), hand({ granularity: "page" }), landing()), []);
  assert.equal(new Set(found.map(item => item.key)).size, found.length, "keys are unique");
  assert.equal(found.find(item => item.origin === "intake")!.key, contextualCandidates(directory(), hand({ context_id: "another" })).find(item => item.origin === "intake")!.key, "the key is the declaration's, not the context's");
});

test("W1-05: an append needs the thing to be on the right or in the Assistant, and a landing of the provider's own kind at an accepted position", () => {
  assert.deepEqual(titles(contextualCandidates(directory(), hand(), landing()), "attach"), ["放进insert"], "a cursor takes the cursor append");
  assert.deepEqual(titles(contextualCandidates(directory(), hand(), landing({ position: "end", targets: [{ kind: "text_range", text: "", anchor: 90, head: 90 }] })), "attach"), ["放进insert"]);
  assert.deepEqual(titles(contextualCandidates(directory(), hand(), landing({ position: "selection", targets: [{ kind: "text_range", text: "旧", anchor: 1, head: 2 }] })), "attach"), ["替换选中的文字"]);
  assert.deepEqual(titles(contextualCandidates(directory(), hand(), landing({ position: "object", targets: undefined })), "attach"), ["作为引用附上"], "no positions means the object itself");
  assert.deepEqual(titles(contextualCandidates(directory(), hand({ place: "assistant" }), landing()), "attach"), ["放进insert"]);
  assert.deepEqual(titles(contextualCandidates(directory(), hand({ place: "main" }), landing({ aimed: true })), "attach"), ["放进insert"], "let go on another object, it counts from the left too");
  for (const [why, found] of [
    ["no landing", contextualCandidates(directory(), hand())],
    ["nothing to land: the thing is on the left itself", contextualCandidates(directory(), hand({ place: "main" }), landing())],
    ["let go on the object it came from", contextualCandidates(directory(), hand({ place: "main", object: landing().object }), landing({ aimed: true }))],
    ["no place claimed means the left", contextualCandidates(directory(), hand({ place: undefined }), landing())],
    ["another plugin's document", contextualCandidates(directory(), hand(), landing({ plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891" }))],
    ["another kind", contextualCandidates(directory(), hand(), landing({ object: { kind: "goal", id: "g1" } }))],
  ] as const) assert.deepEqual(titles(found, "attach"), [], why);
  const attached = contextualCandidates(directory(), hand(), landing()).find(item => item.origin === "attach")!;
  assert.equal(attached.position, "cursor");
  assert.match(attached.key, /^attach\.[0-9a-f]{57}$/u);
  assert.equal(attached.key, contextualCandidates(directory(), hand(), landing({ position: "end" })).find(item => item.origin === "attach")!.key, "the same declaration is the same key at another position");
});

test("119-4: a whole object goes in by an append that takes one, as a reference; words never do, and nothing goes into itself", () => {
  const all = directory([view(pages, "pages.refer", { attach: attach("refer", { accepts: [{ kind: "object" }], material_field: "object" }), subject_kinds: ["pages_document"] })]);
  const taking = (focus: SurfaceFocus, at = landing()) => contextualCandidates(all, focus, at).filter(item => item.takes === "object").map(item => item.title);
  assert.deepEqual(taking(hand({ granularity: "object" })), ["放进refer"]);
  assert.deepEqual(taking(hand({ granularity: "object" }), landing({ position: "selection" })), [], "only at the positions it declares");
  for (const granularity of ["word", "range", "block", "blocks", "objects", "page"] as const) assert.deepEqual(taking(hand({ granularity })), [], granularity);
  assert.deepEqual(taking(hand({ granularity: "object", object: landing().object })), [], "not into itself, from the right either");
  assert.deepEqual(titles(contextualCandidates(all, hand(), landing()), "attach"), ["放进insert"], "what takes words is unchanged");
});

test("W1-05: places narrow where something is offered, for destinations and for the actions on the thing itself", () => {
  const only = (places: string[]) => [view(todo, "todo.only", { intake: intake("only", { places }) })];
  assert.deepEqual(titles(contextualCandidates(only(["main"]), hand({ place: "side" })), "intake"), []);
  assert.deepEqual(titles(contextualCandidates(only(["side", "assistant"]), hand({ place: "side" })), "intake"), ["记成only"]);
  assert.deepEqual(titles(contextualCandidates(only(["main"]), hand({ place: undefined })), "intake"), ["记成only"], "no claim is the work area");
  const fragments = (places?: string[]) => [
    view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], [
      { offer_id: "explain", title: "解释", intent: "understand", apply: "result", hint: "h", action: { capability_id: "pages.ai" }, granularities: ["block"], ...(places ? { places } : {}) } as FragmentOfferChoice]).action }, "query"),
    view(pages, "pages.ai"),
  ];
  assert.deepEqual(titles(contextualCandidates(fragments(), hand())), ["解释"]);
  assert.deepEqual(titles(contextualCandidates(fragments(["main"]), hand({ place: "side" }))), []);
  assert.deepEqual(titles(contextualCandidates(fragments(["main"]), hand({ place: "main" }))), ["解释"]);
  const offers = (places?: ReadonlyArray<NonNullable<SurfaceFocus["place"]>>) => [
    view(todo, "todo.offers", { ...defineSubjectOffersAction("todo.offers", ["todo_item"], "t", [], [{ offer_id: "done", title: "完成", action: { capability_id: "todo.finish" }, ...(places ? { places } : {}) }]).action }, "query"),
    view(todo, "todo.finish", { subject_kinds: ["todo_item"] }),
  ];
  const object = (place?: SurfaceFocus["place"]) => hand({ granularity: "object", object: { kind: "todo_item", id: "t1" }, ...(place ? { place } : {}) });
  assert.deepEqual(titles(contextualCandidates(offers(), object("side"))), ["完成"]);
  assert.deepEqual(titles(contextualCandidates(offers(["main"]), object("side"))), []);
  assert.deepEqual(titles(contextualCandidates(offers(["side"]), object("side"))), ["完成"]);
});

test("W1-05: a disabled provider's destination is unavailable, and an irreversible command is never offered", () => {
  const found = contextualCandidates([view(todo, "todo.items.create", { intake: intake("todo") }, "command", false), view(todo, "todo.items.delete", { intake: intake("gone"), effect: "destructive" })], hand());
  assert.deepEqual(found.map(item => [item.title, item.available]), [["记成todo", false], ["记成gone", false]]);
  assert.equal(found[0]!.reason, "Todo 已停用");
  assert.partialDeepStrictEqual(found[1], { code: "actions.unavailable", text_key: "workbench.kernel.error.irreversible" });
});

test("W1-05: destinations only take recommended slots: never in more, and listed in the plan only when they hold one", () => {
  const many = Array.from({ length: 6 }, (_, index) => view(todo, `todo.make${index}`, { intake: intake(`d${index}`) }));
  const fragment = (id: string, intent: FragmentOfferChoice["intent"]): FragmentOfferChoice => ({ offer_id: id, title: id, intent, apply: "result", hint: id, action: { capability_id: "pages.ai" }, granularities: ["block"] });
  const offers = [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], [fragment("a", "understand"), fragment("b", "question"), fragment("c", "expand"), fragment("d", "organize")]).action }, "query"), view(pages, "pages.ai")];
  const candidates = contextualCandidates([...offers, ...many], hand());
  const plan = planContextualLayout({ focus: hand(), candidates });
  assert.equal(plan.primary.length, 3);
  const destinationKeys = new Set(candidates.filter(item => item.origin === "intake").map(item => item.key));
  assert.equal(plan.more.flatMap(group => group.keys).some(key => destinationKeys.has(key)), false, "not one destination under 更多");
  assert.ok(plan.candidates.every(item => item.origin !== "intake" || plan.primary.includes(item.key)), "全部操作 lists no destination that is not recommended");
  assert.ok(plan.candidates.filter(item => item.origin !== "intake").length >= 4, "the actions on the thing itself are all there");
  // W4-1 (quick-create §6.1): without a judgment the rules recommend exactly one destination, the first by rule order, in the last slot.
  assert.deepEqual(plan.primary.filter(key => destinationKeys.has(key)), [[...destinationKeys][0]]);
  assert.equal(plan.primary.indexOf([...destinationKeys][0]!), 2);
  assert.equal(plan.emphasis, null);
  // A word is not a passage to put anywhere: with actions of its own, the rules give it no destination.
  const wordChoice = (id: string): FragmentOfferChoice => ({ ...fragment(id, "understand"), granularities: ["word"] });
  const wordOffers = [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], [wordChoice("w1"), wordChoice("w2"), wordChoice("w3")]).action }, "query"), view(pages, "pages.ai")];
  const oneWord = hand({ granularity: "word", targets: [{ kind: "text_range", role: "paragraph", text: "主因" }] });
  const word = planContextualLayout({ focus: oneWord, candidates: contextualCandidates([...wordOffers, ...many], oneWord) });
  assert.equal(word.primary.length, 3);
  assert.equal(word.primary.some(key => word.candidates.find(item => item.key === key)?.origin === "intake"), false, "a word keeps its slots for its own actions");
  // A judgment that likes two destinations puts them in the slots, and they are listed with them.
  const [first, second] = [...destinationKeys];
  const judged = planContextualLayout({ focus: hand(), candidates, judgment: { next: { [first!]: 0.5, [second!]: 0.3 }, intent: {}, surface: "none", surface_probability: null, confidence: 0.7, latency_ms: 1 } });
  assert.deepEqual(judged.primary.slice(0, 2), [first, second]);
  assert.deepEqual(judged.candidates.filter(item => item.origin === "intake").map(item => item.key).sort(), judged.primary.filter(key => destinationKeys.has(key)).sort());
});

test("W4-1 §6.1: the rules pick their one destination by directory order alone, and it stays when a judgment names only actions", () => {
  const fragment = (id: string): FragmentOfferChoice => ({ offer_id: id, title: id, intent: "understand", apply: "result", hint: id, action: { capability_id: "pages.ai" }, granularities: ["block"] });
  const offers = [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], ["a", "b", "c", "d"].map(fragment)).action }, "query"), view(pages, "pages.ai")];
  const entries = Array.from({ length: 3 }, (_, index) => view(todo, `notes.make${index}`, { intake: intake(`n${index}`) }));
  const pick = (directory: readonly ActionView[]) => {
    const candidates = contextualCandidates(directory, hand()), plan = planContextualLayout({ focus: hand(), candidates });
    return plan.primary.map(key => candidates.find(item => item.key === key)!).filter(item => item.origin === "intake").map(item => item.action.capability_id);
  };
  // Nothing in the rules tells one entry from another: the first in the shared directory takes the slot, whichever it is.
  assert.deepEqual(pick([...offers, ...entries]), ["notes.make0"]);
  assert.deepEqual(pick([...offers, ...entries].reverse()), ["notes.make2"]);
  // A judgment that names none leaves it there (user 2026-12-22): nothing else on the bar or under 更多 puts the words anywhere.
  const candidates = contextualCandidates([...offers, ...entries], hand());
  const own = candidates.filter(item => item.origin !== "intake").map(item => item.key);
  const judged = planContextualLayout({ focus: hand(), candidates, judgment: { next: { [own[0]!]: 0.6, [own[1]!]: 0.5, [own[2]!]: 0.4 }, intent: {}, surface: "none", surface_probability: null, confidence: 0.7, latency_ms: 1 } });
  const entry = candidates.find(item => item.origin === "intake")!.key;
  assert.deepEqual(judged.primary, [own[0], own[1], entry]);
  assert.equal(judged.emphasis, own[0]);
});

test("119-2: a judgment that comes for a row on screen swaps an action for an action and a destination for a destination, and the row still on screen can be chosen", () => {
  const candidates = contextualCandidates([...ownFragments(4), plain("one"), plain("two"), plain("three")], hand());
  const own = candidates.filter(item => item.origin !== "intake").map(item => item.key), [one, two] = ["one", "two"].map(id => capabilityOf(candidates, `notes.${id}`).key);
  const row = [own[0]!, own[1]!, one!], context_id = hand().context_id;
  const plan = (next: string, pinned: readonly string[] = []) => planContextualLayout({ focus: hand(), candidates, judgment: verdict({ [next]: 1 }), previous: { context_id, primary: row }, pinned });
  const action = plan(own[3]!);
  assert.deepEqual([action.primary, action.emphasis], [[own[0], own[3], one], own[3]]);
  const elsewhere = plan(two!);
  assert.deepEqual([elsewhere.primary, elsewhere.emphasis], [[own[0], own[1], two], two]);
  assert.ok(elsewhere.candidates.some(item => item.key === one), "the pointer may rest on the row before: a press on what it shows still works");
  assert.deepEqual(plan(own[3]!, [own[1]!]).primary, [own[3], own[1], one], "what is under the pointer stays where it is");
});

test("119-2: where the words go is asked on its own: the answer takes the entry's slot, unemphasised, and nothing else moves", () => {
  const focus = hand(), directory = [...ownFragments(4), proposing, plain("one"), plain("two"), plain("three")], candidates = contextualCandidates(directory, focus);
  const own = candidates.filter(item => !item.origin).map(item => item.key), [one, two] = ["one", "two"].map(id => capabilityOf(candidates, `notes.${id}`).key), proposal = capabilityOf(candidates, "goals.tree.submit").key;
  const asked = (over: Partial<SurfaceFocus> = {}, from = directory) => { const at = hand(over); return Object.keys(judgmentQuestions(contextualCandidates(from, at), at, shippedQuestions).place?.criteria ?? {}); };
  assert.deepEqual(asked(), [...candidates.filter(item => item.origin === "intake" && item.key !== proposal).map(item => item.key), "none"], "a proposal always has its card: it is no place to keep words");
  assert.deepEqual([asked({ granularity: "object" }), asked({ granularity: "word", targets: [{ kind: "text_range", role: "paragraph", text: "主因" }] }), asked({}, [...ownFragments(4), plain("one")]),
    Object.keys(judgmentQuestions(contextualCandidates([...directory, view(pages, "pages.insert", { attach: attach("insert") })], focus, landing()), focus, shippedQuestions).place?.criteria ?? {})], [[], [], [], []], "nothing to put anywhere, or nothing to choose between");

  const answer = (next: string, place: string) => readContextualJudgment({ answers: { next: { choice: next }, place: { choice: place }, surface: { choice: "none" } } }, candidates, 1)!;
  const row = [own[0]!, own[1]!, one!], previous = { context_id: focus.context_id, primary: row };
  const plan = (next: string, place: string, pinned: readonly string[] = []) => planContextualLayout({ focus, candidates, judgment: answer(next, place), previous, pinned });
  const both = plan(own[3]!, two!);
  assert.deepEqual([both.primary, both.emphasis], [[own[0], own[3], two], own[3]]);
  assert.ok(both.candidates.some(item => item.key === one), "the row before can still be pressed");
  const rules = planContextualLayout({ focus, candidates }).primary, only = planContextualLayout({ focus, candidates, judgment: answer("none", two!), previous: { context_id: focus.context_id, primary: rules } });
  assert.deepEqual([only.primary, only.emphasis, only.basis], [rules.map(key => key === one ? two : key), null, "judgment"], "no action stands out, and the place is still known: the row says a model chose it");
  const weighed = readContextualJudgment({ answers: { next: { choice: "none" }, place: { probabilities: { [one!]: 0.2, [two!]: 0.7, none: 0.1, "intake.invented": 0.9 } } } }, candidates, 1)!;
  assert.equal(weighed.place, two, "a service that weighs the options instead of picking one");
  assert.deepEqual(plan(own[0]!, two!, [one!]).primary, row, "not from under the pointer");
  assert.deepEqual([plan(one!, two!).primary, plan(one!, two!).emphasis], [row, one], "a destination picked as the next action is the answer");
  for (const invented of ["none", proposal, own[0]!, "intake.invented"]) assert.deepEqual([answer(own[0]!, invented).place, plan(own[0]!, invented).primary], [undefined, row]);
});

test("119-2: a creation entry the judgment picks does not take the place of what goes into the document on the left", () => {
  const focus = hand(), candidates = contextualCandidates([...ownFragments(4), view(pages, "pages.replace", { attach: attach("replace", { positions: ["selection"] }) }), plain("one")], focus, landing({ position: "selection" }));
  const into = candidates.find(item => item.origin === "attach")!.key, own = candidates.filter(item => !item.origin).map(item => item.key), one = capabilityOf(candidates, "notes.one").key;
  const plan = planContextualLayout({ focus, candidates, judgment: verdict({ [one]: 1 }), previous: { context_id: focus.context_id, primary: [into, own[0]!, own[1]!] } });
  assert.deepEqual(plan.primary, [into, own[0], one]);
});

test("119-2: a run of several words in a script without spaces may be a sentence: a destination has its slot; one word keeps its own actions", () => {
  const wordChoice = (id: string): FragmentOfferChoice => ({ offer_id: id, title: id, intent: "understand", apply: "result", hint: id, action: { capability_id: "pages.ai" }, granularities: ["word"] });
  const offers = [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], ["w1", "w2", "w3"].map(wordChoice)).action }, "query"), view(pages, "pages.ai")];
  const destinations = (text: string) => {
    const focus = hand({ granularity: "word", targets: [{ kind: "text_range", role: "paragraph", text }] }), candidates = contextualCandidates([...offers, plain("one")], focus);
    return planContextualLayout({ focus, candidates }).primary.map(key => candidates.find(item => item.key === key)!).filter(item => item.origin === "intake").length;
  };
  assert.deepEqual(["周四前给王总回电话", "来週までに議事録を共有する", "候補日", "原型", "Prototype", "project_component_lookup"].map(destinations), [1, 1, 0, 0, 0, 0]);
});

/** W4-2 (context-program §21.10, decision D-1): an entry that always needs a card is for the judgment to name, never the rules' pick. */
const ownFragments = (count: number) => {
  const fragment = (id: string): FragmentOfferChoice => ({ offer_id: id, title: id, intent: "understand", apply: "result", hint: id, action: { capability_id: "pages.ai" }, granularities: ["block"] });
  return [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], ["a", "b", "c", "d"].slice(0, count).map(fragment)).action }, "query"), view(pages, "pages.ai")];
};
const proposing = view(todo, "goals.tree.submit", { intake: intake("breakdown", { effect: "proposes" }) });
const batching = view(todo, "notes.extract", { intake: intake("extract", { effect: "proposes", multiple: true }) });
const severalAtOnce = view(todo, "notes.several", { intake: intake("several", { multiple: true }) });
const plain = (id: string) => view(todo, `notes.${id}`, { intake: intake(id) });
const pickedBy = (directory: readonly ActionView[], judgment?: Parameters<typeof planContextualLayout>[0]["judgment"]) => {
  const candidates = contextualCandidates(directory, hand()), plan = planContextualLayout({ focus: hand(), candidates, ...(judgment ? { judgment } : {}) });
  return { candidates, plan, destinations: plan.primary.map(key => candidates.find(item => item.key === key)!).filter(item => item.origin === "intake").map(item => item.action.capability_id) };
};

test("W4-2-01: with rules only, proposal-type and batch entries are skipped for the next entry in the directory", () => {
  const offers = ownFragments(4);
  const { candidates, destinations } = pickedBy([...offers, proposing, batching, plain("one"), plain("two")]);
  assert.deepEqual(destinations, ["notes.one"], "the first entry that can be made at once, not the ones before it");
  assert.deepEqual(pickedBy([...offers, plain("two"), plain("one"), proposing, batching]).destinations, ["notes.two"], "and by directory order among those");
  // The declaration is what marks it: nothing names a plugin, and an ordinary entry carries no mark.
  const marked = new Map(candidates.filter(item => item.origin === "intake").map(item => [item.action.capability_id, item.always_card === true]));
  assert.deepEqual([...marked], [["goals.tree.submit", true], ["notes.extract", true], ["notes.one", false], ["notes.two", false]]);
  // The judgment is still asked about them: skipping is the rules' choice only.
  assert.deepEqual(judgedCandidates(candidates, hand()).filter(item => item.origin === "intake").map(item => item.action.capability_id), ["goals.tree.submit", "notes.extract", "notes.one", "notes.two"]);
});

test("119-2: an entry that can make several Items is recommended like any other: the page shows them before anything is made", () => {
  const { candidates, destinations } = pickedBy([...ownFragments(4), severalAtOnce, plain("one")]);
  assert.deepEqual(destinations, ["notes.several"]);
  assert.equal(candidates.find(item => item.origin === "intake")!.always_card, undefined);
});

test("W4-2-01: a judgment that names a proposal-type entry puts it in a slot, and the rules' skip does not apply", () => {
  const directory = [...ownFragments(4), proposing, plain("one")];
  const proposalKey = contextualCandidates(directory, hand()).find(item => item.action.capability_id === "goals.tree.submit")!.key;
  const judgment = { next: { [proposalKey]: 0.7 }, intent: {}, surface: "none" as const, surface_probability: null, confidence: 0.8, latency_ms: 1 };
  const { plan, destinations } = pickedBy(directory, judgment);
  assert.equal(plan.basis, "judgment");
  assert.equal(plan.primary[0], proposalKey);
  assert.ok(destinations.includes("goals.tree.submit"));
});

test("W4-2-02: when the directory holds only proposal-type and batch entries, the rules push no destination", () => {
  for (const [why, directory] of [["only a proposal", [proposing]], ["only a batch", [batching]], ["both", [proposing, batching]]] as const) {
    for (const own of [4, 1]) {
      const { plan, destinations } = pickedBy([...ownFragments(own), ...directory]);
      assert.deepEqual(destinations, [], `${why}, ${own} actions of its own`);
      // D-4: with no slot they wait under 更多 (W4-2-09), so they are listed, but none of them is pushed.
      assert.ok(plan.candidates.filter(item => item.origin === "intake").every(item => item.always_card === true && !plan.primary.includes(item.key)), `${why}: listed for 更多, in no slot`);
      assert.equal(plan.primary.length, Math.min(3, own), `${why}: the slots stay with the actions on the thing itself`);
    }
  }
  // Nothing of its own to show: no slot is taken by a destination that only ever comes back as a card.
  assert.deepEqual(pickedBy([proposing, batching]).plan.primary, []);
});

/** Five actions on the thing itself under five intents, so each outranks any destination: the destination the rules push has to take the last slot. */
const spreadFragments = () => {
  const intents = ["understand", "question", "expand", "organize", "rewrite"] as const;
  const choice = (intent: FragmentOfferChoice["intent"]): FragmentOfferChoice => ({ offer_id: intent, title: intent, intent, apply: "result", hint: intent, action: { capability_id: "pages.ai" }, granularities: ["block"] });
  return [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], intents.map(choice)).action }, "query"), view(pages, "pages.ai")];
};

/** W4-2 (context-program §21.10, decision D-4): an entry that always needs a card and has no slot waits under 更多, with or without a judgment. */
const verdict = (next: Record<string, number>) => ({ next, intent: {}, surface: "none" as const, surface_probability: null, confidence: 0.8, latency_ms: 1 });
const capabilityOf = (candidates: readonly ContextualCandidate[], capability_id: string) => candidates.find(item => item.action.capability_id === capability_id)!;
/** The creation entries under 更多, as [the group's intent, capability id] in the order shown. */
const waiting = (plan: ReturnType<typeof planContextualLayout>, candidates: readonly ContextualCandidate[]) =>
  plan.more.flatMap(group => group.keys.map(key => [group.intent, candidates.find(item => item.key === key)!] as const))
    .filter(([, item]) => item.origin === "intake").map(([intent, item]) => [intent, item.action.capability_id]);

test("W4-2-09: with rules only, for a passage an entry that always needs a card has no slot and waits under 更多 by its intent", () => {
  const directory = [...ownFragments(4), proposing, batching, plain("one")];
  for (const focus of (["range", "block", "blocks"] as const).map(granularity => hand({ granularity }))) {
    const candidates = contextualCandidates(directory, focus), plan = planContextualLayout({ focus, candidates });
    assert.deepEqual(waiting(plan, candidates), [["capture", "goals.tree.submit"], ["capture", "notes.extract"]], `${focus.granularity}: in directory order, under their intent`);
    assert.equal(plan.primary.some(key => candidates.find(item => item.key === key)!.always_card === true), false, `${focus.granularity}: the rules give them no slot`);
    const keys = plan.more.flatMap(group => group.keys);
    assert.ok(keys.every(key => plan.candidates.some(item => item.key === key)), `${focus.granularity}: what is under 更多 can be chosen from the plan`);
    assert.equal(keys.includes(capabilityOf(candidates, "notes.one").key), false, `${focus.granularity}: an entry that can be made at once is still never under 更多`);
  }
  // The rules' one destination is still the first that can be made at once: the entries under 更多 do not move it.
  const spread = spreadFragments();
  const candidates = contextualCandidates([...spread, proposing, batching, plain("one")], hand()), plan = planContextualLayout({ focus: hand(), candidates });
  assert.equal(plan.primary[2], capabilityOf(candidates, "notes.one").key);
});

test("W4-2-09: with a judgment, an entry it does not name waits under 更多, and one it names takes a slot and leaves 更多", () => {
  const directory = [...ownFragments(4), proposing, plain("one")];
  const candidates = contextualCandidates(directory, hand());
  const proposal = capabilityOf(candidates, "goals.tree.submit").key, one = capabilityOf(candidates, "notes.one").key;
  const own = candidates.filter(item => item.origin !== "intake").map(item => item.key);
  const unnamed = planContextualLayout({ focus: hand(), candidates, judgment: verdict({ [own[0]!]: 0.6, [own[1]!]: 0.5, [own[2]!]: 0.4 }) });
  assert.equal(unnamed.basis, "judgment");
  assert.equal(unnamed.primary.includes(proposal), false);
  assert.deepEqual(waiting(unnamed, candidates), [["capture", "goals.tree.submit"]]);
  assert.equal(unnamed.candidates.some(item => item.key === proposal), true, "listed, so the bar can run it");
  assert.deepEqual([unnamed.primary[2], unnamed.more.flatMap(group => group.keys).includes(one)], [one, false], "one that can be made at once keeps the last slot, and is never under 更多");
  const named = planContextualLayout({ focus: hand(), candidates, judgment: verdict({ [proposal]: 0.7 }) });
  assert.equal(named.primary[0], proposal);
  assert.deepEqual(waiting(named, candidates), [], "named, it has its slot and is not under 更多 as well");
});

/** Decision D-6: 更多 holds such an entry for a passage only; a word or whole objects never list one the judgment did not name. */
test("W4-2-09: for a word or whole objects, an entry that always needs a card is not under 更多 and not listed, with rules only or with a judgment that does not name it", () => {
  const directory = [...ownFragments(4), proposing, batching, plain("one"), plain("two"), plain("three")];
  for (const granularity of ["word", "objects", "object"] as const) {
    const focus = hand({ granularity }), candidates = contextualCandidates(directory, focus);
    assert.deepEqual(candidates.filter(item => item.always_card === true).map(item => item.action.capability_id), ["goals.tree.submit", "notes.extract"], `${granularity}: they are candidates, so the judgment is asked about them`);
    const rules = planContextualLayout({ focus, candidates });
    assert.deepEqual(waiting(rules, candidates), [], `${granularity}: not under 更多`);
    assert.equal(rules.candidates.some(item => item.always_card === true), false, `${granularity}: not listed`);
    assert.equal(rules.primary.some(key => candidates.find(item => item.key === key)!.always_card === true), false, `${granularity}: no slot`);
    // A judgment fills the slots by rank, so it names three: what it leaves out has no slot, and then it is not under 更多 and not listed.
    const named = ["one", "two", "three"].map(id => capabilityOf(candidates, `notes.${id}`).key);
    const judged = planContextualLayout({ focus, candidates, judgment: verdict({ [named[0]!]: 0.7, [named[1]!]: 0.6, [named[2]!]: 0.5 }) });
    assert.equal(judged.basis, "judgment");
    assert.deepEqual(judged.primary, named, `${granularity}: the slots are the judgment's`);
    assert.deepEqual(waiting(judged, candidates), [], `${granularity}: a judgment that does not name them leaves 更多 without them`);
    assert.equal(judged.candidates.some(item => item.always_card === true), false, `${granularity}: and does not list them`);
  }
});

test("W4-2-09: for a word or whole objects, a judgment that names an entry that always needs a card gives it a slot, and it is listed", () => {
  const directory = [...ownFragments(4), proposing, plain("one")];
  for (const granularity of ["word", "objects", "object"] as const) {
    const focus = hand({ granularity }), candidates = contextualCandidates(directory, focus), proposal = capabilityOf(candidates, "goals.tree.submit").key;
    const named = planContextualLayout({ focus, candidates, judgment: verdict({ [proposal]: 0.7 }) });
    assert.equal(named.primary[0], proposal, `${granularity}: named, it takes its slot`);
    assert.equal(named.candidates.some(item => item.key === proposal), true, `${granularity}: and can be run`);
    assert.deepEqual(waiting(named, candidates), [], `${granularity}: not under 更多 as well`);
  }
});

test("W4-2-09: an entry that always needs a card but is unavailable is listed with its reason and is not under 更多", () => {
  const directory = [...ownFragments(4), view(todo, "goals.tree.submit", { intake: intake("breakdown", { effect: "proposes" }) }, "command", false), plain("one")];
  const candidates = contextualCandidates(directory, hand()), plan = planContextualLayout({ focus: hand(), candidates });
  const off = capabilityOf(candidates, "goals.tree.submit");
  assert.deepEqual([off.available, off.reason], [false, "Todo 已停用"]);
  assert.deepEqual(waiting(plan, candidates), []);
  assert.equal(plan.candidates.some(item => item.key === off.key), true);
});

/** W4-2 (context-program §21.10, decision D-5): the rules' one destination is another plugin's, so the plugin the passage is in does not offer itself. */
test("W4-2-10: with rules only, the one destination pushed for a passage is another plugin's when there is one", () => {
  const entry = view(pages, "pages.create", { intake: intake("page") }), other = view(todo, "todo.items.create", { intake: intake("todo") });
  const inPages = hand({ plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2" });
  const pushed = (directory: readonly ActionView[], focus: SurfaceFocus) => {
    const candidates = contextualCandidates(directory, focus), plan = planContextualLayout({ focus, candidates });
    return plan.primary.map(key => candidates.find(item => item.key === key)!).filter(item => item.origin === "intake").map(item => item.action.capability_id);
  };
  // Each case twice: with actions of its own that fill the slots (the destination is pushed into the last one), and with few of them (it ranks into a slot by itself).
  for (const [why, fragments] of [["pushed", spreadFragments()], ["ranked in", ownFragments(4)]] as const) {
    assert.deepEqual(pushed([...fragments, entry, other], inPages), ["todo.items.create"], `${why}: the document's own entry is first in the directory and still not the one recommended`);
    assert.deepEqual(pushed([...fragments, other, entry], inPages), ["todo.items.create"], why);
    assert.deepEqual(pushed([...fragments, entry, other], hand()), ["pages.create"], `${why}: from a plugin with no entry of its own, directory order decides as before`);
    assert.deepEqual(pushed([...fragments, entry], inPages), ["pages.create"], `${why}: with no other plugin's entry, its own is recommended`);
    assert.deepEqual(pushed([...fragments, entry, proposing], inPages), ["pages.create"], `${why}: another plugin's entry that always needs a card does not stand in for it`);
  }
  const spread = contextualCandidates([...spreadFragments(), entry, other], inPages), pushedPlan = planContextualLayout({ focus: inPages, candidates: spread });
  assert.equal(pushedPlan.primary[2], capabilityOf(spread, "todo.items.create").key, "pushed into the last slot");
  assert.equal(pushedPlan.candidates.some(item => item.key === capabilityOf(spread, "pages.create").key), false, "and its own entry is not offered at all");
  // A word is not a passage: the rule is about what the rules push for a passage, so its slots are not touched.
  const wordFocus = hand({ plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", granularity: "word", targets: [{ kind: "text_range", role: "paragraph", text: "主因" }] });
  const wordCandidates = contextualCandidates([entry, other], wordFocus), word = planContextualLayout({ focus: wordFocus, candidates: wordCandidates });
  assert.deepEqual(word.primary.map(key => wordCandidates.find(item => item.key === key)!.action.capability_id), ["pages.create", "todo.items.create"]);
  // The mark is the declaration's owner against the plugin the passage is in, and it goes with the candidate.
  const candidates = contextualCandidates([...ownFragments(4), entry, other], inPages);
  assert.deepEqual(candidates.filter(item => item.origin === "intake").map(item => [item.action.capability_id, item.own === true]), [["pages.create", true], ["todo.items.create", false]]);
  // A judgment can still name it: the entry stays available (D-2), only the rules' pick prefers elsewhere.
  const plan = planContextualLayout({ focus: inPages, candidates, judgment: verdict({ [capabilityOf(candidates, "pages.create").key]: 0.7 }) });
  assert.equal(plan.primary[0], capabilityOf(candidates, "pages.create").key);
});

test("W1-05: at most eight destinations go to the judgment; the actions on the thing keep the rest of the budget", () => {
  const many = Array.from({ length: 12 }, (_, index) => view(todo, `todo.make${index}`, { intake: intake(`d${index}`) }));
  const fragment = (id: string): FragmentOfferChoice => ({ offer_id: id, title: id, intent: "question", apply: "result", hint: id, action: { capability_id: "pages.ai" }, granularities: ["block"] });
  const offers = [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], ["a", "b", "c"].map(fragment)).action }, "query"), view(pages, "pages.ai")];
  const complete = contextualCandidates([...offers, ...many], hand());
  assert.deepEqual(complete.filter(item => item.origin === "intake").map(item => item.offer_id), [
    "d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8", "d9", "d10", "d11",
  ]);
  const asked = judgedCandidates(complete, hand());
  assert.equal(asked.filter(item => item.origin === "intake").length, 8);
  assert.equal(asked.filter(item => item.origin !== "intake").length, 3);
  assert.deepEqual(asked.filter(item => item.origin === "intake").map(item => item.offer_id), ["d0", "d1", "d2", "d3", "d4", "d5", "d6", "d7"], "the first eight, in declared order");
  // Over the budget it is the actions that give way: a place the model never sees could never be chosen (a to-do was not, 2026-12-22).
  const busy = [view(pages, "pages.fragment.offers", { ...defineFragmentOffersAction("pages.fragment.offers", ["shelf_item"], "t", [], Array.from({ length: 20 }, (_, index) => fragment(`a${index}`))).action }, "query"), view(pages, "pages.ai")];
  const full = judgedCandidates(contextualCandidates([...busy, ...many.slice(0, 3)], hand()), hand());
  assert.deepEqual([full.length, full.filter(item => item.origin === "intake").map(item => item.offer_id)], [16, ["d0", "d1", "d2"]]);
});

const reader = (p: ActionView["provider"], kind: string, scope: "home" | "project") => view(p, `${p.title.toLowerCase()}.read`, { ...defineSubjectContextAction(`${p.title.toLowerCase()}.read`, kind, "读", [], scope).action }, "query");

test("W1-05: a kind read at Home scope is a person's own space, found from the directory and not from a name", () => {
  const found = privateObjectKinds([reader(shelf, "shelf_item", "home"), reader(pages, "pages_document", "project"), reader(todo, "todo_item", "project")]);
  assert.deepEqual([...found], ["shelf_item"]);
  assert.equal(privateObjectKinds([]).size, 0);
});

test("W1-05 AC-P05: what is in a person's own space reaches the judgment as shape and kind only", () => {
  const secret = "合同里写着 SECRET-WORDS 与 SECRET-TITLE";
  const mine = hand({ object: { kind: "shelf_item", id: "i1", title: "SECRET-TITLE" }, targets: [{ kind: "block", role: "paragraph", text: secret }],
    surroundings: { heading_path: ["SECRET-HEADING"], before: "SECRET-BEFORE", after: "SECRET-AFTER" }, belongs_to: { plugin_id: "ef5be640-8624-45a8-8206-e738eef2d8ce", kind: "goal", id: "g", title: "SECRET-GOAL" } });
  const text = judgmentState(mine, { personal: true, landing: landing({ surroundings: { heading_path: ["计划"], before: "左边的前文" } }) }).text;
  assert.equal(text.includes("SECRET"), false, text);
  const data = selectionData(text);
  assert.deepEqual(data.object, { kind: "shelf_item", private: true });
  assert.deepEqual(data.selection, [{ role: "paragraph" }]);
  assert.equal(data.landing.surroundings.before, "左边的前文");
  assert.ok(judgmentState(mine).text.includes("SECRET-WORDS"), "and anything else is read as before");
});

test("W1-05 AC-P05: the service keeps a person's own space out of the model and out of recall, and says so in the receipt", async () => {
  const dir = [reader(shelf, "shelf_item", "home"), view(shelf, "shelf.fragment.offers", { ...defineFragmentOffersAction("shelf.fragment.offers", ["shelf_item"], "t", [], [
    { offer_id: "explain", title: "解释", intent: "understand", apply: "result", hint: "h", action: { capability_id: "shelf.ai" }, granularities: ["block"] }]).action }, "query"), view(shelf, "shelf.ai")];
  const states: string[] = [], asked: string[][] = []; let recalls = 0;
  const key = contextualCandidates(dir, hand())[0]!.key;
  const service = createContextualJudgmentService<string>({ wording: questionPort,
    directory: async () => dir,
    recall: async () => { recalls += 1; return { state: "ok", items: [] }; },
    evaluate: async ({ state, questions }) => { states.push(state); asked.push(Object.keys(questions)); return { body: { answers: { next: { choice: key, probabilities: { [key]: 0.6 }, confidence: 0.7 }, intent: { choice: "understand", probabilities: { understand: 0.7 } }, surface: { choice: "none" }, speak_up: { noul: 0.1 } } } }; },
  });
  const secretFocus = hand({ object: { kind: "shelf_item", id: "i1", title: "SECRET-TITLE" }, targets: [{ kind: "block", role: "paragraph", text: "SECRET-WORDS" }] });
  const out = await service.judge({ pane_id: "p", focus: secretFocus }, "me");
  assert.equal(states.length, 1); assert.equal(states[0]!.includes("SECRET"), false);
  assert.equal(recalls, 0, "nothing kept is looked up for a person's own space");
  assert.deepEqual(asked, [["next", "surface"]], "with no words sent, where they fit is not asked");
  assert.ok(out.receipt.screened.includes("受保护内容的正文不参与判断。推荐仍可参考类型、结构和操作位置等信息。"));
  assert.equal(out.plan.basis, "judgment", "the shape alone is enough to rank");
});

test("AC-P05: private parents and destinations keep their own words out of requests, recall and cache reuse", async () => {
  const basic = directory();
  const key = contextualCandidates(basic, hand())[0]!.key;
  const states: string[] = [], recalls: string[] = [];
  let isHome = true;
  const service = createContextualJudgmentService<string>({ wording: questionPort,
    directory: async () => [...basic, reader(shelf, "private_document", isHome ? "home" : "project")],
    recall: async focus => { recalls.push(JSON.stringify(focus)); return { state: "ok", items: [] }; },
    evaluate: async ({ state }) => {
      states.push(state);
      return { body: { answers: { next: { choice: key, probabilities: { [key]: 1 }, confidence: 1 } } } };
    } });
  const focus = hand({ object: { kind: "public_item", id: "public", title: "public focus" }, selection_text: "public passage" });
  const privateRef = { plugin_id: SHELF_PLUGIN_ID, kind: "private_document", id: "private", title: "SECRET TITLE" };
  const judge = (selected: SurfaceFocus, at?: SurfaceLanding) => service.judge({ pane_id: "p", ...readJudgeRequest({
    focus: selected, ...(at ? { landing: at } : {}), recent: ["SECRET HISTORY"],
  }) }, "me");
  const parent = await judge({ ...focus, belongs_to: { ...privateRef, state: "SECRET STATE", noun: "SECRET TYPE" },
    selection_text: "SECRET BODY", surroundings: { heading_path: ["SECRET HEADING"] } });
  assert.equal(parent.plan.basis, "judgment");
  assert.ok(!states[0]!.includes("SECRET"));
  assert.ok(parent.receipt.screened.length);
  assert.equal(recalls.length, 0, "the selected text comes from the private parent");
  const at = landing({ plugin_id: SHELF_PLUGIN_ID, object: privateRef, position: "selection",
    targets: [{ kind: "text_range", text: "SECRET TARGET", anchor: 1, head: 3 }],
    surroundings: { heading_path: ["SECRET HEADING"], before: "SECRET BEFORE", after: "SECRET AFTER" } });
  const out = await judge(focus, at);
  assert.ok(out.receipt.screened.length);
  assert.ok(!states[1]!.includes("SECRET"));
  const data = selectionData(states[1]!);
  assert.deepEqual(data.landing, { kind: privateRef.kind, position: "selection", private: true });
  assert.ok(states[1]!.includes("public passage"));
  assert.ok(recalls.every(text => !text.includes("SECRET")));
  await judge(focus, at);
  assert.equal(states.length, 2);
  isHome = false;
  await judge(focus, at);
  assert.equal(states.length, 3);
  assert.ok(states[2]!.includes("SECRET TARGET"), "after the scope changes, the public pair gets a fresh judgment");
});

test("a document the person keeps from AI gives no word of itself to the judgment, open or as the place something goes", async () => {
  const basic = directory(), key = contextualCandidates(basic, hand())[0]!.key, states: string[] = [];
  let kept = true;
  const service = createContextualJudgmentService<string>({ wording: questionPort, directory: async () => basic, keptFromAi: (_caller, subject) => kept && subject.id === "kept",
    evaluate: async ({ state }) => { states.push(state); return { body: { answers: { next: { choice: key, probabilities: { [key]: 1 }, confidence: 1 } } } }; } });
  const mine = { kind: "pages_document", id: "kept", title: "SECRET TITLE" };
  const judge = (focus: SurfaceFocus, at?: SurfaceLanding) => service.judge({ pane_id: "p", ...readJudgeRequest({ focus, ...(at ? { landing: at } : {}) }) }, "me");
  const open = hand({ object: mine, selection_text: "SECRET BODY", surroundings: { heading_path: ["SECRET HEADING"] } });
  assert.ok((await judge(open)).receipt.screened.length);
  await judge(hand({ selection_text: "public passage" }), landing({ object: mine, surroundings: { heading_path: [], before: "SECRET BEFORE" } }));
  assert.equal(states.length, 2);
  assert.ok(states.every(state => !state.includes("SECRET")), states.join("\n"));
  kept = false;
  await judge(open);
  assert.ok(states[2]!.includes("SECRET BODY"), "given back, it is judged by its words again");
});

test("W1-05: the service derives destinations for the landing it is given and counts everything it derived", async () => {
  const dir = directory();
  const service = createContextualJudgmentService<string>({ directory: async () => dir });
  const without = await service.candidates({ pane_id: "p", focus: hand() }, "me");
  assert.deepEqual(without.plan.candidates.filter(item => item.origin === "attach"), [], "no landing, no append");
  const placed = await service.candidates({ pane_id: "p", focus: hand(), landing: landing() }, "me");
  assert.ok(placed.plan.candidates.every(item => item.origin !== "attach" || placed.plan.primary.includes(item.key)));
  assert.equal(placed.receipt.candidate_count, contextualCandidates(dir, hand(), landing()).filter(item => item.available).length);
  assert.ok(placed.receipt.candidate_count > without.receipt.candidate_count, "the landing made more things possible");
});
