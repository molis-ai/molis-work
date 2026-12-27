import assert from "node:assert/strict";
import test from "node:test";
import { createWorkbenchUiHost } from "@molis-ai/molis-work-app-workbench";
import { artifactReferenceUiContribution } from "@molis-ai/molis-work-app-workbench/testing";
import { isProjectReference, renderArtifactReference } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { runWithLocale } from "@molis-ai/molis-work-host-base";

installHostUiText();
const host = createWorkbenchUiHost([]);
const render = (value: string, label = value) => {
  const html = host.mountDeclared({ contribution_id: artifactReferenceUiContribution.descriptor.contribution_id, surface: "reference", model: { value, label } }).html;
  assert.equal(html, renderArtifactReference(value, label));
  return html;
};

test("Workbench mounts Artifact links with the unchanged file endpoint", () => {
  const html = runWithLocale("zh", () => render("project://notes/result.md#summary", "Results <2026>"));
  assert.match(html, /href="\/api\/project-references\/project%3A%2F%2Fnotes%2Fresult.md%23summary" data-project-reference/);
  // It opens in the workbench's overlay, not a new browser tab (specs/artifact-positioning P18).
  assert.match(html, /data-project-reference/);
  assert.doesNotMatch(html, /target="_blank"[^>]*data-project-reference/);
  assert.match(html, /<span>Results &lt;2026&gt;<\/span>/);
  assert.doesNotMatch(html, /data-copy-value/);
});

test("Artifact reference embeds retain external links and copy-only opaque or unsafe local references", () => runWithLocale("zh", () => {
  assert.match(render("https://example.com/report?a=1&b=2"), /href="https:\/\/example.com\/report\?a=1&amp;b=2"/);
  for (const value of ["file:///private/result.txt", "javascript:alert(1)", "project://../secret.txt", "project:///etc/passwd", "opaque-result", ""]) {
    assert.equal(isProjectReference(value), false);
    const html = render(value);
    assert.match(html, /<button class="inline-ref" type="button" data-copy-value=/);
    assert.doesNotMatch(html, /<a\b/);
  }
}));

test("Artifact reference translation remains request-local and untrusted labels stay escaped", () => {
  const english = runWithLocale("en", () => render('opaque" onclick="bad', '<img src=x onerror="bad">'));
  assert.match(english, /title="Copy reference"/);
  assert.match(english, /data-copy-value="opaque&quot; onclick=&quot;bad"/);
  assert.doesNotMatch(english, /<img| onclick="/);
  assert.match(runWithLocale("zh-CN", () => render("opaque")), /title="复制引用"/);
});
