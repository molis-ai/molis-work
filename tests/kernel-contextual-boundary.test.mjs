import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkKernelContextualBoundary } from "../scripts/check-package-boundaries.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("real repository passes kernel core vs contextual purity boundary", () => {
  assert.deepEqual(checkKernelContextualBoundary(repositoryRoot), []);
});

test("rejects kernel core importing contextual ranking", () => {
  const root = mkdtempSync(path.join(tmpdir(), "kernel-contextual-core-"));
  try {
    mkdirSync(path.join(root, "packages/kernel/src/contextual"), { recursive: true });
    writeFileSync(path.join(root, "packages/kernel/src/action-service.ts"), 'import { contextualCandidates } from "./contextual.js";\n');
    writeFileSync(path.join(root, "packages/kernel/src/index.ts"), 'export * from "./contextual/destinations.js";\n');
    const errors = checkKernelContextualBoundary(root);
    assert.equal(errors.length, 2);
    assert.match(errors[0], /kernel core must not import contextual ranking/);
    assert.match(errors[1], /kernel core must not import contextual ranking/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("rejects I/O or non-contract imports in kernel contextual ranking", () => {
  const root = mkdtempSync(path.join(tmpdir(), "kernel-contextual-pure-"));
  try {
    mkdirSync(path.join(root, "packages/kernel/src/contextual"), { recursive: true });
    writeFileSync(path.join(root, "packages/kernel/src/contextual.ts"), 'import fs from "node:fs";\nimport { createHash } from "node:crypto";\n');
    writeFileSync(path.join(root, "packages/kernel/src/contextual/destinations.ts"), 'import { ActionService } from "../action-service.js";\n');
    const errors = checkKernelContextualBoundary(root).sort();
    assert.equal(errors.length, 2);
    assert.match(errors[0], /must remain pure.*node:fs/);
    assert.match(errors[1], /must remain pure.*\.\.\/action-service\.js/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
