INSERT INTO sync_events(space,namespace,operation,key,base,value,attachments,policy_revision,fingerprint,action,source_revision,replacement_days) SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12
WHERE NOT EXISTS (SELECT 1 FROM sync_receipts WHERE space=?1 AND namespace=?2 AND operation=?3 AND fingerprint=?9)
RETURNING revision
