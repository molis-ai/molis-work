import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { AssistantReviewDisplay } from "@molis-ai/molis-work-ui-host";
import { assistantTextHtml, assistantReviewHtml } from "@molis-ai/molis-work-app-workbench";
import type { AssistantPendingReview, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { pageText } from "./fixtures/page-text.js";

const say = pageText("zh");
const object = (title: string): AssistantWorkView["objects"][number] => ({ title, subject: { kind: "page", id: "page-1" }, relation: "material", state: "current",
  open: { surface: builtinPluginUuid("pages"), id: "page-1" }, recorded_revision: null, current_revision: null, recorded_at: "" });

test("PAS-15 S-24: Assistant words, code, object titles and links cannot become executable markup", () => {
  const title = '<img src=x onerror="window.injected=1">';
  const text = `${title}\n\n[no](javascript:alert) [also-no](data:text/html,evil) [relative](//evil.test) [encoded](java&#115;cript:alert)\n\n[safe](https://example.test/?a=\"b\"&c=<d>) [mail](mailto:a@example.test)\n\n「${title}」\n\n\`\`\`html\n</code><script>window.injected=1</script>\n\`\`\``;
  const html = assistantTextHtml(text, [object(title)], say);
  assert.doesNotMatch(html, /<img|<script|href="(?:javascript|data|\/\/|java&#)/i);
  assert.match(html, /&lt;img src=x onerror=&quot;window.injected=1&quot;&gt;/);
  assert.match(html, /href="https:\/\/example.test\/\?a=&quot;b&quot;&amp;c=&lt;d&gt;"/);
  assert.match(html, /href="mailto:a@example.test"/);
  assert.match(html, /data-assistant-object="0"/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /tok-tag/);
  assert.doesNotMatch(assistantTextHtml('```unknown" onmouseover="evil\n<img>\n```', [], say), /<img|class="[^"]*" onmouseover=/);
});

test("PAS-15 S-24: review summaries and every field remain text, including code and exact parameters", () => {
  const attack = '<script>evil()</script> & "quoted"';
  const review: AssistantPendingReview = { review_id: "r1", version: "v1", decisions: { approve: { available: true }, reject: { available: true } }, run_id: "run1", kind: "command", summary: attack, requested_at: "",
    fields: [{ label: attack, value: attack }, { label: "命令", value: attack }, { label: "完整参数", value: attack }, { label: "能力", value: attack }] };
  const display: AssistantReviewDisplay = { summary: [attack], fields: [{ label: [attack], value: [attack] },
    { label: ["命令"], value: attack + "\r\n", format: "sh" }, { label: ["完整参数"], value: attack, format: "exact" }, { label: ["能力"], value: attack, format: "exact" }] };
  const html = assistantReviewHtml(review, say, display);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<dt><span translate="no">&lt;script&gt;evil\(\)&lt;\/script&gt; &amp; &quot;quoted&quot;<\/span><\/dt>/);
  assert.match(html, /<pre><span translate="no">&lt;script&gt;evil\(\)&lt;\/script&gt; &amp; &quot;quoted&quot;<\/span><\/pre>/);
  assert.match(html, /data-code="&lt;script&gt;evil\(\)&lt;\/script&gt; &amp; &quot;quoted&quot;&#13;\n"/);
  assert.match(html, /data-assistant-decision="approve"/);
  assert.match(html, /data-assistant-decision="reject"/);
  assert.match(html, /data-mw-state="approval"/);
  assert.match(html, /data-assistant-review-glyph="terminal"/);
  const english = assistantReviewHtml(review, pageText("en"), display);
  assert.match(english, /Confirm before running[\s\S]*Run a command[\s\S]*Allow once/);
  assert.match(english, /<dt><span translate="no">&lt;script&gt;evil\(\)&lt;\/script&gt; &amp; &quot;quoted&quot;<\/span><\/dt>/);
  const originals = assistantReviewHtml(review, pageText("en"));
  assert.match(originals, /<dt><span translate="no">命令<\/span><\/dt>.*<dt><span translate="no">完整参数<\/span><\/dt>/s);
  assert.doesNotMatch(originals, /assistant-field-code|assistant-exact/);
});

test("PAS-15: Assistant block rules retain headings, nested tasks, continuation, tables, quotes and code folding", () => {
  const markdown = '# Heading #\r\n## Second\n### Third\n\n3. first\n  - [x] done\n    continued\n\n4. last\n\n另起列表\n\n- spaced\n-loose\n\n> **strong** and _em_ and ~~gone~~\n\n| left | right |\n| :---: | ---: |\n| `code` | value |\n\n---';
  const html = assistantTextHtml(markdown, [], say);
  assert.match(html, /<h3 class="assistant-rich-heading">Heading<\/h3>/);
  assert.match(html, /<h4 class="assistant-rich-heading">Second<\/h4>/);
  assert.match(html, /<h5 class="assistant-rich-heading">Third<\/h5>/);
  assert.match(html, /<ol start="3"><li>first<ul><li class="assistant-task is-done"><span class="assistant-task-box"><\/span>done<br>continued<\/li><\/ul><\/li><li>last<\/li><\/ol>/);
  assert.match(html, /<ul><li>spaced<\/li><li>loose<\/li><\/ul>/);
  assert.match(assistantTextHtml("3. first\n\n- second", [], say), /<ol start="3"><li>first<\/li><li>second<\/li><\/ol>/, "the original list continues across blank lines and marker changes at the same indent");
  assert.match(html, /<blockquote><p><strong>strong<\/strong> and <em>em<\/em> and <s>gone<\/s><\/p><\/blockquote>/);
  assert.match(html, /<th style="text-align: center;">left/);
  assert.match(html, /<td style="text-align: right;">value/);
  const long = Array.from({ length: 19 }, (_, index) => `const value${index} = ${index};`).join("\n");
  const code = assistantTextHtml(`\`\`\`ts\n${long}\n\`\`\``, [], say);
  assert.match(code, /data-lines="19" data-folded/);
  assert.match(code, /tok-keyword">const/);
  assert.match(code, /展开全部 19 行/);
  const english = pageText("en");
  assert.match(assistantTextHtml(`\`\`\`ts\n${long}\n\`\`\``, [], english), /19 lines[\s\S]*Copy[\s\S]*Show all 19 lines/);
  assert.match(assistantTextHtml('```\nlet x = 1;\n```', [], english), /Code<\/span><span class="assistant-code-lines">1 line<\/span>/);
  assert.match(assistantTextHtml('```\n{"answer":true}\n```', [], say), /assistant-code-lang">JSON/);
  assert.match(assistantTextHtml('~~~\n$ echo hi\n~~~', [], say), /assistant-code-lang">Shell/);
});

test("PAS-15 S-24: unknown language and review labels never resolve through object prototypes", () => {
  for (const hint of ["constructor", "toString", "__proto__", "unknown\"<script>"]) {
    const html = assistantTextHtml(`\`\`\`${hint}\nplain <img> code\n\`\`\``, [], say);
    assert.match(html, /<pre><code>plain &lt;img&gt; code<\/code><\/pre>/);
    assert.doesNotMatch(html, /<script>|<img>/);
    const review = assistantReviewHtml({ review_id: "r1", version: "v1", decisions: { approve: { available: true }, reject: { available: true } }, kind: "command", run_id: null, summary: "unknown labels", fields: [{ label: hint, value: "plain <img> code" }], requested_at: "" }, say);
    assert.match(review, /<dd><span translate="no">plain &lt;img&gt; code<\/span><\/dd>/);
    assert.doesNotMatch(review, /assistant-field-code/);
  }
});

test("CUI-11: only issued destinations within this answer can point to original lines, never markup, code examples or an invented source", () => {
  const title = '" onfocus="alert(1)<iframe>';
  const materials = [{ material_id: "private", explicit: true, kind: "text" as const, title, citation: { anchor: "#ref-real", lines: 4 } }];
  const links = ["[first](#ref-real-L1)", "[last](#ref-real-L4)", "[past](#ref-real-L5)",
    "[other](#ref-invented-L1)", "[coerced](#ref-real-L2e0)", "[zero](#ref-real-L0)", "[negative](#ref-real-L-1)",
    "[encoded](%23ref-real-L3)", "`[example](#ref-real-L2)`", '["<script>](#ref-real-L2)'];
  const html = assistantTextHtml(links.join(" "), [], say, materials);
  assert.deepEqual(Array.from(html.matchAll(/data-source-line="(\d+)"/g), match => match[1]), ["1", "4", "2"]);
  assert.doesNotMatch(html, /<script|<iframe| onfocus="|href=|private/);
  assert.ok(html.includes("<code>[example](#ref-real-L2)</code>"));
  assert.equal(assistantTextHtml(links.join(" "), [], say).includes("mw-citation"), false);
});
