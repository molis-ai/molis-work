// Git 的页面（样稿）。容器、行、对比、弹窗、审批卡都用平台现成的，数据和等待时间是假的。
import { bindListboxSelection, escapeHtml as esc, icon, renderStateRing } from "../../../packages/plugin-sdk/dist/ui.js";
import { compareChange, renderDiff } from "../../../packages/plugin-sdk/dist/diff-view.js";
import { bindDiffFolds } from "../../../packages/plugin-sdk/dist/browser.js";
import { conflictBlocks } from "../../../plugins/native/git/src/conflict-blocks.ts";
import { BRANCHES, CONFLICTS, FILES, FOLDER, LOG, REMOTE, SIDES } from "./data.js";

const root = document.documentElement, $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
let lang = "zh";
const L = (zh, en) => (lang === "zh" ? zh : en), clone = v => JSON.parse(JSON.stringify(v));
const n = (c, zh, one, many) => L(zh, `${c} ${c === 1 ? one : many}`);
// 一页只放一件：列表是一页，打开的文件是另一页。在文件之间跳，用全局目录或标题旁的「2 / 6」。

let S;
const fresh = () => ({ load: "ok", files: clone(FILES), merging: false, branch: "main", branches: [...BRANCHES], upstream: true, remote: true, ahead: 2, behind: 0, msg: "", review: null, failed: null, good: null, picks: { staged: new Set(), changes: new Set() }, log: clone(LOG), view: { k: "none" }, side: "list", split: false, opened: new Set() });
const file = id => S.files.find(f => f.id === id), of = side => S.files.filter(f => f.side === side);
const name = p => p.split("/").at(-1), dir = p => p.split("/").slice(0, -1).join("/");
const bt = (label, a, { kind = "ghost", i = "", v = "", x = "", cls = "", sm = false } = {}) => `<button type="button" class="mw-btn mw-btn--${kind}${sm ? " mw-btn--sm" : ""} ${cls}" data-a="${a}" data-v="${esc(v)}" ${x}>${i ? icon(i) : ""}<span>${label}</span></button>`;
const ib = (i, label, a, { v = "", x = "", cls = "" } = {}) => `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only ${cls}" data-a="${a}" data-v="${esc(v)}" aria-label="${esc(label)}" title="${esc(label)}" ${x}>${icon(i)}</button>`;
const ring = (state, size = 14) => renderStateRing({ state, size });
const busy = () => (S.review ? `disabled title="${L("先处理等你批准的那一件", "Decide the one waiting for you first")}"` : "");

/* ---------- 左边：分支、文件、提交 ---------- */
const MARK = () => ({ M: ["•", L("改过", "Edited")], A: ["+", L("新文件", "New file")], D: ["−", L("删掉了", "Deleted")], R: ["→", L("改了名字", "Renamed")], B: ["•", L("改过", "Edited")], C: ["!", L("有冲突", "In conflict")] });
const row = f => { const [m, w] = MARK()[f.st]; return `<div role="option" tabindex="-1" class="mw-stage-entry git-row ${S.view.id === f.id || (S.view.k === "review" && S.review?.ids?.length === 1 && S.review.ids[0] === f.id) ? "is-open" : ""} ${f.fresh ? "is-fresh" : ""}" data-id="${f.id}" aria-selected="false" title="${esc(f.from ? `${f.from} → ${f.path}` : f.path)}">
  <span class="git-lead">${S.review?.ids?.includes(f.id) ? ring("approval") : `<b data-st="${f.st}" aria-hidden="true">${m}</b>`}${f.side === "conflicts" || S.review?.ids?.includes(f.id) ? "" : `<input type="checkbox" class="mw-check" tabindex="-1" aria-hidden="true">`}</span><span class="git-name"><strong>${esc(name(f.path))}</strong><small>${esc(dir(f.path))}</small></span><span class="mw-sr-only">${w}</span></div>`; };
