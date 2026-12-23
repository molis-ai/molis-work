"""Live local CLI for querying roadmap delivery progress (pnpm roadmap:status).

Combines the baseline register (delivery-status.json) with live GitHub open PRs
and post-cutoff merged PR receipts so local agents and developers see the exact
same up-to-date status as the published panorama within ~1-2 seconds.
"""

import argparse
import datetime
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS))

from fetch_prs import detect_repo, fetch_merged_numbers, fetch_merged_receipts, fetch_open_prs
from progress import progress_for
from projection import project_status
from tracks import apply_tracks


def _repo_root():
    proc = subprocess.run(['git', 'rev-parse', '--show-toplevel'], text=True, capture_output=True, check=True)
    return Path(proc.stdout.strip())


def _behind_origin_main(repo_root):
    proc = subprocess.run(
        ['git', 'rev-list', '--count', 'HEAD..origin/main'],
        cwd=repo_root,
        text=True,
        capture_output=True,
        check=False,
    )
    if proc.returncode != 0:
        return 0
    try:
        return int(proc.stdout.strip())
    except ValueError:
        return 0


def _extract_ref(repo_root, ref, dest):
    dest.mkdir(parents=True, exist_ok=True)
    archive = subprocess.run(
        ['git', 'archive', ref, '--', 'tooling/roadmap-panorama', 'specs/post-anticorruption-roadmap'],
        cwd=repo_root,
        capture_output=True,
        check=False,
    )
    if archive.returncode != 0:
        detail = archive.stderr.decode('utf-8', errors='replace').strip()
        raise ValueError(f'无法读取 Git 引用 {ref!r}：{detail}')
    subprocess.run(['tar', '-x', '-C', str(dest)], input=archive.stdout, check=True)
    rev = subprocess.run(['git', 'rev-parse', ref], cwd=repo_root, text=True, capture_output=True, check=True).stdout.strip()
    return dest, rev


