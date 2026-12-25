UPDATE team_revocations SET denied=0
WHERE space=?1 AND user_id=?2 AND denied=1 AND scope IN (SELECT value FROM json_each(?3))
