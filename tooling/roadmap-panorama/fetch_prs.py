"""Fetch open PRs, merged PR numbers, and post-cutoff merged PR receipts from GitHub."""

import argparse
import datetime
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

# R8: Probing individual PRs stays cheaper than full closed-PR pagination (~35+ pages)
# only for a small delta of uncached baseline PRs; beyond this threshold fall back to full scan.
MAX_SINGLE_PR_PROBES = 20


class MissingToolError(FileNotFoundError):
    """Raised when a required external CLI tool (such as `gh` or `git`) is missing."""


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
    try:
        proc = subprocess.run(
            ['git', 'remote', 'get-url', 'origin'],
            cwd=cwd,
            text=True,
            capture_output=True,
            check=True,
        )
    except FileNotFoundError as err:
        raise MissingToolError('未找到 git CLI，无法解析仓库地址') from err
    url = proc.stdout.strip()
    match = re.search(r'github\.com[:/]([^/\s]+/[^/\s]+?)(?:\.git)?$', url)
    if not match:
        raise ValueError(f'无法从 origin URL 解析 GitHub 仓库：{url}')
    return match.group(1)


def _gh_api(endpoint, extra_args=()):
    cmd = ['gh', 'api', *extra_args, endpoint]
    try:
        proc = subprocess.run(cmd, text=True, capture_output=True, check=False)
    except FileNotFoundError as err:
        raise MissingToolError('未找到 gh CLI，请先安装并登录 GitHub CLI（https://cli.github.com/）') from err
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


def _parse_positive_int(raw):
    if isinstance(raw, bool):
        return None
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return None
    return value if value > 0 else None


def load_cached_merged_numbers(path):
    """Load previously verified merged PR numbers from a gh-pages status.json or JSONL cache."""
    if not path:
        return set()
    cache_path = Path(path)
    if not cache_path.is_file():
        return set()
    try:
        raw = cache_path.read_text(encoding='utf-8').strip()
        if not raw:
            return set()
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = None
        numbers = set()
        if isinstance(payload, dict) and isinstance(payload.get('deliveries'), dict):
            for entry in payload['deliveries'].values():
                if not isinstance(entry, dict) or entry.get('status') == '待核实':
                    continue
                open_prs = {str(x) for x in (entry.get('openPrs') or ())}
                for pr_num in entry.get('prs') or ():
                    if str(pr_num) in open_prs:
                        continue
                    parsed = _parse_positive_int(pr_num)
                    if parsed is not None:
                        numbers.add(parsed)
            return numbers
        if isinstance(payload, dict) and 'number' in payload:
            parsed = _parse_positive_int(payload.get('number'))
            return {parsed} if parsed is not None else set()
        for line in raw.splitlines():
            text = line.strip()
            if not text:
                continue
            row = json.loads(text)
            if isinstance(row, dict):
                parsed = _parse_positive_int(row.get('number'))
                if parsed is not None:
                    numbers.add(parsed)
        return numbers
    except (OSError, ValueError, TypeError) as err:
        print(f'警告：无法读取已合 PR 缓存 {cache_path}，将回退全量拉取：{err}', file=sys.stderr)
        return set()


def load_baseline_pr_numbers(path):
    """Extract all baseline PR numbers declared in delivery-status.json."""
    if not path:
        return set()
    status_path = Path(path)
    if not status_path.is_file():
        return set()
    data = json.loads(status_path.read_text(encoding='utf-8'))
    if not isinstance(data, dict):
        return set()
    numbers = set()
    for record in data.values():
        if not isinstance(record, dict):
            continue
        for pr_num in record.get('prs') or ():
            parsed = _parse_positive_int(pr_num)
            if parsed is not None:
                numbers.add(parsed)
    return numbers


def is_pr_merged_into_main(repo, number):
    """Verify via GitHub REST API whether a single PR number was merged into main."""
    try:
        raw = _gh_api(f'repos/{repo}/pulls/{int(number)}')
    except RuntimeError as err:
        # 404 confirms the PR does not exist; surface all other API/network failures fail-closed.
        if 'HTTP 404' in str(err) or '404 Not Found' in str(err):
            return False
        raise
    pr = json.loads(raw)
    return bool(pr.get('merged_at')) and (pr.get('base') or {}).get('ref') == 'main'


def _fetch_all_merged_numbers(repo):
    raw = _gh_api(
        f'repos/{repo}/pulls?state=closed&base=main&per_page=100',
        extra_args=('--paginate', '--jq', '.[] | select(.merged_at) | {number}'),
    )
    numbers = set()
    for line in raw.splitlines():
        text = line.strip()
        if not text:
            continue
        parsed = _parse_positive_int(json.loads(text).get('number'))
        if parsed is not None:
            numbers.add(parsed)
    return [{'number': n} for n in sorted(numbers)]


