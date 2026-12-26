INSERT INTO team_revocations(space,user_id,scope,version,denied)
SELECT ?1,?2,value,1,1 FROM json_each(?3) WHERE true
ON CONFLICT(space,user_id,scope) DO UPDATE SET version=version+1,denied=1 WHERE denied=0
