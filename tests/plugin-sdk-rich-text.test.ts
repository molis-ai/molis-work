import assert from "node:assert/strict";
import test from "node:test";
import { NON_TEXT_TAGS } from "@molis-ai/molis-work-plugin-sdk/browser";
import { parseMarkdown, renderRichText, richPlainText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { renderRichText as renderBrowserRichText } from "../packages/plugin-sdk/dist/browser/rich-text.js";

// specs/visual-ui-experience/work-items/batch27-code-source (B27SRC): through the public /rich-text entry, a fenced block's code reaches
// the page exactly as written, in any container and with any line ending, and everything else reads and is cleaned as before.

/** The text a browser reads from each `<pre><code>`: tags dropped (a `<br>` adds nothing to textContent), references decoded. */
const blocks = (html: string): string[] => [...html.matchAll(/<pre><code(?: class="[^"]*")?>([\s\S]*?)<\/code><\/pre>/gu)].map(([, inner]) =>
  inner!.replace(/<br \/>|<br>/gu, "").replace(/<[^>]*>/gu, "").replace(/&#(\d+);/gu, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#x27;|&apos;/gu, "'").replace(/&amp;/gu, "&"));
const only = (source: string) => { const found = blocks(renderRichText(source)); assert.equal(found.length, 1, JSON.stringify(source)); return found[0]!; };

test("B27SRC-01: a fenced block's code is kept exactly, at the top, in a quote, in a list and in both, with LF, CRLF and CR", () => {
  // The spec's table: the opening fence's line ending is structure, one before a closing fence is too; an open block keeps its tail.
  const cases: Array<[string, string]> = [
    ["~~~~ts\nx", "x"], ["~~~~ts\nx\n", "x\n"], ["~~~~ts\nx\n\n", "x\n\n"],
    ["~~~~ts\nx\r\n~~~~", "x"], ["~~~~ts\nx\r\n\r\n~~~~", "x\r\n"],
    ["- > ~~~~ts\r\n  >   \tconst row = 1;  \r\n  > \r\n  > ~~~~", "  \tconst row = 1;  \r\n"],
    ["> ~~~~ts\r\n> x  \r\noutside", "x  "],
    // An open block that runs to the end keeps the last real line ending, also one the parser left outside a quote; only the opener stays empty.
    ["> ~~~\n> x\n", "x\n"], ["> ~~~\n> \n", "\n"], ["> ~~~\n", ""], ["~~~", ""], ["~~~\n~~~", ""],
    // A container that ends an open block takes the line ending before it.
    ["- ~~~\n  x\n- y", "x"], ["1. ~~~\n   x\r\n2. y", "x"],
    // CR alone, mixed endings, tabs, trailing spaces and blank lines.
    ["```py\ndef f():\r\treturn 1\r\r```", "def f():\r\treturn 1\r"], ["```\na\r\nb\nc\rd\n```", "a\r\nb\nc\rd"],
    ["```\n\tx \t\n\n  y  \n```", "\tx \t\n\n  y  "],
  ];
  for (const [source, code] of cases) assert.equal(only(source), code, JSON.stringify(source));
  assert.match(renderRichText("> ~~~~ts\r\n> x  \r\noutside"), /<p>outside<\/p>/u, "what follows the quote is a paragraph again");
  // Each lone CR is followed by a <br> so it shows as a line; a CRLF is not.
  const drawn = renderRichText("```\na\rb\r\nc\n```");
  assert.match(drawn, /a&#13;<br \/>b&#13;\nc<\/code>/u);
});

test("B27SRC-01: two real fences with the same code and different line endings each keep their own; raw HTML and indented code do not count", () => {
  const html = renderRichText("```\nsame\nline\n```\n\n```\nsame\r\nline\r\n```\n\n<pre><code>```\nsame\nline\n```</code></pre>\n\n    ```\n    same\n    ```");
  const found = blocks(html);
  assert.deepEqual(found.slice(0, 2), ["same\nline", "same\r\nline"]);
  assert.equal(found.length, 4, "the raw <pre> and the indented code are drawn the ordinary way");
  assert.match(found[3]!, /^```\nsame\n```/u);
});

test("B27SRC-02: a fence's language and code are data, input NUL and &#0; cannot become a carriage return, and the cleaning is unchanged", () => {
  const html = renderRichText("```a\"><script>alert(1)</script>\n</code></pre><script>alert(2)</script>&#13; &#0;\0\n```");
  assert.doesNotMatch(html, /<script|alert\(1\)<\/script/u);
  assert.match(html, /class="language-a&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/u, "the language is one escaped class value");
  assert.equal(only("```\n</code></pre><script>x</script>&#13; &#0;\0\n```"), "</code></pre><script>x</script>&#13; &#0;�", "the code is text, references stay literal");
  // Outside a fence, NUL and &#0; read as U+FFFD; a raw <pre><code> keeps its own reference handling and never gains a CR from NUL.
  const raw = renderRichText("<pre><code>a&#0;b\0c</code></pre>");
  assert.doesNotMatch(raw, /&#13;|\r/u);
  assert.match(raw, /a�b�c/u);
  assert.equal(renderRichText("x\0y"), "<p>x�y</p>");
  // The allowlist, links and active content are as before.
  const cleaned = renderRichText("<img src=x onerror=alert(1)> <strong onclick=\"x()\">b</strong> [l](javascript:alert(1)) [ok](https://example.com) <iframe src=\"https://x\"></iframe>");
  assert.doesNotMatch(cleaned, /<img|onerror|onclick|javascript:|<iframe/u);
  assert.match(cleaned, /<strong>b<\/strong>/u);
  assert.match(cleaned, /<a href="https:\/\/example\.com\/" target="_blank" rel="noopener noreferrer">ok<\/a>/u);
});

test("B27SRC-02: GFM reads as before: tables with alignment, task lists, strikethrough, autolinks; footnotes are not read", () => {
  const html = renderRichText("| a | b |\n|:-|-:|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\n~~gone~~ ~one~ www.example.com https://example.com/p\n\nnote[^1]\n\n[^1]: https://example.com/n");
  assert.match(html, /<th align="left">a<\/th>[\s\S]*<td align="right">2<\/td>/u);
  assert.match(html, /<li>☑ done<\/li>[\s\S]*<li>☐ todo<\/li>/u, "whether a task is done is kept, as a character no press can land on");
  assert.match(renderRichText("3. third\n4. fourth"), /<ol start="3">/u, "a list keeps the number it starts from");
  assert.match(html, /<del>gone<\/del> <del>one<\/del>/u);
  assert.match(html, /<a href="http:\/\/www\.example\.com\/"[^>]*>www\.example\.com<\/a>/u);
  assert.match(html, /<a href="https:\/\/example\.com\/p"[^>]*>https:\/\/example\.com\/p<\/a>/u);
  assert.doesNotMatch(html, /footnote|data-footnote|<section/u);
  // Raw HTML is the sanitizer's to judge, not GFM's tag filter: kept tags stay tags, active ones are dropped whole.
  assert.equal(renderRichText("<details open><summary>s</summary>\n\nbody\n\n</details>").replace(/\s+/gu, ""), "<detailsopen><summary>s</summary><p>body</p></details>");
  assert.equal(renderRichText("<textarea>x</textarea><style>p{}</style>y").trim(), "y", "dropped whole by the sanitizer, as with Marked");
  // A blank text stays empty; text that is only invisible marks too.
  for (const empty of ["", "   \n\t", "​﻿"]) assert.equal(renderRichText(empty), "");
  assert.equal(richPlainText("```\nconst a = 1;\r\n```\n\n**b** <em>c</em>"), "const a = 1; b c");
});

test("a person's own words are shown as they typed them: nothing in them is read as HTML, and a picture stays a link", () => {
  const drawn = (source: string) => renderRichText(source, { as_written: true });
  assert.equal(drawn("Call <your name> today, a<b and c>d"), "<p>Call &lt;your name&gt; today, a&lt;b and c&gt;d</p>");
  assert.equal(drawn("Use a <textarea> here\n\nSecond <!-- not hidden -->"), "<p>Use a &lt;textarea&gt; here</p>\n<p>Second &lt;!-- not hidden --&gt;</p>");
  assert.equal(drawn("<script>alert(1)</script>\n<img src=x onerror=alert(1)>"), "<p>&lt;script&gt;alert(1)&lt;/script&gt;\n&lt;img src=x onerror=alert(1)&gt;</p>");
  assert.match(drawn("![receipt](https://example.com/r.png) [me](mailto:bob@example.com) [no](javascript:alert(1))"),
    /^<p>!<a href="https:\/\/example\.com\/r\.png"[^>]*>receipt<\/a> <a href="mailto:bob@example\.com"[^>]*>me<\/a> <a>no<\/a><\/p>$/u);
  assert.match(drawn("- [x] **done**\n\n| a |\n|---|\n| `<b>` |"), /☑ <strong>done<\/strong>[\s\S]*<td><code>&lt;b&gt;<\/code><\/td>/u, "Markdown reads as everywhere else");
  assert.equal(drawn("Great![1] and 注意![见附录], a!![b]"), "<p>Great![1] and 注意![见附录], a!![b]</p>", "a mark they typed is never taken for a picture's");
  assert.match(drawn("[1]: 数据来自规范\n\n宽 1.4 米 [1]"), /<p>\[1\]: 数据来自规范<\/p>\s*<p>宽 1\.4 米 \[1\]<\/p>/u, "a line naming a source is not taken away as another's address");
  assert.doesNotMatch(renderRichText("[me](mailto:bob@example.com)"), /mailto/u, "text from elsewhere still opens only the web");
  for (const source of ["Call <your name> today", "<!-- kept -->\n\n![a](https://example.com/a.png)", "[me](mailto:bob@example.com) <b onclick=x>b</b>", "wait! [x](https://example.com) !important"])
    assert.equal(withInertTemplateDom(() => renderBrowserRichText(source, { as_written: true })), drawn(source), source);
});

test("a page that knows where links lead draws them, wiki links too, on both sides alike", () => {
  const asked: string[] = [];
  const options = { as_written: true, link: (target: string, words: string) => { asked.push(target); return `<i data-to="${target.replace(/["<>&]/gu, "")}">${words}</i>`; } };
  const drawn = (source: string) => { const html = renderRichText(source, options); assert.equal(withInertTemplateDom(() => renderBrowserRichText(source, options)), html, source); return html; };
  assert.equal(drawn("See [[plan]] and ![[plan#two|the *plan*]]."), '<p>See <i data-to="plan">plan</i> and <i data-to="plan#two">the *plan*</i>.</p>');
  assert.equal(drawn("[**x**](javascript:alert(1)) https://example.com/a"), '<p><i data-to="javascript:alert(1)"><strong>x</strong></i> <i data-to="https://example.com/a">https://example.com/a</i></p>');
  assert.equal(drawn("`[[code]]` [[]] [[open\nnext]] [[a]"), "<p><code>[[code]]</code> [[]] [[open\nnext]] [[a]</p>");
  assert.match(drawn("| [[a]] |\n|---|\n| b |"), /<th><i data-to="a">a<\/i><\/th>/u);
  assert.match(drawn("| a | b |\n|---|---|\n| [[m|the map]] | kept |\n| [[n\\|the note]] | `[[x|y]]` |"),
    /<td><i data-to="m">the map<\/i><\/td>\s*<td>kept<\/td>[\s\S]*<td><i data-to="n">the note<\/i><\/td>\s*<td><code>\[\[x\|y\]\]<\/code><\/td>/u, "the bar inside a link ends no cell");
  assert.equal(drawn("![a *plan*](p.png) Great![1] [x]() [see [[plan]]](q) [![seal](s.png)](r) ![no [link](l) in it](t.png)"),
    '<p><i data-to="p.png">a <em>plan</em></i> Great![1] <i data-to="">x</i> <i data-to="q">see [[plan]]</i> <i data-to="r">seal</i> no link in it</p>', "a picture is a link to it, and links do not nest");
  assert.ok(asked.includes("javascript:alert(1)"), "the page sees what the text says and decides");
  assert.equal(renderRichText("[[plan]]"), "<p>[[plan]]</p>", "elsewhere it is text");
});

test("B27SRC-02: two inputs read differently from Marked, as CommonMark reads them", () => {
  // A text starting with four spaces is indented code (the whole text used to be trimmed first), and a fence whose closing line has
  // more after it stays open (Marked closed it). Recorded in the spec as the visible differences of the switch.
  assert.deepEqual(blocks(renderRichText("    real code\n    not paragraph")), ["real code\nnot paragraph\n"]);
  assert.deepEqual(blocks(renderRichText("```js\nx\n```~\n\nnext")), ["x\n```~\n\nnext"]);
});

/** Minimal inert `<template>` DOM parser/serializer covering HTML5 comments, RAWTEXT/RCDATA/plaintext elements, and namespaces. */
function withInertTemplateDom<T>(run: () => T): T {
  const HTML_NS = "http://www.w3.org/1999/xhtml";
  const RAWTEXT = new Set(["script", "style", "textarea", "xmp", "noembed", "noframes", "title", "noscript"]);
  const VOID = new Set(["br", "hr", "img", "input", "meta", "link"]);
  const escapeText = (value: string) => value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
  const escapeAttr = (value: string) => escapeText(value).replace(/"/gu, "&quot;");
  const decode = (value: string) => value
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/giu, (m, hex?: string, dec?: string) => {
      const code = Number.parseInt(hex ?? dec ?? "", hex ? 16 : 10);
      return Number.isSafeInteger(code) ? String.fromCodePoint(code) : m;
    })
    .replace(/&(lt|gt|amp|quot|apos);/gu, (_, name: string) => ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" })[name]!);

  class FakeNode {
    parentNode: FakeNode | null = null;
    readonly childNodes: FakeNode[] = [];
    readonly nodeType: number;
    data: string;
    constructor(nodeType: number, data = "") {
      this.nodeType = nodeType;
      this.data = data;
    }
    appendChild(child: FakeNode): void {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.childNodes.push(child);
    }
    remove(): void {
      if (!this.parentNode) return;
      const index = this.parentNode.childNodes.indexOf(this);
      if (index >= 0) this.parentNode.childNodes.splice(index, 1);
      this.parentNode = null;
    }
    replaceWith(...nodes: FakeNode[]): void {
      const parent = this.parentNode;
      if (!parent) return;
      const index = parent.childNodes.indexOf(this);
      if (index < 0) return;
      for (const node of nodes) node.parentNode = parent;
      parent.childNodes.splice(index, 1, ...nodes);
      this.parentNode = null;
    }
  }

  class FakeElement extends FakeNode {
    readonly attributes: Array<{ name: string; value: string }> = [];
    readonly localName: string;
    readonly namespaceURI: string;
    constructor(localName: string, namespaceURI: string) {
      super(1);
      this.localName = localName;
      this.namespaceURI = namespaceURI;
    }
    setAttribute(name: string, value: string): void {
      const existing = this.attributes.find(attr => attr.name === name);
      if (existing) existing.value = value;
      else this.attributes.push({ name, value });
    }
    getAttribute(name: string): string | null { return this.attributes.find(attr => attr.name === name)?.value ?? null; }
    get innerHTML(): string { return this.childNodes.map(serialize).join(""); }
    hasAttribute(name: string): boolean { return this.attributes.some(attr => attr.name === name); }
    removeAttributeNode(attribute: { name: string; value: string }): void {
      const index = this.attributes.indexOf(attribute);
      if (index >= 0) this.attributes.splice(index, 1);
    }
  }

  const parseHtml = (html: string, fragment: FakeNode): void => {
    const stack: FakeNode[] = [fragment];
    let pos = 0;
    const current = () => stack[stack.length - 1]!;
    const currentNs = () => {
      const top = current();
      return top instanceof FakeElement ? top.namespaceURI : HTML_NS;
    };
    while (pos < html.length) {
      if (html.startsWith("<!--", pos)) {
        const end = html.indexOf("-->", pos + 4);
        const text = end === -1 ? html.slice(pos + 4) : html.slice(pos + 4, end);
        current().appendChild(new FakeNode(8, text));
        pos = end === -1 ? html.length : end + 3;
        continue;
      }
      if (html[pos] === "<") {
        const closeMatch = /^<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>/u.exec(html.slice(pos));
        if (closeMatch) {
          const name = closeMatch[1]!.toLowerCase();
          for (let i = stack.length - 1; i >= 1; i--) {
            if ((stack[i] as FakeElement).localName === name) { stack.length = i; break; }
          }
          pos += closeMatch[0].length;
          continue;
        }
        const openMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^>\s/="']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/u.exec(html.slice(pos));
        if (openMatch) {
          const tag = openMatch[1]!.toLowerCase();
          const ns = tag === "svg" ? "http://www.w3.org/2000/svg" : tag === "math" ? "http://www.w3.org/1998/Math/MathML" : currentNs();
          const el = new FakeElement(tag, ns);
          const attrSource = openMatch[2] ?? "";
          for (const attr of attrSource.matchAll(/([^\s/=>"'`]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gu)) {
            el.setAttribute(attr[1]!.toLowerCase(), decode(attr[2] ?? attr[3] ?? attr[4] ?? ""));
          }
          current().appendChild(el);
          pos += openMatch[0].length;
          if (tag === "plaintext") {
            if (pos < html.length) el.appendChild(new FakeNode(3, html.slice(pos)));
            pos = html.length;
            continue;
          }
          if (RAWTEXT.has(tag)) {
            const closeRe = new RegExp(`</${tag}\\s*>`, "iu");
            const close = closeRe.exec(html.slice(pos));
            const raw = close ? html.slice(pos, pos + close.index) : html.slice(pos);
            if (raw) el.appendChild(new FakeNode(3, raw));
            pos = close ? pos + close.index + close[0].length : html.length;
            continue;
          }
          if (!VOID.has(tag) && openMatch[3] !== "/") stack.push(el);
          continue;
        }
      }
      const next = html.indexOf("<", pos + 1);
      const chunk = next === -1 ? html.slice(pos) : html.slice(pos, next);
      current().appendChild(new FakeNode(3, decode(chunk)));
      pos = next === -1 ? html.length : next;
    }
  };

  const serialize = (node: FakeNode): string => {
    if (node.nodeType === 3) return escapeText(node.data);
    if (node.nodeType === 8) return `<!--${node.data}-->`;
    if (node instanceof FakeElement) {
      const attrs = node.attributes.map(a => ` ${a.name}="${escapeAttr(a.value)}"`).join("");
      if (VOID.has(node.localName)) return `<${node.localName}${attrs}>`;
      return `<${node.localName}${attrs}>${node.childNodes.map(serialize).join("")}</${node.localName}>`;
    }
    return node.childNodes.map(serialize).join("");
  };

  const savedDocument = (globalThis as { document?: unknown }).document;
  const savedMarkdown = (globalThis as { molisFrameMarkdown?: unknown }).molisFrameMarkdown;
  Object.defineProperty(globalThis, "molisFrameMarkdown", {
    configurable: true,
    writable: true,
    value: parseMarkdown,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    writable: true,
    value: {
      createElement(tag: string) {
        assert.equal(tag, "template");
        const content = new FakeNode(11);
        return {
          content,
          get innerHTML() { return serialize(content); },
          set innerHTML(markup: string) { content.childNodes.length = 0; parseHtml(markup, content); },
        };
      },
    },
  });
  try {
    return run();
  } finally {
    if (savedDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: savedDocument });
    if (savedMarkdown === undefined) delete (globalThis as { molisFrameMarkdown?: unknown }).molisFrameMarkdown;
    else Object.defineProperty(globalThis, "molisFrameMarkdown", { configurable: true, writable: true, value: savedMarkdown });
  }
}

test("browser rich-text clean() matches server sanitizer on RAWTEXT/RCDATA tags, comments, and nestingLimit: 30", () => {
  for (const tag of ["noembed", "noframes", "title", "plaintext"] as const) {
    assert.ok((NON_TEXT_TAGS as readonly string[]).includes(tag), `NON_TEXT_TAGS includes ${tag}`);
  }
  withInertTemplateDom(() => {
    const rawtextCases = [
      "<noembed><img src=x onerror=alert(1)></noembed>safe",
      "<noframes><script>alert(1)</script></noframes>safe",
      "<title><img src=x onerror=alert(1)></title>safe",
      "<plaintext><img src=x onerror=alert(1)>",
      "<p>ok</p><plaintext>tail",
    ];
    for (const input of rawtextCases) {
      const server = renderRichText(input);
      const browser = renderBrowserRichText(input);
      assert.equal(browser, server, `RAWTEXT/RCDATA parity for ${JSON.stringify(input)}`);
      assert.doesNotMatch(browser, /onerror|alert|tail|<noembed|<noframes|<title|<plaintext/u);
    }

    const commentCases = [
      "<p>before<!-- secret -->after</p>",
      "<!-- top --><div><!-- nested -->plain</div>",
      "<blockquote><!-- hidden --><strong>bold</strong></blockquote>",
    ];
    for (const input of commentCases) {
      const server = renderRichText(input);
      const browser = renderBrowserRichText(input);
      assert.equal(browser, server, `comment stripping parity for ${JSON.stringify(input)}`);
      assert.doesNotMatch(browser, /<!--|secret|hidden|nested|top/u);
    }

    const depth30 = "<blockquote>".repeat(30) + "ok" + "</blockquote>".repeat(30);
    assert.equal(renderBrowserRichText(depth30), renderRichText(depth30), "30 nested elements preserved identically");
    assert.equal((renderBrowserRichText(depth30).match(/<blockquote>/gu) ?? []).length, 30);

    const depth35 = "<blockquote>".repeat(35) + "ok" + "</blockquote>".repeat(35);
    assert.equal(renderBrowserRichText(depth35), renderRichText(depth35), "nesting beyond 30 unwraps tags identically");
    assert.equal((renderBrowserRichText(depth35).match(/<blockquote>/gu) ?? []).length, 30);
    assert.ok(renderBrowserRichText(depth35).includes("ok"));

    const deepHostile = "<div>".repeat(35) + "<script>evil()</script><noembed>raw</noembed><!-- c --><strong>deep</strong>" + "</div>".repeat(35);
    assert.equal(renderBrowserRichText(deepHostile), renderRichText(deepHostile), "deep disallowed + non-text + comment parity");
    assert.equal(renderBrowserRichText(deepHostile).trim(), "deep");

    const mixedBoundary = "<blockquote>".repeat(29) + "<div><strong>edge</strong></div>" + "</blockquote>".repeat(29);
    assert.equal(renderBrowserRichText(mixedBoundary), renderRichText(mixedBoundary), "mixed disallowed + allowed across depth 30");
  });
});

// 91-4 CUI-11 (Assistant 91-3, Coding 91-4): only a link to a line the Host addressed for this very answer becomes a marker.
test("CUI-11: links to an answer's addressed lines become markers; any other link, line or forged marker stays what it was", () => {
  const sources = [{ anchor: "#ref-a-1", lines: 3 }, null, { anchor: "#ref-a-3", lines: 2 }];
  const label = (cited: { index: number; line: number }) => `<${cited.index}:${cited.line}>`;
  const html = renderRichText("[**Friday**](#ref-a-1-L2), [why](#ref-a-3-L2), [past the end](#ref-a-1-L4), [zero](#ref-a-1-L0), [padded](#ref-a-1-L02), "
    + "[other answer](#ref-b-1-L1), [web](https://example.com), <a data-mw-cite=\"0:1\">forged</a>", { citations: { sources, label } });
  assert.deepEqual([...html.matchAll(/<button class="mw-citation" type="button" data-source-index="(\d+)" data-source-line="(\d+)" aria-label="([^"]*)">(\d+)<\/button>/gu)]
    .map(([, index, line, name, number]) => [index, line, name, number]), [["0", "2", "&lt;0:2&gt;", "1"], ["2", "2", "&lt;2:2&gt;", "3"]]);
  assert.match(html, /<span data-mw-claim><strong>Friday<\/strong><\/span><button/u, "the claim keeps its own markup");
  for (const words of ["past the end", "zero", "padded", "other answer", "forged"]) assert.match(html, new RegExp(`<a>${words}</a>`, "u"), words);
  assert.match(html, /<a href="https:\/\/example.com\/" target="_blank" rel="noopener noreferrer">web<\/a>/u);
  assert.equal(renderRichText("[Friday](#ref-a-1-L2)").includes("mw-citation"), false, "without the answer's sources nothing is a citation");
});

test("CUI-11: a cited line runs to its line feed as the platform gives a pick's lines, and a line past the end is none", async () => {
  const { citationHeader, citationOf, citationPrefix, citationSource, citedLineRange } = await import("@molis-ai/molis-work-plugin-sdk/ui");
  const text = "one\r\n\r\nthree\rfour\nlast";
  // A CRLF's carriage return is shown with neither line; a lone one stays in its line, as it does in the pick's `lines`.
  assert.deepEqual([1, 2, 3, 4].map(line => { const range = citedLineRange(text, line)!; return text.slice(range.start, range.end); }), ["one", "", "three\rfour", "last"]);
  assert.equal(citedLineRange(text, 5), undefined);
  assert.equal(citedLineRange("ends\n", 2)?.start, 5, "a final line break opens an empty last line, as the round counted it");
  assert.deepEqual(citationOf("#ref-a-1-L5", [{ anchor: "#ref-a-1", lines: 5 }]), { index: 0, line: 5 });
  for (const href of ["#ref-a-1-L6", "ref-a-1-L1", "#ref-a-1", "#-L1", "#ref-a-1-L1.5"]) assert.equal(citationOf(href, [{ anchor: "#ref-a-1", lines: 5 }]), null, href);
  // What a send writes is what the page reads: every line the header counts can be located, and the one after it cannot.
  const prefix = citationPrefix(), source = citationSource(prefix, 2, text), header = citationHeader(source);
  assert.notEqual(prefix, citationPrefix(), "each send its own prefix");
  assert.equal(header.first_line, `#ref-${prefix}-2-L1`);
  assert.equal(source.lines, text.split("\n").length);
  assert.deepEqual(citationOf(header.first_line.replace(/L1$/u, `L${source.lines}`), [source]), { index: 0, line: 4 });
  assert.equal(citedLineRange(text, source.lines + 1), undefined);
});

test("formatting that raw HTML leaves open is not there to be opened again in every block", () => {
  // A page opens each of these again in every paragraph after it: with 2,000 of them over 8,000 paragraphs it holds 16 million elements.
  for (const [left, kept] of [
    ["<b a0><i a1></u><font size=1>", ""], ["<b a=\"0</b\">", ""], ["<b a0><!--</b>-->", ""], ["<table><tr><td><b a0></b></table>", "<table><tr><td></table>"],
    ["<strong a0><em a1><code class=language-a>", "<strong><em><code>"], [`<a href="https://a.example/${"x".repeat(900)}"><table></a>`, "<a><table></a>"],
    // Read as a page reads it: a value left empty, a letter that only looks like one, and a link closed around more than a page closes it around.
    ["<x a=\"\" =b=\"<strong a0>\">", "<x a=\"\" =b=\"<strong a0>\">"], ["<\u017fx y=\"<strong a0>\">", "&lt;\u017fx y=\"<strong>\">"],
    [`<a href="https://a.example">${"<div>".repeat(8)}</a>${"</div>".repeat(8)}`, `<a>${"<div>".repeat(8)}</a>${"</div>".repeat(8)}`],
  ] as const) assert.equal(parseMarkdown(`<div>\n${left}</div>\n<p>a`).replace(/\n$/u, ""), `<div>\n${kept}</div>\n<p>a`, left);
  assert.match(parseMarkdown("<div>\n<a href=\"https://a.example\">" + "<p>a".repeat(300)), /^<div>\n<a><p>a/u, "a link that nothing ends");
  // What is closed where it should be is as it was, unread elements and comments aside.
  for (const same of ["<ul>\n<li><a href=\"https://a.example/?a=1&amp;b\" title=\"it's\"><code>1234567</code></a> Fix</li>\n</ul>", "<pre><code class=\"language-js\">a &lt; b<br></code></pre>", "<p align=\"center\"><img src=\"a.png\" alt=\"a &quot;b&quot;\"></p>", "<details open=\"\">\n<summary>More</summary>\n</details>",
    "<pre><code class=\"language-js\"><span>let</span> <em>a</em><br><span>b</span></code></pre>", "<p><a href=\"https://a.example\"><svg width=\"16\"><path d=\"M0\"/></svg> Open</a><svg/>after</p>"])
    assert.equal(parseMarkdown(same), same);
  assert.equal(parseMarkdown("<div>\n1 < 2 <script>\"<b>\"</script><!-- x --></ y>3</div>"), "<div>\n1 &lt; 2 3</div>");
});
