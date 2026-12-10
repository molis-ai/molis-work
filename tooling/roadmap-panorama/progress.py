"""Attach source-backed progress to canonical roadmap deliveries."""

import re
from collections import defaultdict
from pathlib import Path


ITEM_LINK = re.compile(r'\]\(reference/batches/[^)#]+\.md#([a-z0-9-]+-item-[a-z0-9-]+)\)')
MD_LINK = re.compile(r'\[([^\[\]]+)\]\(([^)]+)\)')
HEADING = re.compile(r'^(#{2,6})\s+(.+)')
RECORD = re.compile(r'合入记录|进展|实施记录|实现进度|收尾检查|收口记录|交付记录|进度（已收口）')
PARTIAL = re.compile(r'部分(?:已|达成|完成|合入)|仅(?:有|完成|合入|交付)|仍待实现|尚未合入|未全部合入|未合入|余项见|剩余待|前半|后半|草案|→\s*(?:\d+[A-Z]?-|REL-|SRV-)')
WAITING = re.compile(r'(?:待|等|如果|若|计划|预计|准备|争取|拟|请|尚未|未|只有).{0,20}合入|合入后(?:开工|推进|再|才|将|即可)')
DELIVERY_ID = r'(?:[0-9]+[a-z]?|srv-[0-9]+|rel-[0-9]+)-(?:[0-9]+[a-z]?(?:-[0-9]+)?|[a-z]+(?:-[0-9]+)?)'
PR_REFS = r'(?:PR\s*)?#\d+(?:\s*[、+及与和～]\s*(?:PR\s*)?#\d+)*'
MERGED = re.compile(
    r'^(?:已(?:实现并)?合入|已随\s*#\d+.{0,120}?合入|'
    + PR_REFS + r'\s*已合入|(?:全批|本批)\s*[^，；。]{1,50}全部?已合入|'
    + r'(?:全批\s*[^，；。]{1,50}|[一二三四五六七八九十两\d]+项(?:工程|交付)?均)已合入)'
)
DIGITS = dict(zip('一二三四五六七八九十', range(1, 11)), 两=2)


def plain(text):
    return MD_LINK.sub(lambda match: match[1], text).replace('`', '').replace('**', '').strip()


def pr_numbers(text):
    # Only this repository's /pull/ links and unqualified numbers in PR evidence.
    def target(match):
        local = re.fullmatch(r'(?:https://github\.com/molis-ai/molis-work|\.\.)/pull/(\d+)(?:#.*)?', match[2])
        return ' #' + local[1] + ' ' if local else ' '
    text = MD_LINK.sub(target, text)
    text = re.sub(r'https?://\S+|[\w.-]+/[\w.-]+#\d+|(?:issue|议题)\s*#\d+', ' ', text, flags=re.I)
    return list(dict.fromkeys(re.findall(r'(?<![\w/#-])#(\d+)\b', text, re.ASCII)))


def evidence(state, note, source, prs=(), who=''):
    return {'s': state, 'note': note, 'source': source, 'prs': list(prs), 'who': who}


def excerpt(text):
    return text if len(text) <= 190 else text[:189].rstrip() + '…'


def spec_annotations(path):
    found = {}
    for n, line in enumerate(path.read_text().splitlines(), 1):
        if not line.startswith('|'):
            continue
        columns = line.strip().strip('|').split('|', 1)
        if len(columns) != 2:
            continue
        row = columns[1]
        match = ITEM_LINK.search(row)
        if match:
            found[match[1]] = (n, row[match.end():].strip(' |'))
    return found