const group = (side, title, act) => { const list = of(side); return list.length ? `<section class="git-group" data-side="${side}"><h2>${title}<span>${list.length}</span>${act}</h2><div role="listbox" ${side === "conflicts" ? "" : `aria-multiselectable="true"`} aria-label="${title}">${list.map(row).join("")}</div></section>` : ""; };
function sync() {
  if (S.merging) return [L(`正在把 ${SIDES.theirs} 合进来`, `Merging ${SIDES.theirs}`)];
  if (!S.remote) return [L("没有远端", "No remote")];
  if (!S.upstream) return [L("还没推送过这个分支", "Not pushed yet"), "push"];
  if (S.behind) return [S.ahead ? L(`领先 ${S.ahead}，落后 ${S.behind}`, `${S.ahead} ahead, ${S.behind} behind`) : L(`落后 ${S.behind} 个提交`, n(S.behind, "", "commit behind", "commits behind")), "pull"];
  return S.ahead ? [L(`领先 ${S.ahead} 个提交`, n(S.ahead, "", "commit ahead", "commits ahead")), "push"] : [L("和远端一致", "Up to date with the remote")];
}
const OP = () => ({ stage: L("暂存", "Stage"), unstage: L("取消暂存", "Unstage"), commit: L("提交", "Commit"), push: L("推送", "Push"), pull: L("拉取", "Pull"), branch: L("新建分支", "Create branch"), switch: L("切换分支", "Switch branch"), merge: L("合并", "Merge"), abort: L("放弃合并", "Abort merge"), resolve: L("解决冲突", "Resolve"), pr: L("建 PR", "Create PR") });
const more = list => `<details class="plugin-stage-more git-more"><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${L("更多", "More")}" title="${L("更多", "More")}">${icon("more")}</summary><div class="plugin-stage-more-actions">${list.filter(Boolean).join("")}</div></details>`;
function head() {
  const [say, act] = sync();
  return `<header class="plugin-stage-chrome git-chrome">${act && !S.good ? bt(act === "push" ? (S.upstream ? L(`推送 ${S.ahead} 个提交`, n(S.ahead, "", "commit", "commits").replace(/^/, "Push ")) : OP()[act]) : OP()[act], act, { kind: "secondary", i: act === "push" ? "upload" : "download", x: busy() }) : ""}${ib("refresh", L("重新读取", "Read again"), "refresh")}${bt(L("帮助", "Help"), "toast", { i: "question", v: L("帮助由平台统一打开，这里不改", "Help is opened by the platform and stays as it is") })}${more([S.remote && !S.merging ? bt(L("拉取", "Pull"), "pull", { i: "download" }) : "", S.remote && !S.merging ? bt(L("建 PR…", "Create PR…"), "pr", { i: "share" }) : "", bt(L("操作记录", "History"), "log", { i: "history" }), bt(L("文件夹设置", "Folder settings"), "toast", { i: "folder-tree", v: L("会打开项目的文件夹设置", "Opens the project's folder settings") })])}</header>
    <p class="git-where"><button type="button" class="git-branch" data-a="branches" aria-haspopup="dialog" ${S.merging ? "disabled" : ""}>${icon("git-branch")}<strong>${esc(S.branch)}</strong>${S.merging ? "" : icon("chevron-down")}</button><span title="${FOLDER}">${FOLDER} · ${say}</span></p>`;
}
function foot() {
  const r = S.review, staged = of("staged").length, conflicts = of("conflicts").length;
  if (r && S.view.k !== "review") return `<footer class="git-foot"><button type="button" class="git-wait" data-a="see-review">${ring("approval", 16)}<span><strong>${L("等你批准", "Waiting for you")}</strong><small>${esc(r.title)}</small></span>${icon("chevron-right")}</button></footer>`;
  if (conflicts) return `<footer class="git-foot"><p class="git-say">${L(`还有 ${conflicts} 个文件有冲突，都解决了才能提交。`, `${n(conflicts, "", "file is", "files are")} still in conflict. Resolve ${conflicts === 1 ? "it" : "them"} to commit.`)}</p>${bt(L("放弃这次合并…", "Abort this merge…"), "abort", { sm: true, x: busy() })}</footer>`;
  const bad = S.failed ? `<div class="git-bad" role="alert">${ring("failed", 14)}<p><strong>${S.failed.t}</strong>${S.failed.why}</p>${ib("x", L("知道了", "Dismiss"), "dismiss")}</div>` : "";
  const label = S.merging ? L("完成合并", "Finish the merge") : staged ? L(`提交 ${staged} 个文件`, n(staged, "", "", "").trim() && `Commit ${staged} ${staged === 1 ? "file" : "files"}`) : L("提交", "Commit");
  return `<footer class="git-foot">${bad}${goodLine()}<textarea class="mw-textarea" id="msg" rows="1" placeholder="${L("提交说明，第一行是标题", "Commit message, title first")}" aria-label="${L("提交说明", "Commit message")}" ${r ? "readonly" : ""}>${esc(S.msg)}</textarea>
    <div>${staged && !S.msg.trim() ? bt(S.merging ? L("写一份", "Draft one") : L("按改动写一份", "Draft message"), "draft", { sm: true }) : staged ? "" : `<small>${L("先暂存要提交的文件", "Stage the files to commit")}</small>`}${S.merging ? bt(L("放弃合并…", "Abort…"), "abort", { sm: true, x: busy() }) : ""}
    ${bt(label, "commit", { kind: staged && !r && S.view.k !== "pr" ? "primary" : "secondary", sm: true, x: staged && !r ? "" : "disabled" })}</div></footer>`;
}
let refreshers = [];
const picking = () => S.picks.staged.size + S.picks.changes.size > 0;
function left() {
  const act = (s, op, all, some) => { const k = S.picks[s].size; return bt(k ? some(k) : all, op, { sm: true, v: k ? "picked" : "all", x: busy() }); };
  return head() + `<div class="git-files">${group("conflicts", L("冲突", "Conflicts"), "")}${group("staged", L("已暂存", "Staged"), S.merging ? "" : act("staged", "unstage", L("全部取消", "Unstage all"), k => L(`取消这 ${k} 个`, `Unstage ${k}`)))}${group("changes", L("未暂存", "Not staged"), S.merging ? "" : act("changes", "stage", L("全部暂存", "Stage all"), k => L(`暂存这 ${k} 个`, `Stage ${k}`)))}</div>` + foot();
}
function paintLeft() {
  const nav = $(".plugin-stage-list"), at = nav.scrollTop, held = document.activeElement?.id === "msg" ? document.activeElement.selectionStart : null, kept = nav.contains(document.activeElement) ? document.activeElement.closest("[data-id]")?.dataset.id : null;
  nav.innerHTML = left(); nav.scrollTop = at; const m = $("#msg");
  if (m) { fit(m); m.addEventListener("input", () => { const empty = !S.msg.trim(); S.msg = m.value; fit(m); if (empty !== !S.msg.trim()) paintLeft(); }); if (held !== null) { m.focus(); m.setSelectionRange(held, held); } }
  refreshers = $$("[role=listbox][aria-multiselectable]", nav).map(list => bindListboxSelection(list, { selected: S.picks[list.closest("[data-side]").dataset.side], keyOf: r => r.dataset.id, checkbox: ".mw-check", open: id => open(id), onChange: () => { $(".git-files").toggleAttribute("data-picking", picking()); heads(); } }));
  $$(".git-group[data-side=conflicts] [data-id]", nav).forEach((r, i) => { r.tabIndex = i ? -1 : 0; r.addEventListener("click", () => open(r.dataset.id)); r.addEventListener("keydown", e => { if (e.key === "Enter") open(r.dataset.id); if (e.key === "ArrowDown") r.nextElementSibling?.focus(); if (e.key === "ArrowUp") r.previousElementSibling?.focus(); }); });
  refreshers.forEach(run => run()); $(".git-files", nav)?.toggleAttribute("data-picking", picking());
  if (kept) $(`[data-id="${kept}"]`, nav)?.focus({ preventScroll: true });
}
/* 选中的个数变了，只改两个标题上的按钮，不动行，连着点才不会丢 */
function heads() {
  for (const [s, op, all, some] of [["staged", "unstage", L("全部取消", "Unstage all"), k => L(`取消这 ${k} 个`, `Unstage ${k}`)], ["changes", "stage", L("全部暂存", "Stage all"), k => L(`暂存这 ${k} 个`, `Stage ${k}`)]]) {
    const b = $(`.git-group[data-side=${s}] [data-a=${op}]`), k = S.picks[s].size; if (!b) continue; b.dataset.v = k ? "picked" : "all"; $("span", b).textContent = k ? some(k) : all;
  }
}
const fit = t => { t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; };

