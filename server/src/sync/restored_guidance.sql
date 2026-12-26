INSERT INTO sync_events(space,namespace,operation,key,base,value,attachments,policy_revision,fingerprint,action)
SELECT h.space,h.namespace,'project-restored:'||?5,h.key,h.revision,e.value,e.attachments,p.revision,e.fingerprint,'write'
FROM sync_heads h JOIN sync_events e ON e.revision=h.revision JOIN sync_policy p ON p.space=h.space
WHERE h.space=?1 AND h.namespace=?2 AND h.key=json_array(?4,'project_guidance',?4)
    AND h.deleted_at IS NULL AND h.purged_at IS NULL
    AND EXISTS(SELECT 1 FROM json_each(p.namespaces) n WHERE n.value=h.namespace)
    AND EXISTS(SELECT 1 FROM sync_events gone
        WHERE gone.revision=?5 AND gone.space=?1 AND gone.namespace=?3 AND gone.key=?4 AND gone.value='null')
    AND NOT EXISTS(SELECT 1 FROM sync_receipts r
        WHERE r.space=?1 AND r.namespace=?2 AND r.operation='project-restored:'||?5)
