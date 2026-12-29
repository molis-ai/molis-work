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
    <div class="off">gone<b style="visibility:visible">back</b></div>`), "- Menu  \nback");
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
  assert.equal(mail(`<table><tr><td><p style="display:none">gone<p>shown<td style="display:none">gone too<td>beside</tr></table>after`), "shown beside  \nafter");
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

/** The words the page draws, without its tags. */
const seen = (markdown: string) => renderRichText(markdown).replace(/<br\s*\/?>/gu, "\n").replace(/<[^>]+>/gu, "").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, "\"").replace(/&#39;/gu, "'").replace(/&amp;/gu, "&");
const flat = (text: string) => text.replace(/\s+/gu, " ").trim();
const inHtml = (text: string) => text.split("\n").map(line => `<p>${line.replace(/&/gu, "&amp;").replace(/</gu, "&lt;")}</p>`).join("");

test("nothing a mail says is taken for Markdown: paths, stars, numbers with a hash, rules, tables, quotes and references stay as they were written", () => {
  for (const text of ["Copy it to \\\\server\\share", "C:\\Users\\mo\\", "# 3 is the room\n#4 is not", "*word* and **more** and _this_ and ~~that~~ and snake_case_name and 2 * 3 * 4", "Name: ________",
    "R&amp;D &copy; &#35; AT&T", "`code` and ```", "- one\n+ two\n* three\n1. four\n7) five", "> he wrote\n>> she wrote", "a | b\n--- | ---\n1 | 2", "Title\n-----\n***\n___\n===", "[1]: https://a.example/x\nsee [1] and [the plan](https://b.example/) ![x](y)",
    "*see https://a.example/x_(y)_z*?a=1&b=2* now", "    Total    5\n\tTax  *1*", "~~~\nnot code\n~~~"]) {
    assert.equal(flat(seen(plainMarkdown(text))), flat(text), text);
    assert.equal(flat(seen(mail(inHtml(text)))), flat(text), text);
  }
  assert.equal(plainMarkdown("An ordinary line, 50% off (today) - see you @ 5."), "An ordinary line, 50% off (today) - see you @ 5.", "and ordinary words are left as they are");
  assert.match(renderRichText(plainMarkdown("HTTPS://A.EXAMPLE/RESET_?T=1 WWW.A.EXAMPLE/B_/c")), /href="HTTPS:\/\/A\.EXAMPLE\/RESET_\?T=1".*href="http:\/\/WWW\.A\.EXAMPLE\/B_\/c"/iu);
  assert.match(renderRichText(plainMarkdown("https://a.example/a_b_c*d")), /href="https:\/\/a\.example\/a_b_c\*d"/u);
  assert.equal(renderRichText(plainMarkdown("Sum:\n\n    5 apples\n    6 pears")).trim(), "<p>Sum:</p>\n<p>\u00a0\u00a0\u00a0\u00a05 apples<br />\n\u00a0\u00a0\u00a0\u00a06 pears</p>", "columns set in stay in, and are no block of code");
});

test("marks put together at random are drawn as they were written", () => {
  const bits = ["*", "**", "_", "__", "~", "~~", "`", "```", "\\", "\\\\", "#", "# ", ">", "- ", "+ ", "1. ", "2) ", "[", "]", "](", "]: ", "!", "|", "---", "===", ":--", "&", "&amp;", "&#35;", "<", "<b>", "<!--", " ", " ", " ", "\n", "\n", "\n\n", "    ", "\t", "a", "word", "你好", "x_y", "3", ".", ",", "(", ")"];
  let state = 7;
  const pick = () => { state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return bits[(state >>> 8) % bits.length]!; };
  for (let made = 0; made < 1_500; made++) {
    const text = Array.from({ length: 2 + made % 9 }, pick).join("");
    assert.equal(flat(seen(plainMarkdown(text))), flat(text), JSON.stringify(text));
    assert.equal(flat(seen(mail(inHtml(text)))), flat(text), JSON.stringify(text));
  }
});

test("the lines of an HTML mail stay lines on the page, and a tag inside a word does not cut it", () => {
  assert.equal(renderRichText(mail("<p>Regards,<br>Mo Li<br>Tel 123</p>")).trim(), "<p>Regards,<br />\nMo Li<br />\nTel 123</p>");
  assert.equal(renderRichText(mail("<div>One</div><div>Two</div>")).trim(), "<p>One<br />\nTwo</p>");
  assert.match(renderRichText(mail("https://a.example/long_<wbr>name_<b>x*</b>")), /href="https:\/\/a\.example\/long_name_x\*?"/u);
  assert.equal(mail(`<a href="https://a.example/">[1] a\\</a>`), "[\\[1\\] a\\\\](https://a.example/)");
});