/* ---------- 右边 ---------- */
const bar = (title, right = "", cls = "") => `<header class="plugin-stage-detail-bar ${cls}"><button type="button" class="plugin-stage-back" data-stage-back data-a="back" aria-label="${L("返回", "Back")}" title="${L("返回", "Back")}">${icon("chevron-right")}</button>${title}${right}</header>`;
const plain = t => `<h1>${t}</h1>`;
/** 和列表同一个顺序；有冲突时只在冲突文件里走。 */
const batch = f => (f.side === "conflicts" ? of("conflicts") : [...of("staged"), ...of("changes")]);
/** 在同一批文件里往前往后；点数字展开这一批。 */
const pager = f => { const set = batch(f), at = set.indexOf(f); return set.length < 2 ? "" : `<span class="git-pager">${ib("chevron-left", L("上一个文件", "Previous file"), "file-step", { v: -1 })}<button type="button" data-a="files" aria-haspopup="dialog">${at + 1} / ${set.length}</button>${ib("chevron-right", L("下一个文件", "Next file"), "file-step", { v: 1 })}</span>`; };
const path = (f, extra = "") => `<div class="git-path"><h1 title="${esc(f.path)}"><span>${esc(dir(f.path) ? dir(f.path) + "/" : "")}</span>${esc(name(f.path))}</h1>${extra}${pager(f)}</div>`;
const note = (tone, text, act = "") => `<div class="git-note" data-tone="${tone}" role="status">${icon(tone === "wait" ? "alert" : "info")}<span>${text}</span>${act}</div>`;
const counts = f => { const v = view(f), a = v.rows.filter(r => r.kind === "insert").length, d = v.rows.filter(r => r.kind === "delete").length; return `<span class="mw-diff mw-diff-counts">${a ? `<span data-sign="insert">+${a}</span>` : ""}${d ? `<span data-sign="delete">−${d}</span>` : ""}</span>`; };
const W = () => ({ partial: "", mismatch: "", coarse: L("差异太大，只能整体列出删除和新增", "Too different to match line by line"), created: L("这个文件是新建的", "This file is new"), removed: L("这个文件被删除了", "This file was deleted"), identical: L("内容没有变", "Same text"), comment_before: "", comment_after: "", insert: L("新增", "Added"), delete: L("删除", "Removed"), same: L("没变", "Unchanged"), reveal: "reveal" });
function view(f) { const s = { workspace_id: "w", workspace_name: FOLDER, path: f.path, source_plugin_id: "git", content_version: 1 }; return compareChange("git", { before: s, after: s }, { before: f.before, after: f.after }); }
function drawDiff(f, mode) {
  const meta = f.from ? [L(`原来叫 ${f.from}`, `Was ${f.from}`)] : [];
  return renderDiff({ view: { ...view(f), mode, metadata_changes: meta }, labels: Object.fromEntries(Object.keys(W()).map(k => [k, k])), sides: false, fold_context: 3, primitives: { escape: esc, icon, text: (k, v) => (k === "reveal" ? L(`展开 ${v.count} 行没变的`, `Show ${v.count} unchanged lines`) : W()[k] ?? "") } });
}
function diffPane(f) {
  const mode = S.split && innerWidth >= 900 ? "split" : "unified", staged = f.side === "staged";
  const act = S.merging ? "" : bt(staged ? L("取消暂存", "Unstage") : L("暂存", "Stage"), staged ? "unstage" : "stage", { kind: "secondary", v: f.id, i: staged ? "minus" : "plus", x: busy() });
  if (f.st === "B") return bar(path(f)) + `<div class="git-body"><div class="mw-empty git-blank"><span class="mw-empty__mark">${icon("image")}</span><strong>${L("这个文件不是文字，看不了改动", "Not a text file, so there is no comparison")}</strong><p>${L("也不能在这里暂存。在终端里用 git add 暂存后，它会出现在「已暂存」里，可以一起提交。", "It cannot be staged here either. Stage it with git add in a terminal and it shows up under Staged, ready to commit.")}</p></div></div>`;
  return bar(path(f, counts(f)), `<span class="git-tools"><span class="mw-toggle-group git-mode" role="group" aria-label="${L("怎么排", "Layout")}">${[["", L("上下", "Unified")], ["1", L("并排", "Side by side")]].map(([v, t]) => `<button type="button" class="mw-toggle" data-a="split" data-v="${v}" aria-pressed="${S.split === !!v}">${t}</button>`).join("")}</span>${ib("copy", L("复制这份改动", "Copy this change"), "toast", { v: L("已复制", "Copied") })}${act}</span>`)
    + `<div class="git-body">${f.moved ? note("wait", L("暂存没有开始：你看过以后，这个文件又改了。", "Nothing was staged: the file changed after you opened it."), bt(L("看最新的", "Show the latest"), "latest", { v: f.id, kind: "secondary", sm: true })) : ""}${S.deny ? note("wait", L("这个文件夹是只读的，Git 在这里只能看。", "This folder is read-only, so Git can only look."), bt(L("改成可读写", "Make it read-write"), "toast", { v: L("会弹出平台的确认框，同意后接着暂存", "Opens the platform's dialog, then goes on staging"), kind: "secondary", sm: true })) : ""}${drawDiff(f, mode)}</div>`;
}

/* 审批卡：平台画的，样子照现在的；只有文件那一块换成对比 */
function card(r) {
  const diffs = (r.files ?? []).map((f, i) => { const v = view(f), a = v.rows.filter(x => x.kind === "insert").length, d = v.rows.filter(x => x.kind === "delete").length, only = r.files.length === 1; const b = `<div class="git-cardiff">${drawDiff(f, "unified")}</div>`, t = `<span class="agent-review-target" translate="no">${esc(f.path)}</span>${counts(f)}`; return only ? `<p class="git-cardfile">${t}</p>${b}` : `<details class="mw-collapsible git-cardfold" ${i ? "" : "open"}><summary>${t}</summary>${b}</details>`; }).join("");
  const skip = r.skip?.length ? `<p class="git-skip">${L(`不包括 ${r.skip.map(name).join("、")}：不是文字文件，在终端里暂存。`, `Leaves out ${r.skip.map(name).join(", ")}: not text, stage it in a terminal.`)}</p>` : "";
  return `<article class="agent-review-row" data-agent-review-phase="pending"><header class="agent-review-head"><span class="mw-status" data-tone="attention">${ring("approval")}${L("等你决定", "Awaiting your decision")}</span><span class="agent-review-title">${esc(r.card)}</span><span class="agent-review-plugin">${L("来自 Git", "From Git")}</span><time>10:48</time></header>
    <div class="agent-review-doc"><p>${esc(r.say)}</p>${r.fields?.length ? `<dl class="agent-review-fields">${r.fields.map(([k, v]) => `<dt>${k}</dt><dd translate="no">${esc(v)}</dd>`).join("")}</dl>` : ""}<p>${r.limit}</p>${skip}${diffs}</div>
    <footer class="agent-review-actions">${r.run ? `<span class="git-run">${ring("running")}${L("正在执行…", "Running…")}</span>` : `<button type="button" class="mw-btn" data-a="reject">${L("拒绝", "Reject")}</button><button type="button" class="mw-btn mw-btn--primary" data-a="approve" autofocus>${L("批准这一次", "Approve once")}</button>`}</footer></article>`;
}
const reviewPane = r => bar(plain(esc(r.title))) + `<div class="git-body"><div class="git-measure">${card(r)}</div></div>`;

