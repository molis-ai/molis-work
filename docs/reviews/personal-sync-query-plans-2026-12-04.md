# 个人同步本地 SQLite 执行计划

4 空间、8 集合、1,024 个事件、128 个附件及 128 个 GC 作业。运行 ANALYZE 后采集。每行保留节点、父节点和 planner detail。

## server/src/sync/blob_store.rs · L74

~~~text
SELECT part,checksum FROM sync_blob_parts WHERE space=? AND digest=? ORDER BY part
4 0 SEARCH sync_blob_parts USING INDEX sqlite_autoindex_sync_blob_parts_1 (space=? AND digest=?)
~~~

## server/src/sync/blobs.rs · L15

~~~text
SELECT size,ready,generation FROM sync_blobs WHERE space=? AND digest=? AND deleting=0
3 0 SEARCH sync_blobs USING INDEX sqlite_autoindex_sync_blobs_1 (space=? AND digest=?)
~~~

## server/src/sync/blobs.rs · L50

~~~text
INSERT INTO sync_blobs(space,digest,size) SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM sync_blobs WHERE space=? AND digest=?) AND EXISTS(SELECT 1 AS selected FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=? AND n.value=?)
2 0 SCAN CONSTANT ROW
5 0 SCALAR SUBQUERY 1
9 5 SEARCH sync_blobs USING COVERING INDEX sqlite_autoindex_sync_blobs_1 (space=? AND digest=?)
23 0 SCALAR SUBQUERY 2
29 23 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
36 23 SCAN n VIRTUAL TABLE INDEX 1:
117 0 SEARCH sync_blob_parts USING INDEX sqlite_autoindex_sync_blob_parts_1 (space=? AND digest=?)
~~~

## server/src/sync/blobs.rs · L138

~~~text
UPDATE sync_blobs SET ready=1 WHERE space=? AND digest=? AND generation=? AND deleting=0 AND EXISTS(SELECT 1 AS selected FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=? AND n.value=?)
5 0 SEARCH sync_blobs USING INDEX sqlite_autoindex_sync_blobs_2 (space=? AND digest=? AND generation=?)
18 0 SCALAR SUBQUERY 1
24 18 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
31 18 SCAN n VIRTUAL TABLE INDEX 1:
~~~

## server/src/sync/blobs.rs · L205

~~~text
INSERT OR IGNORE INTO sync_blob_parts SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sync_blobs WHERE space=? AND digest=? AND generation=? AND deleting=0 AND ready=0) AND EXISTS(SELECT 1 AS selected FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=? AND n.value=?)
5 0 SEARCH sync_blobs EXISTS USING INDEX sqlite_autoindex_sync_blobs_2 (space=? AND digest=? AND generation=?)
18 0 SCALAR SUBQUERY 2
24 18 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
31 18 SCAN n VIRTUAL TABLE INDEX 1:
~~~

## server/src/sync/change_page.sql · L1

