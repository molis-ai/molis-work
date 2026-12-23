// 样稿里的对话内容，全是编的。本人说的话和回答不随界面语言变，界面文字在 page.js。
// 一轮：me 我说的；with 附上的；did 过程；ask 要本人决定的；say 回答（[[词|来源|段]] 是引用）；made 这一轮真的产出；left 还要人处理的；checks 检查。
export const SOURCES = {
  msgs: { kind: "text", glyph: "text", name: "今天的三条消息", lines: ["仓库：今天到了 42 份，点过 36 份，还差 6 份没点。", "王宁：剩下的 6 份在二号架，明早可以接着点。", "客户：明天上午十点前给我一个准数就行。"] },
  list: { kind: "sheet", glyph: "database", name: "发货清单.xlsx", ver: "今天 15:50", rows: [["36", "滤芯 B 型", "已点"], ["37", "滤芯 C 型", "没点"], ["38", "密封圈 12", "没点"], ["39", "密封圈 16", "没点"], ["40", "压力表", "没点"], ["41", "转接头", "没点"], ["42", "说明书", "没点"]] },
  old: { kind: "sheet", glyph: "database", name: "发货清单.xlsx", ver: "昨天 18:10", rows: [["36", "滤芯 B 型", "没点"], ["37", "滤芯 C 型", "没点"], ["38", "密封圈 12", "没点"]] },
  doc: { kind: "doc", glyph: "note", name: "明早先找谁", app: "Pages" },
  sop: { kind: "doc", glyph: "note", name: "发货流程说明", app: "Pages" },
  draft: { kind: "code", glyph: "code", name: "src/draft-store.ts", at: "第 3–9 行", code: ["const KEY = \"draft:\";", "", "export function keepDraft(id: string, text: string) {", "  sessionStorage.setItem(KEY + id, text);", "}", "", "export function readDraft(id: string) {", "  return sessionStorage.getItem(KEY + id) ?? \"\";", "}"] },
  composer: { kind: "code", glyph: "code", name: "src/composer.ts", at: "第 12–20 行", code: ["export function switchTo(id: string) {", "  drafts.clear();", "  current = id;", "  input.value = drafts.get(id) ?? \"\";", "}"] },
  shot: { kind: "text", glyph: "image", name: "草稿不见了.png", lines: ["切到另一个会话再切回来，输入框是空的。"] },
};

/** 文档前后两版，和代码改动一样用平台的对比部件画。 */
export const CHANGES = {
  doc: [{ path: "明早先找谁", before: "还差 6 份，在二号架，王宁明早接着点。\n复点完回复客户。\n", after: "还差 6 份，在二号架，王宁明早接着点。\n明早 10 点前回复客户，报复点后的准数。\n" }],
  code: [
    { path: "src/draft-store.ts", before: "", after: "const KEY = \"draft:\";\n\nexport function keepDraft(id: string, text: string) {\n  sessionStorage.setItem(KEY + id, text);\n}\n\nexport function readDraft(id: string) {\n  return sessionStorage.getItem(KEY + id) ?? \"\";\n}\n" },
    { path: "src/composer.ts", before: "import { input } from \"./view\";\n\nconst drafts = new Map<string, string>();\n\nexport function switchTo(id: string) {\n  drafts.clear();\n  current = id;\n  input.value = drafts.get(id) ?? \"\";\n}\n", after: "import { input } from \"./view\";\nimport { keepDraft, readDraft } from \"./draft-store\";\n\nexport function switchTo(id: string) {\n  keepDraft(current, input.value);\n  current = id;\n  input.value = readDraft(id);\n}\n" },
  ],
};
export const DOC = ["还差 6 份，在二号架，王宁明早接着点。", "明早 10 点前回复客户，报复点后的准数。", "复点有出入，先找仓库对一遍，再回客户。"];

const A1 = { id: "a1", at: "16:20", me: "把今天的消息和清单整理成一份交接，明早谁先做什么写清楚。", with: ["msgs", "list", "old"], secs: 14,
  did: [["read", "msgs"], ["read", "list"], ["read", "old"], ["new", "doc"]],
  say: ["交接文档写好了。[[还差 6 份|list|37–42 行]]，明早王宁先复点，[[十点前给客户准数|msgs|第 3 条]]。"], made: [{ src: "doc", verb: "new" }] };
