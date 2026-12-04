SELECT n.value AS namespace, COALESCE((
    SELECT MAX(h.revision) FROM sync_heads h WHERE h.space=p.space AND h.namespace=n.value
),0) AS revision
FROM sync_policy p, json_each(p.namespaces) n WHERE p.space=? ORDER BY n.key