def fetch_merged_numbers(
    repo,
    *,
    cached_numbers=None,
    baseline_numbers=None,
    recent_merged_numbers=None,
    cutoff_iso=None,
    full_backfill=False,
):
    if full_backfill or not cached_numbers:
        return _fetch_all_merged_numbers(repo)

    known = {n for raw in cached_numbers if (n := _parse_positive_int(raw)) is not None}
    if not known:
        return _fetch_all_merged_numbers(repo)

    if recent_merged_numbers is not None:
        known.update(n for raw in recent_merged_numbers if (n := _parse_positive_int(raw)) is not None)
    else:
        recent = fetch_merged_receipts(repo, cutoff_iso)
        known.update(n for pr in recent if (n := _parse_positive_int(pr.get('number'))) is not None)

    if baseline_numbers:
        missing_baseline = sorted(
            {n for raw in baseline_numbers if (n := _parse_positive_int(raw)) is not None} - known
        )
        if len(missing_baseline) > MAX_SINGLE_PR_PROBES:
            return _fetch_all_merged_numbers(repo)
        for number in missing_baseline:
            if is_pr_merged_into_main(repo, number):
                known.add(number)

    return [{'number': n} for n in sorted(known)]


def _write_jsonl(path, rows):
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    content = '\n'.join(json.dumps(row, ensure_ascii=False, separators=(',', ':')) for row in rows)
    payload = content + ('\n' if content else '')
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            mode='w',
            encoding='utf-8',
            dir=target.parent,
            prefix=f'.{target.name}.',
            suffix='.tmp',
            delete=False,
        ) as handle:
            tmp_path = Path(handle.name)
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target)
    except BaseException:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise


def _load_default_cutoff():
    cutoff_file = Path(__file__).resolve().parent / 'receipt-cutoff.json'
    return json.loads(cutoff_file.read_text(encoding='utf-8')).get('mergedAfter', '')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', help='GitHub repository owner/name (defaults to GITHUB_REPOSITORY or git origin)')
    parser.add_argument('--open', dest='open_path', help='Output JSONL path for open PRs into main')
    parser.add_argument('--merged-numbers', dest='merged_numbers_path', help='Output JSONL path for all merged PR numbers')
    parser.add_argument('--merged-receipts', dest='merged_receipts_path', help='Output JSONL path for merged PR receipts after cutoff')
    parser.add_argument('--cutoff', help='ISO-8601 UTC timestamp for --merged-receipts (defaults to receipt-cutoff.json)')
    parser.add_argument(
        '--merged-cache',
        dest='merged_cache_path',
        help='Optional path to previous gh-pages status.json or merged-prs.jsonl to avoid full closed-PR pagination',
    )
    parser.add_argument(
        '--baseline-status',
        dest='baseline_status_path',
        help='Optional path to delivery-status.json whose PRs are verified against --merged-cache / GitHub',
    )
    parser.add_argument(
        '--full-backfill',
        action='store_true',
        help='Force full closed-PR pagination even when --merged-cache is supplied',
    )
    args = parser.parse_args(argv)

    if not (args.open_path or args.merged_numbers_path or args.merged_receipts_path):
        parser.error('至少指定一个输出参数：--open / --merged-numbers / --merged-receipts')

    try:
        repo = args.repo or detect_repo()
        cutoff = args.cutoff
        if cutoff is None and (args.merged_receipts_path or (args.merged_numbers_path and args.merged_cache_path)):
            cutoff = _load_default_cutoff()

        if args.open_path:
            _write_jsonl(args.open_path, fetch_open_prs(repo))

        recent_merged_numbers = None
        if args.merged_receipts_path:
            receipts = fetch_merged_receipts(repo, cutoff)
            _write_jsonl(args.merged_receipts_path, receipts)
            recent_merged_numbers = {pr['number'] for pr in receipts}

        if args.merged_numbers_path:
            cached_numbers = None if args.full_backfill else load_cached_merged_numbers(args.merged_cache_path)
            baseline_numbers = load_baseline_pr_numbers(args.baseline_status_path) if args.baseline_status_path else None
            _write_jsonl(
                args.merged_numbers_path,
                fetch_merged_numbers(
                    repo,
                    cached_numbers=cached_numbers,
                    baseline_numbers=baseline_numbers,
                    recent_merged_numbers=recent_merged_numbers,
                    cutoff_iso=cutoff,
                    full_backfill=args.full_backfill,
                ),
            )
    except FileNotFoundError as err:
        print(f'fetch_prs 失败：{err}', file=sys.stderr)
        return 2
    except (RuntimeError, ValueError, OSError, subprocess.CalledProcessError) as err:
        print(f'fetch_prs 失败：{err}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
