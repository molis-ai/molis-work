SELECT EXISTS(SELECT 1 FROM sync_schema WHERE version=1) AND NOT EXISTS (
    SELECT 1 FROM json_each(?1) expected
    WHERE NOT EXISTS (
        SELECT 1 FROM sqlite_master actual
        WHERE actual.type='trigger' AND actual.name=expected.key
          AND replace(actual.sql, char(13)||char(10), char(10))=expected.value
    )
) AS valid
