// 第 134-1 步的样稿：一轮对话怎么读、怎么点。助理浮窗、助理最大化和 Coding 用同一套画法。
// 状态环、对比、引用速览、审批卡、菜单、附件条都取平台现成的；数据、等待时间和打开的内容是假的。
import { escapeHtml as esc, icon, renderStateRing, sourcePreviews } from "../../../packages/plugin-sdk/dist/ui.js";
import { compareChange, renderDiff } from "../../../packages/plugin-sdk/dist/diff-view.js";
import { bindDiffFolds } from "../../../packages/plugin-sdk/dist/browser.js";
import { CHANGES, DECIDED, DOC, LINKED, SOURCES, TAIL, TALKS } from "./data.js";
import { nowThread } from "./now.js";

const root = document.documentElement, app = document.getElementById("app"), $ = (s, r = app) => r.querySelector(s);
const P = { place: "float", scene: "three", scheme: "near", proc: "stay", pick: "mix", lang: "zh", theme: "light" };
let S, timers = [];
export const L = (zh, en, ja) => ({ zh, en, ja }[P.lang] ?? zh);
const n = (c, zh, one, many, ja) => L(zh, c === 1 ? one : many, ja).replace("#", c);
const list = parts => { const p = parts.filter(Boolean); return P.lang === "en" ? p.map((t, i) => (i ? t : t[0].toUpperCase() + t.slice(1))).join(", ") : p.join(L("，", ", ", "、")); };
const end = () => (P.place === "coding" ? "coding" : "assistant"), wide = () => app.clientWidth > 760, roomy = () => app.clientWidth >= 1240;
const ring = (state, size = 16) => renderStateRing({ state, size });
const bt = (label, a, { v = "", kind = "ghost", i = "", x = "", cls = "" } = {}) => `<button type="button" class="mw-btn mw-btn--${kind} mw-btn--sm ${cls}" data-a="${a}" data-v="${esc(v)}" ${x}>${i ? icon(i) : ""}<span>${label}</span></button>`;
const ib = (i, label, a, { v = "", x = "" } = {}) => `<button type="button" class="cr-ib" data-a="${a}" data-v="${esc(v)}" aria-label="${esc(label)}" title="${esc(label)}" ${x}>${icon(i)}</button>`;
const base = p => p.split("/").at(-1), secs = s => (s < 60 ? L(`${s} 秒`, `${s}s`, `${s} 秒`) : L(`${Math.floor(s / 60)} 分 ${s % 60} 秒`, `${Math.floor(s / 60)}m ${s % 60}s`, `${Math.floor(s / 60)} 分 ${s % 60} 秒`));
const label = s => (s.ver ? `${s.name} · ${when(s.ver)}` : s.name), when = t => (t.startsWith("昨天") ? L("昨天", "yesterday", "昨日") + t.slice(2) : t.startsWith("今天") ? L("今天", "today", "今日") + t.slice(2) : t);

