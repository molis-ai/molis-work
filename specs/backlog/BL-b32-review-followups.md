# BL-b32-review-followups

分组：3. 助理、记忆与动态交互

| 编号 | 事项 | 来源 | 类型 | 为什么还没做 | 依赖 | 优先级 | 负责人 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BL-b32-review-followups | 第 32 批复审（头 `1ac3edcaee`）余下两条非阻塞意见：② 助理的 `follows` 端口只看最近 50 件、不含归档的工作，比对也不看提供方；任务在工作有图之前就结束时会多汇报一次。③ `AssistantStepGate.pass` 写询问时不核版本，旧对象可能让同一步再问一次（不会自己起轮）。 | [PR #2093 复审评论](https://github.com/molis-ai/molis-work/pull/2093#issuecomment-6898179457) | 已知缺口 | 都是少见情况，不挡合并 | 无 | 中 | 助理的主人 |

原 ① 已于 2026-12-09 结清（`claude/bl-copy-leaks-f7f9e6`）：Images 的任务只存结构化的失败原因（`plugins/native/images/src/contract.ts` 的 `IMAGE_JOB_FAILURES`），不再存中文句子；任务行与结果页按 `images.failure.<原因>` 取三语文字，取消的任务不存原因。
