import tempfile
import unittest
from pathlib import Path

from tracks import apply_tracks, assignments


REGISTRY = """
| 轨道 | 批次 | 其中不占用的项 |
| --- | --- | --- |
| C（同批细分不同或未细分） | [24](batches/24.md) | [24-1](batches/24.md#batch-24-item-1) |
| F 场景引导与发布 | [REL-1](batches/rel-1.md) | [REL-1](batches/rel-1.md)（`REL-1-1`～`1-4` 外部资格与凭据，只核查和办理；`REL-1-5` 对外 SDK 净身拆分由 C1 协作） |

| 批次 | 负责轨道 |
| --- | --- |
| [01](batches/01.md) | 不属于任何轨道 |
| [03](batches/03.md) | D、A |

| 交付项 | 名称 | 主轨道 | 占用 | 协作 |
| --- | --- | --- | --- | --- |
| [06-1](batches/06.md#batch-06-item-1) | 公共资料 | C1、B、D | 是 | E |
| [SRV-2-B](batches/srv-2.md#srv-2-item-3) | 同步接入 | G | 是 | E（Feed、Schedule）、C1 |
| [127-5](batches/127.md#batch-127-item-5) | 开发文档英文化与对账 | 不归轨道 | 否 | 全员 |
"""


def batch(code, *titles):
    stem = code.lower() if code.startswith(('REL-', 'SRV-')) else 'batch-' + code.lower()
    return {'id': code, 'items': [
        {'id': str(i), 'anchor': f'{stem}-item-{i}', 't': title}
        for i, title in enumerate(titles, 1)
    ]}


class TrackMetadata(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.roadmap = Path(scratch.name)
        (self.roadmap / 'reference').mkdir()
        (self.roadmap / 'reference' / 'tracks.md').write_text(REGISTRY)

    def test_link_identity_and_separate_owners_collaborators(self):
        multi = batch('06', '公共资料交付清单')
        srv = batch('SRV-2', '第一项', '另一项', '名称改过的同步项')
        docs = batch('127', '1', '2', '3', '4', '英文化、对外文档净化与对账')
        apply_tracks(self.roadmap, [multi, srv, docs], {
            'batch-127-item-5': {'title': docs['items'][4]['t'], 'kind': '文档治理'},
            'srv-2-item-3': {'title': srv['items'][2]['t'], 'group': 'G', 'also': ['A']},
        })
        self.assertEqual(multi['items'][0]['mainTracks'], ['C1', 'B', 'D'])
        self.assertEqual(multi['items'][0]['also'], ['E'])
        self.assertTrue(srv['items'][2]['occ'])
        self.assertEqual(srv['items'][2]['track'], 'G')
        self.assertEqual(srv['items'][2]['also'], ['E（Feed、Schedule）', 'C1'])
        doc = docs['items'][4]
        self.assertEqual((doc['track'], doc['also'], doc['kind'], doc['occ']), ('无', ['全员'], '文档治理', False))

    def test_aggregate_defaults_exceptions_and_release_qualifier(self):
        c = batch('24', '只读', '单项主轨', '新登记项')
        release = batch('REL-1', *map(str, range(1, 7)))
        apply_tracks(self.roadmap, [c, release], {
            'batch-24-item-2': {'title': '单项主轨', 'group': 'C', 'owner': 'C2', 'also': ['A']},
            'rel-1-item-5': {'title': '5', 'group': 'F', 'also': ['B']},
        })
        self.assertEqual([(i['track'], i['occ'], i['also']) for i in c['items']],
                         [('C', False, []), ('C2', True, ['A']), ('C', True, [])])
        self.assertEqual([i['occ'] for i in release['items']], [False, False, False, False, True, True])
        self.assertEqual(release['items'][4]['also'], ['C1'])

    def test_new_work_and_confirmed_design_do_not_inherit_old_item_or_batch_ownership(self):
        c = batch('24', '核查', '定样', '全新工作', '换过负责轨')
        free = batch('03', '已细分', '新工作')
        absent = batch('130', '全新交付', '历史转出行')
        absent['nodes'] = [{'moved': 1, 'items': [1]}]
        unassigned = batch('01', '没有负责轨道')
        apply_tracks(self.roadmap, [c, free, absent, unassigned], {
            'batch-24-item-2': {'title': '定样', 'kind': '定样设计'},
            'batch-24-item-3': {'title': '旧编号的另一份工作', 'kind': '定样设计', 'group': 'C',
                                'owner': 'C3', 'also': ['A']},
            'batch-24-item-4': {'title': '换过负责轨', 'group': 'E', 'owner': 'E', 'also': ['D']},
            'batch-03-item-1': {'title': '已细分', 'group': 'D、A', 'owner': 'A'},
        })
        self.assertFalse(c['items'][1]['occ'])
        for current in c['items'][2:]:
            self.assertEqual((current['track'], current['occ'], current['also'], current['kind']),
                             ('C', True, [], '实现'))
        self.assertEqual((free['items'][0]['track'], free['items'][0]['occ']), ('A', False))
        self.assertEqual(free['items'][1]['track'], '批内未细分')
        self.assertEqual(free['items'][1]['trackCandidates'], ['D', 'A'])
        self.assertEqual((unassigned['items'][0]['track'], unassigned['items'][0]['occ']), ('无', False))
        self.assertEqual((absent['items'][0]['track'], absent['items'][0]['occ']), ('未登记', None))
        self.assertEqual((absent['items'][1]['track'], absent['items'][1]['occ']), ('无需处理', False))

    def test_missing_or_ambiguous_registry_cannot_silently_clear_the_page(self):
        with self.assertRaisesRegex(ValueError, '缺少批次'):
            assignments(REGISTRY.split('| 交付项 |')[0])
        with self.assertRaisesRegex(ValueError, '重复'):
            assignments(REGISTRY + '| [另一个名称](batches/06.md#batch-06-item-1) | 重复 | E | 否 | — |\n')
        with self.assertRaisesRegex(ValueError, '无法识别'):
            assignments(REGISTRY.replace('| 是 | E |', '| 待定 | E |'))


if __name__ == '__main__':
    unittest.main()
