import assert from "node:assert/strict";
import test from "node:test";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { pluginFrameBrowser } from "./fixtures/plugin-frame-browser.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";

test("a candidate at a blank paragraph stays put, and two mounted editors keep search and gap editing separate", { timeout: 120_000 }, async t => {
  const started = Promise.withResolvers<void>(), response = Promise.withResolvers<string>();
  t.after(() => response.resolve(""));
  const original = "原段落不能丢失", title = "项目记录\r\n  更新";
  const browser = await openGoalBrowser(t, true, undefined, async prompt => {
    if (!prompt.includes(original)) return "";
    started.resolve();
    return response.promise;
  });
  if (!browser) return;
  const { projectId, homeDirectory, origin, command, sessionId } = browser;
  const id = builtinPluginUuid("pages");
  browser.observePageClient(id, `if (!host.side) {
    const editor = window.editorModule = page.Editor;
    page.Editor = { ...editor, mount(...args) { return window.owner = editor.mount(...args); } };
  }`, "mounted");
  const frame = await pluginFrameBrowser(t, browser, id);
  const setup = openPagesStore(homeDirectory, projectId!);
  const doc = (() => {
    try {
      return setup.create({ title, body: { type: "doc", content: [
        { type: "paragraph" }, { type: "paragraph", attrs: { note: "原段备注" }, content: [{ type: "text", text: original }] },
      ] } });
    } finally { setup.close(); }
  })();
  await browser.navigate(() => command("Page.navigate", { url: `${origin}/projects/${projectId}/?openPlugin=${id}&openItem=${doc.id}` }, sessionId));
  await frame.waitFor(`window.owner?.view?.state.doc.textContent === ${JSON.stringify(original)}`);
  assert.equal(await frame.evaluate("document.querySelector('[data-pages-title]').value"), title.replace("\r\n", "\n"));
  await frame.evaluate(`(() => {
    const view = owner.view;
    view.focus();
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, 1)));
    void owner.runCommand("continue");
  })()`);
  await started.promise;
  await frame.evaluate(`(() => {
    const view = owner.view;
    view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, 3, view.state.doc.content.size - 1)));
  })()`);
  response.resolve("下一段");
  const area = "document.querySelector('.pages-pop:not([hidden]) textarea')";
  await frame.waitFor(area + "?.value === '下一段'");
  const words = "下一段\n\n  缩进的末行";
  await frame.evaluate(`${area}.value = ${JSON.stringify(words)}`);
  await frame.click(".pages-pop:not([hidden]) .mw-btn--primary");
  await frame.waitFor("owner.view.state.doc.textContent.includes('缩进的末行') && [undefined, 'saved'].includes(document.querySelector('[data-pages-editor-status]').dataset.mwState)");
  const saved = openPagesStore(homeDirectory, projectId!);
  try {
    const record = saved.get(doc.id);
    assert.equal(record.title, title, "editing the body must not normalize an untouched CRLF title");
    const blocks = record.body.content as Array<{ attrs?: { note?: string }; content?: Array<{ text: string }> }>;
    assert.deepEqual(blocks.map(block => block.content?.map(child => child.text).join("") ?? ""), ["", "下一段", "", "  缩进的末行", original]);
    assert.equal(blocks.at(-1)?.attrs?.note, "原段备注");
  } finally { saved.close(); }

  // Two additional views of the shipped editor in one frame exercise the public mount/clipboard contract.
  // No system clipboard, external service or second saved document is involved.
  await frame.evaluate(`(() => {
    const paragraph = text => ({ type: "paragraph", content: [{ type: "text", text }] });
    const mount = (text) => {
      const host = document.createElement("div");
      document.body.append(host);
      const handle = editorModule.mount(host, { doc: { type: "doc", content: [paragraph("朝"), paragraph(text)] } });
      return { host, handle, view: handle.view };
    };
    window.firstEditor = mount("日报");
    window.otherEditor = mount("周报");
    const first = firstEditor.view;
    const mac = /Mac/.test(navigator.platform);
    first.focus();
    first.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "f", code: "KeyF", ctrlKey: !mac, metaKey: mac, keyCode: 70, bubbles: true, cancelable: true }));
  })()`);
  try {
    await frame.waitFor("document.activeElement.matches('.pages-find:not([hidden]) [data-pages-find-query]')");
    assert.deepEqual(await frame.evaluate(`(() => {
      const first = firstEditor.view, other = otherEditor.view;
      const bar = document.activeElement.closest(".pages-find");
      const fill = (selector, value) => {
        const input = bar.querySelector(selector);
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      fill("[data-pages-find-query]", "朝");
      fill("[data-pages-find-replace]", "早");
      other.dispatch(other.state.tr);
      bar.querySelector("button").click();
      return [first.state.doc.textContent, other.state.doc.textContent];
    })()`), ["早日报", "朝周报"]);
    await frame.evaluate("firstEditor.view.dom.querySelector('[data-pages-gap]').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))");
    await frame.waitFor("document.activeElement.matches('[data-pages-provisional]')");
    assert.deepEqual(await frame.evaluate(`(() => {
      const field = document.activeElement, first = firstEditor.view, other = otherEditor.view;
      other.dispatch(other.state.tr);
      field.textContent = "间";
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
      return [first.state.doc.textContent, other.state.doc.textContent];
    })()`), ["早间日报", "朝周报"]);

    assert.deepEqual(await frame.evaluate(`(() => {
      const view = firstEditor.view, schema = view.state.schema;
      const list = schema.node("task_list", { note: "计划" }, [
        schema.node("task_item", { checked: true }, schema.node("paragraph", { note: "按时" }, schema.text("发出"))),
      ]);
      const source = schema.node("doc", null, [list]);
      const copy = view.serializeForClipboard(source.slice(0, source.content.size));
      const data = new DataTransfer();
      data.setData("text/html", copy.dom.innerHTML);
      data.setData("text/plain", "- [x] 发出");
      view.pasteHTML(copy.dom.innerHTML, new ClipboardEvent("paste", { clipboardData: data }));
      const pasted = view.state.doc.content.content.find(node => node.type.name === "task_list");
      return [pasted?.attrs.note, pasted?.firstChild.attrs.checked, pasted?.firstChild.firstChild.attrs.note, pasted?.textContent];
    })()`), ["计划", true, "按时", "发出"]);

    // Updating another view leaves this block menu open. A change to its own document invalidates the position.
    assert.deepEqual(await frame.evaluate(`(() => {
      const a = firstEditor.view, b = otherEditor.view;
      a.focus();
      const slash = new KeyboardEvent("keydown", { key: "/", ctrlKey: true, code: "Slash", keyCode: 191, bubbles: true, cancelable: true });
      a.dom.dispatchEvent(slash);
      const shown = () => !!document.querySelector(".pages-block-menu:not([hidden])");
      const open = shown();
      b.dispatch(b.state.tr.insertText("另", 1));
      const kept = shown();
      a.dispatch(a.state.tr.insert(0, a.state.schema.node("paragraph")));
      b.dispatch(b.state.tr.delete(1, 2));
      return [open, kept, shown()];
    })()`), [true, true, false]);

    // Same view, same text, same version, different document. A delayed confirmation belongs only to the original.
    assert.deepEqual(await frame.evaluate(`(async () => {
      const { host: bench, view } = otherEditor;
      const scope = new AbortController();
      let name = "left-A", target, refreshed = [], written = [];
      bench.addEventListener("molis:surface-landing", event => {
        event.stopPropagation(); target = event.detail;
      }, { signal: scope.signal });
      const port = editorModule.mountPagesLanding({
        bench, view: () => view, signal: scope.signal, open: () => ({ id: name, title: name, version: 7 }),
        refresh: async id => refreshed.push(id),
      });
      const choose = async (words, wait) => {
        port.report();
        const { anchor, head } = target.targets[0], id = target.object.id;
        const choice = {
          title: "插入", landing: target,
          prepare: async () => ({ input: { id, anchor, head, text: words, expected_version: target.version } }),
          run: async () => { written.push(id); await wait; },
        };
        window.dispatchEvent(new CustomEvent("molis:assistant-context-action-chosen", { cancelable: true, detail: choice }));
        await Promise.resolve();
        return bench.querySelector(".pages-landing-preview:not([hidden])")?.parentElement.querySelector(".mw-btn--primary");
      };
      const stale = await choose("甲\\r\\n\\r\\n  乙");
      const preview = [...bench.querySelectorAll(".pages-landing-preview p")].map(p => p.textContent);
      name = "left-B";
      stale.click();
      const done = Promise.withResolvers();
      (await choose("乙", done.promise)).click();
      name = "left-C";
      const current = await choose("丙");
      done.resolve();
      await new Promise(resolve => requestAnimationFrame(resolve));
      const active = current.isConnected;
      current.click();
      await new Promise(resolve => requestAnimationFrame(resolve));
      scope.abort();
      return [preview, written, refreshed, active, !await choose("丁")];
    })()`), [["甲", "", "  乙"], ["left-B", "left-C"], ["left-C"], true, true]);
  } finally {
    await frame.evaluate("for (const editor of [firstEditor, otherEditor]) { editorModule.destroy(editor.handle); editor.host.remove(); }");
  }
});
