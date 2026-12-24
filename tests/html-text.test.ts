import assert from "node:assert/strict";
import test from "node:test";
import { htmlText, plainMarkdown } from "@molis-ai/molis-work-plugin-sdk/html-text";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";

const mail = (html: string) => htmlText(html, { markdown: true, links: true }).text;

test("a mail reads as its reader sees it: what it hides, scripts, pictures and comments are not in the text", () => {
  assert.equal(mail(`<head><title>News</title><style>/* .kept{display:none} */ .pre, p.gone{display:none!important} #off{visibility:hidden}
    @media (max-width:600px){.wide{display:none}} .kept{color:red}</style></head>
    <div class="pre">SECRET 1</div><p class="gone">SECRET 2</p><p id="off">SECRET 3</p><p class="wide">wide</p><p class="kept">kept</p>
    <span style="font-size:0px">SECRET 4</span><div style="opacity:0">SECRET 5</div><div style="MAX-HEIGHT: 0; overflow:hidden">SECRET 6</div><div hidden>SECRET 7<div>SECRET 8</div></div>
    <img src="https://t.example/p.gif" alt="SECRET 9"><!-- SECRET 10 --><!--[if mso]>SECRET 11<![endif]--><script>"</div>SECRET 12"</script><noscript>SECRET 13</noscript>end`), "wide\n\nkept\n\nend");
});

test("a container of no size, or invisible, does not take away what sets its own; what is gone takes all of it", () => {
  // The shape mail builders write: size 0 on every cell, to close the gaps, and a size on the text.
  assert.equal(mail(`<table><tr><td style="direction:ltr;font-size:0px;padding:20px 0"><div style="font-size:0px"><table><tr><td style="font-size:0px;padding:10px 25px">
    <div style="font-family:Arial;font-size:13px;line-height:1">Your order is on its way.</div></td></tr></table></div></td></tr></table>`), "Your order is on its way.");
  assert.equal(mail(`<ul style="font-size:0"><li style="font:700 16px/1.5 Arial">One<li style="font-size:1rem">Two<li style="font-size:100%">no size<li>none</ul>`), "- One\n- Two");
  assert.equal(mail(`<style>.row{font-size:0} .row li{font-size:14px} p{font-size:1em} .off{visibility:hidden}</style><ul class="row"><li>Menu</ul><div class="row"><p>gone</p></div>
    <div class="off">gone<b style="visibility:visible">back</b></div>`), "- Menu\nback");
  assert.equal(mail(`<div style="display:none"><p style="font-size:16px;visibility:visible">gone</p></div><a style="font:0/0 a">gone</a>`), "");
  // Only Outlook hides this, and it shows another button instead.
  assert.equal(mail(`<a href="https://a.example/reset" style="padding:9px;mso-hide:all">Reset password</a>`), "[Reset password](https://a.example/reset)");
  assert.equal(mail(`<div style="max-height:0">not clipped, so still seen</div>`), "not clipped, so still seen");
});

test("a page's words that wait to fade in are read; in a mail, where no script runs, they stay unseen", () => {
  const page = `<style>.reveal{opacity:0}</style><h1 style="opacity:0;transform:translateY(20px)">Title</h1><p class="reveal">Body</p><p style="display:none">gone</p>`;
  assert.equal(htmlText(page, { scripted: true }).text, "Title\nBody");
  assert.equal(htmlText(page).text, "");
});

test("an element nobody closed hides only what it holds", () => {
  assert.equal(mail(`<table><tr><td><p style="display:none">gone<p>shown<td style="display:none">gone too<td>beside</tr></table>after`), "shown beside\nafter");
  assert.equal(mail(`<ul><li hidden>gone<li>shown</ul>`), "- shown");
  assert.equal(mail(`before<div style="display:none">gone, to the end`), "before");
});

test("what comes after a part nobody closed inside is still read", () => {
  const web = { scripted: true, article: { without: ["nav"] } };
  assert.equal(htmlText("<nav><p hidden>menu</nav><p>The article</p>", web).text, "The article");
  assert.equal(htmlText("<div><nav>menu</div><p>The article</p>", web).text, "The article");
  assert.equal(htmlText("<article><ul><li hidden>x</article><p>related</p>", web).text, "");
  assert.equal(mail("<pre>a<span hidden>b</pre><p>one\n two</p>"), "```\na\n```\n\none two");
});

test("plain text is shown as it was written, line for line and with nothing taken for a tag", () => {
  const drawn = (text: string) => renderRichText(plainMarkdown(text)).replace(/<br\s*\/?>\n?/gu, "⏎");
  assert.equal(drawn("姓名：王\r\n电话：123\r\n\r\nHi <Project Name>, use List<String>"), "<p>姓名：王⏎电话：123</p>\n<p>Hi &lt;Project Name&gt;, use List&lt;String&gt;</p>");
  assert.equal(drawn("Regards,\n-- \nMo\n====="), "<p>Regards,⏎--⏎Mo⏎=====</p>");
  assert.match(drawn("See <https://a.example/x> or <mo@a.example>"), /href="https:\/\/a\.example\/x".*mo@a\.example/u);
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
    "x<b>".repeat(250_000), "&#20320;".repeat(120_000), `<p ${"a ".repeat(400_000)}`, "\u200b".repeat(1_000_000), "<!--".repeat(250_000), "<textarea>".repeat(100_000),
    `<style>${"a".repeat(1_000_000)}!{font-size:1px}`, `<style>${".a b,".repeat(100_000)}c{font-size:1px}</style>`, `<p style="${"font:".repeat(100_000)}">`, `<p style="font:${"1".repeat(500_000)} ${"a ".repeat(200_000)}">`,
    `<style>.a{font-size:0}</style>${'<b class="a a a">x'.repeat(50_000)}`];
  for (const html of made) {
    const started = performance.now(); mail(html);
    assert.ok(performance.now() - started < 1_500, `${html.slice(0, 12)}… took ${Math.round(performance.now() - started)} ms`);
  }
});