test("words keep their lines, links their address, and letters their characters", () => {
  assert.equal(mail(`<h2>Plan</h2><p>Line one\nwraps <b>here</b>.<br>Next <a href="https://a.example/x?a=1&amp;b=(2)">read\n<b>more</b></a>, <a href="https://b.example/">https://b.example/</a> <a href="javascript:x()">no</a><a href="https://c.example"><img src=x></a></p>
    <ul><li>One<li>Two</ul><pre>a  b\n c</pre>`),
    "## Plan\n\nLine one wraps here.  \nNext [read more](https://a.example/x?a=1&b=%282%29), https://b.example/ no\n\n- One\n- Two\n\n```\na  b\n c\n```");
  assert.equal(mail("caf&eacute; &#20320;&#x597d; it&#146;s &amp;lt; &#99999999; a&zwnj;&#8203;b &#x26;amp;"), "café 你好 it’s \\&lt; \\&#99999999; ab \\&amp;");
  // Written so that Markdown shows it too, instead of taking it for a tag nobody sees.
  assert.equal(mail("&lt;!-- shown in the mail --&gt; 1 &lt; 2"), "\\<!-- shown in the mail --> 1 < 2");
});

test("a page's own article is read without the parts named", () => {
  const page = "<title>T &amp; U</title><nav>menu</nav><article><header>by</header><h1>Head</h1><p>Body</p><footer>foot</footer></article><aside>more</aside>";
  assert.deepEqual(htmlText(page, { article: { without: ["header", "footer"] } }), { text: "Head\nBody", title: "T & U" });
  assert.equal(htmlText("<main>a</main>b", { article: { without: [] } }).text, "a");
  assert.equal(htmlText("<nav>a</nav>b", { article: { without: ["nav"] } }).text, "b");
});

test("nested, fenced-backtick and unclosed <pre> blocks stay fenced and inject no links or headings", () => {
  const nested = mail("<pre><pre>[phish](https://evil.example)\n# Injected</pre></pre>");
  assert.equal(nested, "```\n[phish](https://evil.example)\n# Injected\n```");
  assert.doesNotMatch(renderRichText(nested), /<a\b|<h[1-6]\b/iu);

  const nestedText = mail("<pre>a<pre>b</pre>c</pre>");
  assert.equal(nestedText, "```\na\nb\nc\n```");

  const breakout = mail("<pre>before\n```\n[phish](https://evil.example)\n# Injected</pre><p>line 1<br>line 2</p>");
  assert.equal(breakout, "````\nbefore\n```\n[phish](https://evil.example)\n# Injected\n````\n\nline 1  \nline 2");
  const breakoutHtml = renderRichText(breakout);
  assert.doesNotMatch(breakoutHtml, /<a\b|<h[1-6]\b/iu);
  assert.match(breakoutHtml, /<p>line 1<br \/>\nline 2<\/p>/u, "lines after a longer fence still preserve breaks");

  const splitBackticks = mail("<pre>``\u200b`\n[phish](https://evil.example)\n# Injected</pre>");
  assert.equal(splitBackticks, "````\n```\n[phish](https://evil.example)\n# Injected\n````");
  assert.doesNotMatch(renderRichText(splitBackticks), /<a\b|<h[1-6]\b/iu);

  const unclosed = mail("<pre>start\n```\n[phish](https://evil.example)\n# Injected");
  assert.equal(unclosed, "````\nstart\n```\n[phish](https://evil.example)\n# Injected\n````");
  assert.doesNotMatch(renderRichText(unclosed), /<a\b|<h[1-6]\b/iu);
});

test("P2-9: <pre> lines with 1-3 leading spaces before CommonMark block markers stay literal under { markdown: false, links: true }", () => {
  const src = "<pre>  # Heading\n   - item\n  + plus\n  * star\n  > quote\n  1. ordered\n   2) paren\n   ---\n&nbsp;&nbsp;# NbspHeading\n\u200b# ZwspHeading</pre>";
  const out = htmlText(src, { markdown: false, links: true }).text;
  const rendered = renderRichText(out);
  assert.doesNotMatch(rendered, /<(?:h[1-6]|ul|ol|blockquote|hr)\b/iu, rendered);
  assert.equal(flat(seen(out)), "# Heading - item + plus * star > quote 1. ordered 2) paren --- # NbspHeading # ZwspHeading");
});

test("text made to be slow is read once from start to end", { timeout: 60_000 }, () => {
  const made = ["<style ".repeat(150_000), `<style>${"/*".repeat(500_000)}`, "<div>".repeat(200_000), `<li><table>${"<div></li>".repeat(100_000)}`, "<".repeat(1_000_000),
    "x<b>".repeat(250_000), "&#20320;".repeat(120_000), `<p ${"a ".repeat(400_000)}`, "\u200b".repeat(1_000_000), "<!--".repeat(250_000), "<textarea>".repeat(100_000),
    `<style>${"a".repeat(1_000_000)}!{font-size:1px}`, `<style>${".a b,".repeat(100_000)}c{font-size:1px}</style>`, `<p style="${"font:".repeat(100_000)}">`, `<p style="font:${"1".repeat(500_000)} ${"a ".repeat(200_000)}">`,
    `<style>.a{font-size:0}</style>${'<b class="a a a">x'.repeat(50_000)}`];
  for (const html of made) {
    const started = performance.now(); mail(html);
    // Read once these take under a second, about three on a loaded runner; read again for each tag, minutes.
    assert.ok(performance.now() - started < 6_000, `${html.slice(0, 12)}… took ${Math.round(performance.now() - started)} ms`);
  }
});