~~~text
WITH selected AS MATERIALIZED (
3 0 MATERIALIZE selected
9 3 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
16 3 SCAN n VIRTUAL TABLE INDEX 1:
32 0 MATERIALIZE sized
35 32 CO-ROUTINE (subquery-6)
38 35 CO-ROUTINE (subquery-7)
40 38 CO-ROUTINE candidates
47 40 SEARCH sync_events USING INDEX sync_events_pull (space=? AND namespace=? AND revision>?)
60 40 SCALAR SUBQUERY 2
65 60 SCAN selected
100 38 SCAN candidates
114 35 SCAN (subquery-7)
186 32 SCAN (subquery-6)
230 0 SCAN selected
234 0 SCAN s LEFT-JOIN
240 0 SEARCH e USING INTEGER PRIMARY KEY (rowid=?) LEFT-JOIN
270 0 USE TEMP B-TREE FOR ORDER BY
~~~

## server/src/sync/change_store.rs · L45

~~~text
SELECT fingerprint,revision FROM sync_receipts WHERE space=? AND namespace=? AND operation=?
3 0 SEARCH sync_receipts USING INDEX sqlite_autoindex_sync_receipts_1 (space=? AND namespace=? AND operation=?)
~~~

## server/src/sync/change_store.rs · L75

~~~text
SELECT key,base,action,source_revision,revision FROM sync_receipts WHERE space=? AND namespace=? AND operation=?
3 0 SEARCH sync_receipts USING INDEX sqlite_autoindex_sync_receipts_1 (space=? AND namespace=? AND operation=?)
~~~

## server/src/sync/change_store.rs · L137

~~~text
UPDATE sync_version_retention
5 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
18 0 SCALAR SUBQUERY 2
22 18 SEARCH p USING COVERING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
38 0 SCALAR SUBQUERY 3
43 38 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
66 0 SCALAR SUBQUERY 5
73 66 SEARCH e USING INTEGER PRIMARY KEY (rowid=?)
94 66 SEARCH older EXISTS USING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=? AND revision<?)
133 0 SCALAR SUBQUERY 1
137 133 SEARCH e USING INTEGER PRIMARY KEY (rowid=?)
~~~

## server/src/sync/change_store.rs · L150

~~~text
DELETE FROM sync_events
3 0 SEARCH sync_events USING INTEGER PRIMARY KEY (rowid=?)
26 0 SCALAR SUBQUERY 1
30 26 SEARCH p USING COVERING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
46 0 SCALAR SUBQUERY 2
51 46 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
72 0 SCALAR SUBQUERY 3
77 72 SEARCH older USING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=? AND revision<?)
121 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
137 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/history.rs · L38

~~~text
SELECT revision,deleted_at AS deletedAt,purged_at,CASE WHEN deleted_at IS NOT NULL AND deleted_at<=unixepoch()*1000-2592000000 THEN 1 ELSE 0 END AS expired FROM sync_heads WHERE space=? AND namespace=? AND key=?
3 0 SEARCH sync_heads USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
~~~

## server/src/sync/history.rs · L52

~~~text
SELECT revision,operation,key,base,value,attachments,action,created_at AS createdAt,(EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=sync_events.space AND p.namespace=sync_events.namespace AND p.revision=sync_events.revision) OR EXISTS(SELECT 1 FROM sync_version_retention r WHERE r.space=sync_events.space AND r.namespace=sync_events.namespace AND r.revision=sync_events.revision AND r.retained_until>unixepoch()*1000)) AS retained FROM sync_events WHERE space=? AND namespace=? AND key=? AND revision=?
2 0 SEARCH sync_events USING INTEGER PRIMARY KEY (rowid=?)
20 0 CORRELATED SCALAR SUBQUERY 1
24 20 SEARCH p USING COVERING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
35 0 CORRELATED SCALAR SUBQUERY 2
40 35 SEARCH r USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/history.rs · L65

~~~text
SELECT e.revision,e.created_at AS createdAt,e.action,(EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=e.space AND p.namespace=e.namespace AND p.revision=e.revision) OR EXISTS(SELECT 1 FROM sync_version_retention r WHERE r.space=e.space AND r.namespace=e.namespace AND r.revision=e.revision AND r.retained_until>unixepoch()*1000)) AS retained FROM sync_events e WHERE e.space=? AND e.namespace=? AND e.key=? AND e.revision<? ORDER BY e.revision DESC LIMIT 21
5 0 SEARCH e USING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=? AND revision<?)
23 0 CORRELATED SCALAR SUBQUERY 1
27 23 SEARCH p USING COVERING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
38 0 CORRELATED SCALAR SUBQUERY 2
43 38 SEARCH r USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/history.rs · L82