/* ---------- 过程：每一步的说法，和收起以后的一句 ---------- */
const q = t => L(`「${t}」`, `“${t}”`, `「${t}」`);
function step([k, v], live) {
  const name = SOURCES[v]?.name ?? v;
  const W = {
    read: ["eye", L(`看了${q(name)}`, `Read ${q(name)}`, `${q(name)}を読みました`), L(`正在看${q(name)}`, `Reading ${q(name)}`, `${q(name)}を読んでいます`)],
    reads: ["eye", L(`看了 ${v} 个文件`, `Read ${v} files`, `${v} 件のファイルを読みました`), L("正在看切换会话那段代码", "Reading the code that switches sessions", "セッション切り替えのコードを読んでいます")],
    look: ["calendar", L("查了明天的日程", "Checked tomorrow’s schedule", "明日の予定を確認しました"), L("正在查明天的日程", "Checking tomorrow’s schedule", "明日の予定を確認しています")],
    new: ["note", L(`新建了文档${q(name)}`, `Created ${q(name)}`, `文書${q(name)}を作成しました`), L(`正在写${q(name)}`, `Writing ${q(name)}`, `${q(name)}を書いています`)],
    upd: ["edit", L(`改了${q(name)} 1 处`, `Edited ${q(name)} in 1 place`, `${q(name)}を 1 か所直しました`), L(`正在改${q(name)}`, `Editing ${q(name)}`, `${q(name)}を直しています`)],
    edit: ["edit", L(`改了 ${name}`, `Edited ${name}`, `${name} を変更しました`), L(`正在改 ${name}`, `Editing ${name}`, `${name} を変更しています`)],
    run: ["terminal", v === "test" ? L("跑了单测，6 个都过了", "Ran unit tests: all 6 passed", "単体テストを実行、6 件すべて合格") : L("跑了浏览器验证，没跑起来", "Tried the browser check: it did not start", "ブラウザー確認を実行、起動できませんでした"), v === "test" ? L("正在跑单测", "Running unit tests", "単体テストを実行しています") : L("正在跑浏览器验证", "Running the browser check", "ブラウザー確認を実行しています")],
    prep: ["info", L("准备：目录和 2 份材料就绪，TypeScript 查不了定义和错误", "Setup: folder and 2 materials ready. TypeScript definitions and errors can’t be checked", "準備：フォルダーと資料 2 件は準備済み。TypeScript の定義とエラーは確認できません"), L("正在准备", "Getting ready", "準備しています")],
    commit: ["git-branch", L(`提交了 ${v}`, `Committed ${v}`, `${v} をコミットしました`), L("正在提交", "Committing", "コミットしています")],
  }[k];
  if (W) return { i: W[0], t: W[live ? 2 : 1] };
  const act = ACT(v);
  if (k === "ok") return { i: act.i, t: live ? act.doing : act.did };
  return { i: act.i, t: act.name, no: k === "no", lost: k === "lost" && !S.checked, late: k === "lost" && S.checked === "done" ? act.found : "" };
}
const ACT = v => ({
  remind: { i: "bell", name: L("建提醒「复点还差的 6 份」", "Create the reminder “复点还差的 6 份”", "リマインダー「复点还差的 6 份」を作成"), short: L("建提醒", "the reminder", "リマインダーの作成"), did: L("建了提醒「复点还差的 6 份」", "Created the reminder “复点还差的 6 份”", "リマインダー「复点还差的 6 份」を作成しました"), doing: L("正在建提醒", "Creating the reminder", "リマインダーを作成しています") },
  push: { i: "upload", name: L("推送到 GitHub", "Push to GitHub", "GitHub へプッシュ"), short: L("推送", "the push", "プッシュ"), did: L("推送到了 GitHub", "Pushed to GitHub", "GitHub へプッシュしました"), doing: L("正在推送", "Pushing", "プッシュしています"), found: L("核对过，没有推上去", "Checked: it did not arrive", "確認済み：届いていません") },
  mail: { i: "mail", name: L("给客户发邮件", "Email the customer", "顧客へメール"), found: L("核对过，已经发出", "Checked: it was sent", "確認済み：送信されています") },
})[v];
const refused = v => L(`你拒绝了${ACT(v).short}，没有执行`, `You declined ${ACT(v).short}`, `${ACT(v).short}を拒否、未実行`);
/** 收起以后的一句：只说看了什么、查了什么；做出来的东西由下面那一行自己说，不说两遍。 */
function summary(r, c) {
  const count = k => r.did.filter(d => d[0] === k).length, more = c.scheme === "one", bits = [];
  if (count("read")) bits.push(n(count("read"), "看了 # 份资料", "read # item", "read # items", "資料 # 件を確認"));
  if (count("reads")) bits.push(step(r.did.find(d => d[0] === "reads")).t);
  if (count("look")) bits.push(L("查了日程", "checked the schedule", "予定を確認"));
  if (more && count("new")) bits.push(L("新建 1 份文档", "created 1 document", "文書を 1 件作成"));
  if (more && count("upd")) bits.push(L("改了 1 份文档", "edited 1 document", "文書を 1 件更新"));
  if (more && count("edit")) bits.push(n(count("edit"), "改了 # 个文件", "edited # file", "edited # files", "# 件のファイルを変更"));
  if (count("run")) bits.push(n(count("run"), "跑了 # 个检查", "ran # check", "ran # checks", "# 件のチェックを実行"));
  if (more && count("commit")) bits.push(L("提交了 1 次", "made 1 commit", "1 回コミット"));
  return list(bits) || L("查看经过", "How it went", "経過を見る");
}
const tail = (id, all) => `<pre class="cr-tail" translate="no">${TAIL[id].slice(all ? 0 : -2).map(esc).join("\n")}</pre>`;
function process(r, c, live) {
  if (!r.did.length && !r.ask) return "";
  const k = c.k + r.id, on = S.open.has(k), at = live ? live.i : r.did.length, seen = live ? r.did.slice(0, at + 1) : r.did, busy = live && at < r.did.length;
  const no = !busy && r.did.find(d => d[0] === "no"), wait = !!r.ask && !live, stopped = live?.stopped;
  const words = stopped ? L("你停下了，做完的都留着", "You stopped it. Finished work is kept", "停止しました。終わった分は残ります") : busy ? step(r.did[at], true).t : live && !live.done ? L("正在写回答", "Writing the answer", "回答を書いています") : wait ? L("等你决定", "Waiting for you", "あなたの判断待ち") : summary(r, c);
  const going = live && !live.done && !stopped;
  const steps = seen.map((d, i) => {
    const s = step(d, busy && i === at), say = s.no ? L("你拒绝了，没有执行", "You declined. It did not run", "拒否されたため、実行していません") : s.lost ? L("断线了，还不能确认", "Connection lost, not confirmed yet", "切断のため未確認") : s.late;
    return `<li ${s.lost ? "data-warn" : ""}><i>${busy && i === at ? ring("running", 14) : s.lost ? ring("verify", 14) : icon(s.i)}</i><span>${esc(s.t)}${say ? `<small>${say}</small>` : ""}</span>${d[0] === "run" ? `${bt(S.open.has(k + d[1]) ? L("收起输出", "Less", "出力を閉じる") : L("完整输出", "Full output", "全出力"), "open", { v: k + d[1], cls: "cr-quiet" })}${tail(d[1], S.open.has(k + d[1]))}` : ""}</li>`;
  }).join("");
  return `<div class="cr-did" data-state="${going ? "live" : wait ? "wait" : "end"}"><button type="button" class="cr-did-line" data-a="open" data-v="${k}" aria-expanded="${on}"><i>${going ? ring("running") : wait ? ring("approval") : icon("chevron-right")}</i><span class="cr-did-text" data-text="${esc(words)}">${esc(words)}</span>${no ? `<span class="cr-did-no">${refused(no[1])}</span>` : ""}${going || wait ? "" : `<time>${secs(r.secs)}</time>`}</button>${on ? `<ol class="cr-steps">${steps}</ol>` : busy && r.did[at][0] === "run" ? tail(r.did[at][1]) : ""}</div>`;
}

/* ---------- 要你决定的：就在需要它的那一步下面 ---------- */
function ask(r) {
  const push = r.ask.what === "push", rows = push
    ? [[L("推到", "To", "送り先"), "origin/fix/keep-drafts"], [L("内容", "What", "内容"), L("1 个提交，2 个文件", "1 commit, 2 files", "コミット 1 件、ファイル 2 件")], [L("命令", "Command", "コマンド"), `<code translate="no">${esc(r.ask.rows[0])}</code>`]]
    : [[L("提醒", "Reminder", "内容"), esc(r.ask.rows[0])], [L("时间", "When", "日時"), L("明天 12 月 24 日 9:00，只提醒一次", "Tomorrow, Dec 24, 9:00 AM, once", "明日 12 月 24 日 9:00、1 回だけ")], [L("放在", "Goes to", "保存先"), L("待办", "To-dos", "ToDo")]];
  return `<div class="assistant-card assistant-card--review cr-ask" role="group" aria-label="${L("等你决定", "Waiting for you", "判断待ち")}"><p class="assistant-card-title">${push ? L("推送到 GitHub？", "Push to GitHub?", "GitHub へプッシュしますか？") : L("建这条提醒？", "Create this reminder?", "このリマインダーを作成しますか？")}</p>
    <dl class="assistant-fields">${rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join("")}</dl>
    <div class="assistant-card-actions">${bt(L("同意", "Allow", "許可"), "yes", { kind: "primary" })}${bt(L("拒绝", "Decline", "拒否"), "no", { kind: "secondary" })}<small>${L("只管这一次", "This time only", "今回のみ")}</small></div></div>`;
}

