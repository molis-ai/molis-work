// Cognia 的页面（样稿）。控件、行、选择条、弹窗都用平台现成的，数据和等待时间是假的。
import { bindListboxSelection, escapeHtml as esc, icon, renderSelectionBar, renderStateRing } from "../../../packages/plugin-sdk/dist/ui.js";
import { ANSWER, DOMAINS, DRAFTS, MATERIALS, OLD, PREVIEW, SOURCES, SYNTH } from "./data.js";

const root = document.documentElement, $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
let lang = "zh";
const L = (zh, en) => (lang === "zh" ? zh : en);
const EN_MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const when = w => (lang === "zh" ? w : w.replace(/(\d+)月(\d+)日/, (_, m, d) => `${EN_MONTH[m - 1]} ${d}`));
const clone = v => JSON.parse(JSON.stringify(v));

let S;
const fresh = () => ({ model: true, load: "ok", view: { k: "list" }, q: "", domain: "", source: "", picked: new Set(), runs: [], drafts: clone(DRAFTS), items: clone(MATERIALS), domains: clone(DOMAINS), sources: clone(SOURCES), back: null });
const item = id => S.items.find(x => x.id === id), domain = id => S.domains.find(d => d.id === id)?.name ?? "";
const bt = (label, a, { kind = "ghost", i = "", v = "", x = "", cls = "", sm = false } = {}) => `<button type="button" class="mw-btn mw-btn--${kind}${sm ? " mw-btn--sm" : ""} ${cls}" data-a="${a}" data-v="${esc(v)}" ${x}>${i ? icon(i) : ""}<span>${label}</span></button>`;
const ib = (i, label, a, v = "", cls = "") => `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only ${cls}" data-a="${a}" data-v="${esc(v)}" aria-label="${esc(label)}" title="${esc(label)}">${icon(i)}</button>`;

/* ---------- 字里行间 ---------- */
const bare = s => s.replace(/\[\[([^\]]+)\]\]/g, "$1").replace(/\[S\d\]/g, "").replace(/[*#>]|^- /gm, "").replace(/\s+/g, " ").trim();
const mark = (text, q) => { const t = q.trim().split(/\s+/)[0]; if (!t) return esc(text); const i = text.toLowerCase().indexOf(t.toLowerCase()); return i < 0 ? esc(text) : esc(text.slice(0, i)) + `<mark>${esc(text.slice(i, i + t.length))}</mark>` + esc(text.slice(i + t.length)); };
const hit = (m, q) => { const t = q.trim().split(/\s+/)[0].toLowerCase(), b = bare(m.body), i = b.toLowerCase().indexOf(t); if (i < 0) return ""; const a = Math.max(...["。", "！", "？", ". "].map(c => b.lastIndexOf(c, i - 1) + c.length * (b.lastIndexOf(c, i - 1) >= 0)), 0); return b.slice(i - a > 40 ? i - 40 : a, i + 90).trim(); };
const linkTo = name => S.items.find(x => x.t === name);
function inline(s, refs) {
  return esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[\[([^\]]+)\]\]/g, (_, n) => { const to = linkTo(n); return to ? `<button type="button" class="cognia-link" data-a="open" data-v="${to.id}">${n}</button>` : `<span class="cognia-lost" title="${L("没有找到这份资料", "This material was not found")}">${n}</span>`; })
    .replace(/ ?\[S(\d)\]/g, (_, n) => { const r = refs[n - 1]; return r ? `\u2060<button type="button" class="cognia-cite" data-a="old" data-v="${r.id}@${r.rev}" data-n="${n}" aria-label="${L("出处", "Source")} ${n}：${esc(r.t)}" title="${esc(r.t)}">${n}</button>` : ""; });
}
function prose(body, refs = []) {
  let out = "", ul = [];
  const flush = () => { if (ul.length) { out += `<ul>${ul.map(x => `<li>${inline(x, refs)}</li>`).join("")}</ul>`; ul = []; } };
  for (const line of body.split("\n")) {
    const li = /^(?:- |\d+\. )(.*)/.exec(line); if (li) { ul.push(li[1]); continue; } flush();
    const h = /^## (.*)/.exec(line), bq = /^> (.*)/.exec(line);
    if (h) out += `<h2>${inline(h[1], refs)}</h2>`; else if (bq) out += `<blockquote>${inline(bq[1], refs)}</blockquote>`; else if (line.trim()) out += `<p>${inline(line, refs)}</p>`;
  }
  flush(); return out;
}

/* ---------- 列表 ---------- */
const GLYPH = { material: "note", wiki: "sparkles", attachment: "paperclip" };
const role = m => ({ material: L("资料", "Material"), wiki: L("AI 整理的知识", "Written by AI"), attachment: L("附件", "Attachment") })[m.role];
const from = m => (m.src === "manual" ? L("手动添加", "Added by hand") : m.src === "knowledge" ? L("AI 整理", "Written by AI") : [S.sources.find(s => s.id === m.src)?.name, m.dir].filter(Boolean).join(" › "));
const found = () => { const ts = S.q.toLowerCase().trim().split(/\s+/).filter(Boolean); return S.items.filter(m => (!S.domain || (S.domain === "none" ? !m.dom : m.dom === S.domain)) && (!S.source || m.src === S.source) && ts.every(t => (m.t + m.dir + m.body).toLowerCase().includes(t))); };
const scope = () => (S.domain && S.domain !== "none" ? L(`「${domain(S.domain)}」`, `“${domain(S.domain)}”`) : S.domain === "none" ? L("未分类的资料", "uncategorized materials") : L("全部资料", "all materials"));
const filtering = () => !!(S.q.trim() || S.domain || S.source);

