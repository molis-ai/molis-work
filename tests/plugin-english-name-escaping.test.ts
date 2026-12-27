import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { escapeHtml, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginTabTitles } from "@molis-ai/molis-work-app-workbench";
import { renderPluginMarket, renderPluginTabTitlesData } from "@molis-ai/molis-work-app-workbench/testing";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";

installHostUiText();
const primitives = { readText: t.text, escapeHtml, icon: (name: string) => `<svg data-icon="${name}"></svg>` };
const HOSTILE = '</script><img src=x onerror="alert(1)">';

/** The publisher's title enters the shell through the Host's directory. */
function hostileDirectory() {
  const directory = runWithLocale("en", () => pagePluginDirectory());
  const todo = directory.find(entry => entry.plugin_id === builtinPluginUuid("todo"));
  assert.ok(todo?.ui.views.some(view => view.slot === "navigator"));
  return directory.map(entry => entry === todo
    ? { ...entry, name: HOSTILE, ui: { ...entry.ui, views: entry.ui.views.map(view => view.slot === "navigator" ? { ...view, title: HOSTILE } : view) } }
    : entry);
}

test("RAC-1727 RAC-2732-1 the shell's title data cannot terminate its inert JSON block", () => {
  const titles = renderPluginTabTitlesData(pluginTabTitles(hostileDirectory()));
  assert.match(titles, /^<script type="application\/json" id="workbench-plugin-titles" data-ui-language-model>/u);
  assert.match(titles, new RegExp(String.raw`"${builtinPluginUuid("todo")}":"\\u003c/script\\u003e\\u003cimg`, "u"));
  assert.doesNotMatch(titles, /<img/u);
  assert.equal(titles.match(/<\/script>/gu)?.length, 1);
  const json = titles.slice(titles.indexOf(">") + 1, titles.lastIndexOf("</script>"));
  assert.equal(JSON.parse(json)[builtinPluginUuid("todo")], HOSTILE);
});

test("RAC-1727 RAC-2732-3 the production market heading escapes the publisher title", () => {
  const market = renderPluginMarket(primitives, hostileDirectory());
  assert.match(market, /<h3>&lt;\/script&gt;&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;<\/h3>/u);
  assert.doesNotMatch(market, /<img src=x/u);
});
