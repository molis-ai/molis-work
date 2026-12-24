import assert from "node:assert/strict";
import test from "node:test";
import { htmlText } from "@molis-ai/molis-work-plugin-sdk/html-text";

const mail = (html: string) => htmlText(html, { markdown: true, links: true }).text;

test("a mail reads as its reader sees it: what it hides, scripts, pictures and comments are not in the text", () => {
  assert.equal(mail(`<head><title>News</title><style>/* .kept{display:none} */ .pre, p.gone{display:none!important} #off{visibility:hidden}
    @media (max-width:600px){.wide{display:none}} .kept{color:red}</style></head>
    <div class="pre">SECRET 1</div><p class="gone">SECRET 2</p><p id="off">SECRET 3</p><p class="wide">wide</p><p class="kept">kept</p>
    <span style="font-size:0px">SECRET 4</span><div style="mso-hide:all">SECRET 5</div><div style="MAX-HEIGHT: 0; overflow:hidden">SECRET 6</div><div hidden>SECRET 7<div>SECRET 8</div></div>
    <img src="https://t.example/p.gif" alt="SECRET 9"><!-- SECRET 10 --><!--[if mso]>SECRET 11<![endif]--><script>"</div>SECRET 12"</script><noscript>SECRET 13</noscript>end`), "wide\n\nkept\n\nend");
});

test("an element nobody closed hides only what it holds", () => {
  assert.equal(mail(`<table><tr><td><p style="display:none">gone<p>shown<td style="display:none">gone too<td>beside</tr></table>after`), "shown beside\nafter");
  assert.equal(mail(`<ul><li hidden>gone<li>shown</ul>`), "- shown");
  assert.equal(mail(`before<div style="display:none">gone, to the end`), "before");
});

test("words keep their lines, links their address, and letters their characters", () => {
  assert.equal(mail(`<h2>Plan</h2><p>Line one\nwraps <b>here</b>.<br>Next <a href="https://a.example/x?a=1&amp;b=(2)">read\n<b>more</b></a>, <a href="https://b.example/">https://b.example/</a> <a href="javascript:x()">no</a><a href="https://c.example"><img src=x></a></p>
    <ul><li>One<li>Two</ul><pre>a  b\n c</pre>`),
    "## Plan\n\nLine one wraps here.\nNext [read more](https://a.example/x?a=1&b=%282%29), https://b.example/ no\n\n- One\n- Two\n\n```\na  b\n c\n```");
  assert.equal(mail("caf&eacute; &#20320;&#x597d; it&#146;s &amp;lt; &#99999999; a&zwnj;&#8203;b &#x26;amp;"), "café 你好 it’s &lt; &#99999999; ab &amp;");
  // Written so that Markdown shows it too, instead of taking it for a tag nobody sees.
  assert.equal(mail("&lt;!-- shown in the mail --&gt; 1 &lt; 2"), "\\<!-- shown in the mail --> 1 < 2");
});

test("a page's own article is read without the parts named", () => {
  const page = "<title>T &amp; U</title><nav>menu</nav><article><header>by</header><h1>Head</h1><p>Body</p><footer>foot</footer></article><aside>more</aside>";
  assert.deepEqual(htmlText(page, { article: { without: ["header", "footer"] } }), { text: "Head\nBody", title: "T & U" });
  assert.equal(htmlText("<main>a</main>b", { article: { without: [] } }).text, "a");
  assert.equal(htmlText("<nav>a</nav>b", { article: { without: ["nav"] } }).text, "b");
});

test("text made to be slow is read once from start to end", { timeout: 20_000 }, () => {
  const made = ["<style ".repeat(150_000), `<style>${"/*".repeat(500_000)}`, "<div>".repeat(200_000), `<li><table>${"<div></li>".repeat(100_000)}`, "<".repeat(1_000_000),
    "x<b>".repeat(250_000), "&#20320;".repeat(120_000), `<p ${"a ".repeat(400_000)}`, "\u200b".repeat(1_000_000), "<!--".repeat(250_000), "<textarea>".repeat(100_000)];
  for (const html of made) {
    const started = performance.now(); mail(html);
    assert.ok(performance.now() - started < 1_500, `${html.slice(0, 12)}… took ${Math.round(performance.now() - started)} ms`);
  }
});
