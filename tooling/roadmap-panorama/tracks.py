"""Read the roadmap's track assignments. Stable links identify batches and deliveries."""

import json
import re
from pathlib import Path


SINGLE = ('轨道', '批次', '其中不占用的项')
FREE = ('批次', '负责轨道')
DETAIL = ('交付项', '名称', '主轨道', '占用', '协作')
LINK = re.compile(r'\[[^\]]+\]\(batches/([\w.-]+)\.md(?:#([\w.-]+))?\)')
TRACK = re.compile(r'C[123]?|[ABDEFG]')
NO_TRACK = {'不属于任何轨道', '不归轨道'}
NON_WRITING = {'定样设计', '只读核查', '验收', '验收运维', '文档', '文档治理', '规范与指引'}


def values(cell):
    # A collaboration label such as E（Feed、Schedule） names one team.
    return [] if cell == '—' else re.findall(r'(?:[^、（）]+|（[^（）]*）)+', cell)


def owners(cell):
    if cell in NO_TRACK:
        return []
    result = values(cell)
    if not result or not all(TRACK.fullmatch(code) for code in result):
        raise ValueError(f'无法识别负责轨道 {cell}')
    return result


def table_rows(markdown):
    found = set()
    table = None
    for line in markdown.splitlines():
        if not line.startswith('|'):
            table = None
            continue
        cells = tuple(c.strip() for c in re.split(r'(?<!\\)\|', line.strip().strip('|')))
        if cells in (SINGLE, FREE, DETAIL):
            if cells in found:
                raise ValueError(f'轨道表重复 {cells}')
            table = cells
            found.add(table)
        elif table and not all(re.fullmatch(r':?-+:?', cell) for cell in cells):
            if len(cells) != len(table):
                raise ValueError(f'轨道表列数不符 {line}')
            yield table, cells
    if found != {SINGLE, FREE, DETAIL}:
        raise ValueError('reference/tracks.md 缺少批次与轨道对照表')


def nonoccupying(cell):
    """Read item anchors or a batch link qualified by an explicit item range."""
    exceptions = set()
    links = list(LINK.finditer(cell))
    if not links and cell != '—':
        raise ValueError(f'无法定位不占用项 {cell}')
    for i, link in enumerate(links):
        batch, anchor = link.groups()
        if anchor:
            exceptions.add(anchor.lower())
            continue
        note = cell[link.end():links[i + 1].start() if i + 1 < len(links) else None]
        if not note.strip(' 、'):
            exceptions.add(batch.upper())
            continue
        # REL-1: `REL-1-1`～`1-4` are checks; the following note on REL-1-5
        # describes cooperation, not another exception.
        span = re.match(r'\s*（\s*`' + re.escape(batch) + r'-(\d+)`[～~–]`(?:[\w.-]+-)?(\d+)`',
                        note, re.IGNORECASE)
        if not span or int(span[1]) > int(span[2]):
            raise ValueError(f'无法定位整批例外项 {cell}')
        prefix = batch if batch.startswith(('rel-', 'srv-')) else 'batch-' + batch
        exceptions.update(f'{prefix}-item-{n}' for n in range(int(span[1]), int(span[2]) + 1))
    return exceptions


def register(target, key, value):
    if not key or key in target:
        raise ValueError(f'缺少或重复的轨道登记链接 {key!r}')
    target[key] = value


def assignments(markdown):
    batches, items, exceptions, partners = {}, {}, set(), {}
    for table, row in table_rows(markdown):
        if table == DETAIL:
            link = LINK.fullmatch(row[0])
            if not link or not link[2] or row[3] not in ('是', '否'):
                raise ValueError(f'逐项轨道登记无法识别 {row}')
            register(items, link[2].lower(), (owners(row[2]), row[3] == '是', values(row[4])))
        else:
            if table == SINGLE:
                label, batch_links, except_cell = row
                names = owners(re.split(r'[（\s]', label, maxsplit=1)[0])
                active = True
                exceptions.update(nonoccupying(except_cell))
                # Some single-track rows explicitly name a partner for one item.
                for batch, number, partners_text in re.findall(
                    r'`([A-Z0-9.-]+)-(\d+[a-z]?)`[^；。）]*?由\s*([A-G123、]+)\s*协作', except_cell, re.I
                ):
                    stem = batch.lower()
                    if not stem.startswith(('rel-', 'srv-')):
                        stem = 'batch-' + stem
                    partners[f'{stem}-item-{number.lower()}'] = owners(partners_text)
            else:
                batch_links, label = row
                names, active = owners(label), False
            linked = LINK.findall(batch_links)
            if not linked or any(anchor for _, anchor in linked):
                raise ValueError(f'整批轨道登记无法识别 {batch_links}')
            for batch, _ in linked:
                register(batches, batch.upper(), (names, active))
    return batches, items, exceptions, partners


def apply_tracks(roadmap, batches, supplement=None):
    """Mutate generated deliveries. The roadmap and batches must use the same revision."""
    if supplement is None:
        supplement = json.loads(Path(__file__).with_name('work-kinds.json').read_text())
    groups, individual, exceptions, partners = assignments((Path(roadmap) / 'reference' / 'tracks.md').read_text())
    for batch in batches:
        batch_id = batch['id'].upper()
        moved = {index for node in batch.get('nodes', []) if node.get('moved') for index in node['items']}
        for index, item in enumerate(batch['items']):
            anchor = item['anchor'].lower()
            extra = supplement.get(anchor, {})
            if extra.get('title') != item['t']:
                extra = {}
            kind = extra.get('kind', '')
            primary, also, occ, track = [], [], None, '未登记'
            item.pop('trackCandidates', None)
            if anchor in individual:
                primary, occ, also = individual[anchor]
                track = primary[0] if primary else '无'
            elif batch_id in groups:
                options, writes = groups[batch_id]
                # Only refine a batch assignment when both the delivery identity
                # and the batch's responsible tracks still match the confirmed record.
                same_group = extra.get('group') == '、'.join(options)
                owner = extra.get('owner')
                if same_group and (owner in options or ('C' in options and owner in ('C1', 'C2', 'C3'))):
                    primary = [owner]
                elif len(options) == 1:
                    primary = options
                elif options:
                    item['trackCandidates'] = options
                track = primary[0] if primary else ('批内未细分' if options else '无')
                occ = writes and anchor not in exceptions and batch_id not in exceptions and kind not in NON_WRITING
                also = partners.get(anchor, extra.get('also', []) if same_group else [])
            if index in moved:
                # The source rows for transferred work can remain in the three tables.
                occ, kind = False, '无需处理'
                if track == '未登记':
                    track = '无需处理'
            item.update(track=track, mainTracks=primary, occ=occ, also=also, kind=kind or ('实现' if occ else ''))