~~~text
SELECT p.key,h.revision AS currentRevision,COUNT(DISTINCT p.revision) AS versions,MAX(p.retained_at) AS retainedAt FROM (SELECT space,namespace,key,revision,retained_at FROM sync_history_pins UNION SELECT r.space,r.namespace,r.key,r.revision,MAX(e.created_at,r.retained_until-2592000000) AS retained_at FROM sync_version_retention r JOIN sync_events e ON e.space=r.space AND e.namespace=r.namespace AND e.key=r.key AND e.revision=r.revision WHERE r.retained_until>unixepoch()*1000) p JOIN sync_heads h ON h.space=p.space AND h.namespace=p.namespace AND h.key=p.key WHERE p.space=? AND p.namespace=? AND p.key>? AND h.purged_at IS NULL AND (h.deleted_at IS NULL OR h.deleted_at>unixepoch()*1000-2592000000) GROUP BY p.key ORDER BY p.key LIMIT 21
2 0 CO-ROUTINE p
3 2 COMPOUND QUERY
4 3 LEFT-MOST SUBQUERY
8 4 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=?)
27 3 UNION USING TEMP B-TREE
31 27 SEARCH r USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=?)
48 27 SEARCH e USING INTEGER PRIMARY KEY (rowid=?)
92 0 SCAN p
101 0 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
125 0 USE TEMP B-TREE FOR GROUP BY
171 0 USE TEMP B-TREE FOR count(DISTINCT)
~~~

## server/src/sync/history.rs · L141

~~~text
INSERT OR IGNORE INTO sync_history_pins(space,namespace,key,revision) SELECT e.space,e.namespace,e.key,e.revision FROM sync_events e JOIN sync_heads h ON h.space=e.space AND h.namespace=e.namespace AND h.key=e.key JOIN sync_policy p ON p.space=e.space WHERE e.space=? AND e.namespace=? AND e.key=? AND e.revision=? AND h.revision=e.revision AND h.purged_at IS NULL AND (h.deleted_at IS NULL OR h.deleted_at>unixepoch()*1000-2592000000) AND p.revision=? AND EXISTS(SELECT 1 FROM json_each(p.namespaces) n WHERE n.value=e.namespace)
10 0 SEARCH e USING COVERING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=? AND revision=? AND rowid=?)
24 0 SEARCH h USING INDEX sync_heads_revision (space=? AND namespace=? AND revision=?)
50 0 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
58 0 SCAN n EXISTS VIRTUAL TABLE INDEX 1:
~~~

## server/src/sync/history.rs · L143

~~~text
SELECT retained_at FROM sync_history_pins WHERE space=? AND namespace=? AND key=? AND revision=?
3 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/history.rs · L222

~~~text
DELETE FROM sync_events WHERE space=? AND namespace=? AND key=? AND revision=? AND revision<>? AND EXISTS(SELECT 1 FROM sync_heads h WHERE h.space=sync_events.space AND h.namespace=sync_events.namespace AND h.key=sync_events.key AND h.revision=? AND h.purged_at IS NULL AND (h.deleted_at IS NULL OR h.deleted_at>unixepoch()*1000-2592000000)) AND EXISTS(SELECT 1 FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=sync_events.space AND n.value=sync_events.namespace)
3 0 SEARCH sync_events USING INTEGER PRIMARY KEY (rowid=?)
15 0 CORRELATED SCALAR SUBQUERY 1
20 15 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
46 0 CORRELATED SCALAR SUBQUERY 2
52 46 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
57 46 SCAN n VIRTUAL TABLE INDEX 1:
82 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
98 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/history.rs · L224

~~~text
SELECT revision FROM sync_events WHERE space=? AND namespace=? AND key=? AND revision=?
2 0 SEARCH sync_events USING INTEGER PRIMARY KEY (rowid=?)
~~~

## server/src/sync/insert_event.sql · L1