/* ---------- 回答、产出、例外 ---------- */
function say(r, c, live) {
  const shown = live ? r.say.slice(0, live.said) : r.say;
  if (!shown.length) return "";
  let k = 0;
  const cite = t => esc(t).replace(/\[\[(.+?)\|(.+?)\|(.+?)\]\]/g, (_, words, src, at) => `<span data-mw-claim>${words}</span><button type="button" class="mw-citation" data-src="${src}" data-at="${esc(at)}" data-a="cite" data-v="${src}" data-n="${r.id}${k}" aria-label="${esc(L("看依据：", "See source: ", "出典：") + SOURCES[src].name)}">${++k}</button>`);
  return `<div class="cr-say" data-say="${r.id}">${shown.map((t, i) => `<p ${live && !live.done && i === live.said - 1 ? "data-new" : ""}>${cite(t)}</p>`).join("")}${live && !live.done ? "" : `<span class="cr-keys">${ib("copy", L("复制回答", "Copy the answer", "回答をコピー"), "copy", { v: r.id })}</span>`}</div>`;
}
const VERB = () => ({ new: L("已新建", "Created", "作成"), upd: L("已更新", "Updated", "更新"), commit: L("已提交", "Committed", "コミット"), pushed: L("已推送", "Pushed", "プッシュ済み"), files: L("已修改", "Changed", "変更") });
const OUT = m => ({
  doc: { i: "note", name: SOURCES.doc.name, sub: m.n ? L("Pages · 改了 1 处", "Pages · 1 edit", "Pages · 1 か所変更") : "Pages", diff: m.diff },
  code: { i: "code", name: n(2, "# 个文件", "# file", "# files", "# 件のファイル"), sub: CHANGES.code.map(f => base(f.path)).join(L("、", ", ", "、")), diff: "code", many: true },
  commit: { i: "git-branch", name: "每个会话各存各的草稿", sub: L("a3f19c2 · 2 个文件", "a3f19c2 · 2 files", "a3f19c2 · 2 件"), diff: "code" },
  remind: { i: "bell", name: "复点还差的 6 份", sub: L("待办 · 明天 9:00", "To-dos · tomorrow 9:00 AM", "ToDo · 明日 9:00") },
})[m.src];
const words = (k, v) => ({ created: L("新文件", "New file", "新規ファイル"), insert: L("新增", "Added", "追加"), delete: L("删除", "Removed", "削除"), same: L("没变", "Unchanged", "変更なし"), reveal: v && L(`展开 ${v.count} 行没变的`, `Show ${v.count} unchanged lines`, `変更のない ${v.count} 行を表示`) })[k] ?? "";
const KEYS = ["partial", "mismatch", "coarse", "created", "removed", "identical", "comment_before", "comment_after", "insert", "delete", "same", "reveal"];
const compared = f => { const s = { workspace_id: "w", workspace_name: "w", path: f.path, source_plugin_id: "p", content_version: 1 }; return compareChange("g", { before: s, after: s }, { before: f.before, after: f.after }); };
const diff = f => renderDiff({ view: { ...compared(f), mode: "unified", metadata_changes: [] }, line_feedback: false, labels: Object.fromEntries(KEYS.map(k => [k, k])), sides: false, fold_context: 2, primitives: { escape: esc, icon, text: words } });
const counts = files => { const [a, d] = files.flatMap(f => compared(f).rows).reduce((t, r) => (r.kind === "insert" ? [t[0] + 1, t[1]] : r.kind === "delete" ? [t[0], t[1] + 1] : t), [0, 0]); return `<span class="cr-count" translate="no">${a ? `<b data-plus>+${a}</b>` : ""}${d ? `<b data-minus>−${d}</b>` : ""}</span>`; };
function made(r, c) {
  if (!r.made?.length) return "";
  return `<ul class="cr-made">${r.made.map(m => {
    const o = OUT(m), k = c.k + r.id + m.src, on = S.open.has(k), name = `${icon(o.i)}<span>${esc(o.name)}</span>`;
    const files = o.diff ? CHANGES[o.diff] : [];
    return `<li data-out="${r.id}${m.src}"><div class="cr-row"><span class="cr-verb">${VERB()[m.verb]}</span>${o.many ? `<span class="cr-name">${name}</span>` : `<button type="button" class="cr-name" data-a="name" data-v="${m.src}">${name}</button>`}<small>${o.diff === "code" ? counts(files) : ""}${esc(o.sub)}</small>
      <span class="cr-acts">${o.diff ? bt(on ? L("收起改动", "Hide changes", "変更を閉じる") : L("查看改动", "See changes", "変更を見る"), "open", { v: k, x: `aria-expanded="${on}"` }) : ""}${ib("more", L("更多", "More", "その他"), "menu", { v: `out:${k}:${m.src}:${m.verb}`, x: `aria-haspopup="menu" aria-expanded="${S.menu?.v === `out:${k}:${m.src}:${m.verb}`}"` })}</span></div>
      ${on ? `<div class="cr-diffs">${files.map(f => `${files.length > 1 ? `<div class="cr-file"><button type="button" class="cr-name" data-a="name" data-v="${f.path.includes("draft-store") ? "draft" : "composer"}">${icon("code")}<span translate="no">${esc(f.path)}</span></button>${counts([f])}</div>` : ""}${diff(f)}`).join("")}</div>` : ""}</li>`;
  }).join("")}</ul>`;
}
function checks() {
  const s = S.rerun;
  return `<ul class="cr-made cr-checks"><li><div class="cr-row">${ring("done")}<span class="cr-name">${L("单测", "Unit tests", "単体テスト")}</span><small>${L("6 个都过了", "All 6 passed", "6 件すべて合格")}</small></div></li>
    <li ${s === "done" ? "" : "data-warn"}><div class="cr-row">${ring(s === "run" ? "running" : s === "done" ? "done" : "failed")}<span class="cr-name">${L("浏览器验证", "Browser check", "ブラウザー確認")}</span><small>${s === "run" ? L("换了 4174 端口，正在跑", "On port 4174, running", "4174 番ポートで実行中") : s === "done" ? L("3 个都过了", "All 3 passed", "3 件すべて合格") : L("没跑起来，4173 端口被占着", "Did not start: port 4173 is in use", "起動できず。4173 番ポートが使用中")}</small>${s ? "" : `<span class="cr-acts">${bt(L("换个端口再跑", "Use another port", "別のポートで再実行"), "rerun", { kind: "secondary" })}</span>`}</div></li></ul>`;
}
function left(r) {
  if (!r.left) return "";
  const push = r.left === "push", s = S.checked;
  const text = s === "run" ? L("正在核对…", "Checking…", "確認しています…") : s === "done" ? (push ? L("核对过了：没有推上去，远端还是原来的样子", "Checked: the push did not arrive. The remote is unchanged", "確認しました：プッシュは届いておらず、リモートは元のままです") : L("核对过了：邮件 17:41 已经发出，不用重发", "Checked: the email went out at 5:41 PM. No need to resend", "確認しました：メールは 17:41 に送信済み。再送は不要です"))
    : push ? L("还不能确认有没有推上去", "Not sure yet whether the push arrived", "プッシュが届いたか、まだ確認できません") : L("还不能确认给客户的邮件发出去没有", "Not sure yet whether the email went out", "顧客へのメールが送信されたか、まだ確認できません");
  return `<div class="cr-left" role="status" data-state="${s || "open"}">${ring(s === "run" ? "running" : s === "done" ? (push ? "stopped" : "done") : "verify")}<span>${text}</span>${s === "run" ? "" : s === "done" ? (push ? bt(L("再推一次", "Push again", "もう一度プッシュ"), "toast", { kind: "secondary", v: L("会先出一张批准卡，同意以后才推", "An approval card comes first; it pushes once you allow it", "先に承認カードが出て、許可後にプッシュします") }) : "") : bt(L("核对", "Check", "確認"), "check", { kind: "secondary" })}</div>`;
}