const listShell = () => `<div class="plugin-stage-list cognia-list">
  <header class="plugin-stage-chrome">${bt(L("导入文件夹", "Import folder"), "import", { i: "upload", cls: "tree-create" })}${bt(L("新建资料", "New material"), "write", { i: "plus" })}${bt(L("帮助", "Help"), "help", { i: "question" })}</header>
  <div class="cognia-find"><label class="cognia-search">${icon("search")}<textarea class="mw-input" rows="1" id="q" placeholder="${L("搜索，或写下想问的", "Search, or write a question")}" aria-label="${L("搜索资料，或写下想问的", "Search materials, or write a question")}" spellcheck="false">${esc(S.q)}</textarea></label>
    <span class="cognia-filters"><select class="mw-select" id="fd" aria-label="${L("领域", "Domain")}"></select><select class="mw-select" id="fs" aria-label="${L("来源", "Source")}"></select>${ib("settings", L("管理领域与来源", "Manage domains and sources"), "manage")}</span></div>
  <div id="ask"></div><div id="say" role="status"></div><div id="drafts"></div>
  <div id="rows" class="cognia-rows" role="listbox" aria-multiselectable="true" aria-label="${L("资料", "Materials")}"></div>
  <div id="none"></div>${renderSelectionBar({ count: "", label: L("选中的资料", "Selected materials"), clearLabel: L("取消选择", "Clear selection"), hidden: true, actions: `${bt(L("整理成知识", "Summarize"), "synth", { i: "sparkles" })}${bt(L("移出", "Remove"), "drop-many", { i: "trash" })}` })}
</div>`;

const row = m => `<div role="option" tabindex="-1" class="mw-stage-entry cognia-row" data-id="${m.id}" aria-selected="false">
  <span class="cognia-lead" title="${esc(role(m))}">${icon(GLYPH[m.role])}<input type="checkbox" class="mw-check" tabindex="-1" aria-hidden="true"></span>
  <span class="cognia-name"><strong>${mark(m.t, S.q)}</strong>${m.edited ? `<small>${L("本机已改", "Edited here")}</small>` : ""}</span>
  <span class="plugin-stage-fact cognia-from">${esc(from(m))}</span><span class="plugin-stage-meta cognia-dom">${esc(S.domain && S.domain !== "none" ? "" : domain(m.dom))}</span><time>${when(m.when)}</time>
  ${S.q.trim() && hit(m, S.q) ? `<p class="cognia-hit">${mark(hit(m, S.q), S.q)}</p>` : ""}</div>`;

