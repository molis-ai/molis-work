"""Exercise the same generator invoked by the Pages build, against two roadmap revisions."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))
from roadmap import cross_sections, fingerprint


class RoadmapSync(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root/'reference'
        (self.source/'batches').mkdir(parents=True)
        self.gen = self.root/'tools'
        self.gen.mkdir()
        for file in ('data.py', 'roadmap.py'):
            shutil.copyfile(TOOLS/file, self.gen/file)
        self.out = self.root/'graph.json'
        (self.source/'dependencies.md').write_text('跨批排期')
        (self.source/'decisions.md').write_text('')
        self.review = {'common':{},'groups':{},'exceptions':{},'clauses':{},'cross_batch':cross_sections('跨批排期')}
        (self.gen/'reviewed-inputs.json').write_text(json.dumps(self.review))

    def batch(self, batch, rows, common=''):
        header = f'# {batch} · 批次 {batch}\n阶段 2\n## 给人讲清楚\n交付用途\n## 交付与前置\n'
        if common:
            header += '- **前置**：'+common+'\n'
        table = '| 交付项 | 做什么 | 该项前置 |\n| --- | --- | --- |\n'
        for key, requirement in rows:
            table += f'| <a id="batch-{batch}-item-{key}"></a>交付 {key} | 业务描述 | {requirement} |\n'
        (self.source/'batches'/f'{batch}.md').write_text(header+table)

    def build(self):
        subprocess.run([sys.executable, '-I', str(TOOLS/'build_data.py'), str(self.gen),
                        str(self.source), str(self.out), 'abcdef'], check=True,capture_output=True)
        return {n['id']:n for n in json.loads(self.out.read_text())['nodes']}

    def test_new_and_removed_batches_and_steps_change_edges(self):
        self.batch('201',[('1','无'),('2','`201-1`')])
        self.batch('202',[('1','[`201-2`](201.md#batch-201-item-2)')])
        first = self.build()
        self.assertEqual(first['202.1']['deps'], [['201.2','h',0]])
        self.batch('203',[('1','部分等 201-1、合入前等 202-1'),('2','核出缺口才等 201-2')])
        self.batch('202',[('1','201-1'),('2','201')])
        later = self.build()
        self.assertEqual(later['202.1']['deps'], [['201.1','h',0]])
        self.assertEqual(later['202.2']['deps'], [['201.1','h',0],['201.2','h',0]])
        self.assertEqual(later['203.1']['deps'], [['201.1','p',0],['202.1','m',0]])
        self.assertEqual(later['203.2']['deps'], [['201.2','c',0]])
        self.batch('201',[('1','无')])
        (self.source/'batches/202.md').unlink()
        final = self.build()
        self.assertNotIn('201.2',final)
        self.assertNotIn('202.1',final)
        self.assertIn('dependencyReview', final['203.1'])
        self.assertIn('dependencyReview', final['203.2'])

    def test_common_and_unknown_references_never_create_an_unchecked_ready_node(self):
        self.batch('201',[('1','无')])
        self.batch('202',[('1','共用本批前置'),('2','无')],'201-1')
        self.batch('203',[('1','按范围决定是否等 201-1'),('2','113.3'),('3','[201-1](202.md#batch-201-item-1)')])
        graph = self.build()
        for u in ('202.1','202.2'):
            self.assertEqual(graph[u]['deps'], [['201.1','h',0]])
            self.assertNotIn('dependencyReview',graph[u])
        for u in ('203.1','203.2','203.3'):
            self.assertIn('dependencyReview',graph[u])
        (self.source/'dependencies.md').write_text('新增未经结构化的跨批排期')
        self.assertIn('跨批',self.build()['201.1']['dependencyReview'])

    def test_reviewed_step_common_blocks_later_steps_until_its_text_changes(self):
        with (self.gen/'data.py').open('a') as data:
            data.write("\nSTEP_COMMON = {'203': ['201', '202.2']}\n")
        self.batch('201',[('1','无'),('2','201-1')])
        self.batch('202',[('1','无'),('2','无')])
        common = '适用于第 2 步以后'
        self.batch('203',[('1','无'),('2','203-1'),('3','部分等 201-1')], common)
        self.review['common'] = {'203': fingerprint('- **前置**：'+common)}
        (self.gen/'reviewed-inputs.json').write_text(json.dumps(self.review))
        first = self.build()
        self.assertEqual(first['203.1']['deps'], [])
        self.assertEqual(first['203.2']['deps'], [['203.1','h',0],['201.1','h',0],['201.2','h',0],['202.2','h',0]])
        self.assertEqual(first['203.3']['deps'], [['201.1','p',0],['201.2','h',0],['202.2','h',0]])
        items = json.loads(self.out.read_text())['batches']['203']['items']
        self.assertEqual([item.get('commonPrereq') for item in items], [None, common, common])
        self.batch('203',[('1','无'),('2','203-1')], '改过的条件')
        changed = self.build()
        self.assertEqual(changed['203.2']['deps'], [['203.1','h',0]])
        self.assertIn('共同前置', changed['203.2']['dependencyReview'])

    def test_future_batch_stays_visible_without_blocking_current_final(self):
        self.batch('90',[('1','汇总本期交付')])
        self.review['groups']['90']=['1']
        self.review['exceptions']['90']=fingerprint('batch-90-item-1\n汇总本期交付')
        (self.gen/'reviewed-inputs.json').write_text(json.dumps(self.review))
        self.batch('201',[('1','无')])
        self.batch('202',[('1','201-1'),('2','202-1')])
        with (self.gen/'data.py').open('a') as config:
            config.write("\nLATER_BATCHES = {'202'}\n")
        graph = self.build()
        self.assertEqual(graph['90']['deps'], [['201.1','h',0]])
        self.assertEqual(graph['202.1']['deps'], [['201.1','h',0]])
        self.assertEqual(graph['202.2']['deps'], [['202.1','h',0]])
        with (self.gen/'data.py').open('a') as config:
            config.write("\nLATER_BATCHES = set()\nLATER_STEPS = {'202.2'}\n")
        step = self.build()
        self.assertEqual(step['90']['deps'], [['201.1','h',0],['202.1','h',0]])
        self.assertEqual(step['202.2']['deps'], [['202.1','h',0]])

    def test_changed_legacy_exception_and_phase_gates_do_not_restore_stale_edges(self):
        self.batch('201',[('1','无'),('2','无')])
        for gate in ('57','90'):
            self.batch(gate,[('1','仅在原条件下等待')])
            self.review['groups'][gate]=['1']
            self.review['exceptions'][gate]=fingerprint(f'batch-{gate}-item-1\n仅在原条件下等待')
        (self.gen/'reviewed-inputs.json').write_text(json.dumps(self.review))
        self.assertIn(['201.2','h',0],self.build()['90']['deps'])
        self.batch('57',[('1','201-2、等本人复核新合同')])
        self.batch('90',[('1','201-1')])
        graph=self.build()
        self.assertEqual(graph['57']['deps'],[['201.2','h',0]])
        self.assertEqual(graph['90']['deps'],[['201.1','h',0]])
        self.assertIn('dependencyReview',graph['57'])
        self.batch('90',[('1','仅在原条件下等待')])
        self.review['gates']={'90':fingerprint('')}
        (self.gen/'reviewed-inputs.json').write_text(json.dumps(self.review))
        path=self.source/'batches/90.md'
        path.write_text(path.read_text().replace('| 交付项 |','- **排期补充**：关口只等新分片\n| 交付项 |'))
        final=self.build()['90']
        self.assertEqual(final['deps'],[])
        self.assertIn('关口',final['dependencyReview'])

    def test_any_gate_condition_reopens_review_and_drops_the_aggregate(self):
        self.batch('06',[('1','无')])
        self.review['gates'] = {}
        for gate in ('57','90'):
            self.batch(gate,[('1','仅在原条件下等待')])
            self.review['groups'][gate]=['1']
            self.review['exceptions'][gate]=fingerprint(f'batch-{gate}-item-1\n仅在原条件下等待')
            self.review['gates'][gate]=fingerprint('')
        (self.gen/'reviewed-inputs.json').write_text(json.dumps(self.review))
        original = self.build()
        for gate in ('57','90'):
            self.assertIn(['06.1','h',0],original[gate]['deps'])
            path = self.source/'batches'/f'{gate}.md'
            source = path.read_text()
            for clause in ('- **补充**：关口须取得第二台设备实测回执', '- **补充**：必须取得第二台设备实测回执',
                           '必须取得第二台设备实测回执'):
                with self.subTest(gate=gate,clause=clause):
                    path.write_text(source.replace('| 交付项 |',clause+'\n| 交付项 |'))
                    changed = self.build()[gate]
                    self.assertIn('关口',changed['dependencyReview'])
                    self.assertEqual(changed['deps'],[])
            path.write_text(source)

    def test_external_receipt_follows_the_named_delivery_and_current_requirement(self):
        self.batch('201', [('1', 'W0-P'), ('2', '无')])
        self.assertIn('dependencyReview', self.build()['201.1'])
        record = '| [201-1](batches/201.md#batch-201-item-1) | W0-P | 待合入 | 缺共享归档入口 | [合同](dependencies.md) |\n'
        audit = self.source/'external-prerequisites.md'
        audit.write_text(record)
        for state in ('待合入', '已合入'):
            audit.write_text(record.replace('待合入', state))
            self.assertNotIn('dependencyReview', self.build()['201.1'])
            first, other = json.loads(self.out.read_text())['batches']['201']['items']
            receipt, = first['externalPrereqs']
            self.assertEqual((receipt['contract'], receipt['status']), ('W0-P', state))
            self.assertIn('abcdef/', receipt['url'])
            self.assertNotIn('externalPrereqs', other)
        self.batch('201', [('1', '无'), ('2', 'W0-P')])
        self.assertIn('dependencyReview', self.build()['201.2'])
        self.assertFalse(any(i.get('externalPrereqs') for i in json.loads(self.out.read_text())['batches']['201']['items']))

    def test_task_declaration_follows_its_consumer_and_can_be_handed_over_separately(self):
        self.batch('201', [('1', '无'), ('2', '201-1、任务准备声明'), ('3', '无')])
        node = self.build()['201.2']
        self.assertIn('dependencyReview', node)
        record = '| [201-2](batches/201.md#batch-201-item-2) | 任务准备声明 | 待交接 | 确认必填信息等五项 | [声明](dependencies.md) |'
        audit = self.source/'external-prerequisites.md'
        for state in ('待交接', '已交接'):
            audit.write_text(record.replace('待交接', state))
            node = self.build()['201.2']
            self.assertNotIn('dependencyReview', node)
            self.assertEqual(node['deps'], [['201.1', 'h', 0]])
            items = json.loads(self.out.read_text())['batches']['201']['items']
            self.assertEqual(items[1]['externalPrereqs'][0]['status'], state)
            self.assertNotIn('externalPrereqs', items[2])
        # Copying a handoff status onto a merge-only contract cannot clear that gate.
        audit.write_text(record.replace('任务准备声明', 'W0-P').replace('待交接', '已交接'))
        with self.assertRaises(subprocess.CalledProcessError):
            self.build()

    def test_handoff_before_a_table_line_break_remains_a_separate_condition(self):
        self.batch('201', [('1', '无'), ('2', '201-1、任务准备声明<br>补充说明')])
        self.assertIn('dependencyReview', self.build()['201.2'])
        record = '| [201-2](batches/201.md#batch-201-item-2) | 任务准备声明 | 待交接 | 需调用方确认 | [依据](dependencies.md) |'
        for state in ('待交接', '已交接'):
            (self.source/'external-prerequisites.md').write_text(record.replace('待交接', state))
            self.build()
            consumer = json.loads(self.out.read_text())['batches']['201']['items'][1]
            self.assertEqual(consumer['externalPrereqs'][0]['status'], state)

    def test_cross_batch_prose_change_is_scoped_across_old_new_targets_and_formatting(self):
        original='<a id="sequence"></a>\n\n| **201** | 等 202-1 |\n'
        (self.source/'dependencies.md').write_text(original)
        self.review['cross_batch']=cross_sections(original)
        (self.gen/'reviewed-inputs.json').write_text(json.dumps(self.review))
        for b in ['201','202','203','204']:
            self.batch(b,[('1','无')])
        (self.source/'dependencies.md').write_text('<a id="sequence"></a>\n| 201  |  等 202-1  |\n')
        self.assertFalse(any(n.get('dependencyReview') for n in self.build().values()))
        (self.source/'dependencies.md').write_text(original.replace('202-1','203-1'))
        graph=self.build()
        for u in ['201.1','202.1','203.1']:
            self.assertIn('sequence',graph[u]['dependencyReviewUrl'])
        self.assertNotIn('dependencyReview',graph['204.1'])

    def test_explicit_phase_and_unknown_stage(self):
        self.batch('128',[('1','无')])
        self.assertEqual(self.build()['128.1']['stage'],'2')
        self.batch('201',[('1','无')])
        path=self.source/'batches/201.md'
        path.write_text(path.read_text().replace('阶段 2','阶段 7'))
        with self.assertRaises(subprocess.CalledProcessError) as result:
            self.build()
        self.assertIn('阶段 7',result.exception.stderr.decode())

    def test_new_hard_cycle_is_rejected_before_publication(self):
        self.batch('201',[('1','201-2'),('2','201-1')])
        with self.assertRaises(subprocess.CalledProcessError) as result:
            self.build()
        self.assertIn('路线书硬依赖有环', result.exception.stderr.decode())


if __name__ == '__main__':
    unittest.main()