/* ---------- 我说的话，和附上的东西 ---------- */
const chips = r => (r.with?.length ? `<ul class="cr-with" aria-label="${L("附上的", "Attached", "添付")}">${r.with.map(id => { const s = SOURCES[id]; return `<li><button type="button" class="assistant-attachment" data-a="with" data-v="${id}" data-src="${id}" data-n="${r.id}${id}" title="${esc(label(s))}">${icon(s.glyph)}<span class="assistant-attachment-name">${esc(s.kind === "code" ? base(s.name) + " · " + s.at : label(s))}</span></button></li>`; }).join("")}</ul>` : "");
function round(r, c, at, all) {
  const live = S.live && r === all.at(-1) ? S.live : null, done = !live || live.done;
  const p = process(r, c, live), after = c.proc === "after" && done && !r.ask;
  return `<section class="cr-round" data-round="${r.id}" id="${c.k}${r.id}">${at ? `<p class="cr-time">${L("今天", "Today", "今日")} ${r.at}</p>` : ""}
    <div class="cr-me"><div class="cr-bubble">${esc(r.me)}</div>${c.scheme === "near" ? chips(r) : ""}</div>
    ${after ? "" : p}${r.ask && !live ? ask(r) : ""}${r.say ? say(r, c, live) : ""}${done && !r.ask ? `${c.scheme === "near" ? made(r, c) : ""}${r.checks ? checks() : ""}${left(r)}` : ""}${after ? p : ""}</section>`;
}

/* ---------- 这段对话的资料 ---------- */
function stock() {
  const rounds = S.rounds, live = S.live && !S.live.done, mine = [], out = new Map();
  rounds.forEach((r, i) => {
    (r.with ?? []).forEach(id => mine.push({ id, at: i, r: r.id }));
    if (live && r === rounds.at(-1)) return;
    (r.made ?? []).forEach(m => { const o = out.get(m.src) ?? { id: m.src }; o.at = i; o.r = r.id; o.m = m; out.set(m.src, o); });
  });
  return { mine, made: [...out.values()], linked: LINKED[end()].map(id => ({ id })) };
}
const turn = i => L(`第 ${i + 1} 轮`, `Turn ${i + 1}`, `${i + 1} 回目`);
const total = s => s.mine.length + s.made.length + s.linked.length;
function library(c) {
  const s = stock(), row = (o, a, glyph, name, sub) => `<li><button type="button" class="cr-lib-main" data-a="${a}" data-v="${o.id}" ${a === "with" ? `data-src="${o.id}" data-n="lib${o.id}"` : ""}>${icon(glyph)}<span><b>${esc(name)}</b><small>${sub}</small></span></button>${o.r ? `<button type="button" class="cr-lib-jump" data-a="jump" data-v="${o.r}" title="${L("回到那句话", "Go to that message", "その発言へ")}">${turn(o.at)}</button>` : ""}</li>`;
  const group = (t, rows) => (rows.length ? `<h4>${t}</h4><ul>${rows.join("")}</ul>` : "");
  return `<div class="cr-lib">${group(L("做出来的", "Made here", "ここで作ったもの"), s.made.map(o => { const v = OUT(o.m); return row(o, "name", v.i, v.name, `${VERB()[o.m.verb]} · ${S.rounds[o.at].at}`); }))}
    ${group(L("你附上的", "You attached", "あなたが添付"), s.mine.map(o => { const v = SOURCES[o.id]; return row(o, "with", v.glyph, v.name, v.ver ? when(v.ver) : v.glyph === "image" ? L("图片", "Image", "画像") : v.at ?? n(v.lines.length, "# 条", "# message", "# messages", "# 件")); }))}
    ${group(L("只是关联着", "Only linked", "関連のみ"), s.linked.map(o => { const v = SOURCES[o.id]; return row(o, "name", v.glyph, v.name, L("项目里带来的，这段对话没用过", "From the project, not used in this conversation", "プロジェクトのもの。この会話では未使用")); }))}
    <div class="cr-lib-foot">${bt(L("显示设置", "Display settings", "表示設定"), "libset", { i: "tune", cls: "cr-quiet", x: `aria-expanded="${S.libset}"` })}${S.libset ? `<div class="cr-set"><span>${L("点名字时", "When you choose a name", "名前を選んだとき")}</span><p>${[["mix", L("附件先看一眼，做出来的直接打开", "Peek at attachments, open what was made", "添付はプレビュー、作成物は開く")], ["peek", L("都先看一眼", "Always peek first", "常にプレビュー")], ["open", L("都直接打开", "Always open", "常に開く")]].map(([v, t]) => `<label><input type="radio" name="pick" data-pick="${v}" ${P.pick === v ? "checked" : ""}><span>${t}</span></label>`).join("")}</p><small>${L("只影响你在这个项目里的对话", "Only affects your conversations in this project", "このプロジェクトでのあなたの会話にだけ適用されます")}</small></div>` : ""}</div></div>`;
}
/** 收到一处：全部资料在最后一轮下面，收成一行；这一轮动没动过东西先说清。 */
function together(c) {
  const s = stock(); if (!total(s) || (S.live && !S.live.done)) return "";
  const last = S.rounds.length - 1, now = s.made.filter(o => o.at === last).length, on = S.open.has(c.k + "all");
  return `<div class="cr-all"><button type="button" class="cr-all-line" data-a="open" data-v="${c.k}all" aria-expanded="${on}">${icon("paperclip")}<b>${L("这次对话的资料", "Files in this conversation", "この会話の資料")} ${total(s)}</b><small>${now ? n(now, "这一轮动了 # 份", "# changed this turn", "# changed this turn", "今回 # 件変更") : L("这一轮没有改动", "Nothing changed this turn", "今回の変更はありません")}</small>${icon("chevron-right")}</button>${on ? library(c) : ""}</div>`;
}