/* 冲突：一处一块，两边各一段，选完就变成正文 */
function segs(f) {
  if (f.segs) return f.segs; const all = f.after.split("\n"), out = []; let at = 0;
  for (const b of conflictBlocks(f.after)) { if (b.start > at) out.push({ t: "eq", lines: all.slice(at, b.start) }); out.push({ t: "cf", ours: b.ours, theirs: b.theirs, pick: null }); at = b.end + 1; }
  if (at < all.length) out.push({ t: "eq", lines: all.slice(at) }); return (f.segs = out);
}
const chosen = s => (s.pick === "ours" ? s.ours : s.pick === "theirs" ? s.theirs : s.pick === "both" ? [...s.ours, ...s.theirs] : s.own ?? []);
const text = f => segs(f).flatMap(s => (s.t === "eq" ? s.lines : s.pick ? chosen(s) : [`<<<<<<< ${SIDES.ours}`, ...s.ours, "=======", ...s.theirs, `>>>>>>> ${SIDES.theirs}`])).join("\n");
const leftIn = f => segs(f).filter(s => s.t === "cf" && !s.pick).length;
function conflictPane(f) {
  const list = segs(f), total = list.filter(s => s.t === "cf").length, left = leftIn(f); let no = 1, at = 0;
  const code = (line, cls = "") => `<li ${cls}><span>${no++}</span><code>${esc(line) || " "}</code></li>`;
  const quote = lines => `<pre translate="no">${lines.map(l => esc(l) || " ").join("\n")}</pre>`;
  const body = S.raw ? `<textarea class="mw-textarea git-raw" id="raw" spellcheck="false" aria-label="${L("全文", "Whole file")}">${esc(text(f))}</textarea>` : `<ol class="git-code" translate="no">${list.map((s, i) => {
    if (s.t === "eq") { const first = i === 0, last = i === list.length - 1, keep = 3, top = first ? 0 : keep, tail = last ? 0 : keep, hide = s.lines.length - top - tail; const k = `${f.id}:${i}`;
      if (hide < 4 || S.opened.has(k)) return s.lines.filter((l, x) => !(last && x === s.lines.length - 1 && !l)).map(l => code(l)).join("");
      const a = s.lines.slice(0, top).map(l => code(l)).join(""); no += hide; return `${a}<li class="git-fold"><button type="button" data-a="unfold" data-v="${k}">${icon("chevron-down")}<span>${L(`展开 ${hide} 行没变的`, `Show ${hide} unchanged lines`)}</span></button></li>${s.lines.slice(top + hide).map(l => code(l)).join("")}`; }
    at++; const v = `${f.id}:${i}`;
    if (s.pick) { const from = { ours: L(`用了 ${SIDES.ours} 的`, `Kept ${SIDES.ours}`), theirs: L(`用了 ${SIDES.theirs} 的`, `Kept ${SIDES.theirs}`), both: L("两段都留了", "Kept both"), own: L("你改写的", "Your version") }[s.pick]; return `<li class="git-got" data-at="${at}"><em>${from}</em><button type="button" data-a="repick" data-v="${v}">${L("重选", "Change")}</button></li>${chosen(s).map(l => code(l, 'class="git-kept"')).join("")}`; }
    if (s.writing) return `<li class="git-cf" data-at="${at}"><div class="git-own"><textarea class="mw-textarea" data-own="${v}" spellcheck="false" aria-label="${L("改写这一段", "Rewrite this part")}">${esc([...s.ours, ...s.theirs].join("\n"))}</textarea><p>${bt(L("取消", "Cancel"), "own-no", { v, sm: true })}${bt(L("用这段", "Use this"), "own-ok", { v, kind: "secondary", sm: true })}</p></div></li>`;
    const side = (k, who, tip) => `<section data-k="${k}"><h3><span>${esc(who)}</span><small>${tip}</small>${bt(L("用这段", "Use this"), "take", { v: `${v}:${k}`, kind: "secondary", sm: true })}</h3>${quote(s[k])}</section>`;
    return `<li class="git-cf" data-at="${at}"><div>${side("ours", SIDES.ours, L("现在这个分支", "This branch"))}${side("theirs", SIDES.theirs, L("合进来的", "Coming in"))}</div><p>${bt(L("两段都留", "Keep both"), "take", { v: `${v}:both`, sm: true })}${bt(L("自己改写", "Rewrite"), "own", { v, sm: true })}</p></li>`;
  }).join("")}</ol>`;
  const state = f.away ? "" : left ? `<span class="git-left">${L(`还剩 ${left} 处`, `${left} left`)}</span>` : `<span class="git-left">${L(`${total} 处都选好了`, `All ${total} settled`)}</span>`;
  return bar(path(f, state), `<span class="git-tools">${!S.raw && left > 1 ? ib("chevron-up", L("上一处", "Previous"), "jump", { v: -1 }) + ib("chevron-down", L("下一处", "Next"), "jump", { v: 1 }) : ""}${bt(S.raw ? L("回到逐处选", "Back to choices") : L("改全文", "Edit whole file"), "raw")}${bt(L("标记为已解决", "Mark resolved"), "resolve", { kind: left || f.away ? "secondary" : "primary", v: f.id, x: left || f.away ? `disabled title="${L("每一处都选好才能标记", "Settle every place first")}"` : busy() })}</span>`)
    + `<div class="git-body">${f.away ? note("wait", L("这个文件在别处又改过。你在这里选的还留着。", "This file was changed elsewhere. Your choices here are kept."), bt(L("用这里的", "Use mine"), "away", { v: "mine", sm: true }) + bt(L("看新的，重新选", "Load the new one"), "away", { v: "new", kind: "secondary", sm: true })) : ""}${body}</div>`;
}
/** 做完一件：留在列表上，说清结果，给出下一步。 */
const goodLine = () => { const g = S.good; return g ? `<div class="git-good" role="status">${ring("done", 16)}<p><strong>${g.t}</strong><span>${g.sub}</span></p>${g.act ?? ""}${ib("x", L("知道了", "Dismiss"), "dismiss")}</div>` : ""; };
function prPane() {
  const no = S.gh === "missing";
  return bar(plain(L("建 PR", "Create a PR")), bt(L("建 PR", "Create PR"), "pr-go", { kind: "primary", x: no ? "disabled" : busy() })) + `<div class="git-body"><div class="git-measure git-pr">${no ? note("wait", L("这台电脑没有安装 GitHub CLI（gh），装好并登录后即可建 PR。写好的内容会留着。", "GitHub CLI (gh) is not installed on this computer. Install it and sign in to create a PR. What you write here is kept."), bt(L("再查一次", "Check again"), "gh", { kind: "secondary", sm: true })) : ""}
    <p class="git-into"><span translate="no">${esc(S.branch)}</span>${icon("arrow")}<select class="mw-select" aria-label="${L("合并到", "Merge into")}">${S.branches.filter(b => b !== S.branch).map(b => `<option>${esc(b)}</option>`).join("")}</select></p>
    <textarea class="mw-textarea git-title" id="prt" rows="1" aria-label="${L("标题", "Title")}" placeholder="${L("标题", "Title")}">加上外带窗口</textarea><textarea class="mw-textarea git-text" id="prb" rows="6" aria-label="${L("描述", "Description")}" placeholder="${L("写几句：改了什么，怎么试", "What changed and how to try it")}">- 菜单标出能不能外带
- 下单时可以选到窗口取</textarea><label class="mw-check-row"><input class="mw-check" type="checkbox"><span>${L("先建成草稿", "Create as a draft")}</span></label></div></div>`;
}
function logPane() {
  const S2 = { done: ["done", ""], failed: ["failed", L("没有完成。Git 没能完成这次操作，请先检查仓库状态。", "Did not finish. Git could not complete it. Check the repository first.")], denied: ["cancelled", L("你拒绝了", "You rejected it")], wait: ["approval", L("等你批准", "Waiting for you")] };
  const all = [...(S.review ? [{ id: "lr", op: S.review.op, s: "wait", what: S.review.title, when: L("刚刚", "now") }] : []), ...S.log];
  return bar(plain(L("操作记录", "History"))) + `<div class="git-body"><ul class="git-log git-measure">${all.map(l => `<li data-s="${l.s}">${ring(S2[l.s][0], 16)}<span><strong>${OP()[l.op]}</strong> <span translate="no">${esc(l.what)}</span>${S2[l.s][1] ? `<small>${S2[l.s][1]}</small>` : ""}</span>${l.s === "wait" ? bt(L("去看", "Open"), "see-review", { kind: "secondary", sm: true }) : l.keep ? bt(L("存一份结果", "Keep a copy"), "toast", { v: L("已存成固定版本，以后的操作不会改它", "Kept as a fixed version. Later operations will not change it"), sm: true, cls: "git-keep" }) : ""}<time>${l.when}</time></li>`).join("")}</ul></div>`;
}

