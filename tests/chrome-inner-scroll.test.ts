import assert from "node:assert/strict";
import test from "node:test";
import { renderMolisWorkSettingsStylesheet, renderMolisWorkWorkbenchWithPluginStylesheets } from "./workbench-renderer-fixture.js";

test("Capabilities keeps the editor pinned and scrolls its columns", () => {
  const settings = renderMolisWorkSettingsStylesheet();
  const editor = settings.match(/^\s*\.capabilities-editor\s*\{([^}]+)\}/m)?.[1] ?? "";
  const columns = settings.match(/^\s*\.capabilities-columns\s*\{([^}]+)\}/m)?.[1] ?? "";
  const workspace = settings.match(/\.plugin-stage-workspace\s*>\s*\.capabilities-editor\s*\{([^}]+)\}/)?.[1] ?? "";
  for (const rule of [editor, columns, workspace]) {
    assert.match(rule, /\bflex:\s*1\s*;/);
    assert.doesNotMatch(rule, /\bflex:\s*none\b/);
    assert.match(rule, /min-height:\s*0\s*;/);
  }
  assert.match(editor, /overflow:\s*hidden\s*;/);
  assert.doesNotMatch(editor, /overflow:\s*visible\b/);
  assert.match(columns, /overflow:\s*auto\s*;/);
  assert.match(columns, /overscroll-behavior:\s*contain\s*;/);
});

test("Form editors scroll inside their pinned workspace", () => {
  const workbench = renderMolisWorkWorkbenchWithPluginStylesheets();
  const formWorkspace = workbench.match(/\.form-workspace \{[^}]+\}/)?.[0] ?? "";
  assert.match(formWorkspace, /flex: 1;/);
  assert.match(formWorkspace, /overflow: auto;/);
  assert.match(formWorkspace, /overscroll-behavior: contain;/);
  assert.doesNotMatch(formWorkspace, /overflow: visible;/);
  assert.doesNotMatch(formWorkspace, /flex: none;/);
  assert.match(formWorkspace, /min-height: 0;/);
  assert.doesNotMatch(workbench, /plugin-stage-workspace > \.form-workspace \{ flex: none;/);
});
