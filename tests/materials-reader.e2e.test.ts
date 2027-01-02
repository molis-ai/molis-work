import assert from "node:assert/strict";
import test from "node:test";
import { openGoalBrowser } from "./fixtures/goal-browser.js";
import { seedBoard } from "./fixtures/goal-application.js";

test("shared file reader keeps the selection tied to the displayed text", { timeout: 90_000 }, async t => {
  const b = await openGoalBrowser(t, "user", seedBoard, null); if (!b) return;
  await b.navigate(() => b.command("Page.navigate", { url: b.origin + "/projects/" + b.projectId + "/" }, b.sessionId));
  await b.waitFor("!!globalThis.molisWorkMaterials");
  await b.evaluate(`(() => {
    const root = document.createElement("div");
    root.innerHTML = '<div data-tools><button data-stage-materials="quote"></button><button data-stage-materials="pin"></button><span data-held></span><button data-stage-materials="add"></button><p data-problem></p></div><div data-body></div>';
    document.body.append(root);
    const field = name => root.querySelector('[data-' + name + ']');
    window.control = name => root.querySelector('[data-stage-materials="' + name + '"]');
    const body = window.contentBox = field("body");
    const subject = {kind:"workspace_file",id:"folder:notes.txt"};
    window.openText = async (data, media_type = "text/plain", revision = "a".repeat(64)) => {
      window.taken = []; window.captures = []; window.pending = Promise.withResolvers();
      window.reader?.close();
      window.reader ??= molisWorkMaterials.materialsReader({
        name:"stage-materials", body, tools:field("tools"), held:field("held"), problem:field("problem"),
        esc:text => String(text).replaceAll("&", "&amp;").replaceAll("<","&lt;"),
        renderFile:file => {body.textContent = file.data;}, take:item => taken.push(item.ref.pin.mode),
        post:async (url,request) => {
          if (url.endsWith('/read')) return {text:"fresh",read_revision:"b".repeat(64)};
          captures.push(request);
          await pending.promise;
          return {ref:{subject,pin:{mode:"snapshot",version:{version_uuid:"version"}}}};
        },
      });
      return reader.open({file:{subject,title:"notes.txt",encoding:"utf8",media_type,revision,data},isCurrent:()=>true});
    };
    window.selectWord = word => {
      const node = contentBox.querySelector('pre').firstChild, at = node.data.indexOf(word);
      const selection = window.getSelection();
      selection.setBaseAndExtent(node, at, node, at + word.length);
      control("quote").click();
    };
  })()`);
  await t.test("the UTF-16 range includes the original carriage returns and leading newline", async () => {
    const raw = "\r\nfirst🪁\r\n\r\nchosen & <example>\r\nafter";
    await b.evaluate("openText(" + JSON.stringify(raw) + ")");
    const pair = await b.evaluate(`selectWord("chosen & <example>"); pending.resolve(); [captures.at(-1).start,captures.at(-1).end]`) as [number, number];
    assert.equal(raw.slice(...pair), "chosen & <example>");
  });
  await t.test("paragraph choices show the whole selection and split on blank lines in Windows files", async () => {
    const words = "A".repeat(120) + "🪁";
    await b.evaluate("openText(" + JSON.stringify(words + "\r\n\r\nSecond") + ")");
    assert.deepEqual(await b.evaluate(`control('quote').click(); Array.from(contentBox.parentNode.querySelectorAll('[role=option]'),row=>row.textContent)`), [words, "Second"]);
  });
  await t.test("adding while a passage is being saved never hands over the whole file", async () => {
    await b.evaluate('openText("personal\\nshare\\nother")');
    await b.evaluate("selectWord('share'); control('add').click(); control('pin').click(); pending.resolve()");
    await b.waitFor("!!control('drop')");
    assert.deepEqual(await b.evaluate("control('add').click(); [captures.length, taken]"), [1,["snapshot"]]);
  });
  await t.test("a new file does not inherit the previous file’s pending actions", async () => {
    await b.evaluate("openText('old')");
    await b.evaluate("selectWord('old'); window.previous = pending");
    await b.evaluate("openText('new')");
    await b.evaluate("selectWord('new'); previous.resolve()");
    const view = await b.evaluate("[captures.length,control('quote').getAttribute('aria-disabled'),!!control('drop')]");
    await b.evaluate("pending.resolve()");
    assert.deepEqual(view, [1,"true",false]);
    await b.waitFor("!!control('drop') && !control('quote').hasAttribute('aria-disabled')");
  });
  await t.test("if the second read fits in one window, the preview renders those words", async () => {
    await b.evaluate("openText('placeholder','text/markdown','size:1234567')");
    assert.equal(await b.evaluate("contentBox.textContent"), "fresh");
  });
  await t.test("reopening a file keeps its latest contents and the same title in the Assistant context", async () => {
    const current = await b.evaluate(`(async () => {
      const stage = document.querySelector('[data-work-surface="materials"]:not([data-pane-clone])');
      const original = window.molisWorkRequest, reads = [];
      const show = itemId => stage.dispatchEvent(new CustomEvent('molis-work:select-item', {detail:{itemId}}));
      const file = title => ({title, encoding:"utf8", media_type:"text/plain", revision:"a".repeat(64), data:title});
      window.molisWorkRequest = Object.assign((path, options) => {
        if (!path.includes('/api/materials/content?')) return original(path, options);
        const read = Promise.withResolvers();
        reads.push(read);
        return read.promise;
      }, original);
      try {
        show('folder:one.txt'); show('folder:two.txt'); show('folder:one.txt');
        reads[2].resolve(file("latest")); await reads[2].promise;
        reads[1].resolve(file("other")); await reads[1].promise;
        reads[0].resolve(file("old")); await reads[0].promise;
        await new Promise(resolve => requestAnimationFrame(resolve));
        return [reads.length, stage.querySelector('[data-materials-stage-body]').textContent,
          JSON.parse(stage.dataset.assistantContext).object.title];
      } finally { window.molisWorkRequest = original; }
    })()`);
    assert.deepEqual(current, [3,"latest","latest"]);
  });
});
