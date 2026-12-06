##### tests/security-invariants-sandbox-owner-files.test.ts
✖ failing tests:
test at tests/security-invariants-sandbox-owner-files.test.ts:43:21040
✖ S-64 RAC-357-U1 project: a refused owner-files cleanup releases definitions while preserving the error, uninstall record and retry (330.329417ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected
    Comparison {
      code: 'plugin.definition_conflict',
  +   message: '同一插件的同一份内容不能对应不同 Manifest；请递增版本'
  -   message: /还没清理完/u
    }
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-owner-files.test.ts:466:10)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: ActionError: 同一插件的同一份内容不能对应不同 Manifest；请递增版本
        at Object.definition_conflict (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
        at PluginRuntime.installRecord (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/plugin-runtime/src/index.ts:180:26)
        at PluginRuntime.install (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/plugin-runtime/src/index.ts:140:26)
        at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-owner-files.test.ts:466:31)
        at getActual (node:assert:611:5)
        at strict.throws (node:assert:759:24)
        at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-owner-files.test.ts:466:10)
    expected: { code: 'plugin.definition_conflict', message: /还没清理完/u },
    operator: 'throws',
    diff: 'simple'
  }
test at tests/security-invariants-sandbox-owner-files.test.ts:43:21040
✖ S-64 RAC-357-U1 home: a refused owner-files cleanup releases definitions while preserving the error, uninstall record and retry (214.714333ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected
    Comparison {
      code: 'plugin.definition_conflict',
  +   message: '同一插件的同一份内容不能对应不同 Manifest；请递增版本'
  -   message: /还没清理完/u
    }
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-owner-files.test.ts:466:10)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: ActionError: 同一插件的同一份内容不能对应不同 Manifest；请递增版本
        at Object.definition_conflict (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
        at PluginRuntime.installRecord (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/plugin-runtime/src/index.ts:180:26)
        at PluginRuntime.install (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/plugin-runtime/src/index.ts:140:26)
        at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-owner-files.test.ts:466:31)
        at getActual (node:assert:611:5)
        at strict.throws (node:assert:759:24)
        at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-owner-files.test.ts:466:10)
    expected: { code: 'plugin.definition_conflict', message: /还没清理完/u },
    operator: 'throws',
    diff: 'simple'
  }
##### tests/security-invariants-skill-authoring.test.ts
✖ failing tests:
test at tests/security-invariants-skill-authoring.test.ts:4:6714
✖ SKL-41-2-AU-02 B42-F06 B42-F07 B42-F08 removal takes only the settings door, and no Agent or plugin can write or remove one. A same-name rebuild has its own identity. (474.530291ms)
  AssertionError [ERR_ASSERTION]: Expected "actual" to be strictly unequal to:
  'alpha'
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-skill-authoring.test.ts:140:12)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 'alpha',
    expected: 'alpha',
    operator: 'notStrictEqual',
    diff: 'simple'
  }
##### tests/security-invariants-plugin-lifecycle.test.ts
✖ failing tests:
test at tests/security-invariants-plugin-lifecycle.test.ts:1:14568
✖ RAC-2298 S-84 installing identical bytes preserves quarantine, data and consents (1138.753833ms)
  Error: ENOENT: no such file or directory, chmod '/private/var/folders/9l/7rcf4m9j1v34yvy6jf3jpdsc0000gn/T/installed-package-host-e7mTJa/plugin-packages/a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9/bundle.json'
      at async replaceKeptPackage (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-lifecycle.test.ts:232:3)
      at async quarantine (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-lifecycle.test.ts:247:3)
      at async TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-plugin-lifecycle.test.ts:261:5)
    errno: -2,
    code: 'ENOENT',
    syscall: 'chmod',
    path: '/private/var/folders/9l/7rcf4m9j1v34yvy6jf3jpdsc0000gn/T/installed-package-host-e7mTJa/plugin-packages/a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9/bundle.json'
  }
##### tests/security-invariants-sandbox-signed-resources.test.ts
✖ failing tests:
test at tests/security-invariants-sandbox-signed-resources.test.ts:33:6608
✖ RAC2866 RAC2870 real signed partition libraries persist and remain isolated by package and by partition; invalid scope/names/DDL fail at preview before any owner record (batch 109-3) (3618.789459ms)
  AssertionError [ERR_ASSERTION]: Missing expected rejection.
      at async TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-sandbox-signed-resources.test.ts:214:3)
    generatedMessage: false,
    code: 'ERR_ASSERTION',
    actual: undefined,
    expected: { code: 'plugin.definition_conflict' },
    operator: 'rejects',
    diff: 'simple'
  }
