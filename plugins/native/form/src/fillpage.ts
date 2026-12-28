import { spreadsheetCell } from "@molis-ai/molis-work-plugin-sdk";
import { NO_FAVICON_LINK, activeUiIntlLocale, activeUiLocale, escapeHtml as esc, safeJsonScriptLiteral as scriptJson, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { answerColumn } from "./pagination.js";
import { questionContent, type FormRecord, type FormSubmissionRecord } from "./contract.js";

/** One word in the exporter's language, falling back to `fallback` (or the key itself, which names it in every language). */
const localized = (key: string, fallback = key): string => tryUiText(key) ?? fallback;

/** What an exported fill page writes and `form.answers.import` reads back. */
export const FORM_ANSWER_FORMAT = "molis.form.answer.v1";

function resolveFillHtmlLang(locale?: string): string {
  const explicit = locale?.trim();
  return explicit || activeUiIntlLocale() || activeUiLocale() || "";
}

function exportFilename(title: string, suffixKey: string, fallbackSuffix: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_").trim() || localized("form.page.title", "问卷");
  return [...base].slice(0, 80).join("") + localized(suffixKey, fallbackSuffix);
}

/**
 * One self-contained HTML file someone else opens in their own browser: they fill the form and the page saves an
 * answer file for them to send back. Nothing is uploaded anywhere; the owner imports the files into Results
 * (specs/archive/work-placement §6: forms are shared without a hosted collector).
 */
export function formFillPageHtml(form: FormRecord, locale?: string): string {
  const displayTitle = form.title || localized("form.untitled");
  const data = { format: FORM_ANSWER_FORMAT, form_id: form.id, form_version: form.version, title: displayTitle, description: form.description, questions: form.questions.map(questionContent) };
  const initialLang = resolveFillHtmlLang(locale);
  // The page speaks the language of the person who exports it, in Form's own words; the page's script reads the same words.
  const words = {
    title: localized("form.page.title"), untitled: localized("form.fillpage.untitled"), required: localized("form.fillpage.required"), missing: data.questions.map(({ title }) => tryUiText("form.fill.missing-required-title", { title }) ?? title),
    file: localized("form.fillpage.file"), go: localized("form.fillpage.go"), h: localized("form.fillpage.hint"), okt: localized("form.fillpage.ok-title"),
    okd: localized("form.fillpage.ok-text"), redownload: localized("form.fillpage.redownload"), again: localized("form.fillpage.again"), foot: localized("form.fillpage.foot"),
  };
  return `<!doctype html>
<html${initialLang ? ` lang="${esc(initialLang)}"` : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${NO_FAVICON_LINK}
<title>${esc(displayTitle)}</title>
<style>
:root{color-scheme:light dark;--ink:#1d1e22;--muted:#63666e;--line:#d9dce1;--paper:#fff;--page:#f6f6f7;--action:#1d1e22;--action-ink:#fff;--red:#b3362b}
@media (prefers-color-scheme:dark){:root{--ink:#f2f3f5;--muted:#9a9ea6;--line:#34363c;--paper:#1b1c20;--page:#0f1012;--action:#f2f3f5;--action-ink:#1b1c20;--red:#f08a80}}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Hiragino Sans","PingFang SC","Yu Gothic UI","Noto Sans SC","Microsoft YaHei",system-ui,sans-serif}
:lang(ja) body{font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic UI","Meiryo","Noto Sans JP",system-ui,sans-serif}
main{max-width:640px;margin:32px auto;padding:0 16px}.sheet{background:var(--paper);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{font-size:22px;margin:0 0 6px}.lede,.hint{color:var(--muted);margin:0 0 18px}.q{margin:0 0 20px}.q>:first-child{display:block;font-weight:600;margin-bottom:8px}h1,.lede,.q>:first-child,.opts label{overflow-wrap:anywhere;min-width:0}
.opts{display:grid;gap:6px}.opts label{display:flex;gap:8px;align-items:center}input[type=text],input[type=date],select,textarea{width:100%;font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px;padding:8px 10px}
.opts input{accent-color:var(--action)}.rating{display:flex;gap:14px}.req{color:var(--red)}button{font:inherit;border:0;border-radius:8px;padding:10px 18px;background:var(--action);color:var(--action-ink);cursor:pointer}:is(button,input,select):focus-visible{outline:2px solid var(--ink);outline-offset:2px}
h1,.lede,.q>:first-child,.opts label{white-space:pre-wrap}
.error{color:var(--red);min-height:1.4em}.done{display:none}.done.on{display:block}.done a{display:block;color:var(--ink);margin-top:16px}.foot{margin-top:16px;font-size:12px;color:var(--muted)}
</style></head>
<body><main><div class="sheet"><form id="f" novalidate><h1 id="t"></h1><p class="lede" id="d"></p><div id="qs"></div><p class="error" id="e" role="alert"></p><button type="submit" id="go">${esc(words.go)}</button>
<p class="hint" id="h">${esc(words.h)}</p></form>
<div class="done" id="ok"><h1 id="okt">${esc(words.okt)}</h1><p class="lede" id="okd">${esc(words.okd)}</p><button type="button" id="again">${esc(words.again)}</button></div></div>
<p class="foot" id="foot">${esc(words.foot)}</p></main>
<script id="form-data" type="application/json">${scriptJson(data)}</script>
<script>
(function(){
  var data = JSON.parse(document.getElementById("form-data").textContent);
  var words = ${scriptJson(words)};
  var say = function(key){ return words[key]; };
  var form = document.getElementById("f"), qs = document.getElementById("qs"), error = document.getElementById("e");
  document.getElementById("t").textContent = data.title || say("title");
  document.getElementById("d").textContent = data.description || "";
  var el = function(tag, text){ var node = document.createElement(tag); if (text) node.textContent = text; return node; };
  data.questions.forEach(function(q, index){
    var box = el("div"); box.className = "q"; box.dataset.id = q.id; box.dataset.type = q.type; box.dataset.required = q.required ? "1" : "";
    var label = el(q.type === "singleChoice" || q.type === "multiChoice" || q.type === "rating" ? "span" : "label", q.title || say("untitled")); label.id = "question-" + index; box.setAttribute("role", q.type === "singleChoice" || q.type === "rating" ? "radiogroup" : "group"); box.setAttribute("aria-labelledby", label.id); if (box.getAttribute("role") === "radiogroup") box.setAttribute("aria-required", String(q.required));
    if (q.required) { var star = el("b", " " + say("required")); star.className = "req"; label.appendChild(star); } box.appendChild(label);
    if (q.type === "singleChoice" || q.type === "multiChoice") {
      var opts = el("div"); opts.className = "opts";
      (q.options || []).forEach(function(o){ var l = el("label"); var i = el("input"); i.type = q.type === "multiChoice" ? "checkbox" : "radio"; i.name = q.id; i.value = o.label; l.appendChild(i); l.appendChild(document.createTextNode(o.label)); opts.appendChild(l); });
      box.appendChild(opts);
    } else if (q.type === "dropdown") {
      var s = el("select"); s.name = q.id; s.appendChild(new Option("", "")); (q.options || []).forEach(function(o){ s.appendChild(new Option(o.label, o.label)); }); box.appendChild(s);
    } else if (q.type === "rating") {
      var r = el("div"); r.className = "opts rating"; for (var n = 1; n <= 5; n++) { var l2 = el("label"); var i2 = el("input"); i2.type = "radio"; i2.name = q.id; i2.value = String(n); l2.appendChild(i2); l2.appendChild(document.createTextNode(String(n))); r.appendChild(l2); } box.appendChild(r);
    } else if (q.type === "date") {
      var t = el("input"); t.type = "date"; t.name = q.id; box.appendChild(t);
    } else {
      var t = el("textarea"); t.rows = 2; t.name = q.id; box.appendChild(t);
    }
    [].forEach.call(box.querySelectorAll("input[type=text],input[type=date],select,textarea"), function(input){ input.id = label.id + "-input"; label.htmlFor = input.id; input.setAttribute("aria-labelledby", label.id); input.setAttribute("aria-required", String(q.required)); input.required = Boolean(q.required); });
    qs.appendChild(box);
  });
  var answers = function(){
    var out = Object.create(null);
    [].forEach.call(qs.querySelectorAll(".q"), function(box){
      var id = box.dataset.id, type = box.dataset.type;
      if (type === "multiChoice") out[id] = [].map.call(box.querySelectorAll("input:checked"), function(i){ return i.value; }).join(String.fromCharCode(10));
      else if (type === "singleChoice" || type === "rating") { var c = box.querySelector("input:checked"); out[id] = c ? c.value : ""; }
      else { var f = box.querySelector("input,select,textarea"); out[id] = f ? f.value.trim() : ""; }
    });
    return out;
  };
  var uuid = function(){ return (crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12); };
  var download;
  form.addEventListener("submit", function(event){
    event.preventDefault();
    if (download) return;
    var value = answers();
    var missing = data.questions.findIndex(function(q){ return q.required && !value[q.id]; });
    if (missing >= 0) { error.textContent = words.missing[missing]; return; }
    error.textContent = "";
    var answer = { format: data.format, form_id: data.form_id, form_version: data.form_version, answer_id: uuid(), submitted_at: new Date().toISOString(), questions: data.questions, answers: value };
    var blob = new Blob([JSON.stringify(answer, null, 2)], { type: "application/json" });
    var link = document.createElement("a"); link.href = URL.createObjectURL(blob);
    link.download = (data.title || say("title")).replace(/[\\\\/:*?"<>|]/g, "_") + say("file") + new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-") + ".molis-answer.json";
    download = link;
    link.textContent = say("redownload");
    document.getElementById("okd").appendChild(link);
    form.style.display = "none"; document.getElementById("ok").className = "done on";
    link.click();
    link.focus();
  });
  document.getElementById("again").addEventListener("click", function(){
    URL.revokeObjectURL(download.href); download.remove(); download = null;
    form.reset(); form.style.display = ""; document.getElementById("ok").className = "done";
  });
})();
</script></body></html>`;
}

export const formFillPageFilename = (title: string): string =>
  exportFilename(title, "form.export.fill-suffix", " · 填写页.html");

/** Keep column identity and answers independent of the spreadsheet's presentation and safety rules. */
export function formResultsTable(form: FormRecord, submissions: readonly FormSubmissionRecord[]) {
  const columns = new Map<string, string>();
  for (const question of form.questions) columns.set(answerColumn(question), question.title || question.id);
  for (const submission of submissions) for (const question of submission.questions) columns.set(answerColumn(question), question.title || question.id);
  const source = {
    preview: localized("form.try.label", "试填"),
    fill: localized("form.source.fill", "本机填写页"),
    file: localized("form.source.file", "答卷文件"),
    agent: localized("form.source.agent", "助理提交"),
    mcp: localized("form.source.mcp", "外部工具提交"),
    workflow: localized("form.source.workflow", "工作流提交"),
    plugin: localized("form.source.plugin", "插件提交"),
  } as const;
  const facts = ["request_id", "submitted_at", "source"], keys = [...facts, ...columns.keys()];
  const header = ["request_id", localized("form.csv.submitted-at", "提交时间"), localized("form.csv.source", "来源"), ...columns.values()];
  const ordered = [...submissions].sort((a, b) => a.submitted_at.localeCompare(b.submitted_at));
  const rows = ordered.map(submission => {
    const answers = new Map(submission.questions.map(question => [answerColumn(question), submission.answers[question.id] ?? ""]));
    return [submission.request_id?.trim() || submission.id, submission.submitted_at, source[submission.source],
      ...[...columns.keys()].map(key => answers.get(key) ?? "")];
  });
  // A request id is one form's own; the answer's id is the one that stays apart from another form's in the same table.
  return { keys, header, rows, facts, row_keys: ordered.map(submission => submission.id) };
}

/** Responses as a table a spreadsheet opens: one row per response, one column per question (UTF-8 with BOM for Excel). */
export function formResultsCsv(form: FormRecord, submissions: readonly FormSubmissionRecord[]): string {
  const { header, rows } = formResultsTable(form, submissions);
  // RFC 4180: a cell with a quote, comma or line break is quoted, so a multi-line answer keeps its line breaks. The stored answer is unchanged.
  const cell = (value: string) => {
    const safe = spreadsheetCell(value);
    return safe !== value || /[",\r\n]/u.test(value) ? '"' + safe.replaceAll('"', '""') + '"' : value;
  };
  return "\ufeff" + [header, ...rows].map(row => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

export const formResultsCsvFilename = (title: string): string =>
  exportFilename(title, "form.export.csv-suffix", " · 答卷.csv");
