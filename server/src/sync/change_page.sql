WITH selected AS MATERIALIZED (
    SELECT 1 FROM sync_policy p, json_each(p.namespaces) n
    WHERE p.space=?1 AND n.value=?2 LIMIT 1
), candidates AS (
    SELECT revision, CASE WHEN content_bytes=0 THEN 4 ELSE content_bytes END
        +length(CAST(attachments AS BLOB))+length(CAST(json_quote(key) AS BLOB))
        +length(CAST(json_quote(operation) AS BLOB))+128 AS size
    FROM sync_events WHERE space=?1 AND namespace=?2 AND revision>?3 AND action<>'archive'
        AND EXISTS(SELECT 1 FROM selected)
        -- Filter before the cursor limit, even while the scheduled sweep is delayed.
        -- Heads (including tombstones) have no replacement row. Pins outlive it.
        AND NOT EXISTS (
          SELECT 1 FROM sync_version_retention r
          WHERE r.space=?1 AND r.namespace=?2 AND r.revision=sync_events.revision
            AND r.retained_until<=unixepoch()*1000 AND NOT EXISTS (
              SELECT 1 FROM sync_history_pins p
              WHERE p.space=r.space AND p.namespace=r.namespace AND p.revision=r.revision))
        AND (?7 IS NULL OR
          (CASE WHEN ?8 THEN json_extract(sync_events.key,'$[0]') ELSE sync_events.key END)
          IN (SELECT key FROM json_each(?7,CASE WHEN sync_events.value='null' THEN '$.all' ELSE '$.live' END)))
    ORDER BY revision LIMIT ?4
), sized AS (
    SELECT revision, row_number() OVER (ORDER BY revision) AS position,
        sum(size) OVER (ORDER BY revision) AS bytes FROM candidates
)
SELECT s.revision,e.operation,e.key,e.base,e.value,e.attachments,
    CASE WHEN e.value='null' THEN h.purged_at ELSE NULL END AS purged_at
FROM selected LEFT JOIN sized s ON true
LEFT JOIN sync_events e ON e.revision=s.revision
    AND (s.position=1 OR (s.position<=?5 AND s.bytes<=?6))
LEFT JOIN sync_heads h ON h.space=e.space AND h.namespace=e.namespace AND h.key=e.key AND h.revision=e.revision
ORDER BY s.revision
