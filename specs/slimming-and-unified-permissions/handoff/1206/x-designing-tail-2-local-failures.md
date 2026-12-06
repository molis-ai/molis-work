##### tests/installed-plugin-host.test.ts (main 2eca28fa69 passes all)
✖ failing tests:

test at tests/installed-plugin-host.test.ts:1:9096
✖ Host discovery and invocation keep the installed identity across an upgrade and never run what the actions call (2000.094ms)
  AssertionError [ERR_ASSERTION]: user discovers the installed action
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:179:14)
    generatedMessage: false,
    code: 'ERR_ASSERTION',
    actual: false,
    expected: true,
    operator: '==',
    diff: 'simple'
  }

test at tests/installed-plugin-host.test.ts:1:12420
✖ QEA-81 SYS-15-S1 Host restores retained installed actions and scheduled operations, retains data across restart and leaves authoring untouched (931.409125ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  
  0 !== 3
  
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:223:12)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: 0,
    expected: 3,
    operator: 'strictEqual',
    diff: 'simple'
  }

test at tests/installed-plugin-host.test.ts:2:358
✖ explicitly disabled installations stay disabled after Host restart and only an explicit enable restores discovery (844.944209ms)
  Error [ActionError]: 找不到这个插件
      at Object.plugin_not_found (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
      at ProjectService.addPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-service.ts:135:27)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:27:39)
      at Function.immediate (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/storage/src/sqlite-connection.ts:231:24)
      at ProjectPluginMembershipService.set (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:30:8)
      at Object.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/index.ts:143:67)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:103)
      at bumpAnd (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:576:18)
      at MolisWorkProjectCatalog.MolisWorkProjectCatalog.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:60)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:148:13) {
    code: 'catalog.plugin_not_found',
    kind: 'invalid'
  }

test at tests/installed-plugin-host.test.ts:2:2288
✖ an installation is restored from its install record alone, and a missing package is reported without borrowing another installation or granting what the package declares (501.277291ms)
  AssertionError [ERR_ASSERTION]: restored from the install record, with no separate approval
  
  0 !== 3
  
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:324:12)
    generatedMessage: false,
    code: 'ERR_ASSERTION',
    actual: 0,
    expected: 3,
    operator: 'strictEqual',
    diff: 'simple'
  }

test at tests/installed-plugin-host.test.ts:2:6697
✖ a disabled installation switches versions and stays disabled, before and after a restart, and enable starts the version it is on (810.319167ms)
  Error [ActionError]: 找不到这个插件
      at Object.plugin_not_found (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
      at ProjectService.addPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-service.ts:135:27)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:27:39)
      at Function.immediate (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/storage/src/sqlite-connection.ts:231:24)
      at ProjectPluginMembershipService.set (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:30:8)
      at Object.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/index.ts:143:67)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:103)
      at bumpAnd (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:576:18)
      at MolisWorkProjectCatalog.MolisWorkProjectCatalog.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:60)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:148:13) {
    code: 'catalog.plugin_not_found',
    kind: 'invalid'
  }

test at tests/installed-plugin-host.test.ts:2:9620
✖ UPP-21 S-partition-isolation an installed package follows the membership read of the shipped plugins: unknown lists and starts none, a bound catalog starts the member and keeps a switched-off one off (839.6555ms)
  Error [ActionError]: 找不到这个插件
      at Object.plugin_not_found (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
      at ProjectService.addPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-service.ts:135:27)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:27:39)
      at Function.immediate (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/storage/src/sqlite-connection.ts:231:24)
      at ProjectPluginMembershipService.set (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:30:8)
      at Object.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/index.ts:143:67)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:103)
      at bumpAnd (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:576:18)
      at MolisWorkProjectCatalog.MolisWorkProjectCatalog.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:60)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:148:13) {
    code: 'catalog.plugin_not_found',
    kind: 'invalid'
  }

test at tests/installed-plugin-host.test.ts:2:12545
✖ P1-10 a refresh that reaches an installation another refresh is starting returns only once that start has finished (837.277125ms)
  Error [ActionError]: 找不到这个插件
      at Object.plugin_not_found (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
      at ProjectService.addPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-service.ts:135:27)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:27:39)
      at Function.immediate (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/storage/src/sqlite-connection.ts:231:24)
      at ProjectPluginMembershipService.set (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:30:8)
      at Object.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/index.ts:143:67)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:103)
      at bumpAnd (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:576:18)
      at MolisWorkProjectCatalog.MolisWorkProjectCatalog.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:60)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:148:13) {
    code: 'catalog.plugin_not_found',
    kind: 'invalid'
  }

test at tests/installed-plugin-host.test.ts:2:14369
✖ P1-10 refreshes nested in two starts that reach each other while both are under way do not wait on each other (869.599959ms)
  Error [ActionError]: 找不到这个插件
      at Object.plugin_not_found (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
      at ProjectService.addPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-service.ts:135:27)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:27:39)
      at Function.immediate (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/storage/src/sqlite-connection.ts:231:24)
      at ProjectPluginMembershipService.set (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:30:8)
      at Object.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/index.ts:143:67)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:103)
      at bumpAnd (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:576:18)
      at MolisWorkProjectCatalog.MolisWorkProjectCatalog.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:60)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:148:13) {
    code: 'catalog.plugin_not_found',
    kind: 'invalid'
  }