def _assemble_batches(tools_dir, roadmap_dir, revision, scratch):
    data_out = scratch / 'data.json'
    subprocess.run(
        [sys.executable, '-IB', str(tools_dir / 'build_data.py'), str(tools_dir),
         str(roadmap_dir / 'reference'), str(data_out), revision],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    d = json.loads(data_out.read_text(encoding='utf-8'))
    nodes_map = {n['id']: n for n in d['nodes']}
    batches_raw = d['batches']
    moved = set(d['moved'])
    bid = lambda x: re.match(r'((?:SRV|REL)-\d+|\d+[A-Z]?)', x).group(1)
    ordered_ids = sorted(
        {bid(u) for u in nodes_map},
        key=lambda x: (2 if x.startswith('SRV') else 1 if x.startswith('REL') else 0,
                       int(re.sub(r'\D', '', x)), re.sub(r'[\d-]', '', x)),
    )
    out = []
    by = {}
    for b in ordered_ids:
        entry = {
            'id': b,
            'title': batches_raw[b]['title'],
            'items': batches_raw[b]['items'],
            'nodes': [],
        }
        out.append(entry)
        by[b] = entry
    for u, n in nodes_map.items():
        b = bid(u)
        node_entry = {
            'id': u,
            'items': n['items'],
            'hard': [t for t, k, _ in n['deps'] if k == 'h'],
            'partial': [t for t, k, _ in n['deps'] if k == 'p'],
        }
        if u in moved:
            node_entry['moved'] = 1
        if 'dependencyReview' in n:
            node_entry['dependencyReview'] = n['dependencyReview']
        by[b]['nodes'].append(node_entry)
    apply_tracks(roadmap_dir, out)
    titles = json.loads((tools_dir / 'delivery-titles.json').read_text(encoding='utf-8'))
    for b in out:
        for item in b['items']:
            if item['anchor'] in titles:
                item['display'] = titles[item['anchor']]
    return out


def compute_live_status(repo_root, *, ref=None, offline=False, verify_baseline=False, repo_slug=None):
    with tempfile.TemporaryDirectory() as tmp:
        scratch = Path(tmp)
        if ref:
            work_root, revision = _extract_ref(repo_root, ref, scratch / 'tree')
        else:
            work_root = repo_root
            revision = subprocess.run(
                ['git', 'rev-parse', 'HEAD'], cwd=repo_root, text=True, capture_output=True, check=True
            ).stdout.strip()
        tools_dir = work_root / 'tooling/roadmap-panorama'
        roadmap_dir = work_root / 'specs/post-anticorruption-roadmap'
        cutoff_path = tools_dir / 'receipt-cutoff.json'
        if not cutoff_path.exists():
            cutoff_path = TOOLS / 'receipt-cutoff.json'
        cutoff = json.loads(cutoff_path.read_text(encoding='utf-8')).get('mergedAfter', '') if cutoff_path.exists() else ''

        batches = _assemble_batches(tools_dir, roadmap_dir, revision, scratch)

        open_prs = []
        merged_prs = set()
        merged_receipts = []
        if not offline:
            repo = repo_slug or detect_repo(repo_root)
            open_prs = fetch_open_prs(repo)
            if cutoff:
                merged_receipts = fetch_merged_receipts(repo, cutoff)
            if verify_baseline:
                merged_prs = {row['number'] for row in fetch_merged_numbers(repo)}
            else:
                merged_prs = {row['number'] for row in merged_receipts}

        progress = progress_for(
            roadmap_dir,
            batches,
            open_prs,
            merged_prs,
            merged_receipts=merged_receipts,
            verify_baseline=(not offline and verify_baseline),
        )
        linked = {int(n) for entry in progress.values() for n in entry.get('openPrs', ())}
        other_prs = [{'number': pr['number'], 'title': pr.get('title', '')} for pr in open_prs if pr['number'] not in linked]
        generated_at = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        status = project_status(batches, progress, revision, generated_at, other_prs, cutoff)
        alias_map = {}
        for b in batches:
            for item in b['items']:
                disp = item.get('display') or {}
                code = disp.get('code') or f"{b['id']}-{item['id']}"
                for alias in disp.get('aliases', ()):
                    alias_map.setdefault(alias.lower(), []).append(code)
        return status, alias_map


GROUP_LABELS = {
    'active': '正在推进',
    'next': '紧接着做',
    'ready': '现在可推进',
    'design': '可先做方案与原型',
    'check': '需要核对',
    'paused': '已暂停',
}


def _format_row(entry):
    state = entry['progressText']
    if entry['condition']:
        state = f'{state} · {entry["condition"]}'
    prs = ' '.join(f'#{n}' for n in entry['openPrs'])
    line = f"  {entry['code']:<10} {state:<18} {entry['title']}"
    if prs:
        line += f'  [{prs}]'
    return line


def _print_detail(entry):
    print(f"{entry['code']} · {entry['title']}")
    print(f"  状态: {entry['progressText']}" + (f" ({entry['condition']})" if entry['condition'] else '') + f" | 分组: {entry['group']}")
    print(f"  锚点: {entry['anchor']} (第 {entry['batch']} 批)")
    if entry['prs']:
        print(f"  PR:   {', '.join('#' + str(p) for p in entry['prs'])}")
    if entry['openPrs']:
        print(f"  开放: {', '.join('#' + str(p) for p in entry['openPrs'])}")
    if entry['parts']:
        print(f"  分片: {', '.join(entry['parts'])}")
    if entry['waiting']:
        print(f"  硬等: {', '.join(entry['waiting'])}")
    if entry['partial']:
        print(f"  部分: {', '.join(entry['partial'])}")
    if entry.get('dependencyReview'):
        print(f"  核对: {entry['dependencyReview']}")
    if entry.get('scope'):
        print(f"  范围: {entry['scope']}")
    if entry['note']:
        print(f"  说明: {entry['note']}")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('codes', nargs='*', help='可选：指定交付号、分片号或锚点查看详情（如 91-3 127-2a 62-2/3）')
    parser.add_argument('--json', action='store_true', help='输出机器可读 JSON')
    parser.add_argument('--ref', help='按指定 Git 引用读取路线书（如 origin/main）')
    parser.add_argument('--offline', action='store_true', help='跳过 GitHub 拉取，仅按本地基线计算')
    parser.add_argument('--verify-baseline', action='store_true', help='额外全量校验 delivery-status.json 历史 PR')
    parser.add_argument('--active', action='store_true', help='只看正在推进')
    parser.add_argument('--ready', action='store_true', help='只看现在可推进')
    parser.add_argument('--check', action='store_true', help='只看需要核对')
    parser.add_argument('--all', action='store_true', help='包含「可先做方案与原型」')
    parser.add_argument('--repo', help='覆盖 GitHub 仓库（owner/name）')
    args = parser.parse_args(argv)

    try:
        repo_root = _repo_root()
        if not args.ref and not args.json:
            behind = _behind_origin_main(repo_root)
            if behind > 0:
                print(f'提示：当前分支落后 origin/main {behind} 个提交，可用 --ref origin/main 查看最新主干。', file=sys.stderr)

        status, alias_map = compute_live_status(
            repo_root,
            ref=args.ref,
            offline=args.offline,
            verify_baseline=args.verify_baseline,
            repo_slug=args.repo,
        )
    except FileNotFoundError as err:
        print(f'roadmap:status 失败：{err}', file=sys.stderr)
        if not args.offline:
            print('提示：请确认已安装并登录 gh CLI，或传 --offline 仅查看本地基线。', file=sys.stderr)
        return 2
    except (RuntimeError, ValueError, OSError, subprocess.CalledProcessError) as err:
        print(f'roadmap:status 失败：{err}', file=sys.stderr)
        if not args.offline:
            print('提示：请确认已登录 gh CLI 且网络可达，或传 --offline 仅查看本地基线。', file=sys.stderr)
        return 1

    if args.codes:
        lookup = {k.lower(): v for k, v in status['deliveries'].items()}
        anchor_lookup = {v['anchor'].lower(): v for v in status['deliveries'].values()}
        found = []
        missing = []
        for raw in args.codes:
            key = raw.strip().lower()
            hit = lookup.get(key) or anchor_lookup.get(key)
            if not hit and key in alias_map and len(alias_map[key]) == 1:
                hit = lookup.get(alias_map[key][0].lower())
            if hit:
                found.append(hit)
            else:
                missing.append(raw)
        if args.json:
            print(json.dumps({'deliveries': found, 'missing': missing, 'revision': status['revision'],
                              'generatedAt': status['generatedAt']}, ensure_ascii=False, indent=2))
        else:
            for entry in found:
                _print_detail(entry)
                print()
            if missing:
                print(f'未找到交付项：{", ".join(missing)}', file=sys.stderr)
        return 1 if missing else 0

    if args.json:
        print(json.dumps(status, ensure_ascii=False, indent=2))
        return 0

    mode_label = '离线基线' if args.offline else '实时（基线 + GitHub PR 回执与开放 PR）'
    print(f"路线书 {status['revision'][:9]} · {status['generatedAt']} · {mode_label}")
    selected = []
    if args.active:
        selected.append('active')
    if args.ready:
        selected.append('ready')
    if args.check:
        selected.append('check')
    if not selected:
        selected = ['active', 'next', 'ready', 'check', 'paused']
        if args.all:
            selected.insert(3, 'design')

    for grp in selected:
        codes = status['groups'][grp]
        print(f"\n== {GROUP_LABELS[grp]} ({len(codes)}) ==")
        if not codes:
            print('  （无）')
        for code in codes:
            print(_format_row(status['deliveries'][code]))

    if not args.all and not (args.active or args.ready or args.check):
        print(f"\n（另：可先做方案与原型 {status['counts']['design']} 项，加 --all 查看）")
    return 0


if __name__ == '__main__':
    sys.exit(main())
