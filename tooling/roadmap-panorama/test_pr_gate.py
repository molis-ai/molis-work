import json
import tempfile
import unittest
from pathlib import Path

from pr_gate import check_delivery_pr, check_no_new_reviews
from progress import STATUS_FILE
from receipts import ReceiptError, format_receipt_template, parse_receipts


def make_batch(batch_id, deliveries):
    items = []
    for entry in deliveries:
        number, title = entry[0], entry[1]
        display = entry[2] if len(entry) > 2 else None
        it = {'id': number, 'anchor': f'batch-{batch_id.lower()}-item-{number}', 't': title}
        if display:
            it['display'] = display
        items.append(it)
    return {'id': batch_id, 'items': items, 'nodes': [{'id': f'{batch_id}.{items[0]["id"]}', 'items': list(range(len(items)))}]}


class ReceiptsParserTest(unittest.TestCase):
    def test_ignores_fenced_code_template_and_parses_live_block(self):
        body = (
            "## 模板示例\n\n"
            "```markdown\n"
            "<!-- delivery\n"
            "item: <交付号>\n"
            "status: done\n"
            "-->\n"
            "```\n\n"
            "<!-- delivery\n"
            "item: 91-3\n"
            "status: done\n"
            "note: 助理流式回答与任务板合入\n"
            "-->\n"
        )
        parsed = parse_receipts(body)
        self.assertTrue(parsed['present'])
        self.assertFalse(parsed['opt_out'])
        self.assertEqual(parsed['entries'], [{
            'item': '91-3',
            'status': 'done',
            'note': '助理流式回答与任务板合入',
            'parts': [],
        }])

    def test_parses_multi_item_and_parts_and_opt_out(self):
        body = (
            "<!-- delivery\n"
            "item: 62-0\n"
            "status: done\n"
            "note: 窗口 B、C 换包\n"
            "---\n"
            "item: 65-0\n"
            "status: partial\n"
            "parts: 65-0a, 65-0b\n"
            "note: 换包完成，余下双平台实测\n"
            "-->\n"
        )
        parsed = parse_receipts(body)
        self.assertEqual(len(parsed['entries']), 2)
        self.assertEqual(parsed['entries'][1]['parts'], ['65-0a', '65-0b'])

        opt = parse_receipts("<!-- delivery\nnone\n-->")
        self.assertTrue(opt['present'])
        self.assertTrue(opt['opt_out'])
        self.assertEqual(opt['entries'], [])

    def test_parses_inline_comments_and_technical_angle_brackets_in_note(self):
        body = (
            "<!-- delivery\n"
            "item: 91-3  # inline hint\n"
            "status: partial   # done | partial | followup\n"
            "parts: 127-2a, 127-2c  # optional slices\n"
            "note: 补齐 <Home>/tools、<iframe> 与 Map<string, number>（见 #3290）\n"
            "-->\n"
        )
        parsed = parse_receipts(body)
        entry = parsed['entries'][0]
        self.assertEqual(entry['item'], '91-3')
        self.assertEqual(entry['status'], 'partial')
        self.assertEqual(entry['parts'], ['127-2a', '127-2c'])
        self.assertIn('<Home>/tools', entry['note'])
        self.assertIn('#3290', entry['note'])

        tpl = format_receipt_template('91-3').replace('本次完成内容（partial 时写清剩余项）', '完成流式回答')
        self.assertEqual(parse_receipts(tpl)['entries'][0]['status'], 'done')

    def test_ignores_inline_code_spans_and_preserves_backticks_in_receipt_notes(self):
        prose_opt_out = (
            "说明：PR 正文支持 `<!-- delivery ... -->` 语法，非交付 PR 写 ``<!-- delivery\n"
            "none\n-->`` 即可跳过。\n\n"
            "<!-- delivery\n"
            "none\n"
            "-->\n"
        )
        parsed = parse_receipts(prose_opt_out)
        self.assertTrue(parsed['present'])
        self.assertTrue(parsed['opt_out'])
        self.assertEqual(parsed['entries'], [])

        prose_with_real_block = (
            "本 PR 改动了 `<!-- delivery ... -->` 解析器（未闭合反引号 ` 也不跨段影响）。\n\n"
            "<!-- delivery\n"
            "item: 91-3\n"
            "status: done\n"
            "note: 更新 `receipts.py` 与 `status.json`，保留 `host.boards` 说明\n"
            "-->\n"
        )
        parsed2 = parse_receipts(prose_with_real_block)
        self.assertTrue(parsed2['present'])
        self.assertFalse(parsed2['opt_out'])
        self.assertEqual(len(parsed2['entries']), 1)
        self.assertEqual(parsed2['entries'][0]['item'], '91-3')
        self.assertIn('`receipts.py`', parsed2['entries'][0]['note'])
        self.assertIn('`host.boards`', parsed2['entries'][0]['note'])

    def test_rejects_invalid_receipts(self):
        bad_bodies = [
            "<!-- delivery\n-->",
            "<!-- delivery\nitem: <91-3>\nstatus: done\n-->",
            "<!-- delivery\nitem: 91-3\nstatus: finished\n-->",
            "<!-- delivery\nitem: 91-3\nstatus: partial\n-->",
            "<!-- delivery\nitem: 91-3\nstatus: followup\n-->",
            "<!-- delivery\nitem: 91-3\nstatus: done\nparts: 91-3a\n-->",
            "<!-- delivery\nitem: 91-3\nstatus: done\nextra: x\n-->",
            "<!-- delivery\nitem: 91-3\nstatus: done\nnote: 一句话说明本次交付与剩余项\n-->",
            "<!-- delivery\nnone\n-->\n<!-- delivery\nitem: 91-3\nstatus: done\n-->",
            "<!-- delivery\nitem: 91-3\nstatus: done\n---\nitem: 91-3\nstatus: done\n-->",
        ]
        for body in bad_bodies:
            with self.assertRaises(ReceiptError, msg=body):
                parse_receipts(body)