test at tests/installed-plugin-host.test.ts:2:17983
✖ UPP-34 113 item 20 S2 a version switch marks the installation's overview before the Runtime commits: a Host that stops right after the commit reads its library again when it is opened, new rows included (890.032541ms)
  Error [ActionError]: 找不到这个插件
      at Object.plugin_not_found (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
      at ProjectService.addPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-service.ts:135:27)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:27:39)
      at Function.immediate (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/storage/src/sqlite-connection.ts:231:24)
      at ProjectPluginMembershipService.set (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/project-plugin-membership.ts:30:8)
      at Object.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/projects/src/index.ts:143:67)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:103)
      at bumpAnd (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:576:18)
      at MolisWorkProjectCatalog.MolisWorkProjectCatalog.setProjectPlugin (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/apps/local-host/src/project-catalog.ts:260:60)
      at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/installed-plugin-host.test.ts:148:13) {
    code: 'catalog.plugin_not_found',
    kind: 'invalid'
  }

test at tests/installed-plugin-host.test.ts:2:22212
✖ a reinstall that cannot read the data an uninstall kept is refused until the person agrees to drop it, and a failed one gives the data back (1239.831125ms)
  Error [ActionError]: 能力未注册或版本已失效
      at resolutionError (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/kernel/src/action-resolution.ts:107:10)
##### tests/plugin-artifact-operations.test.ts (main 2eca28fa69 passes all)
✖ failing tests:

test at tests/plugin-artifact-operations.test.ts:1:3774
✖ W5-01-D1-01 W5-01-D1-04 W5-01-D1-06: direct owner operations preserve writes and identity without registering a provider (256.975375ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  + actual - expected
  
  + '83d13fd7-8764-4c78-8bb1-802aa4a69ef4'
  - 'test-binding'
  
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-artifact-operations.test.ts:86:14)
      at Test.runInAsyncScope (node:async_hooks:227:14)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: '83d13fd7-8764-4c78-8bb1-802aa4a69ef4',
    expected: 'test-binding',
    operator: 'strictEqual',
    diff: 'simple'
  }

test at tests/plugin-artifact-operations.test.ts:1:13213
✖ W5-01-D1-03: all artifact references shadow process collisions, including rejected artifacts (208.862375ms)
  Error [ActionError]: 这条过程项不是这个插件和用户的
      at Object.plugin_denied (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/contracts/src/platform/action-errors.ts:135:8)
      at ownProcess (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/artifacts/src/plugin-operations.ts:58:85)
      at Object.readOwn (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/modules/artifacts/src/plugin-operations.ts:159:14)
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/plugin-artifact-operations.test.ts:229:27)
      at Test.runInAsyncScope (node:async_hooks:227:14)
    code: 'artifacts.plugin_denied',
    kind: 'forbidden'
  }
##### tests/skill-catalog-actions.test.ts (main 2eca28fa69 passes all)
✖ failing tests:

test at tests/skill-catalog-actions.test.ts:1:3823
✖ who may call each: the catalog and its reads are the person's, a plugin's and an Agent's; settings and import only the person's (32.227125ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal:
  + actual - expected
  
    [
      'skills.body.read',
      'skills.catalog.list',
  -   'skills.import.confirm',
      'skills.import.preview',
      'skills.resource.read',
      'skills.settings.set'
    ]
  
      at TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/skill-catalog-actions.test.ts:69:10)
      at Test.runInAsyncScope (node:async_hooks:227:14)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: [ 'skills.body.read', 'skills.catalog.list', 'skills.import.preview', 'skills.resource.read', 'skills.settings.set' ],
    expected: [ 'skills.body.read', 'skills.catalog.list', 'skills.import.confirm', 'skills.import.preview', 'skills.resource.read', 'skills.settings.set' ],
    operator: 'deepStrictEqual',
    diff: 'simple'
  }

test at tests/skill-catalog-actions.test.ts:1:6749
✖ XD-02 SKC-05: installing and importing enable nothing: import.confirm takes no state, and a state is set only by settings.set (0.703458ms)
  AssertionError [ERR_ASSERTION]: The validation function is expected to return "true". Received false
  
  Caught error:
  
  ActionError: 当前调用者不可使用此能力
      at async TestContext.<anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/tests/skill-catalog-actions.test.ts:118:5)
    generatedMessage: true,
    code: 'ERR_ASSERTION',
    actual: ActionError: 当前调用者不可使用此能力
        at CapabilityRegistry.requireCapability (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/kernel/src/capability-registry.ts:220:56)
        at CapabilityRegistry.invoke (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/kernel/src/capability-registry.ts:202:23)
        at <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/kernel/src/action-service.ts:325:28)
        at async <anonymous> (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/kernel/src/action-settlement.ts:194:19)
        at async withInvocation (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/kernel/src/invocation-scope.ts:20:16)
        at async withCallId (/Users/yijun/code/molis-work/.claude/worktrees/113-x-2517-61ab58/packages/kernel/src/call-scope.ts:83:16),
    operator: 'rejects',
    diff: 'simple'
  }