def annotation(anchor, notes):
    if anchor not in notes:
        return None
    n, raw = notes[anchor]
    text = plain(raw).lstrip(' ·：:')
    if text.startswith('（') and text.endswith('）'):
        text = text[1:-1]
    path = f'spec.md#L{n}'
    if not text:
        return None
    # Ignore linked backlog/follow-up results, dependency clauses and promises.
    # Keep only PRs from a positive merge clause, avoiding later audit or upstream refs.
    clauses = re.split(r'[，；。]|[）)](?=[（(])', text)
    for clause in clauses:
        clause = clause.strip(' （）():：·')
        if not PARTIAL.search(text) and not text.startswith('BL-') and not WAITING.search(clause) and MERGED.match(clause):
            if re.search(r'上游|前置|依赖|目标分支|合入\s*(?:到\s*)?(?:batch/|lane/|gh-pages)', clause):
                continue
            raw_clauses = re.split(r'[，；。]', raw)
            matching = next((c for c in raw_clauses if clause in plain(c)), '')
            numbers = pr_numbers(matching)
            if ('#' in clause and not numbers) or re.search(r'https?://github\.com/(?!molis-ai/molis-work/)', matching):
                continue
            return evidence('已合入', '执行目录记载：' + excerpt(text), path, numbers)
    for state in ('暂停', '待认领', '实施中', '待评审'):
        if re.match(r'^' + state + r'(?:$|[，。；：:（(\s])', text):
            return evidence(state, '执行目录记载：' + excerpt(text), path)
    if re.search(r'#\d+|已合入|已实现|达成', text) and not WAITING.search(text):
        related = [re.search(r'/pull/(\d+)', m[2])[1] for m in MD_LINK.finditer(raw)
                   if re.fullmatch(r'https://github\.com/molis-ai/molis-work/pull/\d+(?:#.*)?', m[2])]
        return evidence('待核实', '目录有相关记录，整项进度待核实。' + excerpt(text), path, dict.fromkeys(related))
    return None


def history(doc):
    # Ignore instructions and sample output inside Goal Prompts or fenced blocks.
    section = None
    inside_code = False
    ignored = None
    for n, line in enumerate(doc.splitlines(), 1):
        if line.lstrip().startswith(('```', '~~~')):
            inside_code = not inside_code
            continue
        if inside_code:
            continue
        match = HEADING.match(line)
        if match:
            level, title = len(match[1]), match[2]
            if ignored and level <= ignored:
                ignored = None
            if 'Goal Prompt' in title:
                section = None
                ignored = level
            if ignored:
                continue
            if section and level <= section[0]:
                section = None
            if RECORD.search(title) and not re.search(r'怎么|如何|须|要写|实施方案|待定', title):
                section = (level, title, n)
        elif not ignored and line.strip() and not line.startswith('<'):
            if section:
                yield n, section[1], section[2], line.strip()
            elif re.match(r'^[-* >]*(?:合入记录|进展[：:（]|进度[：:（])', line.strip()):
                yield n, '批次进展记录', n, line.strip()


def explicit_batch_count(text):
    count = r'([一二三四五六七八九十两\d]+)项'
    match = re.search(count + r'(?:(?:工程|交付)(?:均已合入|随\s*#\d+\s*合入\s*main)|(?:交付至此全部|都已写完并|都已)合入)', text)
    if not match:
        match = re.search(r'#\d+[^。；]+?合入' + count + r'交付', text)
    return (int(match[1]) if match[1].isdigit() else DIGITS.get(match[1])) if match else None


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
    # Require a PR/branch naming position that says what it implements.
    # Numeric mentions elsewhere often identify a prerequisite or unrelated issue.
    patterns = (
        (branch, r'^(?:(?:lane|batch|codex|claude|feat|fix)/)+(?:batch-)?(' + DELIVERY_ID + r')(?=$|[-/_])'),
        (title, r'^(?:(?:feat|fix|refactor|chore|perf|test|docs)\(|\[|第?\s*)(?:batch[ /-]+)?('
         + DELIVERY_ID + r')(?=\)|\]|\s|[：:·])'),
    )
    return {match[1].lower() for text, pattern in patterns if (match := re.match(pattern, text, re.I))}