~~~text
INSERT INTO sync_events(space,namespace,operation,key,base,value,attachments,policy_revision,fingerprint,action,source_revision) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11
2 0 SCAN CONSTANT ROW
5 0 SCALAR SUBQUERY 1
9 5 SEARCH sync_receipts USING COVERING INDEX sqlite_autoindex_sync_receipts_1 (space=? AND namespace=? AND operation=?)
149 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
166 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/maintenance.rs · L24

~~~text
UPDATE sync_heads SET purged_at=unixepoch()*1000 WHERE space=?1 AND namespace=?2 AND key=?3 AND revision=?4 AND deleted_at IS NOT NULL AND purged_at IS NULL AND EXISTS(SELECT 1 FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=?1 AND n.value=?2)
5 0 SEARCH sync_heads USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
18 0 SCALAR SUBQUERY 1
24 18 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
31 18 SCAN n VIRTUAL TABLE INDEX 1:
~~~

## server/src/sync/maintenance.rs · L25

~~~text
DELETE FROM sync_events WHERE space=?1 AND namespace=?2 AND key=?3 AND revision<>?4 AND EXISTS(SELECT 1 FROM sync_heads h WHERE h.space=?1 AND h.namespace=?2 AND h.key=?3 AND h.revision=?4 AND h.purged_at IS NOT NULL)
3 0 SEARCH sync_events USING COVERING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=?)
17 0 SCALAR SUBQUERY 1
22 17 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
58 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
74 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/maintenance.rs · L27

~~~text
SELECT 1 FROM sync_heads WHERE space=?1 AND namespace=?2 AND key=?3 AND revision=?4 AND purged_at IS NOT NULL
3 0 SEARCH sync_heads USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
~~~

## server/src/sync/maintenance.rs · L39

~~~text
UPDATE sync_heads
4 0 SEARCH sync_heads USING COVERING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
8 0 LIST SUBQUERY 4
16 8 SCAN c
29 8 SEARCH p EXISTS USING INDEX sync_heads_revision (space=?)
67 8 USE TEMP B-TREE FOR ORDER BY
100 0 CORRELATED SCALAR SUBQUERY 1
105 100 SEARCH p USING INDEX sqlite_autoindex_sync_heads_1 (ANY(space) AND ANY(namespace) AND key=?)
~~~

## server/src/sync/maintenance.rs · L62

~~~text
WITH cascaded AS (
3 0 SEARCH sync_events USING INTEGER PRIMARY KEY (rowid=?)
7 0 LIST SUBQUERY 4
11 7 MATERIALIZE cascaded
21 11 SCAN c
34 11 SEARCH p EXISTS USING INDEX sync_heads_revision (space=?)
61 11 SEARCH e EXISTS USING COVERING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=?)
92 11 USE TEMP B-TREE FOR ORDER BY
102 7 SCAN c
104 7 SEARCH e USING COVERING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=?)
117 7 CREATE BLOOM FILTER
143 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
159 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/maintenance.rs · L94

~~~text
UPDATE sync_heads SET purged_at=unixepoch()*1000 WHERE (space,namespace,key) IN (
4 0 SEARCH sync_heads USING COVERING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
8 0 LIST SUBQUERY 2
13 8 SCAN sync_heads
40 8 USE TEMP B-TREE FOR ORDER BY
~~~

## server/src/sync/maintenance.rs · L99

~~~text
WITH pending AS (
3 0 SEARCH sync_events USING INTEGER PRIMARY KEY (rowid=?)
7 0 LIST SUBQUERY 3
11 7 MATERIALIZE pending
18 11 SCAN h
27 11 SEARCH e EXISTS USING COVERING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=?)
52 11 USE TEMP B-TREE FOR ORDER BY
62 7 SCAN p
64 7 SEARCH e USING COVERING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=?)
80 7 CREATE BLOOM FILTER
106 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
122 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/maintenance.rs · L117