const kindOf = d => (d.mode === "query" ? L("回答", "Answer") : L("整理", "Summary"));
const cites = d => (d.refs.length ? L(`引用 ${d.refs.length} 份`, `cites ${d.refs.length}`) : L("没有附出处", "no sources"));
function draftRows() {
  const runs = S.runs.map(r => `<div class="mw-stage-entry cognia-row cognia-run" data-run="${r.id}">${renderStateRing({ state: r.error ? "failed" : "running", size: 14 })}<span class="cognia-name"><strong>${esc(r.t)}</strong></span><span class="cognia-run__say" role="status">${r.error ? esc(r.error) : esc(r.say)}</span>${r.error ? bt(L("改改再问", "Reword"), "reask", { v: r.id, sm: true }) + ib("x", L("收起", "Dismiss"), "stop", r.id, "mw-btn--sm") : bt(L("停止", "Stop"), "stop", { v: r.id, sm: true })}</div>`);
  const rows = S.drafts.map(d => `<button type="button" class="mw-stage-entry cognia-row ${d.fresh ? "is-fresh" : ""}" data-a="draft" data-v="${d.id}">${renderStateRing({ state: "answer", size: 14, label: L("等你审阅", "Waiting for you") })}<span class="cognia-name"><strong>${esc(d.t)}</strong></span><span class="plugin-stage-fact cognia-from">${kindOf(d)} · ${cites(d)}</span><span class="plugin-stage-meta cognia-dom">${esc(domain(d.dom))}</span><time>${when(d.when)}</time></button>`);
  return runs.length || rows.length ? `<h2 class="cognia-group">${L("草稿", "Drafts")}<span>${S.drafts.length || ""}</span></h2><div class="cognia-rows">${runs.join("")}${rows.join("")}</div><h2 class="cognia-group">${L("资料", "Materials")}</h2>` : "";
}
let refresh = () => {};
function paint() {
  if (S.view.k !== "list") return;
  const q = S.q.trim(), empty = !S.items.length, list = S.load === "ok" ? found() : [];
  $(".cognia-find").hidden = empty || S.load === "wait"; $(".cognia-list").toggleAttribute("data-empty", empty && !S.drafts.length && !S.runs.length);
  $("#ask").innerHTML = !q || empty ? "" : S.model ? `<button type="button" class="cognia-ask" data-a="ask">${icon("sparkles")}<span><strong>${L(`从${scope()}里找答案`, `Find the answer in ${scope()}`)}</strong><small>${L("AI 读相关的几份，起草一份带出处的回答", "AI reads the relevant ones and drafts an answer with sources")}</small></span><kbd class="mw-kbd">⌘↵</kbd></button>`
    : `<button type="button" class="cognia-ask" data-a="model">${icon("sparkles")}<span><strong>${L("提问要先配一个文字模型", "Asking needs a text model")}</strong><small>${L("搜索和阅读不受影响", "Search and reading work without one")}</small></span><em>${L("去设置", "Open settings")}</em></button>`;
  $("#drafts").innerHTML = q || S.load !== "ok" ? "" : draftRows();
  $("#rows").innerHTML = list.map(row).join(""); $("#rows").hidden = !list.length;
  $("#none").innerHTML = S.load === "wait" ? `<p class="mw-empty cognia-wait"><span class="mw-spinner">${renderStateRing({ state: "running", size: 16 })}</span>${L("正在读取资料…", "Reading your materials…")}</p>`
    : S.load === "fail" ? `<div class="mw-empty mw-empty--error" role="alert"><strong>${L("资料没有读出来", "Your materials could not be read")}</strong><p>${L("内容还在，再读一次试试。", "Nothing was lost. Try reading them again.")}</p>${bt(L("再读一次", "Try again"), "reload", { kind: "secondary" })}</div>`
    : empty ? `<div class="mw-empty cognia-first"><span class="mw-empty__mark">${icon("book")}</span><strong>${L("把已有的笔记带进来", "Bring in the notes you already have")}</strong><p>${L("把文件夹拖到这页，或点上面的「导入文件夹」。Obsidian、Notion、Logseq 等导出的 Markdown 都可以。", "Drop a folder on this page, or use Import folder above. Markdown exported from Obsidian, Notion, Logseq and others works.")}</p></div>`
    : list.length ? "" : `<div class="cognia-nothing"><strong>${q ? L("没有资料写到这几个字", "No material contains these words") : L("这里还没有资料", "Nothing here yet")}</strong><p>${q ? L("换个词，或者直接提问：AI 会按意思找，不只看字面。", "Try another word, or ask: AI looks for the meaning, not just the words.") : ""}</p>${S.domain || S.source ? bt(L("看全部资料", "Show all materials"), "clear", { kind: "secondary" }) : ""}</div>`;
  refresh();
}
function fillFilters() {
  const opt = (v, t, cur) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(t)}</option>`;
  $("#fd").innerHTML = opt("", L("全部领域", "All domains"), S.domain) + S.domains.map(d => opt(d.id, d.name, S.domain)).join("") + opt("none", L("未分类", "Uncategorized"), S.domain);
  $("#fs").innerHTML = opt("", L("全部来源", "All sources"), S.source) + S.sources.map(s => opt(s.id, s.name, S.source)).join("") + opt("manual", L("手动添加", "Added by hand"), S.source) + opt("knowledge", L("AI 整理", "Written by AI"), S.source);
}
const MAX = 5;
function picked(rows) {
  const bar = $(".mw-selection-bar"), n = rows.length, att = rows.some(r => item(r.dataset.id)?.role === "attachment"), over = n > MAX, b = $('[data-a="synth"]', bar);
  bar.hidden = !n; $(".cognia-list").toggleAttribute("data-picking", !!n); if (!n) { $(".cognia-pop")?.remove(); return; }
  $("[data-selection-count]", bar).innerHTML = L(`已选 ${n} 份`, `${n} selected`) + (over ? `<small>${L(`一次最多整理 ${MAX} 份`, `Summarize takes up to ${MAX}`)}</small>` : att ? `<small>${L("附件没有文字，不能整理", "Attachments have no text to summarize")}</small>` : "");
  b.disabled = over || att;
}
function showList() {
  S.view = { k: "list" }; $("#app").dataset.expanded = "false"; $("#app").innerHTML = listShell(); fillFilters();
  refresh = bindListboxSelection($("#rows"), { selected: S.picked, keyOf: r => r.dataset.id, checkbox: ".mw-check", onChange: picked, open: id => read(id) });
  const q = $("#q"); fit(q); q.addEventListener("input", () => { S.q = q.value; fit(q); paint(); });
  paint();
}
const fit = t => { t.style.height = "auto"; t.style.height = t.scrollHeight + 2 + "px"; };

/* ---------- 一份资料 ---------- */
const place = () => `<span class="cognia-place">${L("项目「门店改版」", "Project 门店改版")}</span>`;
const more = list => `<details class="plugin-stage-more"><summary class="mw-btn mw-btn--ghost mw-btn--icon-only" aria-label="${L("更多", "More")}" title="${L("更多", "More")}">${icon("more")}</summary><div class="plugin-stage-more-actions">${list.join("")}</div></details>`;
const bar = (title, right) => `<header class="plugin-stage-detail-bar"><button type="button" class="plugin-stage-back" data-a="back" aria-label="${L("返回", "Back")}" title="${L("返回", "Back")}">${icon("chevron-right")}</button><div class="plugin-stage-about"><h1>${title}</h1>${place()}</div>${right}</header>`;
const rail = groups => { const g = groups.filter(([, rows]) => rows.length); return g.length ? `<aside class="cognia-rail">${g.map(([t, rows]) => `<section><h2>${t}</h2>${rows.join("")}</section>`).join("")}</aside>` : ""; };
const rlink = (m, n = "") => `<button type="button" class="cognia-rel" data-a="open" data-v="${m.id}">${n}<span>${esc(m.t)}</span></button>`;
const srcs = refs => refs.map((r, i) => { const now = item(r.id)?.rev; return `<button type="button" class="cognia-rel" data-a="old" data-v="${r.id}@${r.rev}" data-n="${i + 1}"><b>${i + 1}</b><span>${esc(r.t)}<small>${L(`第 ${r.rev} 版`, `Version ${r.rev}`)}${now > r.rev ? L(" · 后来改过", " · changed since") : ""}</small></span></button>`; });
const links = m => [...m.body.matchAll(/\[\[([^\]]+)\]\]/g)].map(x => linkTo(x[1])).filter(Boolean);
const meta = parts => `<p class="cognia-meta">${parts.filter(Boolean).map(p => `<span>${p}</span>`).join("<i>·</i>")}</p>`;
function read(id, rev) {
  const m = item(id); if (!m) return; const old = rev && rev < m.rev, body = old ? OLD[`${id}@${rev}`] ?? m.body : m.body, att = m.role === "attachment"; S.view = { k: "read", id, rev };
  const actions = old ? "" : `${att ? "" : bt(L("编辑", "Edit"), "edit", { v: id })}${more([att ? "" : bt(L("整理成知识", "Summarize"), "synth-one", { i: "sparkles", v: id }), bt(L("下载原文件", "Download original"), "toast", { i: "download", v: L("会下载原文件", "Downloads the original file") }), att ? "" : bt(L("看 Markdown 原文", "View Markdown source"), "raw", { i: "code" }), bt(L("移出资料库", "Remove from library"), "drop", { i: "trash", v: id, x: "data-stage-danger" })])}`;
  stage(`${bar(esc(m.t), actions)}<div class="cognia-reading"><article class="cognia-page">
    ${old ? `<div class="cognia-old" role="status">${icon("history")}<span>${L(`这是当时引用的第 ${rev} 版，后来改过。`, `This is version ${rev}, as it was cited. It has changed since.`)}</span>${bt(L("看现在的", "View current"), "open", { v: id, sm: true })}</div>` : ""}
    <h1>${esc(m.t)}</h1>${meta([att || m.src === "manual" || m.src === "knowledge" ? esc(from(m)) : `<span title="${esc(from(m) + " › " + m.file)}">${esc(from(m))}</span>`, esc(domain(m.dom)) || L("未分类", "Uncategorized"), when(m.when), m.rev > 1 ? L(`第 ${old ? rev : m.rev} 版`, `Version ${old ? rev : m.rev}`) : "", m.edited ? L("本机改过，重新导入时保留", "Edited here, kept when you import again") : "", ...m.tags.map(t => "#" + esc(t))])}
    ${att ? `<div class="cognia-file"><span>${icon("paperclip")}</span><div><strong>${esc(m.file)}</strong><small>${m.size} · ${L("里面的文字不会被搜到，也不能拿来提问", "Its text cannot be searched or asked about")}</small></div>${bt(L("下载", "Download"), "toast", { kind: "secondary", i: "download", v: L("会下载原文件", "Downloads the original file") })}</div>` : `<div class="cognia-body">${prose(body, m.refs)}</div>`}
  </article>${old ? "" : rail([[L("出处", "Sources"), srcs(m.refs ?? [])], [L("提到了", "Mentions"), links(m).map(x => rlink(x))], [L("被这些提到", "Mentioned in"), S.items.filter(x => x.id !== id && links(x).some(l => l.id === id)).map(x => rlink(x))]])}</div>`);
}
function stage(html) { $("#app").dataset.expanded = "true"; $("#app").innerHTML = `<section class="plugin-stage-workspace cognia-workspace">${html}</section>`; }

function draft(id) {
  const d = S.drafts.find(x => x.id === id); if (!d) return; d.fresh = false; S.view = { k: "draft", id };
  stage(`${bar(L("草稿", "Draft"), `${bt(L("丢弃", "Discard"), "discard", { v: id })}${bt(L("存进资料库", "Save to library"), "save-draft", { kind: "primary", v: id })}`)}<div class="cognia-reading"><article class="cognia-page">
    <h1>${esc(d.t)}</h1>${meta([L("AI 起草，等你核对", "Drafted by AI, for you to check"), kindOf(d), domain(d.dom) ? L(`存进「${esc(domain(d.dom))}」`, `Saves to “${esc(domain(d.dom))}”`) : L("存进未分类", "Saves as uncategorized"), when(d.when)])}
    ${d.refs.length ? "" : `<div class="cognia-old is-wait" role="status">${icon("alert")}<span>${L("这份没有附出处，看不出哪句话来自哪份资料。保存前请核对。", "This draft cites nothing, so you cannot tell which material a line came from. Check it before saving.")}</span></div>`}
    <div class="cognia-body">${prose(d.body, d.refs)}</div></article>${rail([[L("出处", "Sources"), srcs(d.refs)]])}</div>`);
}

/* ---------- 写和改：就在这张纸上 ---------- */
function edit(id) {
  const m = id ? item(id) : { t: "", body: "", dom: S.domain === "none" ? "" : S.domain, rev: 0 }; S.view = { k: "edit", id, was: id ? m.t + m.body + m.dom : "" };
  stage(`${bar(id ? L("编辑", "Edit") : L("新资料", "New material"), `${bt(L("取消", "Cancel"), "back")}${bt(id ? L("存为新版本", "Save new version") : L("保存", "Save"), "save", { kind: "primary", v: id ?? "", x: id ? "disabled" : "disabled" })}`)}
    <div class="cognia-reading"><article class="cognia-page cognia-edit"><textarea class="mw-textarea cognia-title" id="et" rows="1" placeholder="${L("标题", "Title")}" aria-label="${L("标题", "Title")}">${esc(m.t)}</textarea>
      <p class="cognia-meta"><label>${L("放进", "In")}<select class="mw-select" id="ed"><option value="">${L("未分类", "Uncategorized")}</option>${S.domains.map(d => `<option value="${d.id}" ${d.id === m.dom ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>${m.src && !["manual", "knowledge"].includes(m.src) ? `<span>${L("改过以后，重新导入时保留你的这一版", "Once edited, importing again keeps your version")}</span>` : ""}</p>
      <textarea class="mw-textarea cognia-text" id="eb" placeholder="${L("写点什么，或粘贴进来。支持 Markdown，用 [[标题]] 链到别的资料。", "Write, or paste it in. Markdown works, and [[title]] links to another material.")}" aria-label="${L("正文", "Text")}">${esc(m.body)}</textarea></article></div>`);
  const t = $("#et"), b = $("#eb"), save = $('[data-a="save"]'), sync = () => { fit(t); fit(b); save.disabled = !t.value.trim() || t.value + b.value + $("#ed").value === S.view.was; };
  [t, b, $("#ed")].forEach(x => { x.addEventListener("input", sync); x.addEventListener("change", sync); }); sync(); (id ? b : t).focus({ preventScroll: true }); if (id) b.setSelectionRange(0, 0);
}
const dirty = () => S.view.k === "edit" && !$('[data-a="save"]')?.disabled;