def progress_for(roadmap_dir, batches, open_prs):
    """Return canonical anchor -> {s, note, source, prs, who}.

    source is relative to roadmap_dir and points to the actual item, annotation
    or batch record. Batch-only records leave the individual status unconfirmed.
    """
    roadmap_dir = Path(roadmap_dir)
    notes = spec_annotations(roadmap_dir / 'spec.md')
    open_by_key = defaultdict(list)
    for pr in open_prs:
        keys = own_pr_keys(pr)
        if len(keys) == 1:
            open_by_key[next(iter(keys))].append(pr)
    result = {}
    for batch in batches:
        batch_id, items = batch['id'], batch['items']
        path = 'reference/batches/' + batch_id.lower() + '.md'
        records = list(history((roadmap_dir / path).read_text()))
        batch_record = next(((line, title, heading) for _, title, heading, line in records
                             if pr_numbers(line) and re.search('合入|收尾|收口|进展|进度|实施记录', title)), None)
        counted = None
        by_anchor = {}
        for n, title, _, line in records:
            text = plain(line)
            first_sentence = text.split('。', 1)[0]
            source = f'{path}#L{n}'
            if (explicit_batch_count(first_sentence) == len(items) and pr_numbers(line)
                    and not WAITING.search(first_sentence) and not PARTIAL.search(first_sentence)
                    and not re.search(r'上游|暂存|合入\s*(?:batch/|lane/|gh-pages)', first_sentence)):
                counted = evidence('已合入', '批次正文逐项计数：' + excerpt(text), source, pr_numbers(line.split('。', 1)[0]))
            # Dated, explicit whole-batch receipts. A title containing “merge”
            # or a statement that a PR entered the queue is insufficient.
            full = re.search(r'本批已于\s*\d{4}-\d{2}-\d{2}(?:（[^）]+）)?\s*合入(?:\s*main|：)', text)
            target = re.search(r'合入\s*main\s*(?:为\s*)?[0-9a-f]{7,40}\b', text)
            named = re.search(r'(?:本批只用\s*(?:PR\s*)?|全批一个\s*PR[：:]\s*)#(\d+)', text)
            if (full and (target or re.search(r'main\s*[0-9a-f]{7,40}', text) or pr_numbers(line))
                    or named and target and named[1] in pr_numbers(line)):
                refs = [named[1]] if named else pr_numbers(line)
                counted = evidence('已合入', '批次正文记载整批合入：' + excerpt(text), source, refs)
            explicit_all = re.search(r'^(?:[-：: ]|合入记录[：:]|\d{4}-\d{2}-\d{2}[，：:]?)*本批交付(?:至此)?全部合入(?:\s*main)?(?:[，。]|$)', text)
            audited = re.search(r'^本批全部合入后，评审台.{0,50}把.{0,35}个 PR 合起来看，对照.{0,45}main\s+[0-9a-f]{7,40}', text)
            if explicit_all or audited:
                counted = evidence('已合入', '批次正文记载整批合入：' + excerpt(text), source)
            # For a one-item batch, a receipt naming the batch PR together
            # with its main merge commit is attributable to that sole item.
            if len(items) == 1:
                owner = re.search(r'(?:本批|全批)\s*PR\s*#(\d+)', text)
                direct = re.match(r'^(?:[- ：:]|合入记录[：:]|\d{4}-\d{2}-\d{2}[，：:]?)*\s*(?:PR\s*)?#(\d+)\s*经合并队列合入\s*main', text)
                commit = re.search(r'合入\s*main[ （(]*(?:[，,]\s*(?:合入|合并)提交\s*)?[0-9a-f]{7,40}\b', text)
                own = owner or direct
                if (own and commit and own[1] in pr_numbers(line) and not re.search(r'前半|部分合入|上游\s*PR', text[:commit.end()])):
                    counted = evidence('已合入', '本批 PR 合入记录：' + excerpt(text), source, [own[1]])
            package = re.search(r'整批\s*PR\s*#(\d+)\s*覆盖\s+', text)
            if package and package[1] in pr_numbers(line) and target and target.start() > package.end():
                covered = set(re.findall(r'#([a-z0-9-]+-item-[a-z0-9-]+)', text[package.end():target.start()]))
                for anchor in covered:
                    by_anchor[anchor] = evidence('已合入', '批次合入记录：' + excerpt(text[package.start():]), source, [package[1]])
        for item in items:
            anchor = item['anchor']
            if anchor in notes:
                n, text = notes[anchor]
                first_sentence = plain(text).split('。', 1)[0]
                # The directory can annotate the first row on behalf of all N items.
                if re.match(r'^[ （(]*[一二三四五六七八九十两\d]+项(?:工程|交付)均已合入', first_sentence) and explicit_batch_count(first_sentence) == len(items):
                    counted = evidence('已合入', '执行目录记载：' + excerpt(first_sentence.strip(' （）()|')), f'spec.md#L{n}', pr_numbers(text))
        moved = {items[index]['anchor'] for node in batch.get('nodes', []) if node.get('moved')
                 for index in node['items']}
        for item in items:
            anchor = item['anchor']
            if item.get('moved') or anchor in moved:
                result[anchor] = evidence('待核实', '交付已移交，去向见批次正文。', f'{path}#{anchor}')
                continue
            status = annotation(anchor, notes)
            if counted and status and not status['prs'] and status['s'] == '已合入' and status['source'] == counted['source']:
                status = counted
            if anchor in by_anchor and (not status or status['s'] == '待核实'):
                status = by_anchor[anchor]
            if counted and (not status or status['s'] == '待核实' and not PARTIAL.search(status['note'])):
                status = counted
            if not status:
                k = keys_for(batch_id, item)
                for n, title, _, raw in records:
                    line = plain(raw).lstrip('- *>')
                    tag = re.match(r'^(' + DELIVERY_ID + r')\s*[:：]\s*(.*)', line, re.I)
                    if not tag or tag[1].lower() not in k or not pr_numbers(raw):
                        continue
                    statement = tag[2].split('。')[0]
                    is_merged = (not PARTIAL.search(statement) and not WAITING.search(statement)
                                 and not re.search(r'上游|前置|(?:branch|batch|lane)/|gh-pages', statement)
                                 and (MERGED.match(statement) or
                                      ('合入记录' in title and re.match(r'^#\d+[，,]\s*[0-9a-f]{7,40}\b', statement))))
                    status = evidence('已合入' if is_merged else '待核实', '批次正文记载：' + excerpt(plain(raw)),
                                      f'{path}#L{n}', pr_numbers(raw.split('。', 1)[0]) if is_merged else [])
                if not status:
                    status = counted
            if not status:
                if batch_record:
                    _, title, heading = batch_record
                    status = evidence('待核实', f'批次有“{title}”记录，整项归属待核实。', f'{path}#L{heading}')
                else:
                    status = evidence('待核实', '尚无可归到本项的进展记录。', f'{path}#{anchor}')
            active = [pr for key in keys_for(batch_id, item) for pr in open_by_key.get(key, ())]
            if active:
                nums = [str(pr['number']) for pr in active]
                who = '、'.join(dict.fromkeys(pr['login'] for pr in active if pr.get('login')))
                if status['s'] == '已合入' and not set(nums).intersection(status['prs']):
                    status = dict(status, note=status['note'] + ' 另有对应的开放 PR。', prs=status['prs'] + nums)
                else:
                    scope = '、'.join(f"#{pr['number']} {pr['branch']}" for pr in active)
                    state = '实施中' if all(pr.get('isDraft', False) for pr in active) else '待评审'
                    status = evidence(state, '开放 PR：' + scope, f'{path}#{anchor}', nums, who)
            result[anchor] = dict(status)
    return result