~~~text
DELETE FROM sync_events WHERE revision IN (SELECT e.revision FROM sync_events e JOIN sync_heads h ON h.space=e.space AND h.namespace=e.namespace AND h.key=e.key WHERE h.deleted_at IS NULL AND e.revision<>h.revision AND NOT EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=e.space AND p.namespace=e.namespace AND p.revision=e.revision) AND NOT EXISTS(SELECT 1 FROM sync_version_retention r WHERE r.space=e.space AND r.namespace=e.namespace AND r.revision=e.revision AND r.retained_until>unixepoch()*1000) AND (e.created_at<unixepoch()*1000-2592000000 OR (e.action='write' AND e.value<>'null' AND e.created_at<unixepoch()*1000-86400000 AND EXISTS(SELECT 1 FROM sync_version_retention r WHERE r.space=e.space AND r.namespace=e.namespace AND r.revision=e.revision AND r.retained_until<=unixepoch()*1000))) AND (? IS NULL OR e.space=?) ORDER BY e.revision LIMIT 20)
3 0 SEARCH sync_events USING INTEGER PRIMARY KEY (rowid=?)
7 0 LIST SUBQUERY 4
14 7 SCAN e
20 7 CORRELATED SCALAR SUBQUERY 1
24 20 SEARCH p USING COVERING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
35 7 CORRELATED SCALAR SUBQUERY 2
40 35 SEARCH r USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
78 7 CORRELATED SCALAR SUBQUERY 3
83 78 SEARCH r USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
100 7 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
116 7 CREATE BLOOM FILTER
142 0 SEARCH sync_version_retention USING INDEX sqlite_autoindex_sync_version_retention_1 (space=? AND namespace=? AND revision=?)
158 0 SEARCH sync_history_pins USING INDEX sqlite_autoindex_sync_history_pins_1 (space=? AND namespace=? AND revision=?)
~~~

## server/src/sync/maintenance.rs · L123