/* ---------- 打开的东西 ---------- */
function content(id) {
  const s = SOURCES[id];
  if (id === "doc") return `<article class="cr-doc"><h1>${esc(s.name)}</h1>${DOC.map((t, i) => `<p ${i === 1 ? "data-hit" : ""}>${esc(t)}</p>`).join("")}</article>`;
  if (id === "sop") return `<article class="cr-doc"><h1>${esc(s.name)}</h1><p>出库前两人各点一遍，对不上就停下来找仓库。</p></article>`;
  if (id === "remind") return `<article class="cr-doc"><h1>复点还差的 6 份</h1><p>${L("明天 9:00 提醒一次", "Reminds once, tomorrow 9:00 AM", "明日 9:00 に 1 回")}</p></article>`;
  if (s?.rows) return `<article class="cr-doc"><h1>${esc(label(s))}</h1><table><tbody>${s.rows.map(r => `<tr ${r[2] === "没点" ? "data-hit" : ""}>${r.map(t => `<td>${esc(t)}</td>`).join("")}</tr>`).join("")}</tbody></table></article>`;
  if (s?.code) return `<article class="cr-doc cr-code"><h1 translate="no">${esc(s.name)}</h1><pre translate="no">${s.code.map((t, i) => `<span><i>${i + (s.name.includes("composer") ? 12 : 1)}</i>${esc(t) || " "}</span>`).join("")}</pre></article>`;
  return `<article class="cr-doc"><h1>${esc(s?.name ?? OUT({ src: id }).name)}</h1>${(s?.lines ?? [OUT({ src: id }).sub]).map(t => `<p>${esc(t)}</p>`).join("")}</article>`;
}
const excerpt = (id, at) => { const s = SOURCES[id]; return s.rows ? s.rows.filter(r => r[2] === "没点").map(r => r.join("  ")).join("\n") : s.code ? s.code.slice(0, 6).join("\n") : (at?.includes("第 3 条") ? s.lines.slice(2) : s.lines ?? DOC).join("\n"); };
const reader = () => `<div class="cr-reader"><header>${bt(L("返回对话", "Back to the conversation", "会話に戻る"), "back", { i: "back", cls: "cr-back" })}</header>${content(S.reader.id)}</div>`;

/* ---------- 外框：照现在的工作台画，不在这次范围里 ---------- */
const head = () => {
  const s = stock(), wait = S.rounds.at(-1).ask && !S.live, live = S.live && !S.live.done, warn = S.rounds.at(-1).left && !S.checked, aside = roomy() && P.place !== "coding";
  const note = wait ? L("等你决定", "Waiting for you", "判断待ち") : live ? L("正在做", "Working", "作業中") : warn ? L("有一处要核对", "One thing to check", "確認が 1 件") : P.scheme === "now" ? L("本轮结束", "Turn ended", "このターンは終了") : "";
  return `<header class="cr-head"><h2>${esc(TALKS[end()].title)}</h2>${note ? `<small data-tone="${wait || warn ? "you" : ""}">${note}</small>` : ""}<span></span>${P.scheme === "near" && !aside && total(s) ? `<button type="button" class="cr-lib-key" data-a="lib" aria-haspopup="dialog" aria-expanded="${S.lib}">${icon("paperclip")}<span>${L("资料", "Files", "資料")} ${total(s)}</span></button>` : ""}${P.place === "coding" ? "" : ib(P.place === "max" ? "minus" : "maximize", P.place === "max" ? L("还原", "Restore", "元に戻す") : L("最大化", "Maximize", "最大化"), "size")}${ib("more", L("更多", "More", "その他"), "menu", { v: "head", x: `aria-haspopup="menu" aria-expanded="${S.menu?.v === "head"}"` })}${P.place === "float" ? ib("chevron-down", L("收起", "Collapse", "閉じる"), "toast", { v: L("收起浮窗，和现在一样", "Collapses the panel, as today", "パネルを閉じます（現状どおり）") }) : ""}${S.lib && !aside ? `<div class="cr-pop" role="dialog" aria-label="${L("这次对话的资料", "Files in this conversation", "この会話の資料")}">${library({ k: "pop" })}</div>` : ""}</header>`;
};
const ctx = () => ({ scheme: P.scheme, proc: P.proc, k: "" });
const thread = (c = ctx(), rounds = S.rounds) => (c.scheme === "now" ? `<div class="cr-now">${nowThread({ end: end(), rounds, L, live: S.live && !S.live.done, ring, icon, esc })}</div>` : rounds.map((r, i) => round(r, c, i, rounds)).join("") + (c.scheme === "one" ? together(c) : ""));
function side() {
  const wait = S.rounds.at(-1).ask && !S.live, live = S.live && !S.live.done, warn = S.rounds.at(-1).left && !S.checked, last = S.rounds.at(-1);
  const state = P.scheme === "now" ? ["done", L("办完了", "Finished", "完了"), ""] : wait ? ["approval", L("等你决定 1 件", "1 thing waits for you", "判断待ち 1 件"), ""] : live ? ["running", L("正在做", "Working", "作業中"), ""] : warn ? ["verify", L("有一处要你核对", "One thing for you to check", "確認が必要なものが 1 件"), ""] : ["idle", L("没有在进行的事", "Nothing in progress", "進行中のものはありません"), L(`上一轮 ${last.at} 已回复`, `Last reply at ${last.at}`, `前回の返信 ${last.at}`)];
  return `<aside class="cr-side"><section><h3>${L("现在怎样", "Where it stands", "いまの状況")}</h3><p class="cr-stand">${ring(state[0])}<span>${state[1]}${state[2] ? `<small>${state[2]}</small>` : ""}</span></p></section>${P.scheme === "near" ? `<section><h3>${L("这次对话的资料", "Files in this conversation", "この会話の資料")}</h3>${library(ctx())}</section>` : ""}</aside>`;
}
const strip = () => { const tab = (i, t, cur) => `<span class="fr-tab" ${cur ? "aria-current" : ""}>${icon(i)}${esc(t)}</span>`, doc = P.place === "float" && S.reader && wide(); return `<div class="fr-strip"><i>${icon("sidebar")}</i>${doc ? `<button type="button" class="fr-tab" data-a="back">${icon("home")}${L("项目主页", "Project home", "ホーム")}</button>${tab(SOURCES[S.reader.id]?.glyph ?? "bell", SOURCES[S.reader.id]?.name ?? OUT({ src: S.reader.id }).name, true)}` : tab("home", L("项目主页", "Project home", "ホーム"), P.place === "float")}${P.place === "coding" ? tab("code", "Coding", true) : P.place === "max" ? tab("sparkles", L("助理", "Assistant", "アシスタント"), true) : ""}<i>${icon("plus")}</i></div>`; };
const bar = () => { const live = S.live && !S.live.done; return `<div class="fr-bar"><div class="fr-rings">${["user", "folder", "grid"].map(i => `<i>${icon(i)}</i>`).join("")}</div><div class="fr-cap"><i>${icon("plus")}</i><span>${L("发消息，@ 引用，/ 命令", "Message, @ to refer, / for commands", "メッセージ、@ で参照、/ でコマンド")}</span>${live ? bt(L("停止", "Stop", "停止"), "stop", { kind: "secondary" }) : `<em>${L("发送", "Send", "送信")}</em>`}</div><div class="fr-tools">${["library", "folder", "globe", "system"].map(i => `<i>${icon(i)}</i>`).join("")}</div></div>`; };
const home = () => `<article class="cr-doc fr-home"><small>${L("项目主页", "Project home", "ホーム")}</small><h1>十二月发货</h1><p>三批已经发走，第四批在复点。</p></article>`;
const jump = () => `<button type="button" class="cr-latest mw-btn mw-btn--secondary mw-btn--sm" data-a="latest" hidden>${icon("chevron-down")}<span>${L("回到最新", "Latest", "最新へ")}</span></button>`;