/* ---------- 弹窗 ---------- */
function dialog(html, cls = "") {
  const d = $("#dlg"); d.className = "mw-dialog mw-dialog--form cognia-dialog " + cls; d.innerHTML = `<form class="mw-form" method="dialog">${html}</form>`; d.tabIndex = -1; if (!d.open) d.showModal(); if (!$("[autofocus]", d)) d.focus(); parent.postMessage({ dim: true }, "*");
}
const shut = () => { $("#dlg").close(); };
const head = (t, p = "") => `<header class="mw-form__header"><div><h2>${t}</h2>${p ? `<p>${p}</p>` : ""}</div></header>`;
function confirm(title, body, label, run) {
  dialog(`${head(title, body)}<footer class="mw-form__footer">${bt(L("取消", "Cancel"), "shut", { kind: "secondary" })}${bt(label, "yes", { kind: "danger" })}</footer>`, "cognia-confirm"); confirm.run = run;
}
const imp = { drop: false, as: "update" };
function importPick() {
  dialog(`${head(L("导入文件夹", "Import a folder"))}<div class="mw-form__body">
    <div class="cognia-drop" data-dropzone>${icon("folder")}<strong>${L("把文件夹拖到这里", "Drop a folder here")}</strong>${bt(L("选择文件夹", "Choose folder"), "chosen", { kind: "primary" })}<small>${L("只复制内容，不会动原来的文件夹", "Copies the content. Your folder is never changed")}</small></div>
    <div class="cognia-opts"><label>${L("放进领域", "Put in domain")}<select class="mw-select" id="id"><option>${L("未分类", "Uncategorized")}</option>${S.domains.map(d => `<option>${esc(d.name)}</option>`).join("")}</select></label></div>
    <details class="mw-collapsible"><summary>${L("从 Notion、Logseq、Joplin 等导入", "From Notion, Logseq, Joplin and others")}</summary><div class="mw-collapsible__body"><p>${L("Notion：导出 Markdown and CSV 再解压。Joplin：导出 Markdown + Front Matter。Obsidian、Logseq：直接选笔记所在的文件夹。思源、Bear、Apple Notes：先导出 Markdown。", "Notion: export Markdown and CSV, then unzip. Joplin: export Markdown + Front Matter. Obsidian, Logseq: choose the folder your notes are in. SiYuan, Bear, Apple Notes: export Markdown first.")}</p><p>${L("一次最多 1000 个文件、共 32 MB；单份文字 2 MB，附件 8 MB。", "Up to 1,000 files and 32 MB at a time; 2 MB per text, 8 MB per attachment.")}</p><label class="mw-check-row"><input type="checkbox" class="mw-check"><span>${L("这是 LLM Wiki，按它的 wiki、index、log 区分", "This is an LLM Wiki. Tell its wiki, index and log apart")}</span></label></div></details>
  </div><footer class="mw-form__footer">${bt(L("取消", "Cancel"), "shut")}</footer>`);
}
const PST = () => ({ new: L("新增", "New"), update: L("更新", "Update"), kept: L("保留你的修改", "Your edit kept"), skip: L("跳过", "Skipped"), same: L("没有变化", "Unchanged") });
const WHY = k => ({ type: L("这种文件还不支持", "File type not supported"), size: L("超过 8 MB", "Over 8 MB"), hidden: L("隐藏文件", "Hidden file") })[k];
const N = { new: 4, update: 2, kept: 1, skip: 3, same: 3 };
const table = only => `<div class="cognia-files" role="list">${PREVIEW.filter(([, s]) => !only || s === only).sort((a, b) => Object.keys(N).indexOf(a[1]) - Object.keys(N).indexOf(b[1])).map(([p, s, why]) => `<div role="listitem" data-s="${s}"><span title="${esc(p)}">${esc(p)}</span><em>${PST()[s]}${why ? ` · ${WHY(why)}` : ""}</em></div>`).join("")}</div>`;
const counts = cur => `<div class="cognia-counts" role="group" aria-label="${L("按结果看", "Filter by result")}">${[["", L("全部", "All"), 13], ...Object.entries(N).map(([k, n]) => [k, PST()[k], n])].map(([k, t, n]) => `<button type="button" data-a="pf" data-v="${k}" aria-pressed="${k === cur}">${t}<span>${n}</span></button>`).join("")}</div>`;
let wait;
const folder = () => (imp.drop ? "访谈整理" : "门店笔记");
function importRead() {
  dialog(`${head(L(`导入「${folder()}」`, `Import ${folder()}`))}<div class="mw-form__body"><p class="cognia-busy">${renderStateRing({ state: "running", size: 16 })}${L("正在读这个文件夹，还没有写入任何东西…", "Reading the folder. Nothing has been written yet…")}</p></div><footer class="mw-form__footer">${bt(L("取消", "Cancel"), "shut", { kind: "secondary" })}</footer>`);
  clearTimeout(wait); wait = setTimeout(() => importShow(""), 1300);
}
function importShow(cur) {
  const same = imp.drop ? `<div class="cognia-same"><span>${L("以前拖进来过同名的文件夹", "You dropped a folder with this name before")}</span><span class="mw-toggle-group" role="group">${[["update", L("更新它", "Update it")], ["new", L("算作新的", "Add as new")]].map(([k, t]) => `<button type="button" class="mw-toggle ${k === imp.as ? "is-current" : ""}" data-a="as" data-v="${k}" aria-pressed="${k === imp.as}">${t}</button>`).join("")}</span></div>` : "";
  dialog(`${head(L(`导入「${folder()}」`, `Import ${folder()}`), imp.drop ? "" : L("这个文件夹导入过，这次会更新原来那一份。旧版本都留着。", "You imported this folder before, so it will be updated. Earlier versions are kept."))}<div class="mw-form__body">${same}${counts(cur)}${table(cur)}</div><footer class="mw-form__footer">${bt(L("换个文件夹", "Another folder"), "import", { kind: "secondary" })}${bt(L("取消", "Cancel"), "shut")}${bt(L("导入 6 份", "Import 6"), "commit", { kind: "primary", x: "autofocus" })}</footer>`, "is-wide");
}
function importDone() {
  if (!S.items.length) { S.items = clone(MATERIALS); }
  for (const [t, dir] of [["骑手等候区", "动线"], ["招牌报备流程", "规范"], ["12-19 现场会", "会议"]]) if (!linkTo(t)) S.items.unshift({ id: "n" + t, t, src: "s1", dir, file: t + ".md", dom: "d1", when: L("刚刚", "now"), body: "刚导入的内容。", role: "material", rev: 1, tags: [], fresh: true });
  dialog(`${head(L("导入好了", "Import finished"), L("新增 4 份，更新 2 份。你改过的 1 份没有动，跳过 3 份。", "4 added, 2 updated. The 1 you edited was left alone, 3 skipped."))}<div class="mw-form__body">${table("skip")}</div><footer class="mw-form__footer">${bt(L("完成", "Done"), "shut", { kind: "secondary" })}${bt(L("看这个来源的资料", "View this source"), "see-source", { kind: "primary" })}</footer>`, "is-wide");
}
function manage(focus) {
  const line = (k, x, cap, acts) => `<div class="cognia-mrow"><input class="mw-input" value="${esc(x.name)}" data-rename="${k}:${x.id}" aria-label="${L("名称", "Name")}">${cap ? `<small title="${esc(cap)}">${esc(cap)}</small>` : ""}${acts}</div>`;
  dialog(`${head(L("领域与来源", "Domains and sources"))}<div class="mw-form__body cognia-manage"><section><h3>${L("领域", "Domains")}</h3>${S.domains.map(d => line("d", d, "", ib("trash", L("删除领域", "Delete domain"), "del-domain", d.id, "mw-btn--sm"))).join("")}<div class="cognia-mrow is-new">${icon("plus")}<input class="mw-input" id="newd" placeholder="${L("加一个领域", "Add a domain")}" aria-label="${L("加一个领域", "Add a domain")}"></div></section>
    <section><h3>${L("导入的来源", "Imported sources")}</h3>${S.sources.map(s => line("s", s, s.place || L("拖进来的文件夹", "Dropped folder"), ib("trash", L("删除来源", "Delete source"), "del-source", s.id, "mw-btn--sm"))).join("") || `<p class="cognia-low">${L("还没有导入过", "Nothing imported yet")}</p>`}</section></div><footer class="mw-form__footer">${bt(L("完成", "Done"), "shut")}</footer>`);
  if (focus) $("#newd").focus();
}

