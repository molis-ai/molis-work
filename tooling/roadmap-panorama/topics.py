"""Reading groups for the dependency view. Membership never changes scheduling."""

from collections import Counter, defaultdict


# The workstream codes come from the dependency nodes. Each stage has its own
# vocabulary so a small workstream can sit with the work it supports.
STAGE_TOPICS = {
    '0': [('基线与收口', 'close core up')],
    '1': [
        ('工作台与共同设计', 'close wb'),
        ('助理、输入与 Coding', 'ai code main'),
        ('首页、连接与场景', 'home scene plug studio'),
        ('采集、历史与评测', 'obs'),
        ('平台基础与发行', 'core up rel srv'),
    ],
    '2': [
        ('助理、技能与 Coding', 'ai code main'),
        ('工作台与首页', 'wb home'),
        ('场景引导、连接与创作', 'scene studio'),
        ('插件功能与接入', 'plug'),
        ('采集、历史与评测', 'obs'),
        ('统一工作分区', 'partition'),
        ('公共合同与平台工程', 'core'),
        ('发布、移交与验收', 'up rel srv close'),
    ],
    '3': [
        ('助理、记忆与主线', 'ai main'),
        ('Coding 与任务验证', 'code'),
        ('资料、连接与插件', 'scene plug'),
        ('工作台、创作与交付', 'wb home studio up rel srv'),
        ('工作记录、用量与评测', 'obs close'),
    ],
    '4': [
        ('创作台与场景组装', 'studio scene'),
        ('输入、情境与呈现', 'ai plug wb home main'),
        ('Coding 与工程验证', 'code obs core'),
        ('服务端移交与最终验收', 'srv up rel close'),
    ],
    'S': [('桌面发行', 'rel'), ('服务端与团队协作', 'srv')],
}

# Use a track only if it identifies a workstream unambiguously. Track F
# spans onboarding and release, which are separate reading groups.
TRACK_LANES = {'A': 'ai', 'B': 'code', 'C': 'core', 'C1': 'core', 'C2': 'core',
               'C3': 'core', 'D': 'wb', 'E': 'plug', 'G': 'srv'}


# One reviewed cross-track series. The public titles can change independently.
PARTITION_BATCHES = frozenset({'106', '107', '108', '109', '110', '111'})


def workstream(batch, votes):
    if batch['id'].startswith(('REL-', 'SRV-')):
        return batch['id'].split('-', 1)[0].lower()
    if batch['id'] in PARTITION_BATCHES:
        return 'partition'
    if votes:
        # A node can represent several deliveries. Equal coverage retains
        # the first workstream in the reviewed dependency-node order.
        return votes.most_common(1)[0][0]
    lanes = set()
    for item in batch['items']:
        tracks = item.get('mainTracks') or item.get('trackCandidates')
        if not tracks:
            return None
        lanes.update(TRACK_LANES.get(track) for track in tracks)
    return lanes.pop() if len(lanes) == 1 else None


def stage_topics(batches, nodes, lane_names):
    votes = defaultdict(Counter)
    for node in nodes:
        if node['lane']:
            votes[node['b']][node['lane']] += len(node['items'])

    groups = {}
    for stage, definitions in STAGE_TOPICS.items():
        titles = {lane: title for title, lanes in definitions for lane in lanes.split()}
        members = {title: [] for title, _ in definitions}
        for batch in batches:
            if batch['stage'] != stage:
                continue
            lane = workstream(batch, votes[batch['id']])
            title = titles.get(lane) or ('统一工作分区' if lane == 'partition' else lane_names.get(lane, '待归类'))
            members.setdefault(title, []).append(batch['id'])
        groups[stage] = [dict(title=title, ids=ids) for title, ids in members.items() if ids]
    return groups