/* ---------- 三种放法摆在一起 ---------- */
const COLS = () => P.place === "coding" ? [
  ["now", L("现在", "Today", "現状"), "", L("拒绝了推送，收起的那一行仍是绿勾，展开才看得到「你拒绝了」。准备情况每轮占一行，提交了什么也要展开才知道。（这一格按代码画，没抓到实拍）", "After you decline the push, the folded line still shows a green check. Setup takes a row every turn, and the commit shows only once expanded. (Drawn from the code, not from a capture.)", "プッシュを拒否しても、閉じた行は緑のチェックのまま。準備の行が毎回並び、コミットも展開しないと見えません。（コードから再現。実際の画面ではありません）")],
  ["near", L("就近放", "Next to its words", "その場に置く"), L("推荐", "Recommended", "おすすめ"), L("谁拒绝的写在过程那一行，提交紧跟着回答，改动在原处展开。推送没发生，就不出现推送的东西。", "The line says who declined. The commit follows the answer and its changes open in place. No push happened, so none is shown.", "拒否したことは経過の行に。コミットは回答のすぐ下で、変更もその場で開きます。プッシュは出てきません。")],
  ["one", L("收到一处", "All in one place", "一か所にまとめる"), "", L("正文最干净。代价是改了哪些文件、提交到哪，每次都要多点一下才看得到。", "The cleanest text, but which files changed and what was committed always take one more press.", "本文はすっきりしますが、変更ファイルやコミットを見るには毎回もう一度押す必要があります。")],
] : [
  ["now", L("现在", "Today", "現状"), "", L("按真跑出来的页面画。拒绝算成了失败；上一轮的文档挂在这一轮下面；显示说明和「在新对话继续」夹在中间。", "Drawn from a real run. A refusal counts as a failure, last turn’s document hangs under this one, and display notes sit in between.", "実際の画面から再現。拒否が失敗扱いになり、前回の文書が今回の下に並び、表示の説明も挟まります。")],
  ["near", L("就近放", "Next to its words", "その場に置く"), L("推荐", "Recommended", "おすすめ"), L("附件跟着那句话，做出来的跟着那句回答。这一轮没动文档，下面就什么都没有。要找以前的，点标题旁的「资料」。", "Attachments stay with your message and results with their answer. Nothing changed this turn, so nothing follows. Older items are under Files.", "添付は発言に、成果物は回答に付きます。今回は変更がないので何も出ません。以前のものは「資料」から。")],
  ["one", L("收到一处", "All in one place", "一か所にまとめる"), "", L("正文最干净，资料全收在最后一行。代价是每次看成果都要多点一下，还得自己分清是哪一轮的。", "The cleanest text, with everything folded into one last line. Seeing a result always costs one more press, and you sort out which turn it came from.", "本文はすっきりし、資料は最後の一行に集約。成果を見るには毎回もう一度押す必要があります。")],
];
const three = () => `<div class="cr-three">${COLS().map(([k, t, tag, why]) => `<section data-col="${k}"><header><h2>${t}</h2>${tag ? `<span class="mw-badge">${tag}</span>` : ""}</header><div class="cr-card"><div class="cr-thread">${thread({ scheme: k, proc: P.proc, k: k + ":" }, S.rounds.slice(1))}</div></div><p>${why}</p></section>`).join("")}</div>`;

