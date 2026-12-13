import unittest

from topics import stage_topics, workstream
from collections import Counter


class ReadingGroups(unittest.TestCase):
    def test_partition_series_uses_the_batch_identity_not_the_title(self):
        votes = Counter(core=3)
        for key in ('106', '107', '108', '109', '110', '111'):
            for title in ('统一工作分区：分区根', '分区根（统一工作分区）'):
                self.assertEqual(workstream(dict(id=key, title=title), votes), 'partition')
        self.assertEqual(workstream(dict(id='201', title='统一工作分区：另一项'), votes), 'core')

    def test_new_batches_remain_visible_with_partial_or_multitrack_assignments(self):
        def batch(key, tracks):
            return dict(id=key, stage='2', title='新增批次', items=[dict(mainTracks=t) for t in tracks])

        batches = [batch('201', [['B'], ['B']]), batch('202', [['A'], []]),
                   batch('203', [['D', 'B']]), batch('204', [[]])]
        groups = stage_topics(batches, [], {})['2']
        self.assertEqual({g['title']: g['ids'] for g in groups},
                         {'助理、技能与 Coding': ['201'], '待归类': ['202', '203', '204']})

    def test_larger_delivery_workstream_determines_one_batch_home(self):
        batch = dict(id='201', stage='3', title='专项', items=[{} for _ in range(4)])
        nodes = [dict(b='201', lane='ai', items=[0]), dict(b='201', lane='obs', items=[1, 2]),
                 dict(b='201', lane=None, items=[3])]
        groups = stage_topics([batch], nodes, {})['3']
        self.assertEqual(groups, [dict(title='工作记录、用量与评测', ids=['201'])])
