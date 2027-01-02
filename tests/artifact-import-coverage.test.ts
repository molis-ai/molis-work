// @requires-platform darwin
import "./fixtures/own-home.js";
import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readOriginalText } from "../apps/local-host/dist/artifact-document-import.js";
import { pdf } from "./fixtures/material-pdf.js";
import { blankPng } from "./fixtures/office-files.js";

for (const kind of ["image", "empty frame", "mixed PDF", "complete PDF"] as const) {
  test(`import reports how much of the ${kind} the native reader processed`, { skip: process.platform !== "darwin" }, async t => {
    const home = await mkdtemp(join(tmpdir(), "artifact-native-coverage-"));
    const helper = join(home, "extract");
    const before = process.env.MOLIS_MATERIAL_NATIVE_HELPER;
    t.after(async () => {
      if (before === undefined) delete process.env.MOLIS_MATERIAL_NATIVE_HELPER;
      else process.env.MOLIS_MATERIAL_NATIVE_HELPER = before;
      await rm(home, { recursive: true, force: true });
    });
    const image = kind === "image" || kind === "empty frame";
    const text = kind === "empty frame" ? "" : "Recognized content";
    const full = kind === "complete PDF";
    const result = { text, extractor: image ? "macos-vision" : "macos-pdfkit-vision",
      pages: [{ number: 1, text, method: "vision-ocr" }],
      coverage: { status: full ? "sufficient" : text ? "partial" : "insufficient", processed_pages: 1, total_pages: full ? 1 : 2,
        issue_codes: full ? [] : [image ? { code: "first_frame_only" } : { code: "pdf_page_unreadable", page: 2 }] } };
    await writeFile(helper, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(result))});\n`, { mode: 0o700 });
    process.env.MOLIS_MATERIAL_NATIVE_HELPER = helper;
    const read = await readOriginalText(image ? { filename: "animated.png", bytes: Buffer.from(blankPng()) }
      : { filename: "scan.pdf", bytes: pdf(full ? [""] : ["", ""]) });
    if (text) assert.ok(read.text.includes(text), JSON.stringify(read));
    else assert.equal(read.text, "");
    const key = image ? text ? "workbench.import.warning-first-frame" : "workbench.import.warning-first-frame-empty"
      : full ? "workbench.import.warning-scanned-pdf" : "workbench.import.warning-scanned-pdf-partial";
    assert.deepEqual(read.warnings, [{ key }]);
  });
}
