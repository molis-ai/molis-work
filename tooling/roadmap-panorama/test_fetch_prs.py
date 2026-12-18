import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest import mock

import fetch_prs
import status


class FetchPrsTest(unittest.TestCase):
    def test_load_cached_merged_numbers_supports_status_json_and_jsonl(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            status_cache = root / 'status.json'
            status_cache.write_text(json.dumps({
                'revision': 'abc123',
                'deliveries': {
                    '01-1': {'status': '已合入', 'prs': ['1745', '1746'], 'openPrs': []},
                    '91-3': {'status': '待评审', 'prs': ['3348', '3501'], 'openPrs': ['3501']},
                    '99-1': {'status': '待核实', 'prs': ['9999'], 'openPrs': []},
                },
            }, ensure_ascii=False), encoding='utf-8')
            self.assertEqual(fetch_prs.load_cached_merged_numbers(status_cache), {1745, 1746, 3348})

            jsonl_cache = root / 'merged.jsonl'
            jsonl_cache.write_text('{"number":101}\n{"number":202}\n', encoding='utf-8')
            self.assertEqual(fetch_prs.load_cached_merged_numbers(jsonl_cache), {101, 202})

            corrupt = root / 'broken.json'
            corrupt.write_text('{not valid json', encoding='utf-8')
            stderr = io.StringIO()
            with redirect_stderr(stderr):
                self.assertEqual(fetch_prs.load_cached_merged_numbers(corrupt), set())
            self.assertIn('回退全量拉取', stderr.getvalue())

            self.assertEqual(fetch_prs.load_cached_merged_numbers(root / 'missing.json'), set())

    def test_fetch_merged_numbers_reuses_cache_and_recent_receipts_without_full_pagination(self):
        calls = []

        def fake_gh(endpoint, extra_args=()):
            calls.append((endpoint, extra_args))
            if endpoint == 'repos/molis-ai/molis-work/pulls/2050':
                return json.dumps({'number': 2050, 'merged_at': '2026-11-10T00:00:00Z', 'base': {'ref': 'main'}})
            if endpoint == 'repos/molis-ai/molis-work/pulls/2051':
                return json.dumps({'number': 2051, 'merged_at': None, 'base': {'ref': 'main'}})
            if endpoint == 'repos/molis-ai/molis-work/pulls/2052':
                return json.dumps({'number': 2052, 'merged_at': '2026-11-10T00:00:00Z', 'base': {'ref': 'gh-pages'}})
            if endpoint == 'repos/molis-ai/molis-work/pulls/2053':
                raise RuntimeError('gh api 失败（exit 1）：gh: Not Found (HTTP 404)')
            raise AssertionError(f'unexpected call: {endpoint} {extra_args}')

        with mock.patch.object(fetch_prs, '_gh_api', side_effect=fake_gh):
            # Case 1: every baseline PR is already covered by cache + recent receipts -> 0 API calls.
            rows = fetch_prs.fetch_merged_numbers(
                'molis-ai/molis-work',
                cached_numbers={1745, 1746},
                baseline_numbers={1745, 1746},
                recent_merged_numbers={3400},
            )
            self.assertEqual(rows, [{'number': 1745}, {'number': 1746}, {'number': 3400}])
            self.assertEqual(calls, [])

            # Case 2: small uncached baseline delta probes only those PRs individually.
            rows2 = fetch_prs.fetch_merged_numbers(
                'molis-ai/molis-work',
                cached_numbers={1745},
                baseline_numbers={1745, 2050, 2051, 2052, 2053},
                recent_merged_numbers={3400},
            )
            self.assertEqual(rows2, [{'number': 1745}, {'number': 2050}, {'number': 3400}])
            self.assertEqual(
                [ep for ep, _ in calls],
                [
                    'repos/molis-ai/molis-work/pulls/2050',
                    'repos/molis-ai/molis-work/pulls/2051',
                    'repos/molis-ai/molis-work/pulls/2052',
                    'repos/molis-ai/molis-work/pulls/2053',
                ],
            )

    def test_fetch_merged_numbers_fails_closed_on_probe_api_error_and_backfills_when_needed(self):
        with mock.patch.object(
            fetch_prs,
            '_gh_api',
            side_effect=RuntimeError('gh api 失败（exit 1）：HTTP 502 Bad Gateway'),
        ):
            with self.assertRaises(RuntimeError):
                fetch_prs.fetch_merged_numbers(
                    'molis-ai/molis-work',
                    cached_numbers={1745},
                    baseline_numbers={1745, 2099},
                    recent_merged_numbers=set(),
                )

        # Full backfill runs when --full-backfill is set, cache is empty, or missing baseline > threshold.
        full_calls = []

        def fake_full(endpoint, extra_args=()):
            full_calls.append((endpoint, extra_args))
            return '{"number":300}\n{"number":100}\n{"number":200}\n'

        with mock.patch.object(fetch_prs, '_gh_api', side_effect=fake_full):
            out1 = fetch_prs.fetch_merged_numbers(
                'molis-ai/molis-work',
                cached_numbers={100},
                recent_merged_numbers=set(),
                full_backfill=True,
            )
            self.assertEqual(out1, [{'number': 100}, {'number': 200}, {'number': 300}])

            too_many = set(range(1000, 1000 + fetch_prs.MAX_SINGLE_PR_PROBES + 2))
            out2 = fetch_prs.fetch_merged_numbers(
                'molis-ai/molis-work',
                cached_numbers={1},
                baseline_numbers=too_many,
                recent_merged_numbers=set(),
            )
            self.assertEqual(out2, [{'number': 100}, {'number': 200}, {'number': 300}])
            self.assertEqual(len(full_calls), 2)
            self.assertTrue(all('--paginate' in args for _, args in full_calls))

    def test_main_uses_cached_merged_numbers_with_only_open_and_receipt_calls(self):
        endpoints = []

        def fake_gh(endpoint, extra_args=()):
            endpoints.append((endpoint, extra_args))
            if 'state=open' in endpoint:
                return json.dumps([{'number': 3500, 'title': 'WIP', 'head': {'ref': 'lane/x'}, 'user': {'login': 'dev'}, 'draft': True}])
            if 'sort=updated' in endpoint:
                return json.dumps([
                    {
                        'number': 3450,
                        'title': 'feat(91-3): done',
                        'head': {'ref': 'lane/91-3'},
                        'body': '<!-- delivery\nnone\n-->',
                        'merged_at': '2026-12-18T12:00:00Z',
                        'updated_at': '2026-12-18T12:00:00Z',
                    },
                    {
                        'number': 3300,
                        'title': 'old',
                        'head': {'ref': 'lane/old'},
                        'body': '',
                        'merged_at': '2026-12-16T00:00:00Z',
                        'updated_at': '2026-12-16T00:00:00Z',
                    },
                ])
            raise AssertionError(f'unexpected pagination call: {endpoint} {extra_args}')

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            prev_status = root / 'prev-status.json'
            prev_status.write_text(json.dumps({
                'deliveries': {'01-1': {'status': '已合入', 'prs': ['1745'], 'openPrs': []}}
            }), encoding='utf-8')
            baseline = root / 'delivery-status.json'
            baseline.write_text(json.dumps({
                'batch-01-item-1': {'s': '已合入', 'prs': [1745]}
            }), encoding='utf-8')
            open_out = root / 'open.jsonl'
            merged_out = root / 'merged.jsonl'
            receipts_out = root / 'receipts.jsonl'

            with mock.patch.object(fetch_prs, '_gh_api', side_effect=fake_gh):
                rc = fetch_prs.main([
                    '--repo', 'molis-ai/molis-work',
                    '--cutoff', '2026-12-17T10:27:00Z',
                    '--merged-cache', str(prev_status),
                    '--baseline-status', str(baseline),
                    '--open', str(open_out),
                    '--merged-numbers', str(merged_out),
                    '--merged-receipts', str(receipts_out),
                ])
            self.assertEqual(rc, 0)
            self.assertEqual(len(endpoints), 2)
            merged_rows = [json.loads(line) for line in merged_out.read_text(encoding='utf-8').splitlines() if line]
            self.assertEqual(merged_rows, [{'number': 1745}, {'number': 3450}])

    def test_missing_gh_returns_exit_code_2_in_fetch_prs_and_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            open_out = Path(tmp) / 'open.jsonl'
            stderr = io.StringIO()
            with mock.patch.object(fetch_prs.subprocess, 'run', side_effect=FileNotFoundError(2, 'No such file or directory', 'gh')):
                with redirect_stderr(stderr):
                    rc = fetch_prs.main(['--repo', 'molis-ai/molis-work', '--open', str(open_out)])
            self.assertEqual(rc, 2)
            self.assertIn('gh', stderr.getvalue())
            self.assertFalse(open_out.exists())

        stderr_status = io.StringIO()
        with mock.patch.object(status, '_repo_root', return_value=Path('/tmp/fake')), \
             mock.patch.object(status, '_behind_origin_main', return_value=0), \
             mock.patch.object(status, 'compute_live_status', side_effect=fetch_prs.MissingToolError('未找到 gh CLI')):
            with redirect_stderr(stderr_status):
                rc_status = status.main(['--json'])
        self.assertEqual(rc_status, 2)
        self.assertIn('gh', stderr_status.getvalue())

    def test_write_jsonl_is_atomic_and_leaves_no_temp_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / 'out.jsonl'
            target.write_text('{"number":1}\n', encoding='utf-8')

            replace_calls = []
            real_replace = os.replace

            def spy_replace(src, dst):
                replace_calls.append((Path(src), Path(dst)))
                return real_replace(src, dst)

            with mock.patch.object(fetch_prs.os, 'replace', side_effect=spy_replace):
                fetch_prs._write_jsonl(target, [{'number': 2}, {'number': 3}])

            self.assertEqual(len(replace_calls), 1)
            self.assertEqual(replace_calls[0][1], target)
            self.assertNotEqual(replace_calls[0][0], target)
            self.assertEqual(target.read_text(encoding='utf-8'), '{"number":2}\n{"number":3}\n')
            self.assertEqual([p.name for p in root.iterdir()], ['out.jsonl'])

            # Simulated failure during os.replace keeps original file intact and deletes temp file.
            with mock.patch.object(fetch_prs.os, 'replace', side_effect=OSError('disk full')):
                with self.assertRaises(OSError):
                    fetch_prs._write_jsonl(target, [{'number': 99}])
            self.assertEqual(target.read_text(encoding='utf-8'), '{"number":2}\n{"number":3}\n')
            self.assertEqual([p.name for p in root.iterdir()], ['out.jsonl'])


if __name__ == '__main__':
    unittest.main()