/* ---------- 整页 ---------- */
function right() {
  const v = S.view; if (v.k === "review" && S.review) return reviewPane(S.review); if (v.k === "pr") return prPane(); if (v.k === "log") return logPane();
  const f = file(v.id); return !f ? "" : f.side === "conflicts" ? conflictPane(f) : diffPane(f);
}
function whole() {
  const none = !S.files.length, w = $("#app"); const quiet = (mark, t, p, act = "", cls = "") => `<div class="git-quiet"><div class="mw-empty ${cls}" ${cls ? 'role="alert"' : ""}><span class="mw-empty__mark">${icon(mark)}</span><strong>${t}</strong><p>${p}</p>${act}</div></div>`;
  if (S.load === "norepo") { w.innerHTML = quiet("folder", L(`「${FOLDER}」不是 Git 仓库`, `${FOLDER} is not a Git repository`), L("在这个文件夹里运行 git init，或者换一个文件夹。", "Run git init in it, or choose another folder."), bt(L("文件夹设置", "Folder settings"), "toast", { kind: "secondary", v: L("会打开项目的文件夹设置", "Opens the project's folder settings") })); return; }
  if (S.load === "fail") { w.innerHTML = quiet("alert", L("没读出仓库的状态", "The repository could not be read"), L("仓库没有被改动。再读一次，或在终端里看看 git status。", "Nothing in it was changed. Try again, or run git status in a terminal."), bt(L("再读一次", "Try again"), "reload", { kind: "secondary" }), "mw-empty--error"); return; }
  const side = S.view.k === "none" ? "list" : S.side;
  w.innerHTML = `<div class="plugin-stage-list git-list"${side === "list" ? "" : " hidden"}></div><div class="plugin-stage-workspace git-item"${side === "list" ? " hidden" : ""}></div>`;
  if (none && side === "list") { $(".git-list").innerHTML = `${head()}<div class="mw-empty git-clean"><strong>${L("没有改动", "No changes")}</strong><p>${L("改过的文件会出现在这里。", "Files you change show up here.")}</p></div><h2 class="git-recent">${L("最近的操作", "Recent")}</h2>${logPane().match(/<ul[\s\S]*<\/ul>/)[0].replace("git-measure", "")}${S.good ? `<footer class="git-foot">${goodLine()}</footer>` : ""}`; tell(); return; }
  paintLeft(); paintRight(); tell();
}
function paintRight(keep = false) {
  const d = $(".git-item"); if (!d) return whole(); if (S.side === "list") { d.innerHTML = ""; return; } const at = keep ? $(".git-body", d)?.scrollTop ?? 0 : 0;
  d.innerHTML = right(); const b = $(".git-body", d); if (b) b.scrollTop = at; $$("#prt,#prb,[data-own]", d).forEach(t => { fit(t); t.addEventListener("input", () => fit(t)); });
  const raw = $("#raw", d); if (raw) { fit(raw); raw.focus({ preventScroll: true }); const i = raw.value.indexOf("<<<<<<<"); if (i >= 0) { raw.setSelectionRange(i, i); const line = raw.value.slice(0, i).split("\n").length; b.scrollTop = Math.max(0, line * 21 - 120); } raw.addEventListener("input", () => { const f = file(S.view.id); f.after = raw.value; f.segs = null; fit(raw); const l = leftIn(f); $(".git-left").textContent = l ? L(`还剩 ${l} 处`, `${l} left`) : L("都选好了", "All settled"); const r = $('[data-a="resolve"]'); r.disabled = l > 0; r.className = `mw-btn mw-btn--${l ? "secondary" : "primary"}`; }); }
  if (b && !b.dataset.folds) { b.dataset.folds = "1"; bindDiffFolds(b); }
}
function show(v, side = "detail") { S.view = v; S.side = side; S.raw = false; whole(); }
/* 全局目录由工作台画，内容是 Git 报上去的：分组和文件名，哪个开着、哪个在等你 */
function tell() {
  const cur = S.side === "detail" && S.view.k === "file" ? S.view.id : null, rows = side => of(side).map(f => ({ id: f.id, name: f.path, cur: f.id === cur, wait: !!S.review?.ids?.includes(f.id) }));
  parent.postMessage({ dir: S.load === "ok" ? [[L("冲突", "Conflicts"), rows("conflicts")], [L("已暂存", "Staged"), rows("staged")], [L("未暂存", "Not staged"), rows("changes")]].filter(([, r]) => r.length) : [] }, "*");
}
function open(id) { const f = file(id); if (!f) return; show({ k: "file", id }); if (f.side === "conflicts") requestAnimationFrame(() => jump(0)); }
let place = 1;
function jump(step) {
  const all = $$(".git-cf"); if (!all.length) return; const i = all.findIndex(x => +x.dataset.at >= place), to = step === 0 ? all[0] : all[(Math.max(i, 0) + step + all.length) % all.length]; place = +to.dataset.at;
  const b = $(".git-body"); b.scrollTo({ top: to.offsetTop - 72, behavior: step && !matchMedia("(prefers-reduced-motion: reduce)").matches ? "smooth" : "instant" }); all.forEach(x => x.classList.toggle("is-at", x === to));
}