/* ---------- 画 ---------- */
function shell() {
  const body = `<div class="cr-thread" data-thread role="log">${thread()}</div>${jump()}`, full = S.reader && (P.place === "coding" || !wide());
  app.dataset.place = P.place; app.dataset.scheme = P.scheme; app.dataset.size = wide() ? (roomy() ? "roomy" : "mid") : "phone"; app.dataset.scene = P.scene;
  if (P.scene === "three") { app.innerHTML = three(); return; }
  const talk = `<section class="cr-talk">${head()}${full ? reader() : body}</section>`;
  if (P.place === "float") app.innerHTML = `${strip()}<main class="fr-ground">${S.reader && wide() ? content(S.reader.id) : home()}</main><div class="cr-float">${talk}${roomy() ? side() : ""}</div>${bar()}`;
  else if (P.place === "max") app.innerHTML = `${strip()}<nav class="fr-dir">${wide() ? `<b>${icon("edit")}${L("新对话", "New conversation", "新しい会話")}</b><small>${L("今天", "Today", "今日")}</small><a aria-current="true">${esc(TALKS.assistant.title)}</a><a>整理访谈纪要</a><a>周会要点</a>` : ""}</nav>${talk}${S.reader && wide() ? `<aside class="cr-side">${reader()}</aside>` : roomy() ? side() : ""}${bar()}`;
  else app.innerHTML = `${strip()}<nav class="fr-dir">${wide() ? `<b>${icon("code")}Coding</b><small>${L("会话", "Sessions", "セッション")}</small><a aria-current="true">${esc(TALKS.coding.title)}</a><a>导出按钮没反应</a>` : ""}</nav>${talk}${bar()}`;
}
/** 整页重画，但滚动位置、焦点和正在看的那一行不动。 */
function draw({ keep = true, bottom = false } = {}) {
  previews.dismiss();
  const t = $("[data-thread]"), was = t && { top: t.scrollTop, low: t.scrollHeight - t.scrollTop - t.clientHeight < 40 }, f = document.activeElement?.closest?.("[data-a]"), key = f && [f.dataset.a, f.dataset.v ?? "", f.dataset.n ?? ""];
  shell(); app.querySelectorAll(".mw-diff").forEach(d => bindDiffFolds(d));
  const now = $("[data-thread]");
  if (now) { now.scrollTop = bottom || !keep || !was ? now.scrollHeight : was.low && S.live && !S.live.done ? now.scrollHeight : was.top; now.addEventListener("scroll", latest, { passive: true }); latest(); }
  if (key) [...app.querySelectorAll("[data-a]")].find(b => b.dataset.a === key[0] && (b.dataset.v ?? "") === key[1] && (b.dataset.n ?? "") === key[2])?.focus({ preventScroll: true });
  if (P.pick !== "open") app.querySelectorAll("[data-src]").forEach(b => peekable(b, b.dataset.src, b.dataset.at));
  if (P.pick === "peek") app.querySelectorAll('[data-a="name"]').forEach(b => peekable(b, b.dataset.v));
  menu();
}
const latest = () => { const t = $("[data-thread]"), b = $(".cr-latest"); if (t && b) b.hidden = t.scrollHeight - t.scrollTop - t.clientHeight < 240; };
const previews = sourcePreviews(app, { loading: "…", get open() { return L("打开原件", "Open the original", "原本を開く"); }, get close() { return L("关上", "Close", "閉じる"); }, failed: () => "" });
function peekable(b, id, at) {
  const s = SOURCES[id]; if (!s && id !== "remind" && id !== "commit") return;
  previews.bind(b, { title: s ? s.name : OUT({ src: id }).name, available: () => true, read: async () => ({ location: [s?.ver ? when(s.ver) : "", at ?? s?.at ?? s?.app ?? ""].filter(Boolean).join(" · "), excerpt: s ? excerpt(id, at) : OUT({ src: id }).sub, open: () => open(id, b) }) });
}
function open(id, b) {
  const t = $("[data-thread]"); S.reader = { id, top: t?.scrollTop, key: b && [b.dataset.a, b.dataset.v, b.dataset.n ?? ""] }; S.lib = false; draw();
}
function back() {
  const { top, key } = S.reader; S.reader = null; draw(); const t = $("[data-thread]"); if (t && top !== undefined) t.scrollTop = top;
  const b = key && [...app.querySelectorAll("[data-a]")].find(x => x.dataset.a === key[0] && x.dataset.v === key[1] && (x.dataset.n ?? "") === key[2]);
  if (b) { b.scrollIntoView({ block: "nearest" }); b.focus({ preventScroll: true }); flash(b.closest(".cr-row, p, li") ?? b); }
}
const flash = el => { el.classList.remove("cr-flash"); void el.offsetWidth; el.classList.add("cr-flash"); setTimeout(() => el.classList.remove("cr-flash"), 1400); };
function toast(t) { const old = document.querySelector(".mw-toast"); old?.remove(); const d = document.createElement("div"); d.className = "mw-toast is-visible"; d.setAttribute("role", "status"); d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), 2600); }
function menu() {
  document.querySelector(".cr-menu")?.remove(); if (!S.menu) return;
  const b = [...app.querySelectorAll('[data-a="menu"]')].find(x => x.dataset.v === S.menu.v); if (!b) { S.menu = null; return; }
  const [kind, , src, verb] = S.menu.v.split(":"), item = (t, a, v = "") => `<button type="button" class="mw-menu__item" role="menuitem" data-a="${a}" data-v="${esc(v)}">${t}</button>`;
  const rows = kind === "head" ? item(L("在新对话继续", "Continue in a new conversation", "新しい会話で続ける"), "toast", L("带上要点去新对话，和现在一样", "Carries the key points over, as today", "要点を引き継いで新しい会話へ（現状どおり）")) + item(L("归档", "Archive", "アーカイブ"), "toast", L("和现在一样", "As today", "現状どおり"))
    : (src === "doc" || src === "remind" ? (P.pick === "peek" ? item(L("直接打开", "Open", "開く"), "open-it", src) : item(L("先看一眼", "Peek", "プレビュー"), "peek-it", src)) : "") + item(L("放到 Shelf", "Put on Shelf", "Shelf に置く"), "toast", L("和现在一样", "As today", "現状どおり")) + item(verb === "new" ? L("撤销新建", "Undo creation", "作成を取り消す") : verb === "upd" ? L("撤销这次修改", "Undo this edit", "この変更を取り消す") : L("回到修改前…", "Go back to before…", "変更前に戻す…"), "toast", L("先核对没有别的改动，再撤销，和现在一样", "Checks for later edits first, as today", "後の変更がないか確認してから取り消します（現状どおり）"));
  const m = document.createElement("div"); m.className = "mw-menu cr-menu"; m.setAttribute("role", "menu"); m.innerHTML = rows; document.body.append(m);
  const r = b.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight; m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + "px"; m.style.top = (r.bottom + h + 12 > innerHeight ? r.top - h - 4 : r.bottom + 4) + "px";
  m.addEventListener("click", act); m.querySelector("button")?.focus({ preventScroll: true });
}