~~~text
UPDATE sync_blobs SET deleting=1 WHERE (space,digest) IN (
4 0 SEARCH sync_blobs USING COVERING INDEX sqlite_autoindex_sync_blobs_2 (space=? AND digest=?)
8 0 LIST SUBQUERY 3
13 8 SCAN b
29 8 CORRELATED SCALAR SUBQUERY 1
35 29 SEARCH e USING INDEX sync_events_pull (space=?)
40 29 SCAN a VIRTUAL TABLE INDEX 1:
66 8 USE TEMP B-TREE FOR ORDER BY
~~~

## server/src/sync/maintenance.rs · L128

~~~text
INSERT OR IGNORE INTO sync_gc_jobs(space,digest,generation)
5 0 SCAN b
13 0 CORRELATED SCALAR SUBQUERY 1
17 13 SEARCH j USING COVERING INDEX sqlite_autoindex_sync_gc_jobs_1 (space=? AND digest=? AND generation=?)
40 0 USE TEMP B-TREE FOR ORDER BY
~~~

## server/src/sync/maintenance.rs · L136

~~~text
SELECT space,digest,generation FROM sync_gc_jobs WHERE state='pending' AND (? IS NULL OR space=?) ORDER BY attempts,space,digest LIMIT 20
4 0 SCAN sync_gc_jobs
23 0 USE TEMP B-TREE FOR ORDER BY
~~~

## server/src/sync/maintenance.rs · L150

~~~text
UPDATE sync_gc_jobs SET attempts=attempts+1 WHERE space=? AND digest=? AND generation=?
5 0 SEARCH sync_gc_jobs USING INDEX sqlite_autoindex_sync_gc_jobs_1 (space=? AND digest=? AND generation=?)
~~~

## server/src/sync/maintenance.rs · L155

~~~text
UPDATE sync_gc_jobs SET last_error='SYNC_GC_FAILED' WHERE space=? AND digest=? AND generation=?
5 0 SEARCH sync_gc_jobs USING INDEX sqlite_autoindex_sync_gc_jobs_1 (space=? AND digest=? AND generation=?)
~~~

## server/src/sync/maintenance.rs · L187

~~~text
DELETE FROM sync_blob_parts WHERE space=? AND digest=? AND generation=? AND EXISTS(SELECT 1 FROM sync_blobs b WHERE b.space=sync_blob_parts.space AND b.digest=sync_blob_parts.digest AND b.generation=sync_blob_parts.generation AND b.deleting=1)
4 0 SEARCH sync_blob_parts USING INDEX sqlite_autoindex_sync_blob_parts_1 (space=? AND digest=?)
16 0 CORRELATED SCALAR SUBQUERY 1
21 16 SEARCH b USING INDEX sqlite_autoindex_sync_blobs_2 (space=? AND digest=? AND generation=?)
~~~

## server/src/sync/maintenance.rs · L188

~~~text
DELETE FROM sync_blobs WHERE space=? AND digest=? AND generation=? AND deleting=1
4 0 SEARCH sync_blobs USING INDEX sqlite_autoindex_sync_blobs_2 (space=? AND digest=? AND generation=?)
27 0 SEARCH sync_blob_parts USING INDEX sqlite_autoindex_sync_blob_parts_1 (space=? AND digest=?)
~~~

## server/src/sync/maintenance.rs · L189

~~~text
UPDATE sync_gc_jobs SET state='done',last_error=NULL WHERE space=? AND digest=? AND generation=?
5 0 SEARCH sync_gc_jobs USING INDEX sqlite_autoindex_sync_gc_jobs_1 (space=? AND digest=? AND generation=?)
~~~

## server/src/sync/maintenance.rs · L197

~~~text
DELETE FROM sync_rate_windows WHERE window<unixepoch()/60-1440
3 0 SCAN sync_rate_windows
~~~

## server/src/sync/maintenance.rs · L211

~~~text
SELECT cursor FROM sync_maintenance_state WHERE id=1
2 0 SEARCH sync_maintenance_state USING INTEGER PRIMARY KEY (rowid=?)
~~~

## server/src/sync/maintenance.rs · L235

~~~text
SELECT 1 AS present FROM sync_blobs WHERE space=? AND digest=? AND generation=?
2 0 SEARCH sync_blobs USING COVERING INDEX sqlite_autoindex_sync_blobs_2 (space=? AND digest=? AND generation=?)
~~~

## server/src/sync/maintenance.rs · L241

~~~text
INSERT INTO sync_gc_jobs(space,digest,generation) VALUES (?,?,?) ON CONFLICT(space,digest,generation) DO UPDATE SET state='pending'
(no plan nodes)
~~~

## server/src/sync/maintenance.rs · L250

~~~text
INSERT INTO sync_maintenance_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor
(no plan nodes)
~~~

## server/src/sync/maintenance.rs · L256

~~~text
INSERT INTO sync_rate_windows VALUES (?,unixepoch()/60,1) ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN sync_rate_windows.window=unixepoch()/60 THEN sync_rate_windows.hits+1 ELSE 1 END,window=unixepoch()/60 RETURNING hits
(no plan nodes)
~~~

## server/src/sync/policy_store.rs · L12

~~~text
SELECT json FROM sync_policy WHERE space=?
3 0 SEARCH sync_policy USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
~~~

## server/src/sync/policy_store.rs · L35

~~~text
INSERT OR IGNORE INTO sync_policy VALUES (?,0,?,'[]')
(no plan nodes)
~~~

## server/src/sync/policy_store.rs · L39

~~~text
UPDATE sync_policy SET revision=?,json=?,namespaces=? WHERE space=? AND revision=? RETURNING revision
5 0 SEARCH sync_policy USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
~~~

## server/src/sync/policy_store.rs · L53

~~~text
SELECT 1 AS selected FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=? AND n.value=?
4 0 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
11 0 SCAN n VIRTUAL TABLE INDEX 1:
~~~

## server/src/sync/policy_store.rs · L76

~~~text
SELECT revision,namespaces FROM sync_policy WHERE space=?
3 0 SEARCH sync_policy USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
~~~

## server/src/sync/quota.rs · L5

~~~text
SELECT used_bytes FROM sync_usage WHERE space=?
3 0 SEARCH sync_usage USING INDEX sqlite_autoindex_sync_usage_1 (space=?)
~~~

## server/src/sync/quota.rs · L32

~~~text
WITH events AS (
2 0 CO-ROUTINE billed
3 2 COMPOUND QUERY
4 3 LEFT-MOST SUBQUERY
9 4 SEARCH e USING INDEX sync_events_pull (space=?)
16 4 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?) LEFT-JOIN
45 3 UNION ALL
48 45 MATERIALIZE references_by_digest
59 48 SEARCH e USING INDEX sync_events_pull (space=?)
66 48 SEARCH h USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?) LEFT-JOIN
75 48 SCAN ref VIRTUAL TABLE INDEX 1:
80 48 USE TEMP B-TREE FOR GROUP BY
143 45 SEARCH b USING INDEX sqlite_autoindex_sync_blobs_2 (space=?)
152 45 SCAN r LEFT-JOIN
171 0 SCAN billed
205 0 SCALAR SUBQUERY 5
210 205 SEARCH sync_usage USING INDEX sqlite_autoindex_sync_usage_1 (space=?)
~~~

