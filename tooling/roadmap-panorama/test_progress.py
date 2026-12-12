import json
import tempfile
import unittest
from pathlib import Path

from progress import STATUS_FILE, progress_for


def item(batch, number, title):
    return {'id': number, 'anchor': f'batch-{batch.lower()}-item-{number}', 't': title}


def pr(number, branch, title, draft=False):
    return dict(number=number, branch=branch, title=title, login='editor', isDraft=draft)


class ProgressTest(unittest.TestCase):
    def test_batch_guides_and_each_copyable_prompt_point_to_the_same_register(self):
        roadmap = Path(__file__).resolve().parents[2] / 'specs/post-anticorruption-roadmap'
        register = roadmap / STATUS_FILE
        self.assertTrue(register.is_file())
        prompt_path = register.relative_to(roadmap.parents[1]).as_posix()
        for path in register.parent.joinpath('batches').glob('*.md'):
            guide, heading, prompts = path.read_text().partition('## Goal Prompt')
            with self.subTest(batch=path.stem):
                self.assertTrue(heading)
                self.assertIn(f'](../{register.name})', guide)
                for section in prompts.split('```text\n')[1:]:
                    body, fence, _ = section.partition('\n```')
                    self.assertTrue(fence)
                    self.assertIn(prompt_path, body)

    def read(self, batch_id, deliveries, records=None, pulls=(), merged=(), moved=()):
        items = [item(batch_id, number, title) for number, title in deliveries]
        nodes = [{'items': [i for i, (n, _) in enumerate(deliveries) if n in moved], 'moved': 1}] if moved else []
        batch = {'id': batch_id, 'items': items, 'nodes': nodes}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            if records is not None:
                (root / STATUS_FILE).parent.mkdir(parents=True)
                (root / STATUS_FILE).write_text(json.dumps(records, ensure_ascii=False))
            mapped = progress_for(root, [batch], pulls, merged)
        return [mapped[i['anchor']] for i in items]

    def test_recorded_states_and_unrecorded_default(self):
        records = {
            'batch-28-item-1': {'s': '已合入', 'prs': [2059]},
            'batch-28-item-2': {'s': '部分合入', 'prs': [2060], 'note': '余下采集点待接'},
            'batch-28-item-3': {'s': '暂停', 'note': '用户暂停'},
        }
        r = self.read('28', [('1', 'a'), ('2', 'b'), ('3', 'c'), ('4', 'd')], records, merged={2059, 2060})
        self.assertEqual([x['s'] for x in r], ['已合入', '部分合入', '暂停', '待认领'])
        self.assertEqual(r[0]['prs'], ['2059'])
        self.assertEqual(r[0]['source'], 'reference/batches/28.md#batch-28-item-1')

    def test_recorded_pr_must_have_reached_main(self):
        records = {'batch-31-item-1': {'s': '已合入', 'prs': [2047, 2087]}}
        r = self.read('31', [('1', 'a')], records, merged={2047})
        self.assertEqual(r[0]['s'], '待核实')
        self.assertIn('#2087', r[0]['note'])

    def test_moved_delivery_needs_no_work_unless_fully_merged(self):
        records = {'batch-48-item-2': {'s': '部分合入', 'prs': [1], 'note': '并入 114-3'}}
        r = self.read('48', [('1', 'a'), ('2', 'b')], records, merged={1}, moved={'1', '2'})
        self.assertEqual([x['s'] for x in r], ['无需处理', '无需处理'])
        self.assertEqual(r[1]['prs'], ['1'])

    def test_invalid_records_fail_the_build(self):
        bad = [
            {'batch-01-item-9': {'s': '待认领'}},
            {'batch-01-item-1': {'s': '完成'}},
            {'batch-01-item-1': {'s': '已合入'}},
            {'batch-01-item-1': {'s': '暂停'}},
            {'batch-01-item-1': {'s': '已合入', 'prs': ['#1']}},
            {'batch-01-item-1': {'s': '已合入', 'prs': [1], 'who': 'x'}},
        ]
        for records in bad:
            with self.assertRaises(ValueError, msg=records):
                self.read('01', [('1', 'a')], records, merged={1})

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
        self.assertEqual([row['s'] for row in r], ['实施中', '待评审', '待认领'])
        self.assertEqual([(row['prs'], row['who']) for row in r[:2]], [(['3'], 'editor'), (['4'], 'editor')])

    def test_open_pr_on_partial_or_merged_delivery(self):
        records = {
            'batch-91-item-1': {'s': '部分合入', 'prs': [10], 'note': '底座已合入'},
            'batch-91-item-2': {'s': '已合入', 'prs': [11]},
        }
        pulls = [pr(20, 'lane/91-1', 'x'), pr(21, 'lane/91-2', 'y')]
        r = self.read('91', [('1', 'a'), ('2', 'b')], records, pulls=pulls, merged={10, 11})
        self.assertEqual([x['s'] for x in r], ['待评审', '已合入'])
        self.assertEqual(r[0]['prs'], ['10', '20'])
        self.assertIn('底座已合入', r[0]['note'])
        self.assertEqual(r[1]['prs'], ['11', '21'])

    def test_only_named_slices_attach_to_the_parent_and_exact_ownership_wins(self):
        parent = item('129', '4', '`129-4`')
        parent['display'] = {'aliases': ['129-4b', '129-4c']}
        batch = {'id': '129', 'items': [parent]}
        pulls = [pr(30, 'lane/129-4c-linux', 'feat(129-4c): Linux'),
                 pr(31, 'lane/129-4d-other', 'title'),
                 pr(32, 'lane/129-4c-conflict', 'feat(129-4b): macOS')]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / STATUS_FILE
            path.parent.mkdir()
            path.write_text(json.dumps({parent['anchor']: {'s': '部分合入', 'prs': [20], 'note': '已合入第一段'}}))
            record = progress_for(tmp, [batch], pulls, {20})[parent['anchor']]
            self.assertEqual((record['s'], record['prs'], record['openPrs']), ('待评审', ['20', '30'], ['30']))
            child = item('129', '4c', '`129-4c`')
            batch['items'].append(child)
            records = progress_for(tmp, [batch], pulls, {20})
            self.assertEqual(records[parent['anchor']]['s'], '部分合入')
            self.assertEqual(records[child['anchor']]['openPrs'], ['30'])

    def test_open_pr_keeps_paused_or_unverified_progress_visible(self):
        records = {
            'batch-28-item-1': {'s': '暂停', 'note': '暂停实施'},
            'batch-28-item-2': {'s': '已合入', 'prs': [10]},
        }
        pulls = [pr(20, 'lane/28-1', 'a'), pr(21, 'lane/28-2', 'b')]
        rows = self.read('28', [('1', 'a'), ('2', 'b')], records, pulls=pulls)
        self.assertEqual([(r['s'], r['openPrs']) for r in rows], [('暂停', ['20']), ('待核实', ['21'])])

    def test_only_verified_handoffs_survive_an_open_follow_up(self):
        parent = item('127', '2', '基础能力')
        parent['display'] = {'code': '127-2', 'aliases': ['127-2a', '127-2c']}
        batch = {'id': '127', 'items': [parent]}
        record = {'s': '部分合入', 'prs': [20, 21], 'note': '还差插件',
                  'parts': ['127-2a', '127-2c']}
        follow_up = [pr(22, 'lane/127-2', 'plugin')]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / STATUS_FILE
            path.parent.mkdir()

            def read(merged):
                path.write_text(json.dumps({parent['anchor']: record}))
                return progress_for(tmp, [batch], follow_up, merged)[parent['anchor']]

            unverified = read({20})
            self.assertEqual(unverified['s'], '待核实')
            self.assertNotIn('parts', unverified)
            verified = read({20, 21})
            self.assertEqual((verified['s'], verified['openPrs']), ('待评审', ['22']))
            self.assertEqual(verified['partialNote'], record['note'])
            self.assertEqual(verified['unrecordedPrs'], ['22'])
            self.assertEqual(verified['parts'], record['parts'])
            batch['items'].append(item('127', '2c', '自成一项'))
            self.assertEqual(read({20, 21})['parts'], ['127-2a'])
            for parts in ['127-2a', ['127-3'], ['127-2']]:
                record['parts'] = parts
                with self.assertRaises(ValueError, msg=parts):
                    read({20, 21})


if __name__ == '__main__':
    unittest.main()