class PrGateTest(unittest.TestCase):
    def setUp(self):
        self.batches = [
            make_batch('91', [('3', '`91-3` · 助理', {'code': '91-3'})]),
            make_batch('104', [('2', '`104-2` · 报错', {'code': '104-2'})]),
            make_batch('127', [('2', '`127-2` · 提示词', {'code': '127-2', 'aliases': ['127-2a', '127-2c']})]),
            make_batch('62', [('2', '`62-2/3` · 组合目录', {'code': '62-2/3'})]),
            make_batch('57', [('1', '个人工作走通', {'code': '57'})]),
            make_batch('130', [('1', '行业规划技能', {'code': '130-1'})]),
        ]

    def run_gate(self, records, *, pr_number=4000, title='feat(91-3): 助理流式回答', branch='lane/91-3-assistant',
                 body='', draft=False, merged_prs=(), merged_receipts=(), base_records=None):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            status_path = root / STATUS_FILE
            status_path.parent.mkdir(parents=True)
            status_path.write_text(json.dumps(records, ensure_ascii=False), encoding='utf-8')
            base_path = None
            if base_records is not None:
                base_path = root / 'base-status.json'
                base_path.write_text(json.dumps(base_records, ensure_ascii=False), encoding='utf-8')
            return check_delivery_pr(
                root,
                self.batches,
                pr_number=pr_number,
                pr_title=title,
                pr_branch=branch,
                pr_body=body,
                pr_draft=draft,
                merged_prs=set(merged_prs),
                merged_receipts=merged_receipts,
                base_status_path=base_path,
                verify_baseline=True,
            )

    def test_draft_pr_can_claim_without_receipt_but_ready_pr_requires_receipt(self):
        errors, notes = self.run_gate({}, body='开工占位', draft=True)
        self.assertEqual(errors, [])
        self.assertTrue(any('Draft PR 已占位' in n for n in notes))

        errors, _ = self.run_gate({}, body='正文无回执', draft=False)
        self.assertEqual(len(errors), 1)
        self.assertIn('<!-- delivery', errors[0])
        self.assertIn('item: 91-3', errors[0])

    def test_valid_receipt_and_opt_out_pass_ready_gate(self):
        body = "<!-- delivery\nitem: 91-3\nstatus: done\nnote: 全部完成\n-->"
        errors, notes = self.run_gate({}, body=body, draft=False)
        self.assertEqual(errors, [])
        self.assertTrue(any('91-3' in n for n in notes))

        errors, notes = self.run_gate({}, body="<!-- delivery\nnone\n-->", draft=False)
        self.assertEqual(errors, [])
        self.assertTrue(any('none' in n for n in notes))

    def test_rejects_partial_downgrade_on_merged_and_followup_on_unclaimed(self):
        records = {'batch-104-item-2': {'s': '已合入', 'prs': [3272]}}
        bad_partial = "<!-- delivery\nitem: 104-2\nstatus: partial\nnote: 验收整改\n-->"
        errors, _ = self.run_gate(records, title='fix(104-2): 整改', branch='lane/104-2-fix',
                                  body=bad_partial, merged_prs={3272})
        self.assertTrue(any('status: followup' in e for e in errors))

        good_followup = "<!-- delivery\nitem: 104-2\nstatus: followup\nnote: 验收整改\n-->"
        errors, _ = self.run_gate(records, title='fix(104-2): 整改', branch='lane/104-2-fix',
                                  body=good_followup, merged_prs={3272})
        self.assertEqual(errors, [])

        bad_followup = "<!-- delivery\nitem: 91-3\nstatus: followup\nnote: 小修\n-->"
        errors, _ = self.run_gate({}, body=bad_followup)
        self.assertTrue(any('尚无已合入记录' in e for e in errors))

    def test_validates_parts_against_delivery_aliases(self):
        good = "<!-- delivery\nitem: 127-2\nstatus: partial\nparts: 127-2a, 127-2c\nnote: 底座已合\n-->"
        errors, _ = self.run_gate({}, title='feat(127-2): 提示词', branch='lane/127-2', body=good)
        self.assertEqual(errors, [])

        bad = "<!-- delivery\nitem: 127-2\nstatus: partial\nparts: 127-9\nnote: 错误分片\n-->"
        errors, _ = self.run_gate({}, title='feat(127-2): 提示词', branch='lane/127-2', body=bad)
        self.assertTrue(any('127-9' in e for e in errors))

    def test_blocks_manual_delivery_status_edits_adding_unmerged_stacked_sub_prs(self):
        base = {'batch-91-item-3': {'s': '部分合入', 'prs': [3100], 'note': '前置'}}
        head_bad = {'batch-91-item-3': {'s': '已合入', 'prs': [3100, 3999, 4000], 'note': '栈式'}}
        errors, _ = self.run_gate(
            head_bad,
            pr_number=4000,
            body="<!-- delivery\nnone\n-->",
            merged_prs={3100},
            base_records=base,
        )
        self.assertTrue(any('#3999' in e for e in errors))

        head_ok = {'batch-91-item-3': {'s': '已合入', 'prs': [3100, 4000], 'note': '本 PR 自身'}}
        errors, _ = self.run_gate(
            head_ok,
            pr_number=4000,
            body="<!-- delivery\nnone\n-->",
            merged_prs={3100},
            base_records=base,
        )
        self.assertEqual(errors, [])

    def test_gate_b_rejects_new_dependency_reviews_but_allows_existing_ones(self):
        base = {'nodes': [{'id': '65.0', 'b': '65', 'dependencyReview': '共同前置有未核实的变化'}]}
        head_same = {'nodes': [{'id': '65.0', 'b': '65', 'dependencyReview': '共同前置有未核实的变化'}]}
        errors, _ = check_no_new_reviews(base, head_same)
        self.assertEqual(errors, [])

        head_new = {'nodes': [
            {'id': '65.0', 'b': '65', 'dependencyReview': '共同前置有未核实的变化'},
            {'id': '128.1', 'b': '128', 'dependencyReview': '共同前置有未核实的变化，请核对批次文件'},
        ]}
        errors, _ = check_no_new_reviews(base, head_new)
        self.assertEqual(len(errors), 1)
        self.assertIn('128.1', errors[0])
        self.assertIn('--common 128', errors[0])

    def test_resolves_composite_and_single_gate_display_codes_and_rejects_duplicate_anchors(self):
        for code, title, branch in [
            ('62-2/3', 'feat(62-2/3): 项目模型与出站边界', 'lane/62-2-3'),
            ('57', 'gate(57): 个人工作验收', 'gate/57-closeout'),
        ]:
            body = f'<!-- delivery\nitem: {code}\nstatus: done\nnote: 全部完成\n-->'
            errors, _ = self.run_gate({}, title=title, branch=branch, body=body)
            self.assertEqual(errors, [], code)

        dup = '<!-- delivery\nitem: 91-3\nstatus: done\nnote: a\n---\nitem: batch-91-item-3\nstatus: done\nnote: b\n-->'
        errors, _ = self.run_gate({}, body=dup)
        self.assertTrue(any('重复指向同一交付锚点' in e for e in errors))

    def test_rejects_receipts_against_paused_or_unverified_deliveries_using_base_state(self):
        paused_base = {'batch-130-item-1': {'s': '暂停', 'note': '本期暂停'}}
        body = '<!-- delivery\nitem: 130-1\nstatus: done\nnote: 强行合入\n-->'
        errors, _ = self.run_gate({}, title='feat(130-1): x', branch='lane/130-1',
                                  body=body, base_records=paused_base)
        self.assertTrue(any('已暂停' in e for e in errors))

        unverified_base = {'batch-91-item-3': {'s': '已合入', 'prs': [9999]}}
        body_91 = '<!-- delivery\nitem: 91-3\nstatus: done\nnote: 补交\n-->'
        errors, _ = self.run_gate(unverified_base, body=body_91, merged_prs=set(), base_records=unverified_base)
        self.assertTrue(any('待核实' in e for e in errors))


if __name__ == '__main__':
    unittest.main()