/* ---------- 走起来 ---------- */
const stop = () => { timers.forEach(clearTimeout); timers = []; };
const later = (ms, f) => timers.push(setTimeout(f, matchMedia("(prefers-reduced-motion: reduce)").matches ? Math.min(ms, 500) : ms));
/** 从第 `from` 步演到写完：过程只在一行里换字，回答一段一段出来。 */
function run(from = 0) {
  stop(); const r = S.rounds.at(-1); S.live = { i: from, said: 0, done: false }; draw({ bottom: true });
  let t = 0; for (let i = from; i < r.did.length; i++) { t += r.did[i][0] === "run" ? 2200 : 1300; const to = i + 1; later(t, () => { S.live.i = to; draw(); }); }
  t += 500; r.say.forEach((_, i) => { t += 600; later(t, () => { S.live.said = i + 1; draw(); }); });
  later(t + 500, () => { S.live = null; draw(); });
}
function start(play = true) {
  stop(); const three = P.scene === "three";
  S = { rounds: [...TALKS[end()][three ? "no" : P.scene]], open: new Set(), lib: false, libset: false, menu: null, reader: null, live: null, checked: "", rerun: "" };
  if (P.scene === "live" && play) return run(0);
  if (P.scene === "lib") { if (P.scheme === "one") S.open.add("all"); else S.lib = !(roomy() && P.place !== "coding"); }
  draw({ bottom: true });
}
function act(e) {
  const b = e.target.closest("[data-a]"); if (!b) { return; }
  const { a, v } = b.dataset, inMenu = b.closest(".cr-menu");
  if (inMenu) S.menu = null;
  const go = {
    open: () => { if (!S.open.delete(v)) S.open.add(v); },
    no: () => { S.rounds = [...S.rounds.slice(0, -1), DECIDED.no(S.rounds.at(-1))]; run(S.rounds.at(-1).did.length); return true; },
    yes: () => { S.rounds = [...S.rounds.slice(0, -1), DECIDED.yes(S.rounds.at(-1))]; run(S.rounds.at(-1).did.length - 1); return true; },
    cite: () => { if (P.pick === "open") { open(v, b); } return true; },
    with: () => { if (P.pick === "open") { open(v, b); } return true; },
    name: () => { if (P.pick !== "peek") { if (v === "commit") { toast(L("打开这次提交，和现在一样", "Opens the commit, as today", "コミットを開きます（現状どおり）")); } else open(v, b); } return true; },
    "open-it": () => { open(v, null); return true; },
    "peek-it": () => { draw(); const t = [...app.querySelectorAll('[data-a="name"]')].find(x => x.dataset.v === v); if (t) { peekable(t, v); t.click(); } return true; },
    copy: () => { const words = S.rounds.find(r => r.id === v).say.map(t => t.replace(/\[\[(.+?)\|.+?\]\]/g, "$1")).join("\n\n"); navigator.clipboard?.writeText(words).catch(() => {}); toast(L("复制了回答，不带引用和按钮", "Copied the answer, without markers or buttons", "回答だけをコピーしました")); return true; },
    check: () => { S.checked = "run"; later(1400, () => { S.checked = "done"; draw(); }); },
    rerun: () => { S.rerun = "run"; later(2200, () => { S.rerun = "done"; draw(); }); },
    lib: () => { S.lib = !S.lib; }, libset: () => { S.libset = !S.libset; },
    menu: () => { S.menu = S.menu?.v === v ? null : { v }; },
    jump: () => { S.lib = false; S.reader = null; draw(); const r = $(`[data-round="${v}"]`); r?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); if (r) flash(r.querySelector(".cr-me")); return true; },
    size: () => { P.place = P.place === "max" ? "float" : "max"; parent.postMessage({ place: P.place }, "*"); draw({ keep: false }); return true; },
    back: () => { back(); return true; },
    stop: () => { stop(); S.live = { ...S.live, stopped: true, done: true, said: 0 }; },
    latest: () => { const t = $("[data-thread]"); t.scrollTo({ top: t.scrollHeight, behavior: "smooth" }); return true; },
    toast: () => { toast(v); if (inMenu) draw(); return true; },
  }[a];
  if (go && !go()) draw();
}
app.addEventListener("click", e => { if (S.menu && !e.target.closest('[data-a="menu"]')) { S.menu = null; document.querySelector(".cr-menu")?.remove(); } if (S.lib && !e.target.closest(".cr-pop, .cr-lib-key")) { S.lib = false; if (!e.target.closest("[data-a]")) return draw(); } act(e); });
app.addEventListener("change", e => { const v = e.target.dataset?.pick; if (v) { P.pick = v; parent.postMessage({ pick: v }, "*"); draw(); } });
document.addEventListener("keydown", e => { if (e.key !== "Escape") return; if (S.menu) { const v = S.menu.v; S.menu = null; draw(); [...app.querySelectorAll('[data-a="menu"]')].find(x => x.dataset.v === v)?.focus(); } else if (S.lib) { S.lib = false; draw(); $(".cr-lib-key")?.focus(); } else if (S.reader) back(); });
let size = 0; addEventListener("resize", () => { const now = wide() + roomy(); if (now !== size) { size = now; if (S) draw(); } });
addEventListener("message", e => {
  const m = e.data; if (m?.to !== "page") return; const again = ["place", "scene"].some(k => k in m && m[k] !== P[k]) || m.replay || !S;
  Object.assign(P, Object.fromEntries(Object.entries(m).filter(([k]) => k in P)));
  root.dataset.resolvedTheme = P.theme; root.style.colorScheme = P.theme; root.lang = { zh: "zh-CN", en: "en", ja: "ja" }[P.lang];
  if (again) start(); else draw();
});
parent.postMessage({ ready: true }, "*");