## server/src/sync/retention.rs · L18

~~~text
SELECT namespace,key,revision,deleted_at AS deletedAt,deleted_at+2592000000 AS expiresAt FROM sync_heads WHERE space=? AND deleted_at IS NOT NULL AND purged_at IS NULL AND revision<? ORDER BY revision DESC LIMIT 21
5 0 SEARCH sync_heads USING INDEX sync_heads_revision (space=?)
32 0 USE TEMP B-TREE FOR ORDER BY
~~~

## server/src/sync/retention.rs · L47

~~~text
SELECT e.value,e.attachments FROM sync_events e WHERE e.space=? AND e.namespace=? AND e.key=? AND e.revision<? AND e.value<>'null' AND e.action<>'archive' AND EXISTS(SELECT 1 FROM sync_events d WHERE d.space=e.space AND d.namespace=e.namespace AND d.key=e.key AND d.revision=? AND d.value='null') ORDER BY e.revision DESC LIMIT 1
7 0 SEARCH e USING INDEX sqlite_autoindex_sync_events_2 (space=? AND namespace=? AND key=? AND revision<?)
25 0 SEARCH d EXISTS USING INTEGER PRIMARY KEY (rowid=?)
~~~

## server/src/sync/retention.rs · L62

~~~text
SELECT revision,purged_at FROM sync_heads WHERE space=? AND namespace=? AND key=?
3 0 SEARCH sync_heads USING INDEX sqlite_autoindex_sync_heads_1 (space=? AND namespace=? AND key=?)
~~~

## server/src/sync/round_heads.sql · L1

~~~text
SELECT n.value AS namespace, COALESCE((
5 0 SEARCH p USING INDEX sqlite_autoindex_sync_policy_1 (space=?)
12 0 SCAN n VIRTUAL TABLE INDEX 1:
19 0 CORRELATED SCALAR SUBQUERY 1
24 19 SEARCH h USING COVERING INDEX sync_heads_revision (space=? AND namespace=?)
47 0 USE TEMP B-TREE FOR ORDER BY
~~~

## server/src/sync/validate_schema.sql · L1

~~~text
SELECT (SELECT version FROM sync_schema) = 1 AND NOT EXISTS (
1 0 SCAN CONSTANT ROW
4 0 SCALAR SUBQUERY 1
8 4 SCAN sync_schema
20 0 SCALAR SUBQUERY 3
24 20 SCAN expected VIRTUAL TABLE INDEX 1:
30 20 CORRELATED SCALAR SUBQUERY 2
34 30 SCAN actual
~~~

共 53 条 SQL。
