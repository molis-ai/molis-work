SELECT id,title,source_message_id AS sourceMessageId,created_at AS createdAt FROM im_threads
WHERE room_id=?1 AND (?2 IS NULL OR (created_at,id)<(?2,?3))
ORDER BY created_at DESC,id DESC LIMIT ?4
