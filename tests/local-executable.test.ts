import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  WINDOWS_DIRECT_EXECUTABLE_EXTENSIONS,
  executableCandidateNames,
  isDirectExecutableForPlatform,
  resolveLocalExecutable,
  windowsDirectPathext,
} from "@molis-ai/molis-work-service-runtime-host";

const WIN32_DEFAULT = { platform: "win32" as const, pathext: ".COM;.EXE;.BAT;.CMD" };

async function writeExecutable(filePath: string, content = "binary"): Promise<string> {
  await writeFile(filePath, content);
  await chmod(filePath, 0o755);
  return filePath;
}

test("BL-windows-pathext-batch-files: C-06 filters Windows PATHEXT to direct OS process images (.exe, .com) and rejects batch/script wrappers", () => {
  assert.deepEqual([...WINDOWS_DIRECT_EXECUTABLE_EXTENSIONS].sort(), [".com", ".exe"]);
  assert.deepEqual(windowsDirectPathext(".COM;.EXE;.BAT;.CMD;.VBS;.JS;.PS1;.MSC"), [".COM", ".EXE"]);
  assert.deepEqual(windowsDirectPathext(".bat;.cmd;.exe;.EXE;.com"), [".exe", ".com"]);
  assert.deepEqual(windowsDirectPathext(".BAT;.CMD"), []);

  assert.equal(isDirectExecutableForPlatform("C:\\Program Files\\Git\\cmd\\git.exe", "win32"), true);
  assert.equal(isDirectExecutableForPlatform("C:\\Windows\\System32\\tree.COM", "win32"), true);
  assert.equal(isDirectExecutableForPlatform("C:\\Users\\me\\AppData\\Roaming\\npm\\pnpm.cmd", "win32"), false);
  assert.equal(isDirectExecutableForPlatform("C:\\Users\\me\\AppData\\Roaming\\npm\\pnpm.bat", "win32"), false);
  assert.equal(isDirectExecutableForPlatform("C:\\Users\\me\\AppData\\Roaming\\npm\\pnpm", "win32"), false);
  assert.equal(isDirectExecutableForPlatform("/usr/local/bin/pnpm", "darwin"), true);
  assert.equal(isDirectExecutableForPlatform("/usr/local/bin/pnpm", "linux"), true);

  assert.deepEqual(executableCandidateNames("pnpm.cmd", WIN32_DEFAULT), []);
  assert.deepEqual(executableCandidateNames("pnpm.BAT", WIN32_DEFAULT), []);
  assert.deepEqual(executableCandidateNames("pnpm.ps1", WIN32_DEFAULT), []);
  assert.deepEqual(executableCandidateNames("git", WIN32_DEFAULT), ["git.com", "git.COM", "git.exe", "git.EXE"]);
});

test("BL-windows-pathext-batch-files: simulated win32 resolution skips .cmd/.bat to hit .exe and returns null when only .cmd/.bat exists", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "molis-local-exec-win32-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const firstDir = join(root, "first-bin");
  const secondDir = join(root, "second-bin");
  await mkdir(firstDir);
  await mkdir(secondDir);

  // Same directory holding .bat, .cmd, extensionless wrapper, and .exe: skips batch/script files and hits .exe even if PATHEXT lists .BAT;.CMD first.
  await writeExecutable(join(firstDir, "tool"), "#!/bin/sh\n");
  await writeExecutable(join(firstDir, "tool.bat"), "@echo off\r\n");
  await writeExecutable(join(firstDir, "tool.cmd"), "@echo off\r\n");
  const expectedExe = await writeExecutable(join(firstDir, "tool.exe"), "MZ");

  assert.equal(resolveLocalExecutable("tool", firstDir, WIN32_DEFAULT), expectedExe);
  assert.equal(
    resolveLocalExecutable("tool", firstDir, { platform: "win32", pathext: ".BAT;.CMD;.EXE;.COM" }),
    expectedExe,
    "PATHEXT listing .BAT/.CMD ahead of .EXE still skips batch files under C-06 shell:false",
  );

  // Directory containing ONLY .cmd / .bat / extensionless wrapper: returns null rather than misreporting a batch file as spawnable.
  await writeExecutable(join(firstDir, "onlybatch"), "#!/bin/sh\n");
  await writeExecutable(join(firstDir, "onlybatch.cmd"), "@echo off\r\n");
  await writeExecutable(join(firstDir, "onlybatch.bat"), "@echo off\r\n");
  assert.equal(resolveLocalExecutable("onlybatch", firstDir, WIN32_DEFAULT), null);

  // Multi-directory PATH where earlier directory only has `npm.cmd` and later directory has `npm.exe`: skips `firstDir/npm.cmd` to hit `secondDir/npm.exe`.
  const batchNpm = await writeExecutable(join(firstDir, "npm.cmd"), "@echo off\r\n");
  const binaryNpm = await writeExecutable(join(secondDir, "npm.exe"), "MZ");
  assert.equal(resolveLocalExecutable("npm", `${firstDir};.;relative;${secondDir}`, WIN32_DEFAULT), binaryNpm);

  // Explicit .cmd / .bat bare names or absolute paths are rejected as non-direct executables on win32.
  assert.equal(resolveLocalExecutable("tool.cmd", firstDir, WIN32_DEFAULT), null);
  assert.equal(resolveLocalExecutable("tool.bat", firstDir, WIN32_DEFAULT), null);
  assert.equal(resolveLocalExecutable(batchNpm, firstDir, WIN32_DEFAULT), null);
  assert.equal(resolveLocalExecutable(join(firstDir, "onlybatch.bat"), firstDir, WIN32_DEFAULT), null);

  // Explicit .exe / .com bare names and absolute paths succeed on win32.
  assert.equal(resolveLocalExecutable("tool.exe", firstDir, WIN32_DEFAULT), expectedExe);
  assert.equal(resolveLocalExecutable(expectedExe, "", WIN32_DEFAULT), expectedExe);
  const legacyCom = await writeExecutable(join(secondDir, "tree.com"), "MZ");
  assert.equal(resolveLocalExecutable("tree", secondDir, WIN32_DEFAULT), legacyCom);
  assert.equal(resolveLocalExecutable("tree.com", secondDir, WIN32_DEFAULT), legacyCom);
  assert.equal(resolveLocalExecutable(legacyCom, "", WIN32_DEFAULT), legacyCom);
});