/* ---------- 提问和整理 ---------- */
let runId = 0;
function start(t, kind, after) {
  const r = { id: "r" + ++runId, t, kind, say: kind === "query" ? L("正在找相关的资料…", "Looking for relevant materials…") : L("正在读选中的资料…", "Reading the selected materials…") }; S.runs.unshift(r);
  r.timer = setTimeout(() => { if (!S.runs.includes(r)) return; S.runs = S.runs.filter(x => x !== r); S.drafts.forEach(d => (d.fresh = false)); S.drafts.unshift({ id: "d" + r.id, when: L("刚刚", "now"), fresh: true, ...after() }); paint(); }, 4200);
}
function ask() {
  const t = S.q.trim(); if (!t) return; if (!S.model) return toast(L("会打开模型设置，配好后回到这里", "Opens model settings, then brings you back here"));
  start(t, "query", () => ({ ...clone(ANSWER), dom: S.domain || "d1" })); S.q = ""; const q = $("#q"); q.value = ""; fit(q); q.focus(); paint();
}
function synth(ids, at) {
  $(".cognia-pop")?.remove(); if (!S.model) return toast(L("整理要先配一个文字模型，会打开模型设置", "Summarizing needs a text model. Opens model settings"));
  const p = document.createElement("div"); p.className = "mw-popover cognia-pop"; p.setAttribute("role", "dialog"); p.setAttribute("aria-label", L("整理成知识", "Summarize"));
  p.innerHTML = `<label for="sy">${L("想往哪个方向整理？", "What should it focus on?")}</label><textarea class="mw-textarea" id="sy" rows="2" placeholder="${L("可以不填", "Optional")}"></textarea><div><small>${L("得到一份草稿，你看过才存", "You get a draft to review first")}</small>${bt(L("开始整理", "Start"), "synth-go", { kind: "primary", sm: true })}</div>`;
  at.append(p); synth.ids = ids; $("#sy").focus();
}
function toast(t) { $(".mw-toast")?.remove(); const x = document.createElement("div"); x.className = "mw-toast"; x.setAttribute("role", "status"); x.innerHTML = `<span>${esc(t)}</span>`; document.body.append(x); clearTimeout(toast.t); toast.t = setTimeout(() => x.remove(), 2600); }

