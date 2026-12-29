import assert from "node:assert/strict";
import test from "node:test";
import { browserModule } from "./fixtures/workbench-browser-module.js";

function prompt(multiline: boolean) {
  class Element extends EventTarget {
    dataset = {};
    isConnected = true;
    value = "";
    append() {}
    setAttribute() {}
    close() {}
    showModal() {}
    select() {}
    remove() { this.isConnected = false; }
    focus() { document.activeElement = this; }
    requestSubmit() { this.dispatchEvent(new Event("submit", { cancelable: true })); }
  }
  const opener = new Element(), nodes = new Map<string, Element>();
  const document = { activeElement: opener, body: new Element(), createElement(tag: string) {
    const node = new Element();
    nodes.set(tag, node);
    return node;
  } };
  const { openPageDialog } = browserModule("page-dialog", { document, HTMLElement: Element, crypto });
  const reply = openPageDialog({ title: "Rename", confirmLabel: "Save", cancelLabel: "Cancel" }, { initial: "案", multiline });
  const dialog = nodes.get("dialog")!, field = nodes.get(multiline ? "textarea" : "input")!;
  const press = (key: "ctrlKey" | "metaKey", isComposing: boolean, keyCode: number) =>
    dialog.dispatchEvent(Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", [key]: true, isComposing, keyCode }));
  return { reply, dialog, field, press, document, opener };
}

for (const multiline of [false, true]) {
  test("VUX-29 confirming an IME candidate keeps the " + (multiline ? "multiline" : "single-line") + " prompt open until submission", async () => {
    const { reply, dialog, field, press, document, opener } = prompt(multiline);
    field.value = "かけ";
    assert.ok(press("ctrlKey", true, 13));
    assert.ok(press("metaKey", false, 229));
    assert.ok(dialog.isConnected && document.activeElement === field);
    const text = multiline ? " 書けた\n第２案 " : " 書けた 📝 ";
    field.value = text;
    assert.ok(!press(multiline ? "metaKey" : "ctrlKey", false, 13));
    assert.equal(await reply, text);
    assert.ok(!dialog.isConnected && document.activeElement === opener);
  });
}

test("VUX-29 cancelling after a candidate returns no text and restores focus", async () => {
  const { reply, dialog, field, press, document, opener } = prompt(false);
  field.value = "改名";
  press("metaKey", true, 229);
  dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  assert.equal(await reply, null);
  assert.ok(!dialog.isConnected && document.activeElement === opener);
});