const A2 = { id: "a2", at: "17:05", me: "把回复客户那句写具体点，加上时间。", secs: 6, did: [["read", "doc"], ["upd", "doc"]], say: ["改好了，写成明早 10 点前回复客户，报复点后的准数。"], made: [{ src: "doc", verb: "upd", n: 1, diff: "doc" }] };
const REMIND = { what: "remind", rows: ["复点还差的 6 份"] };
const A3 = { id: "a3", at: "17:40", me: "明早 9 点提醒我复点还差的 6 份。文档别改，也别联系别人。", secs: 5, did: [["look", "agenda"]], ask: REMIND };
const A4 = { id: "a4", at: "17:40", me: "交接文档再补一句「有出入先找仓库」，明早 9 点提醒我复点，再把准数的时间发给客户。", secs: 21, did: [["upd", "doc"], ["no", "remind"], ["lost", "mail"]],
  say: ["交接文档补好了，提醒没有设置。给客户的邮件发出时断了线，先别重发。"], made: [{ src: "doc", verb: "upd", n: 1, diff: "doc" }], left: "mail" };
const A5 = { id: "a5", at: "17:41", me: "现在还差几份？", did: [], say: ["[[还差 6 份|list|37–42 行]]。"] };

const C1 = { id: "c1", at: "10:12", me: "切换会话后草稿会丢，修一下，顺便跑一遍检查。", with: ["composer", "shot"], secs: 252,
  did: [["prep", ""], ["reads", "6"], ["edit", "composer"], ["edit", "draft"], ["run", "test"], ["run", "browser"]],
  say: ["修好了。原因是[[切换会话时把所有草稿一起清掉了|composer|第 13 行]]，现在[[每个会话各存各的|draft|第 3–9 行]]。", "单测过了，浏览器验证还没跑成。"], made: [{ src: "code", verb: "files" }], checks: true };
const C2 = { id: "c2", at: "10:31", me: "提交并推上去。", secs: 9, did: [["prep", ""], ["commit", "a3f19c2"]], ask: { what: "push", rows: ["git push origin fix/keep-drafts"] }, made: [{ src: "commit", verb: "commit" }] };
const C4 = { id: "c4", at: "10:31", me: "提交并推上去。", secs: 40, did: [["prep", ""], ["commit", "a3f19c2"], ["lost", "push"]], say: ["已经提交到本机的 fix/keep-drafts。推送时断了线，先别重推。"], made: [{ src: "commit", verb: "commit" }], left: "push" };
const C5 = { id: "c5", at: "10:35", me: "草稿存在哪？", did: [], say: ["存在浏览器的 sessionStorage 里，[[每个会话一条|draft|第 3–5 行]]，关掉标签就没了。"] };

const NO = { remind: ["提醒没有设置。文档没有改，也没有联系别人。"], push: ["已经提交到本机的 fix/keep-drafts。没有推送，远端还是原来的样子。"] };
const YES = { remind: ["设好了，明早 9 点提醒你复点还差的 6 份。"], push: ["已经提交，也推上去了。"] };
const no = r => ({ ...r, ask: null, did: [...r.did, ["no", r.ask.what]], say: NO[r.ask.what] });
const yes = r => ({ ...r, ask: null, did: [...r.did, ["ok", r.ask.what]], say: YES[r.ask.what], made: r.ask.what === "remind" ? [{ src: "remind", verb: "new" }] : [{ src: "commit", verb: "pushed" }] });
export const DECIDED = { no, yes };

/** 每个情形两端各有一份：同一件事，在助理里和在 Coding 里各怎么读。 */
export const TALKS = {
  assistant: { title: "发货交接", wait: [A1, A2, A3], no: [A1, A2, no(A3)], live: [A1, A2], made: [A1, A2], mixed: [A1, A4], lib: [A1, A2, no(A3)], plain: [A1, A2, A5] },
  coding: { title: "切换会话丢草稿", wait: [C1, C2], no: [C1, no(C2)], live: [C1], made: [C1], mixed: [C1, C4], lib: [C1, no(C2)], plain: [C1, C5] },
};
/** 只在项目里跟这段对话关联、没有证据用过的。 */
export const LINKED = { assistant: ["sop"], coding: [] };
export const TAIL = { test: ["✔ 切走再切回来，草稿还在", "✔ 两个会话的草稿互不影响", "ℹ pass 6  ·  fail 0"], browser: ["启动预览 http://127.0.0.1:4173", "Error: listen EADDRINUSE: address already in use :::4173", "退出码 1"] };