/* ---------- 动作 ---------- */
const leave = run => { if (dirty()) confirm(L("放弃没保存的修改？", "Discard your unsaved changes?"), L("刚才写的内容不会留下。", "What you just wrote will not be kept."), L("放弃修改", "Discard changes"), run); else run(); };
const goBack = () => { const b = S.back; S.back = null; if (S.view.k === "edit" && S.view.id) return read(S.view.id); if (b?.k === "draft") return draft(b.id); if (b?.k === "read") return read(b.id, b.rev); showList(); };
const A = {
  import: importPick, chosen() { imp.drop = false; importRead(); }, as(v) { imp.as = v; importShow(""); }, pf: importShow, commit() { const b = $('[data-a="commit"]'); b.disabled = true; b.innerHTML = `${renderStateRing({ state: "running", size: 14 })}<span>${L("正在导入…", "Importing…")}</span>`; setTimeout(importDone, 900); },
  "see-source"() { shut(); S.source = "s1"; S.q = ""; S.domain = ""; showList(); }, shut, yes() { const run = confirm.run; shut(); run?.(); },
  manage: () => manage(), write: () => edit(), help: () => toast(L("帮助由平台统一打开，这里不改", "Help is opened by the platform and stays as it is")), toast,
  ask, model: () => toast(L("会打开模型设置，配好后回到这里", "Opens model settings, then brings you back here")), clear() { S.domain = S.source = ""; showList(); },
  stop(v) { S.runs = S.runs.filter(r => r.id !== v); paint(); }, reask(v) { const r = S.runs.find(x => x.id === v); S.runs = S.runs.filter(x => x !== r); S.q = r.t; showList(); $("#q").focus(); },
  reload() { S.load = "wait"; paint(); setTimeout(() => { S.load = "ok"; showList(); }, 700); },
  open: v => leave(() => { if (S.view.k !== "list" && S.view.id !== v) S.back = S.view; read(v); }), old(v) { const [id, rev] = v.split("@"); S.back = S.view; read(id, +rev); },
  back: () => leave(goBack), draft, edit: v => edit(v),
  save(v) { const t = $("#et").value.trim(), body = $("#eb").value, dom = $("#ed").value; let m = v && item(v); if (m) Object.assign(m, { t, body, dom, rev: m.rev + 1, when: L("刚刚", "now"), edited: !["manual", "knowledge"].includes(m.src) }); else { m = { id: "w" + Date.now(), t, body, dom, src: "manual", dir: "", role: "material", rev: 1, tags: [], when: L("刚刚", "now"), file: "" }; S.items.unshift(m); } S.view = { k: "read" }; read(m.id); },
  "save-draft"(v) { const d = S.drafts.find(x => x.id === v); S.drafts = S.drafts.filter(x => x !== d); const m = { id: "k" + v, t: d.t, body: d.body, dom: d.dom, refs: d.refs, src: "knowledge", dir: "", role: "wiki", rev: 1, tags: [], when: L("刚刚", "now"), file: "" }; S.items.unshift(m); S.back = null; read(m.id); toast(domain(d.dom) ? L(`已存进「${domain(d.dom)}」`, `Saved to “${domain(d.dom)}”`) : L("已存进资料库", "Saved to your library")); },
  discard: v => confirm(L("丢弃这份草稿？", "Discard this draft?"), L("丢弃后找不回来。它引用的资料不受影响。", "It cannot be recovered. The materials it cites are not affected."), L("丢弃草稿", "Discard draft"), () => { S.drafts = S.drafts.filter(d => d.id !== v); S.back = null; showList(); }),
  drop: v => confirm(L("把这份资料移出资料库？", "Remove this material from the library?"), L("引用过它的回答仍能看到当时那一版。", "Answers that cite it can still show the version they used."), L("移出", "Remove"), () => { S.items = S.items.filter(x => x.id !== v); S.back = null; showList(); }),
  "drop-many"() { const ids = new Set(S.picked); confirm(L(`把这 ${ids.size} 份移出资料库？`, `Remove these ${ids.size} from the library?`), L("引用过它们的回答仍能看到当时那一版。", "Answers that cite them can still show the version they used."), L(`移出 ${ids.size} 份`, `Remove ${ids.size}`), () => { S.items = S.items.filter(x => !ids.has(x.id)); S.picked.clear(); showList(); }); },
  synth: (_, el) => synth([...S.picked], el.closest(".mw-selection-bar")), "synth-one": v => { $(".plugin-stage-more").open = false; synth([v], $(".plugin-stage-more").parentElement); },
  "synth-go"() { const ids = synth.ids, dir = $("#sy").value.trim(), ms = ids.map(item), doms = new Set(ms.map(m => m.dom)); $(".cognia-pop").remove(); S.picked.clear(); start(dir || ms.map(m => m.t).join("、"), "synthesize", () => ({ ...clone(SYNTH), t: dir || SYNTH.t, dom: doms.size === 1 ? ms[0].dom : "", refs: ms.slice(0, 2).map(m => ({ id: m.id, t: m.t, rev: m.rev })) })); showList(); $(".cognia-list").scrollTop = 0; },
  raw: () => { $(".plugin-stage-more").open = false; const b = $(".cognia-body"), m = item(S.view.id); b.classList.toggle("is-raw"); b.innerHTML = b.classList.contains("is-raw") ? `<pre>${esc(`# ${m.t}\n\n${m.body}`)}</pre>` : prose(m.body, m.refs); },
  "del-domain": v => confirm(L(`删除领域「${domain(v)}」？`, `Delete the domain “${domain(v)}”?`), L("里面的资料会移到「未分类」，不会删除。", "Its materials move to Uncategorized. None are deleted."), L("删除领域", "Delete domain"), () => { S.domains = S.domains.filter(d => d.id !== v); S.items.forEach(m => { if (m.dom === v) m.dom = ""; }); if (S.domain === v) S.domain = ""; showList(); manage(); }),
  "del-source": v => { const s = S.sources.find(x => x.id === v); confirm(L(`删除来源「${s.name}」和它的资料？`, `Delete “${s.name}” and its materials?`), L("原来的文件夹不受影响。引用过的版本仍能看到。", "Your folder is not affected. Versions already cited can still be read."), L("删除来源", "Delete source"), () => { S.sources = S.sources.filter(x => x !== s); S.items = S.items.filter(m => m.src !== v); if (S.source === v) S.source = ""; showList(); manage(); }); },
};
document.addEventListener("click", e => {
  const clr = e.target.closest("[data-selection-clear]"); if (clr) { S.picked.clear(); refresh(); return; }
  const b = e.target.closest("[data-a]"); if (!b) { if (!e.target.closest(".cognia-pop")) $(".cognia-pop")?.remove(); $$(".plugin-stage-more[open]").forEach(d => { if (!d.contains(e.target)) d.open = false; }); return; }
  e.preventDefault(); A[b.dataset.a]?.(b.dataset.v, b);
});
document.addEventListener("keydown", e => {
  if (e.isComposing) return;
  if (e.target.id === "q") { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); ask(); } else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#rows [role=option]")?.focus(); } else if (e.key === "Escape" && S.q) { e.preventDefault(); S.q = e.target.value = ""; fit(e.target); paint(); } return; }
  if (e.target.id === "newd" && e.key === "Enter") { e.preventDefault(); const n = e.target.value.trim(); if (n) { S.domains.push({ id: "d" + Date.now(), name: n }); fillFilters(); manage(true); } return; }
  if (e.target.dataset?.rename && e.key === "Enter") { e.preventDefault(); e.target.blur(); return; }
  if (e.key === "s" && (e.metaKey || e.ctrlKey) && S.view.k === "edit") { e.preventDefault(); if (dirty()) A.save(S.view.id ?? ""); return; }
  if (e.key !== "Escape" || $("#dlg").open) return;
  if ($(".cognia-pop")) return $(".cognia-pop").remove(); if (S.picked.size) { S.picked.clear(); return refresh(); } if (S.view.k !== "list") leave(goBack);
});
document.addEventListener("change", e => {
  if (e.target.id === "fd") { S.domain = e.target.value; S.picked.clear(); paint(); } if (e.target.id === "fs") { S.source = e.target.value; S.picked.clear(); paint(); }
  const r = e.target.dataset?.rename; if (r) { const [k, id] = r.split(":"), x = (k === "d" ? S.domains : S.sources).find(y => y.id === id), n = e.target.value.trim(); if (n) x.name = n; else e.target.value = x.name; fillFilters(); paint(); }
});
/* 指到正文里的编号，旁边那一条出处跟着亮 */
const lit = (e, on) => { const n = e.target.closest?.("[data-n]")?.dataset.n; if (n) $$(`[data-n="${n}"]`).forEach(x => x.classList.toggle("is-lit", on)); };
document.addEventListener("mouseover", e => lit(e, true)); document.addEventListener("mouseout", e => lit(e, false));
/* 拖文件夹进来：整页都能接 */
let drag = 0; const files = e => [...(e.dataTransfer?.types ?? [])].includes("Files");
document.addEventListener("dragenter", e => { if (!files(e)) return; e.preventDefault(); drag++; document.body.classList.add("is-dropping"); });
document.addEventListener("dragleave", e => { if (files(e) && --drag <= 0) { drag = 0; document.body.classList.remove("is-dropping"); } });
document.addEventListener("dragover", e => { if (files(e)) e.preventDefault(); });
document.addEventListener("drop", e => { if (!files(e)) return; e.preventDefault(); drag = 0; document.body.classList.remove("is-dropping"); imp.drop = true; importRead(); });

