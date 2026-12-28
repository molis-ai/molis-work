import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { isShelfFailure } from "@molis-ai/molis-work-module-shelf";
import { openTestShelfStore } from "./shelf-direct-actions.js";

test("RAC-2376 RAC-2377 W1-18-SHELF-FORMAT-01 current Shelf data reopens, bad entries are isolated, and foreign versions refuse snapshot/settings untouched", async () => {
  const home = mkdtempSync(join(tmpdir(), "shelf-current-format-"));
  try {
    const store = openTestShelfStore(home);
    const item = await store.admitText("Current copy", "current");
    const filename = join(home, "plugin-files", "system.shelf", "catalog.json"), current = readFileSync(filename, "utf8");
    assert.equal(JSON.parse(current).version, 1);
    assert.equal(openTestShelfStore(home).readFile(item.item_id).bytes.toString("utf8"), "Current copy");
    const changedVersion = JSON.parse(current); changedVersion.version = 99;
    const changedBytes = JSON.stringify(changedVersion); writeFileSync(filename, changedBytes);
    const foreign = openTestShelfStore(home);
    assert.throws(() => foreign.snapshot(), error => isShelfFailure(error) && error.code === "shelf.invalid_file" && error.text_key === "common.error.invalid");
    assert.throws(() => foreign.settings(), error => isShelfFailure(error) && error.code === "shelf.invalid_file" && error.text_key === "common.error.invalid");
    assert.equal(readFileSync(filename, "utf8"), changedBytes, "foreign version file stays untouched on disk (C-11)");
    const missingDigest = JSON.parse(current); delete missingDigest.items[0].copy_hash;
    const oldSource = JSON.parse(current); oldSource.items[0].artifact_source = { project_id: "project", reference: { artifact_id: "line", version: 1 } };
    const missingArray = JSON.parse(current); delete missingArray.items[0].source_item_ids;
    const missingVerdict = JSON.parse(current); delete missingVerdict.items[0].status;
    const missingChildren = JSON.parse(current); delete missingChildren.items[0].children;
    const foreignCopy = JSON.parse(current); foreignCopy.items[0].relative_path = "files/another-item/item.md";
    const malformedKind = JSON.parse(current); malformedKind.items[0].kind = ["markdown"];
    const malformedChild = JSON.parse(current); malformedChild.items[0].children = [null];
    const renderedFailure = JSON.parse(current); renderedFailure.items[0].failure_reason = "Rendered diagnosis";
    const invalidArguments = JSON.parse(current); invalidArguments.items[0].failure_reason = { code: "shelf.job_failed", text_args: { name: [] } };
    const priorVersion = { version: 1, replication: null, items: [{ item_id: "prior-item", kind: "text", title: "Old" }] };
    for (const input of [priorVersion, missingDigest, oldSource, missingArray, missingVerdict, missingChildren,
      foreignCopy, malformedKind, malformedChild, renderedFailure, invalidArguments]) {
      const bytes = JSON.stringify(input); writeFileSync(filename, bytes);
      const reopened = openTestShelfStore(home);
      assert.deepEqual(reopened.snapshot().materials, [], "single corrupted item is isolated and skipped (3C #53)");
      assert.equal(reopened.settings().drop_wheel_enabled, true);
      assert.equal(readFileSync(filename, "utf8"), bytes, "read-time isolation does not rewrite the file");
    }
    const missingJobArray = JSON.parse(current);
    missingJobArray.jobs = [{ job_id: "retained-job", item_id: item.item_id, option_id: null, runtime: "", status: "succeeded" }];
    const jobBytes = JSON.stringify(missingJobArray); writeFileSync(filename, jobBytes);
    const withBadJob = openTestShelfStore(home);
    assert.deepEqual(withBadJob.snapshot().materials.map(entry => entry.item_id), [item.item_id], "valid item survives a single bad job entry");
    assert.deepEqual(withBadJob.snapshot().running_jobs, []);
    assert.equal(readFileSync(filename, "utf8"), jobBytes);
    writeFileSync(filename, current);
    assert.equal((await openTestShelfStore(home).snapshot()).materials[0]?.item_id, item.item_id);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