##### tests/security-invariants-partition-isolation.test.ts
✖ failing tests:
test at tests/security-invariants-partition-isolation.test.ts:2:44656
✖ UPP-21 batch 107 a signed package with a library in each partition installs in its partition instance and upgrades there; the old Manifest's settings are read from the Home install table (1123.84325ms)
  AssertionError [ERR_ASSERTION]: the Home row retains the plugin execution boundary
  'host' !== 'sandbox'
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-partition-isolation.test.ts:914:14)
      at async withPartitions (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-partition-isolation.test.ts:45:12)
    generatedMessage: false,
    code: 'ERR_ASSERTION',
    actual: 'host',
    expected: 'sandbox',
    operator: 'strictEqual',
    diff: 'simple'
  }
##### tests/security-invariants-broken-package-uninstall.test.ts
✖ failing tests:
test at tests/security-invariants-broken-package-uninstall.test.ts:1:4227
✖ B27-UN-01 S-94 a package whose kept package is altered is listed with its code and comes off from its trusted row (1490.651417ms)
  Error: ENOENT: no such file or directory, chmod '/private/var/folders/9l/7rcf4m9j1v34yvy6jf3jpdsc0000gn/T/molis-test-home-aZqLHO/plugin-packages/a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9/index.mjs'
      at chmodSync (node:fs:2042:11)
      at alterEntrypoint (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-broken-package-uninstall.test.ts:37:3)
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-broken-package-uninstall.test.ts:90:111)
    errno: -2,
    code: 'ENOENT',
    syscall: 'chmod',
    path: '/private/var/folders/9l/7rcf4m9j1v34yvy6jf3jpdsc0000gn/T/molis-test-home-aZqLHO/plugin-packages/a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9/index.mjs'
  }
test at tests/security-invariants-broken-package-uninstall.test.ts:1:13704
✖ B47-F3 S-94 project package repair keeps the exact installation and its data (2034.898375ms)
  AssertionError [ERR_ASSERTION]: Missing expected rejection.
      at async TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/security-invariants-broken-package-uninstall.test.ts:292:5)
    generatedMessage: false,
    code: 'ERR_ASSERTION',
    actual: undefined,
    operator: 'rejects',
    diff: 'simple'
  }
##### tests/plugin-uninstall-retained.e2e.test.ts
✖ failing tests:
test at tests/plugin-uninstall-retained.e2e.test.ts:1:1279
✖ BL-915 B27-UN-02 B27-UN-04 B27-UN-05 a signed package taken off in a project shows what it left in place of its row in that project's 插件 list until 「知道了」, and a stopped clean-up is said and retried in its row, by pointer and by keyboard (1815.566791ms)
  Error: MOLIS_WORK_TEST_CHROME must select an absolute dedicated test browser
      at requiredHeadlessTestBrowser (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/fixtures/dedicated-headless-browser.ts:8:51)
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-uninstall-retained.e2e.test.ts:69:64)
##### apps/sync-worker/test.mjs
node:internal/modules/esm/resolve:271
    throw new ERR_MODULE_NOT_FOUND(
          ^

Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/fixtures/personal-sync-coordinator.js' imported from /Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/fixtures/runtime-personal-sync.ts
    at finalizeResolution (node:internal/modules/esm/resolve:271:11)
    at moduleResolve (node:internal/modules/esm/resolve:861:10)
    at defaultResolve (node:internal/modules/esm/resolve:988:11)
    at #cachedDefaultResolve (node:internal/modules/esm/loader:697:20)
    at #resolveAndMaybeBlockOnLoaderThread (node:internal/modules/esm/loader:714:38)
    at ModuleLoader.resolveSync (node:internal/modules/esm/loader:746:52)
    at #resolve (node:internal/modules/esm/loader:679:17)
    at ModuleLoader.getOrCreateModuleJob (node:internal/modules/esm/loader:599:35)
    at ModuleJob.syncLink (node:internal/modules/esm/module_job:162:33)
    at ModuleJob.link (node:internal/modules/esm/module_job:252:17) {
  code: 'ERR_MODULE_NOT_FOUND',
  url: 'file:///Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/fixtures/personal-sync-coordinator.js'
}

Node.js v24.15.0