/* ---------- 从外面的控制条来 ---------- */
const SCENES = {
  list: () => showList(), search: () => { S.q = "外带"; showList(); }, nohit: () => { S.q = "取餐台前能不能放椅子"; showList(); },
  asking: () => { S.q = "外带取餐口要留多宽？"; showList(); ask(); }, failed: () => { S.runs = [{ id: "r0", t: "地下室能不能改成仓库？", error: L("资料里没有写到。换个说法，或先导入相关的。", "Nothing in your materials covers this. Reword it, or import more.") }]; showList(); },
  draft: () => { S.drafts.unshift({ id: "dx", when: L("刚刚", "now"), ...clone(ANSWER) }); showList(); draft("dx"); }, uncited: () => { showList(); draft("a2"); },
  read: () => { showList(); read("m1"); }, wiki: () => { showList(); read("m4"); }, old: () => { showList(); draft("a1"); A.old("m2@2"); }, file: () => { showList(); read("m7"); },
  edit: () => { showList(); edit("m1"); }, write: () => { showList(); edit(); }, pick: () => { S.picked = new Set(["m1", "m2", "m3"]); showList(); }, synth: () => { S.picked = new Set(["m1", "m2", "m3"]); showList(); A.synth("", $('[data-a="synth"]')); },
  import: () => { showList(); importPick(); }, preview: () => { imp.drop = false; showList(); importShow(""); }, dropped: () => { imp.drop = true; showList(); importShow(""); }, done: () => { showList(); importDone(); }, manage: () => { showList(); manage(); },
  first: () => { S.items = []; S.drafts = []; S.sources = []; S.domains = []; showList(); }, nomodel: () => { S.model = false; S.q = "外带"; showList(); }, unread: () => { S.load = "fail"; showList(); },
};
function go(scene) { clearTimeout(wait); if ($("#dlg").open) $("#dlg").close(); S = fresh(); (SCENES[scene] ?? SCENES.list)(); }
$("#dlg").addEventListener("close", () => { if ($("#dlg").open) return; clearTimeout(wait); parent.postMessage({ dim: false }, "*"); });
let cur = "list";
addEventListener("message", e => {
  const d = e.data; if (!d || d.to !== "page") return;
  if (d.theme) root.dataset.resolvedTheme = d.theme; if (d.insets) root.style.setProperty("--mw-page-insets", d.insets);
  if (d.lang && d.lang !== lang) { lang = d.lang; root.lang = lang === "zh" ? "zh-CN" : "en"; $("#app").style.setProperty("--stage-desc", `"${L("搜得到、也问得出的资料库。", "Search your notes, or ask them.")}"`); if (!d.scene) d.scene = cur; }
  if (d.scene) { cur = d.scene; go(cur); } requestAnimationFrame(() => $$("#q,#et,#eb").forEach(fit));
});
$("#app").style.setProperty("--stage-title", '"Cognia"'); $("#app").style.setProperty("--stage-desc", `"${L("搜得到、也问得出的资料库。", "Search your notes, or ask them.")}"`);
go("list"); parent.postMessage({ ready: true }, "*");