/* ---------- 一件操作：先等批准，再执行 ---------- */
const LIMIT = () => ({ stage: L("只改暂存区，不改工作区里的文件。", "Changes the index only. Files in the working tree stay as they are."), commit: L("只提交已暂存的内容，未暂存的改动保持原样；会运行仓库配置的 Git hooks（如有）；不推送远端。", "Commits staged content only. Unstaged changes stay as they are. Runs the repository's Git hooks, if any. Nothing is pushed."), push: L("使用已有 Git 凭据，不强制推送；会运行仓库的 pre-push hook（如有）。", "Uses your existing Git credentials and never force-pushes. Runs the pre-push hook, if any."), pull: L("使用这台电脑上已有的 Git 凭据取回远端，再合并（不变基）；有冲突时停下。", "Fetches with this computer's Git credentials, then merges (no rebase). Stops on conflicts."), branch: L("从当前提交建分支并切换；未提交的改动随你带到新分支，不会丢失。", "Creates the branch from the current commit and switches to it. Uncommitted changes come along."), switch: L("未提交的改动会带过去；有冲突时 Git 会拒绝切换，不会覆盖。", "Uncommitted changes come along. Git refuses to switch if they conflict."), merge: L("在本地合并；有冲突时停下，冲突文件留给你逐个解决。不推送远端。", "Merges locally and stops on conflicts for you to resolve. Nothing is pushed."), abort: L("回到合并开始前的状态：冲突文件和已暂存的合并结果都撤回。", "Back to before the merge. Conflicted files and the staged result are undone."), resolve: L("把这个文件写成下面的内容并暂存，标记冲突已解决；其他文件不动，不提交。", "Writes this file as below, stages it and marks it resolved. Other files stay. Nothing is committed."), pr: L("经 GitHub CLI 建 PR，使用它已有的登录；不改动本地仓库。", "Creates the PR with GitHub CLI and its existing sign-in. Your repository is not changed.") });
function ask(r) { S.failed = S.good = null; S.deny = false; S.review = { card: L("Git 操作", "Git operation"), limit: LIMIT()[r.op === "unstage" ? "stage" : r.op], back: { view: S.view, side: S.side }, ...r }; show({ k: "review" }); $('[data-a="approve"]')?.focus({ preventScroll: true }); }
const F = () => ({ b: L("当前分支", "Current branch"), m: L("提交说明", "Commit message"), f: L("暂存的文件", "Staged files"), r: L("远端", "Remote"), c: L("推送的提交", "Commits to push"), t: L("标题", "Title") });
function stage(op, v) {
  const from = op === "stage" ? "changes" : "staged", ids = v === "all" ? of(from).map(f => f.id) : v === "picked" ? [...S.picks[from]] : [v], list = ids.map(file), files = list.filter(f => f.st !== "B"), skip = list.filter(f => f.st === "B").map(f => f.path);
  if (files.length === 1 && files[0].moving) { files[0].moving = false; files[0].moved = true; return show({ k: "file", id: files[0].id }); } if (S.readonly) { S.deny = true; return show({ k: "file", id: files[0].id }); }
  const one = files.length === 1, t = `${OP()[op]} ${one ? name(files[0].path) : L(`${files.length} 个文件`, `${files.length} files`)}`;
  ask({ op, title: t, card: L("暂存区改动", "Index changes"), say: op === "stage" ? L("暂存这些文件", "Stage these files") : L("取消暂存这些文件", "Unstage these files"), files: op === "stage" ? files : files.map(f => ({ ...f, before: f.after, after: f.before, from: null })), skip, ids: files.map(f => f.id) });
}
function settle(r) {
  const log = (op, what) => S.log.unshift({ id: "n" + Date.now(), op, s: "done", what, when: L("刚刚", "now"), keep: op === "stage" || op === "unstage" }); S.review = null; S.files.forEach(f => (f.fresh = false));
  const push = bt(S.ahead ? L(`推送 ${S.ahead + (r.op === "commit" ? 1 : 0)} 个提交`, `Push ${S.ahead + 1} commits`) : L("推送", "Push"), "push", { kind: "secondary", sm: true });
  if (r.op === "stage" || r.op === "unstage") { const to = r.op === "stage" ? "staged" : "changes"; r.ids.forEach(id => { const f = file(id); f.side = to; f.fresh = true; }); S.picks[r.op === "stage" ? "changes" : "staged"].clear(); log(r.op, r.ids.length === 1 ? file(r.ids[0]).path : L(`${r.ids.length} 个文件`, `${r.ids.length} files`)); const next = r.op === "stage" ? S.files.find(f => f.side === "changes" && f.st !== "B") : file(r.ids[0]); if (r.back.side === "detail" && next) return show({ k: "file", id: next.id }); show({ k: "none" }, "list"); if (!of("changes").some(f => f.st !== "B")) $("#msg")?.focus(); return; }
  if (r.op === "commit") { S.files = S.files.filter(f => f.side !== "staged"); const t = S.msg.split("\n")[0]; S.msg = ""; S.merging = false; S.ahead++; log("commit", `a41f0c2 · ${t}`); return landed({ t: L("提交好了", "Committed"), sub: `<span translate="no">a41f0c2 · ${esc(t)}</span>`, act: S.remote ? push : "" }); }
  if (r.op === "push") { S.ahead = 0; S.upstream = true; log("push", `${S.branch} → origin/${S.branch}`); return landed({ t: L("推送好了", "Pushed"), sub: `<span translate="no">origin/${esc(S.branch)}</span>`, act: S.branch !== "main" ? bt(L("建 PR…", "Create a PR…"), "pr", { kind: "secondary", sm: true }) : "" }); }
  if (r.op === "pull") { S.behind = 0; log("pull", `${REMOTE} → ${S.branch}`); return first(); }
  if (r.op === "branch" || r.op === "switch") { if (r.op === "branch") { S.branches.push(r.to); S.upstream = false; } else S.upstream = true; if (!r.stay) S.branch = r.to; S.ahead = 0; log(r.op, r.to); return first(); }
  if (r.op === "merge") { S.merging = true; S.files = clone(CONFLICTS); log("merge", r.to); return first(); }
  if (r.op === "abort") { S.merging = false; S.files = clone(FILES); log("abort", SIDES.theirs); return first(); }
  if (r.op === "resolve") { const f = file(r.ids[0]); Object.assign(f, { side: "staged", st: "M", before: f.ours, after: text(f), segs: null, fresh: true }); log("resolve", f.path); const next = of("conflicts")[0]; if (next) { show({ k: "file", id: next.id }); return requestAnimationFrame(() => jump(0)); } S.msg = `合并 ${SIDES.theirs}`; show({ k: "none" }, "list"); $("#msg")?.focus(); return; }
  if (r.op === "pr") { log("pr", r.title); return landed({ t: L("PR 建好了", "PR created"), sub: `<a href="#" data-a="toast" data-v="${L("会在浏览器里打开", "Opens in your browser")}" translate="no">github.com/corner-coffee/shop-site/pull/18</a>` }); }
}
const landed = good => { S.good = good; show({ k: "none" }, "list"); };
function first() { const f = of("conflicts")[0]; if (f) { show({ k: "file", id: f.id }); return requestAnimationFrame(() => jump(0)); } show({ k: "none" }, "list"); }

/* ---------- 分支 ---------- */
function branches(q = "") {
  $(".git-pop")?.remove(); const p = document.createElement("div"); p.className = "mw-popover git-pop"; p.setAttribute("role", "dialog"); p.setAttribute("aria-label", L("分支", "Branches"));
  p.innerHTML = `<input class="mw-input" id="bq" value="${esc(q)}" placeholder="${L("找分支，或写个新名字", "Find a branch, or type a new name")}" aria-label="${L("找分支，或写个新名字", "Find a branch, or type a new name")}" spellcheck="false" autocomplete="off"><div id="bl"></div>`; $("#app").append(p); { const r = $(".git-branch").getBoundingClientRect(); p.style.left = Math.max(8, r.left) + "px"; p.style.top = r.bottom + 4 + "px"; } list(); const i = $("#bq"); i.focus({ preventScroll: true }); i.setSelectionRange(99, 99); i.addEventListener("input", list);
  function list() {
    const t = $("#bq").value.trim(), hits = S.branches.filter(b => b.toLowerCase().includes(t.toLowerCase())), exact = S.branches.includes(t);
    $("#bl").innerHTML = hits.map(b => `<div class="git-b ${b === S.branch ? "is-cur" : ""}"><button type="button" data-a="switch" data-v="${esc(b)}" ${b === S.branch ? "disabled" : ""}><i>${b === S.branch ? icon("check") : ""}</i><span translate="no">${esc(b)}</span></button>${b === S.branch ? `<small>${L("现在在这里", "You are here")}</small>` : bt(L("合进来", "Merge in"), "merge", { v: b, sm: true })}</div>`).join("") + (t && !exact ? `<div class="git-b is-new"><button type="button" data-a="branch" data-v="${esc(t)}"><i>${icon("plus")}</i><span>${L(`新建「${esc(t)}」并切过去`, `Create “${esc(t)}” and switch`)}</span></button>${bt(L("只新建", "Create only"), "branch-stay", { v: t, sm: true })}</div>` : "");
  }
}
const shutPop = () => { $(".git-pop")?.remove(); $$(".git-more[open]").forEach(d => (d.open = false)); };

