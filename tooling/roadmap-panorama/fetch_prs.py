"""Fetch open PRs, merged PR numbers, and post-cutoff merged PR receipts from GitHub."""

import argparse
import datetime
import json
import os
import re
import subprocess
import sys
from pathlib import Path


def parse_iso_utc(raw):
    """Parse an ISO-8601 timestamp into a timezone-aware UTC datetime, or None if empty."""
    if not raw:
        return None
    text = raw.strip()
    if text.endswith('Z'):
        text = text[:-1] + '+00:00'
    dt = datetime.datetime.fromisoformat(text)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(datetime.timezone.utc)


def detect_repo(cwd=None):
    env_repo = os.environ.get('GITHUB_REPOSITORY', '').strip()
    if env_repo:
        return env_repo
    proc = subprocess.run(
        ['git', 'remote', 'get-url', 'origin'],
        cwd=cwd,
        text=True,
        capture_output=True,
        check=True,
    )
    url = proc.stdout.strip()
    match = re.search(r'github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?$', url)
    if not match:
        raise ValueError(f'无法从 origin URL 解析 GitHub 仓库：{url}')
    return match.group(1)


def _gh_api(endpoint, extra_args=()):
    cmd = ['gh', 'api', *extra_args, endpoint]
    proc = subprocess.run(cmd, text=True, capture_output=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f'gh api 失败（exit {proc.returncode}）：{proc.stderr.strip() or proc.stdout.strip()}')
    return proc.stdout


def fetch_open_prs(repo):
    seen = {}
    page = 1
    while True:
        raw = _gh_api(f'repos/{repo}/pulls?state=open&base=main&per_page=100&page={page}')
        items = json.loads(raw)
        if not items:
            break
        for pr in items:
            seen[pr['number']] = {
                'number': pr['number'],
                'title': pr.get('title') or '',
                'branch': (pr.get('head') or {}).get('ref') or '',
                'login': (pr.get('user') or {}).get('login') or '',
                'isDraft': bool(pr.get('draft', False)),
                'body': pr.get('body') or '',
                'updatedAt': pr.get('updated_at') or '',
            }
        if len(items) < 100:
            break
        page += 1
    return [seen[n] for n in sorted(seen)]


def fetch_merged_receipts(repo, cutoff_iso):
    """Fetch PRs merged into main after cutoff_iso, stopping once updated_at <= cutoff_iso."""
    cutoff_dt = parse_iso_utc(cutoff_iso) if cutoff_iso else None
    seen = {}
    page = 1
    while True:
        raw = _gh_api(
            f'repos/{repo}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page={page}'
        )
        items = json.loads(raw)
        if not items:
            break
        stop = False
        for pr in items:
            updated_dt = parse_iso_utc(pr.get('updated_at'))
            if cutoff_dt and updated_dt and updated_dt <= cutoff_dt:
                stop = True
                break
            merged_at = pr.get('merged_at')
            merged_dt = parse_iso_utc(merged_at)
            if merged_dt and (cutoff_dt is None or merged_dt > cutoff_dt):
                seen[pr['number']] = {
                    'number': pr['number'],
                    'title': pr.get('title') or '',
                    'branch': (pr.get('head') or {}).get('ref') or '',
                    'body': pr.get('body') or '',
                    'mergedAt': merged_at,
                    'updatedAt': pr.get('updated_at') or merged_at,
                }
        if stop or len(items) < 100:
            break
        page += 1
    return sorted(seen.values(), key=lambda pr: (parse_iso_utc(pr['mergedAt']), pr['number']))


def fetch_merged_numbers(repo):
    raw = _gh_api(
        f'repos/{repo}/pulls?state=closed&base=main&per_page=100',
        extra_args=('--paginate', '--jq', '.[] | select(.merged_at) | {number}'),
    )
    return [json.loads(line) for line in raw.splitlines() if line.strip()]


def _write_jsonl(path, rows):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    content = '\n'.join(json.dumps(row, ensure_ascii=False, separators=(',', ':')) for row in rows)
    target.write_text(content + ('\n' if content else ''), encoding='utf-8')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', help='GitHub repository owner/name (defaults to GITHUB_REPOSITORY or git origin)')
    parser.add_argument('--open', dest='open_path', help='Output JSONL path for open PRs into main')
    parser.add_argument('--merged-numbers', dest='merged_numbers_path', help='Output JSONL path for all merged PR numbers')
    parser.add_argument('--merged-receipts', dest='merged_receipts_path', help='Output JSONL path for merged PR receipts after cutoff')
    parser.add_argument('--cutoff', help='ISO-8601 UTC timestamp for --merged-receipts (defaults to receipt-cutoff.json)')
    args = parser.parse_args(argv)

    if not (args.open_path or args.merged_numbers_path or args.merged_receipts_path):
        parser.error('至少指定一个输出参数：--open / --merged-numbers / --merged-receipts')

    repo = args.repo or detect_repo()
    if args.open_path:
        _write_jsonl(args.open_path, fetch_open_prs(repo))
    if args.merged_numbers_path:
        _write_jsonl(args.merged_numbers_path, fetch_merged_numbers(repo))
    if args.merged_receipts_path:
        cutoff = args.cutoff
        if cutoff is None:
            cutoff_file = Path(__file__).resolve().parent / 'receipt-cutoff.json'
            cutoff = json.loads(cutoff_file.read_text(encoding='utf-8')).get('mergedAfter', '')
        _write_jsonl(args.merged_receipts_path, fetch_merged_receipts(repo, cutoff))
    return 0


if __name__ == '__main__':
    sys.exit(main())
