"""Attach delivery progress to canonical roadmap deliveries.

Progress comes from structured records only (decision 85 retired the #1743
claim board; decision 90 forbids reading our own prose back with patterns):

- reference/delivery-status.json records the result of each delivery after
  merge (merged, partly merged, paused, no longer needed) and the PRs behind it;
- the merged PR list from GitHub confirms every recorded PR really reached main;
- open PRs whose branch or title names a delivery mark it in progress.

A delivery without a record is unclaimed. A record whose PRs did not reach main
is shown as needing verification instead of being trusted.
"""

import json
import re
from collections import defaultdict
from pathlib import Path


STATUS_FILE = 'reference/delivery-status.json'
# Recorded states; 实施中/待评审 come from open PRs, 待核实 from a failed check.
RECORDED = {'已合入', '部分合入', '暂停', '无需处理', '待认领'}
NEEDS_PRS = {'已合入', '部分合入'}
NEEDS_NOTE = {'部分合入', '暂停', '无需处理'}
DELIVERY_ID = r'(?:[0-9]+[a-z]?|srv-[0-9]+|rel-[0-9]+)-(?:[0-9]+[a-z]?(?:-[0-9]+)?|[a-z]+(?:-[0-9]+)?)'


def evidence(state, note, source, prs=(), who=''):
    return {'s': state, 'note': note, 'source': source, 'prs': [str(n) for n in prs], 'who': who}


def keys_for(batch, item):
    title = item.get('t', '')
    explicit = re.match(r'^`(' + DELIVERY_ID + r')`', title, re.I)
    # The first chosen anchor can be an historical number, e.g. REL-2-FINAL,
    # and 62-4B-1 shares its anchor with the older, broader 62-4B.
    if explicit:
        return {explicit[1].lower()}
    if title.startswith('`') and re.match(r'^`(?:\d+[A-Z]?|REL-\d+|SRV-\d+)-', title, re.I):
        return set()
    return {batch.lower() + '-' + str(item['id']).lower()}


def own_pr_keys(pr):
    title = pr.get('title', '')
    branch = pr.get('branch', '')
    # Branch and PR titles are written by people opening the PR (third-party text
    # for this generator). Only the leading delivery id counts, so a number that
    # names a prerequisite elsewhere in the title never claims the delivery.
    patterns = (
        (branch, r'^(?:(?:lane|batch|codex|claude|feat|fix)/)+(?:batch-)?(' + DELIVERY_ID + r')(?=$|[-/_])'),
        (title, r'^(?:(?:feat|fix|refactor|chore|perf|test|docs)\(|\[|第?\s*)(?:batch[ /-]+)?('
         + DELIVERY_ID + r')(?=\)|\]|\s|[：:·])'),
    )
    return {match[1].lower() for text, pattern in patterns if (match := re.match(pattern, text, re.I))}


def load_records(roadmap_dir, items):
    path = Path(roadmap_dir) / STATUS_FILE
    records = json.loads(path.read_text()) if path.exists() else {}
    problems = []
    for anchor, record in records.items():
        state = record.get('s')
        if anchor not in items:
            problems.append(f'{anchor}: 路线书没有这个交付锚点')
        if state not in RECORDED:
            problems.append(f'{anchor}: 状态 {state!r} 不在 {sorted(RECORDED)}')
        if state in NEEDS_PRS and not record.get('prs'):
            problems.append(f'{anchor}: {state} 需要列出合入 main 的 PR')
        if state in NEEDS_NOTE and not record.get('note'):
            problems.append(f'{anchor}: {state} 需要写明说明')
        if not all(type(n) is int and n > 0 for n in record.get('prs', [])):
            problems.append(f'{anchor}: prs 只能是 PR 编号')
        parts = record.get('parts', [])
        display = items.get(anchor, {}).get('display', {})
        aliases = set(display.get('aliases', [])) - {display.get('code')}
        if not isinstance(parts, list) or any(not isinstance(code, str) or code not in aliases for code in parts):
            problems.append(f'{anchor}: parts 只能列出本行已完成的分片编号')
        extra = set(record) - {'s', 'prs', 'note', 'parts'}
        if extra:
            problems.append(f'{anchor}: 不认识的字段 {sorted(extra)}')
    if problems:
        raise ValueError(f'{STATUS_FILE} 有 {len(problems)} 处问题：\n' + '\n'.join(problems))
    return records


