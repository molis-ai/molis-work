# B2：INT-d 里点名的四个文件在「#2625 + 最新 main」上复现不了（1205）

本机：#2625 62de45342b 合 origin/main 3b0f0a9688（本地合并提交 3f76bb0903，未推送——统筹说包跑期间不推），install、merge:regenerate（无改动）、build 通过；Node 24.15、系统 Chrome，一次一个文件：

| 文件 | INT-d | 本机 |
|---|---|---|
| workflows-plugin（feed.entry_not_found「找不到这个 Inbox Entry」） | 红 | 7/7 |
| work-brief-plugin（no such table: brief_next_marks） | 红 | 16/16 |
| work-brief-page.e2e | 红 | 7/7 |
| contextual-dock-parity（run 停在 open，期望 done） | 红 | 1/1 |

都不是撤销那刀。线索：`brief_next_marks` 是 Work Brief 插件的表，「没这张表」像是包里别的 PR 改了建表或分区库装配；Inbox Entry 找不到、contextual run 没走完也都落在别的插件/装配上。#2625 没改 Work Brief、Feed/Inbox 存储或分区装配。建议在 #2643 / #2604 / #2651 / #2644 上单跑这几个文件。