function toast(t) { $(".mw-toast")?.remove(); const x = document.createElement("div"); x.className = "mw-toast"; x.setAttribute("role", "status"); x.innerHTML = `<span>${esc(t)}</span>`; document.body.append(x); clearTimeout(toast.t); toast.t = setTimeout(() => x.remove(), 2600); }
const seg = v => { const [id, i] = v.split(":"); return segs(file(id))[+i]; };
const took = () => { const f = file(S.view.id); paintRight(true); paintLeft(); if (leftIn(f)) { const nx = $$(".git-cf").find(x => +x.dataset.at > place) ?? $(".git-cf"); if (nx) { place = +nx.dataset.at; nx.classList.add("is-at"); const b = $(".git-body"), y = nx.offsetTop; if (y - b.scrollTop > b.clientHeight - 180 || y < b.scrollTop) b.scrollTo({ top: y - 120, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" }); } } else $('[data-a="resolve"]')?.focus({ preventScroll: true }); };
const A = {
  toast, refresh(_, b) { b.disabled = true; b.innerHTML = ring("running"); setTimeout(() => paintLeft(), 700); }, reload() { S.load = "ok"; first(); }, first, back: () => { if (S.view.k === "review" && S.review?.back.side === "detail" && S.review.back.view.k === "file") return show(S.review.back.view); show({ k: "none" }, "list"); },
  "file-step"(v) { const f = file(S.view.id), set = batch(f); open(set[(set.indexOf(f) + +v + set.length) % set.length].id); }, files(_, b) { if ($(".git-pop")) return shutPop(); const cur = file(S.view.id), p = document.createElement("div"); p.className = "mw-popover git-pop git-hop"; p.innerHTML = [["conflicts", L("冲突", "Conflicts")], ["staged", L("已暂存", "Staged")], ["changes", L("未暂存", "Not staged")]].filter(([s]) => of(s).length && (cur.side !== "conflicts" || s === "conflicts")).map(([s, t]) => `<h2>${t}</h2>${of(s).map(f => { const [m] = MARK()[f.st]; return `<button type="button" data-a="hop" data-v="${f.id}" ${f === cur ? 'aria-current="true"' : ""}><b data-st="${f.st}">${m}</b><strong>${esc(name(f.path))}</strong><small>${esc(dir(f.path))}</small></button>`; }).join("")}`).join(""); $("#app").append(p); const r = b.getBoundingClientRect(); p.style.left = Math.max(8, Math.min(r.left - 120, innerWidth - 368)) + "px"; p.style.top = r.bottom + 6 + "px"; }, hop(v) { shutPop(); open(v); },
  split(v) { S.split = !!v; paintRight(true); }, stage: v => stage("stage", v), unstage: v => stage("unstage", v), latest(v) { const f = file(v); f.moved = false; f.after = f.after.replace("明天见", "明早见"); paintRight(); toast(L("已是最新的", "Now showing the latest")); },
  draft() { const l = of("staged"); S.msg = S.merging ? `合并 ${SIDES.theirs}` : `更新 ${l.length} 个文件\n\n${l.map(f => `${({ M: "修改", A: "新增", D: "删除", R: "重命名" })[f.st]} ${f.path}`).join("\n")}`; paintLeft(); const m = $("#msg"); m.focus(); m.setSelectionRange(0, S.msg.split("\n")[0].length); },
  commit() { if (!S.msg.trim()) { const m = $("#msg"); m.focus(); m.placeholder = L("先写一句提交说明", "Write a message first"); m.classList.add("is-need"); return; } const l = of("staged"); ask({ op: "commit", title: S.merging ? L("完成合并", "Finish the merge") : L(`提交 ${l.length} 个文件`, `Commit ${l.length} ${l.length === 1 ? "file" : "files"}`), say: L(`提交暂存区的 ${l.length} 个文件`, `Commit ${l.length} staged ${l.length === 1 ? "file" : "files"}`), fields: [[F().b, S.branch], [F().m, S.msg], [F().f, l.map(f => f.path).join("\n")]] }); },
  push: () => ask({ op: "push", title: L(`推送 ${S.branch}`, `Push ${S.branch}`), say: L(`推送「${S.branch}」到 origin`, `Push “${S.branch}” to origin`), fields: [[F().r, "origin（git@github.com:corner-coffee/shop-site.git）"], [F().c, S.upstream ? L(`${S.ahead} 个（远端跟踪分支 ${REMOTE}）`, `${S.ahead} (tracking ${REMOTE})`) : L("整个分支（远端还没有这个分支）", "The whole branch (new on the remote)")]] }),
  pull: () => { shutPop(); ask({ op: "pull", title: L("拉取", "Pull"), say: L(`从 ${REMOTE} 拉取并合并到「${S.branch}」`, `Pull from ${REMOTE} into “${S.branch}”`), fields: [[F().b, S.branch]] }); },
  approve() { const r = S.review; r.run = true; paintRight(true); setTimeout(() => { if (S.review === r) settle(r); }, 900); }, reject() { const b = S.review.back, t = S.review; S.log.unshift({ id: "x", op: t.op, s: "denied", what: t.files?.[0]?.path ?? "", when: L("刚刚", "now") }); S.review = null; show(b.view, b.side); }, "see-review": () => show({ k: "review" }),
  dismiss() { S.failed = S.good = null; whole(); },
  branches: () => ($(".git-pop") ? shutPop() : branches()), switch(v) { shutPop(); ask({ op: "switch", to: v, title: L(`切换到 ${v}`, `Switch to ${v}`), say: L(`切换到分支「${v}」`, `Switch to “${v}”`), fields: [[F().b, S.branch]] }); }, branch(v) { shutPop(); ask({ op: "branch", to: v, title: L(`新建 ${v}`, `Create ${v}`), say: L(`新建分支「${v}」并切换过去`, `Create “${v}” and switch to it`), fields: [[F().b, S.branch]] }); }, "branch-stay"(v) { shutPop(); ask({ op: "branch", to: v, stay: true, title: L(`新建 ${v}`, `Create ${v}`), say: L(`新建分支「${v}」`, `Create “${v}”`), limit: L("只建分支，不切换、不推送远端。", "Creates the branch only. No switch, no push."), fields: [[F().b, S.branch]] }); },
  merge(v) { shutPop(); ask({ op: "merge", to: v, title: L(`把 ${v} 合进来`, `Merge ${v}`), say: L(`把「${v}」合并到「${S.branch}」`, `Merge “${v}” into “${S.branch}”`), fields: [[F().b, S.branch]] }); }, abort: () => ask({ op: "abort", title: L("放弃合并", "Abort the merge"), say: L("放弃这次合并", "Abort this merge"), fields: [[F().b, S.branch]] }),
  take(v) { const [id, i, k] = v.split(":"), s = segs(file(id))[+i]; s.pick = k; took(); }, repick(v) { const s = seg(v); s.pick = null; s.writing = false; paintRight(true); paintLeft(); }, own(v) { seg(v).writing = true; paintRight(true); $(`[data-own="${v}"]`)?.focus({ preventScroll: true }); }, "own-no"(v) { seg(v).writing = false; paintRight(true); }, "own-ok"(v) { const s = seg(v); s.own = $(`[data-own="${v}"]`).value.split("\n"); s.pick = "own"; s.writing = false; took(); },
  unfold(v) { S.opened.add(v); paintRight(true); }, jump: v => jump(+v), raw() { S.raw = !S.raw; paintRight(); if (!S.raw) jump(0); }, away(v) { const f = file(S.view.id); f.away = false; if (v === "new") f.segs = null; paintRight(); jump(0); },
  resolve(v) { const f = file(v), t = text(f); f.ours = segs(f).flatMap(s => (s.t === "eq" ? s.lines : s.ours)).join("\n"); ask({ op: "resolve", ids: [v], title: L(`解决 ${name(f.path)} 的冲突`, `Resolve ${name(f.path)}`), say: L("用这份内容解决冲突", "Resolve the conflict with this text"), files: [{ ...f, before: f.ours, after: t }] }); },
  pr() { shutPop(); show({ k: "pr" }); }, gh() { S.gh = "ok"; paintRight(); }, "pr-go"() { const t = $("#prt").value.trim(); ask({ op: "pr", title: L("建 PR", "Create PR"), say: L(`建 PR：${S.branch} → ${$(".git-into select").value}`, `Create PR: ${S.branch} → ${$(".git-into select").value}`), fields: [[F().t, t], [L("描述", "Description"), $("#prb").value]] }); }, log() { shutPop(); show({ k: "log" }); },
};
document.addEventListener("click", e => { const b = e.target.closest("[data-a]"); if (!b) { if (!e.target.closest(".git-pop,.git-more")) shutPop(); return; } e.preventDefault(); if (!b.closest(".git-pop,.git-more,.git-branch")) shutPop(); A[b.dataset.a]?.(b.dataset.v, b); if (b.closest(".git-more")) b.closest(".git-more").open = false; });
document.addEventListener("keydown", e => {
  if (e.isComposing) return; if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.target.id === "msg") { e.preventDefault(); if (of("staged").length && !of("conflicts").length && !S.review) A.commit(); return; }
  if (e.target.id === "bq" && e.key === "Enter") { e.preventDefault(); $("#bl .is-new button, #bl .git-b:not(.is-cur) button")?.click(); return; }
  if (e.key === "Escape") { if ($(".git-pop")) return shutPop(); if (picking()) { S.picks.staged.clear(); S.picks.changes.clear(); refreshers.forEach(r => r()); return; } if (S.side === "detail") A.back(); }
});
let was; addEventListener("resize", () => { const now = innerWidth >= 900; if (was !== undefined && now !== was && S.load === "ok") paintRight(true); was = now; });

/* ---------- 从外面的控制条来 ---------- */
const go1 = (id, side = "detail") => { S.side = side; S.view = { k: "file", id }; whole(); }, merging = () => { S.merging = true; S.files = [...clone(CONFLICTS)]; S.files.push({ ...clone(FILES[1]), fresh: false }); };
const solve = (f, picks) => segs(f).filter(s => s.t === "cf").forEach((s, i) => { s.pick = picks[i] ?? null; });
const home = () => { S.view = { k: "none" }; S.side = "list"; whole(); };
const SCENES = {
  list: home, diff: () => go1("f3"), pick() { home(); S.picks.changes = new Set(["f3", "f4", "f5"]); paintLeft(); }, added: () => go1("f2"), renamed: () => go1("f5"), deleted: () => go1("f6"), binary: () => go1("f7"),
  moved() { file("f3").moved = true; go1("f3"); }, stage() { go1("f3"); stage("stage", "f3"); }, stageall() { home(); stage("stage", "all"); }, away() { go1("f3"); stage("stage", "f3"); show({ k: "none" }, "list"); },
  commit() { S.msg = "菜单调价，加上外带窗口\n\n燕麦拿铁单独列出来。"; home(); A.commit(); }, committed() { S.msg = "菜单调价，加上外带窗口"; home(); A.commit(); settle(S.review); },
  failed() { S.msg = "菜单调价，加上外带窗口"; S.failed = { t: L("提交没有完成", "The commit did not finish"), why: L("仓库在你批准的时候变了，原操作没有执行。", "The repository changed while you were deciding, so nothing was done.") }; home(); },
  conflict() { merging(); go1("c1"); requestAnimationFrame(() => jump(0)); }, half() { merging(); solve(file("c1"), ["both", "ours"]); go1("c1"); }, text() { merging(); S.view = { k: "file", id: "c1" }; S.side = "detail"; S.raw = true; whole(); }, solved() { merging(); solve(file("c1"), ["both", "theirs", "theirs"]); go1("c1"); },
  finish() { merging(); S.files.forEach(f => { if (f.side === "conflicts") { solve(f, ["ours", "ours", "theirs"]); Object.assign(f, { side: "staged", st: "M", before: segs(f).flatMap(s => (s.t === "eq" ? s.lines : s.ours)).join("\n"), after: text(f) }); } }); S.msg = "合并 feature/pickup"; home(); }, elsewhere() { merging(); const f = file("c1"); solve(f, ["both"]); f.away = true; go1("c1"); },
  branches() { home(); branches(); }, newbranch() { home(); branches("feature/holiday"); }, behind() { S.behind = 1; home(); }, nohost() { S.remote = false; home(); }, pr() { S.branch = "feature/pickup"; S.ahead = 0; show({ k: "pr" }); }, prno() { S.branch = "feature/pickup"; S.ahead = 0; S.gh = "missing"; show({ k: "pr" }); },
  log() { show({ k: "log" }); }, clean() { S.files = []; home(); }, readonly() { S.readonly = true; S.deny = true; go1("f3"); }, norepo() { S.load = "norepo"; whole(); }, unread() { S.load = "fail"; whole(); },
};
function go(scene) { shutPop(); S = fresh(); place = 1; (SCENES[scene] ?? SCENES.list)(); }
let cur = "list";
addEventListener("message", e => {
  const d = e.data; if (!d || d.to !== "page") return; if (d.open) { shutPop(); return d.open === "home" ? show({ k: "none" }, "list") : open(d.open); } if (d.theme) root.dataset.resolvedTheme = d.theme; if (d.insets) root.style.setProperty("--mw-page-insets", d.insets);
  if (d.lang && d.lang !== lang) { lang = d.lang; root.lang = lang === "zh" ? "zh-CN" : "en"; if (!d.scene) d.scene = cur; }
  if (d.scene) { cur = d.scene; go(cur); } requestAnimationFrame(() => $$("#msg,#prt,#prb").forEach(fit));
});
go("list"); parent.postMessage({ ready: true }, "*");
