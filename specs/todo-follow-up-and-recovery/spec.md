# 待办跟进与找回

## 目标和范围

复核待办的[等待与跟进](../../plugins/native/todo/README.md#waits-nudges-and-repeats)及[归档和撤销](../archive/todo-plugin/spec.md)。使用已有待办动作和记录，在个人空间和项目内分别生效。保留[宿主发信确认](../../docs/system/security-invariants/S-plugin-letter-card.md)和权限。测试使用隔离数据与模拟回执，不向外发送。

## 跟进记录

一个窗口写信，另一个窗口把其中一项的联系人从甲改为乙。原先 `src/browser/nudge.ts` 只带待办编号，`src/nudge.ts` 按现在的联系人判断是否同一人。单项会把甲的邮箱写到乙名下，多项可能全部记不上。

页面随 `todo.nudge.record` 提交所见的待办编号和版本。按编号配对，在写入事务内通过 `src/store.ts` 的变更记录核实这一次等待。跳过已结束、删除或等待信息改变的待办。只改备注等无关字段不妨碍记录。无须保留一份信件内容或新增确认。直接补记当前待办时仍支持原有动作。按实际结果显示全部、部分或没有记录，撤销只作用于写入项，不能撤回邮件。

## 验收

1. **TDF-01** 模拟迟到的回执，联系人改名或同名换邮箱、开始新一轮等待时，新记录、历史和提醒不变。一封信涉及多项时仍记录未受影响的待办，撤销后核对每项内容与提醒。
2. 使用 Node 24.15 和 pnpm 11.9 构建待办插件后运行 `node scripts/run-tests.mjs --fail-on-all-skipped tests/todo-waiting-repeat.test.ts`。页面由隔离浏览器用 `tests/todo-waiting.e2e.test.ts` 检查关闭面板后的回执和中英文、日文结果提示。