def progress_for(roadmap_dir, batches, open_prs, merged_prs):
    """Return canonical anchor -> {s, note, source, prs, who}.

    merged_prs is the set of PR numbers GitHub reports as merged into main.
    source is relative to roadmap_dir and points to the delivery itself.
    """
    merged = {int(n) for n in merged_prs}
    anchors = {item['anchor']: item for batch in batches for item in batch['items']}
    records = load_records(roadmap_dir, anchors)
    # Only explicitly named slices can stand in for their parent. A newly
    # separated delivery always owns its exact id in preference to an alias.
    owners = defaultdict(set)
    aliases = defaultdict(set)
    for batch in batches:
        for item in batch['items']:
            for key in keys_for(batch['id'], item):
                owners[key].add(item['anchor'])
            for key in item.get('display', {}).get('aliases', ()):
                aliases[key.lower()].add(item['anchor'])
    open_by_anchor = defaultdict(list)
    for pr in open_prs:
        keys = own_pr_keys(pr)
        if len(keys) == 1:
            key = next(iter(keys))
            candidates = owners.get(key) or aliases.get(key, ())
            if len(candidates) == 1:
                open_by_anchor[next(iter(candidates))].append(pr)
    result = {}
    for batch in batches:
        batch_id, items = batch['id'], batch['items']
        path = 'reference/batches/' + batch_id.lower() + '.md'
        moved = {items[index]['anchor'] for node in batch.get('nodes', []) if node.get('moved')
                 for index in node['items']}
        for item in items:
            anchor = item['anchor']
            source = f'{path}#{anchor}'
            record = records.get(anchor)
            if record:
                prs = record.get('prs', [])
                status = evidence(record['s'], record.get('note', ''), source, prs)
                missing = [n for n in prs if n not in merged]
                if missing:
                    listed = '、'.join(f'#{n}' for n in missing)
                    status = evidence('待核实', f'记录为{record["s"]}，但 {listed} 没有合入 main。'
                                      + record.get('note', ''), source, prs)
                # A moved delivery is finished here; any merged part stays listed.
                if (item.get('moved') or anchor in moved) and status['s'] not in ('已合入', '待核实'):
                    status = evidence('无需处理', record.get('note') or '交付已移交，去向见批次正文。', source, prs)
            elif item.get('moved') or anchor in moved:
                status = evidence('无需处理', '交付已移交，去向见批次正文。', source)
            else:
                status = evidence('待认领', '', source)
            # A new open PR changes the headline, not the already verified handoff.
            partial = status['s'] == '部分合入'
            active = sorted(open_by_anchor[anchor], key=lambda pr: pr['number'])
            if active and status['s'] in ('部分合入', '待认领'):
                nums = [str(pr['number']) for pr in active]
                who = '、'.join(dict.fromkeys(pr['login'] for pr in active if pr.get('login')))
                scope = '、'.join(f"#{pr['number']} {pr['branch']}" for pr in active)
                state = '实施中' if all(pr.get('isDraft', False) for pr in active) else '待评审'
                note = '开放 PR：' + scope + (f'。此前{status["note"]}' if status['s'] == '部分合入' else '')
                status = evidence(state, note, source, status['prs'] + nums, who)
            elif active:
                nums = [str(pr['number']) for pr in active if str(pr['number']) not in status['prs']]
                status = dict(status, note=(status['note'] + ' 另有对应的开放 PR。').strip(),
                              prs=status['prs'] + nums)
            if active:
                status['openPrs'] = [str(pr['number']) for pr in active]
                # The live PR is the only reminder. No separate claim or progress log.
                recorded = record.get('prs', []) if record else []
                missing = [str(pr['number']) for pr in active if pr['number'] not in recorded]
                if missing and status['s'] in ('实施中', '待评审'):
                    status['unrecordedPrs'] = missing
            if partial:
                status['partialNote'] = record['note']
                if record.get('parts'):
                    status['parts'] = [key for key in record['parts'] if not owners.get(key.lower())]
            result[anchor] = status
    return result
