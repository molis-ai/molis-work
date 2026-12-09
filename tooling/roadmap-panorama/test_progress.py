import tempfile
import unittest
from pathlib import Path

from progress import progress_for


def item(batch, number, title):
    return {'id': number, 'anchor': f'batch-{batch.lower()}-item-{number}', 't': title}


def pr(number, branch, title, draft=False):
    return dict(number=number, branch=branch, title=title, login='editor', isDraft=draft)


class ProgressTest(unittest.TestCase):
    def read(self, batch_id, deliveries, spec='', body='', pulls=()):
        batch = {'id': batch_id, 'items': [item(batch_id, number, title) for number, title in deliveries]}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'reference/batches').mkdir(parents=True)
            (root / 'spec.md').write_text(spec)
            (root / f'reference/batches/{batch_id.lower()}.md').write_text(body)
            mapped = progress_for(root, [batch], pulls)
        return [mapped[i['anchor']] for i in batch['items']]

    def test_directory_continuation_and_partial_engineering_acceptance(self):
        rows = '''| [44C](reference/batches/44c.md) | [身份](reference/batches/44c.md#batch-44c-item-1)（三项一起已随 [#2333](https://github.com/molis-ai/molis-work/pull/2333) 合入） |
|  | [驱动](reference/batches/44c.md#batch-44c-item-2)（已合入；偏离 D3 用户认可） |
|  | [验收](reference/batches/44c.md#batch-44c-item-3)（已合入；PSD-01、PSD-02 部分达成，余项见批次文件） |'''
        r = self.read('44C', [('1', '身份'), ('2', '驱动'), ('3', '验收')], rows)
        self.assertEqual(r[1]['s'], '已合入')
        self.assertEqual(r[1]['source'], 'spec.md#L2')
        self.assertEqual(r[2]['s'], '待核实')
        self.assertIn('部分达成', r[2]['note'])

    def test_current_arrow_rename_and_independent_user_acceptance(self):
        rows = '''|  | [迁目录](reference/batches/113.md#batch-113-item-4)（已合入；`113.1` 完成 `personal-space/` → `projects/personal/` 改名） |
|  | [守卫](reference/batches/113.md#batch-113-item-2)（已随 [#2338](https://github.com/molis-ai/molis-work/pull/2338) `17face2867` 合入；本人验收见 [BL-acceptance](../backlog/BL-acceptance.md)） |'''
        r = self.read('113', [('4', '迁目录'), ('2', '守卫')], rows)
        self.assertEqual([i['s'] for i in r], ['已合入', '已合入'])
        self.assertEqual(r[1]['prs'], ['2338'])

    def test_whole_pr_mentions_only_own_anchors_and_merge(self):
        body = '''## 合入记录

- 共用审查合同先行 PR [#2069](https://github.com/molis-ai/molis-work/pull/2069) 已合入；Prologue 上游修复经 [molis-prologue#127](https://github.com/molis-ai/molis-prologue/pull/127) 合入公开 main（e7582079）；整批 PR [#2105](https://github.com/molis-ai/molis-work/pull/2105) 覆盖 `#batch-39-item-1` 与 `#batch-39-item-2` 全部交付，经只读评审后入队，squash 合入 `main` 为 `a717e442844f9f051dbdf5acffde7218b48595fb`。'''
        items = [('1', '管理页'), ('2', '决定合同'), ('3', '后增交付')]
        r = self.read('39', items, body=body)
        self.assertEqual([i['s'] for i in r], ['已合入', '已合入', '待核实'])
        self.assertEqual(r[0]['prs'], ['2105'])
        self.assertEqual(r[0]['source'], 'reference/batches/39.md#L3')
        pending = body.replace('squash 合入 `main` 为 `a717e442844f9f051dbdf5acffde7218b48595fb`', '合入 main 提交号随下一批回填')
        self.assertNotEqual(self.read('39', items, body=pending)[0]['s'], '已合入')

    def test_counted_receipt_after_goal_prompt_and_unrelated_batch(self):
        body = '''## Goal Prompt
```text
## 合入记录
两项交付随 #123 合入 main
```

## 合入记录

2026-11-04（UTC），两项交付随 [#1745](https://github.com/molis-ai/molis-work/pull/1745) 合入 [main `5a7e29ab8`](https://github.com/molis-ai/molis-work/commit/5a7e29ab8)。'''
        accepted = self.read('01', [('1', '核账'), ('2', '试用单')], body=body)
        self.assertTrue(all(row['s'] == '已合入' and row['prs'] == ['1745'] for row in accepted))
        more = self.read('01', [('1', '核账'), ('2', '试用单'), ('3', '新项')], body=body)
        self.assertTrue(all(row['s'] == '待核实' for row in more))

    def test_open_work_matches_owned_delivery_and_preserves_alias_boundaries(self):
        items = [('4b', '`62-4B-1` · 会话'), ('4b-2', '`62-4B-2` · 五包'), ('2', '`62-2/3` · 组合项')]
        pulls = [
            pr(1, 'lane/62-4b-10-other', 'references 62-4B-2'),
            pr(2, 'codex/62-4b-old', 'fix: original merged in another repository'),
            pr(3, 'lane/62-4b-1-new', 'feat: 新接入', True),
            pr(4, 'topic/no-id', 'feat(62-4B-2): 五包分片'),
            pr(5, 'lane/62-4b-2', 'feat(62-4B-1): 归属冲突'),
            pr(6, 'lane/62-2', 'fix: 部分小项'),
        ]
        r = self.read('62', items, pulls=pulls)
        self.assertEqual([row['s'] for row in r], ['实施中', '待评审', '待核实'])
        self.assertEqual([(row['prs'], row['who']) for row in r[:2]], [(['3'], 'editor'), (['4'], 'editor')])

    def test_backlog_pr_upstream_dependency_queue_and_branch_do_not_mean_merged(self):
        notes = [
            ' · [BL-tests-umask](https://github.com/molis-ai/molis-work/blob/main/specs/backlog/x.md)（#2171 已合入）',
            '（[#127](https://github.com/molis-ai/molis-prologue/pull/127) 已合入）',
            '（等 115-4 合入后推进）',
            '（已合入 batch/01-final）',
            '（#1500 已入队；最终合入提交待填）',
            '（前置 #123 已合入）',
        ]
        rows = '\n'.join(f'|  | [任务](reference/batches/01.md#batch-01-item-{i}){note} |' for i, note in enumerate(notes, 1))
        result = self.read('01', [(str(i), '任务') for i in range(1, len(notes)+1)], rows)
        self.assertTrue(all(item['s'] == '待核实' for item in result))
        self.assertTrue(all('127' not in item['prs'] for item in result))

    def test_unknown_and_explicit_available_are_distinct(self):
        rows = '|  | [测试](reference/batches/91.md#batch-91-item-2)（待认领） |'
        r = self.read('91', [('1', '后台'), ('2', '测试')], rows)
        self.assertEqual([item['s'] for item in r], ['待核实', '待认领'])
        self.assertEqual(r[0]['source'], 'reference/batches/91.md#batch-91-item-1')


if __name__ == '__main__':
    unittest.main()
