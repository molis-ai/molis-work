use crate::auth::{Credentials, space_id};
use crate::error::{ApiResult, Failure, require};
use crate::http::{Trace, bounded_body};
use crate::sync::Team;
use crate::validation::{fields, string};
use crate::{admission, write_mode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use worker::{D1Database, Env, Method, Request, Response, Url};

const BASE: &str = "/v1/team-memory";
// SQLite evaluates this increment inside the write statement, while holding the
// writer lock. A unique index also enforces the cursor invariant in D1.
const NEXT: &str = "(SELECT COALESCE(MAX(revision),0)+1 FROM team_memory WHERE space=?1)";

async fn changes(db: &D1Database, space: &str, url: &Url) -> ApiResult<Value> {
    let after = url.query_pairs().find(|(key, _)| key == "after");
    let after = match after {
        Some((_, value)) => value
            .parse::<u64>()
            .ok()
            .filter(|n| *n <= 9_007_199_254_740_991)
            .ok_or(Failure(400, "INVALID_CURSOR"))?,
        None => 0,
    };
    let rows = db
        .prepare(
            "SELECT id, publisher AS publisherUserId, text, reviewed_by AS reviewedBy, revision
            FROM team_memory WHERE space=? AND revision>? ORDER BY revision LIMIT 101",
        )
        .bind(&[space.into(), (after as f64).into()])?
        .all()
        .await?;
    let mut page = rows.results::<Value>()?;
    let more = page.len() > 100;
    page.truncate(100);
    let cursor = page
        .last()
        .and_then(|row| row["revision"].as_u64())
        .unwrap_or(after);
    let mut entries = Vec::new();
    let mut removed = Vec::new();
    for row in page {
        if row["text"].is_null() {
            removed.push(row["id"].clone());
        } else {
            entries.push(row);
        }
    }
    Ok(json!({"entries": entries, "removed": removed, "cursor": cursor, "hasMore":more}))
}

// A publication accepts plain text and has no source handle, attachment,
// asset serializer or lookup in a personal repository.
fn publication_text(input: &Value) -> ApiResult<&str> {
    let text = string(input, "text", 16_000)?;
    let value = text.to_ascii_lowercase();
    let private_handle = value.split_once(':').is_some_and(|(kind, _)| {
        matches!(
            kind.trim_start_matches("system.")
                .replace(['-', '_'], "")
                .as_str(),
            "appearance"
                | "promptoverrides"
                | "blueprints"
                | "judgmentrules"
                | "personsettings"
                | "shelf"
                | "memory"
                | "personalmemory"
                | "directorygrant"
                | "localdirectorygrant"
                | "personalkey"
                | "apikey"
                | "credential"
                | "externalsession"
                | "file"
        )
    });
    let private_path = ["/users/", "/home/", "~/", "/projects/personal/"]
        .iter()
        .any(|prefix| value.starts_with(prefix))
        || value.as_bytes().get(1..3) == Some(b":\\");
    let encoded_asset =
        serde_json::from_str::<Value>(text).is_ok_and(|v| v.is_object() || v.is_array());
    require(
        !private_handle && !private_path && !encoded_asset,
        403,
        "TEAM_PERSONAL_ASSET",
    )?;
    Ok(text)
}

async fn mutate(
    db: &D1Database,
    team: &Team,
    space: &str,
    user: &str,
    action: &str,
    input: &Value,
) -> ApiResult<Value> {
    let expected: &[&str] = match action {
        "publish" => &["teamId", "clientId", "text", "confirmed"],
        "edit" => &["teamId", "id", "text"],
        "review" | "retract" | "unpublish" => &["teamId", "id"],
        _ => return Err(Failure(404, "NOT_FOUND")),
    };
    fields(input, expected)?;
    // This boundary only admits an explicitly chosen publication, never attached owner data.
    require(
        input
            .as_object()
            .is_some_and(|row| row.len() == expected.len()),
        400,
        "INVALID_FIELDS",
    )?;
    require(
        input["teamId"].as_str() == Some(team.id.as_str()),
        409,
        "TEAM_SPACE_CHANGED",
    )?;
    if action == "publish" {
        require(
            input["confirmed"] == true,
            400,
            "TEAM_PUBLICATION_UNCONFIRMED",
        )?;
        let text = publication_text(input)?;
        let client_id = string(input, "clientId", 160)?;
        let identity = serde_json::to_vec(&[space, user, client_id])?;
        let id = hex::encode(Sha256::digest(identity));
        let insert = db
            .prepare(format!(
                "INSERT INTO team_memory(space,id,publisher,text,revision)
            VALUES(?1,?2,?3,?4,{NEXT}) ON CONFLICT(space,id) DO NOTHING"
            ))
            .bind(&[space.into(), id.as_str().into(), user.into(), text.into()])?;
        let read = db
            .prepare("SELECT text FROM team_memory WHERE space=? AND id=?")
            .bind(&[space.into(), id.as_str().into()])?;
        let result = crate::team_access::batch(db, Some(team), vec![insert, read]).await?;
        let rows = result[1].results::<Value>()?;
        require(
            rows.first().is_some_and(|row| row["text"] == text),
            409,
            "TEAM_PUBLICATION_CHANGED",
        )?;
        return Ok(json!({"id":id}));
    }

    let id = string(input, "id", 64)?;
    if action == "retract" {
        // Ownership stays in the predicate. The tombstone makes retries safe.
        let update = db
            .prepare(format!(
                "UPDATE team_memory SET text=NULL,reviewed_by=NULL,revision={NEXT}
                WHERE space=?1 AND id=?2 AND publisher=?3 AND text IS NOT NULL"
            ))
            .bind(&[space.into(), id.into(), user.into()])?;
        let owner = db
            .prepare("SELECT id FROM team_memory WHERE space=? AND id=? AND publisher=?")
            .bind(&[space.into(), id.into(), user.into()])?;
        let result = crate::team_access::batch(db, Some(team), vec![update, owner]).await?;
        require(
            !result[1].results::<Value>()?.is_empty(),
            403,
            "TEAM_PUBLICATION_NOT_OWNED",
        )?;
    } else {
        team.grant("work.memory.manage")?;
        let (assignment, value) = match action {
            "edit" => ("text=?3,reviewed_by=NULL", Some(publication_text(input)?)),
            "review" => ("reviewed_by=?3", Some(user)),
            "unpublish" => ("text=NULL,reviewed_by=NULL", None),
            _ => return Err(Failure(404, "NOT_FOUND")),
        };
        let mut args = vec![space.into(), id.into()];
        if let Some(value) = value {
            args.push(value.into());
        }
        let updated = db
            .prepare(format!(
                "UPDATE team_memory SET {assignment},revision={NEXT}
                WHERE space=?1 AND id=?2 AND text IS NOT NULL RETURNING id"
            ))
            .bind(&args)?;
        let rows = crate::team_access::batch(db, Some(team), vec![updated]).await?;
        require(!rows[0].results::<Value>()?.is_empty(), 404, "NOT_FOUND")?;
    }
    Ok(json!({"id":id}))
}

pub(crate) async fn handle(mut req: Request, env: Env, trace: &mut Trace) -> ApiResult<Response> {
    trace.enter("team-memory.access");
    admission::ip(&req, &env, "unknown").await?;
    let auth = Credentials::from_request(&req, &env)?;
    let user = auth
        .user("/api/v1/users/me", "TEAM_AUTH_UNAVAILABLE")
        .await?;
    admission::account(&env, &space_id(&auth.origin, &auth.application, &user.id)?).await?;
    let url = req.url()?;
    let method = req.method();
    let tenant = req
        .headers()
        .get("X-Molis-Team-Id")?
        .ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
    let team = Team::load(&env, &auth, &user.id, tenant, method.clone(), url.path()).await?;
    let space = &team.access.space;
    let db = env.d1("DB")?;
    trace.enter("team-memory.content");
    let value = if method == Method::Get && url.path() == BASE {
        team.grant("work.sync.use")?;
        let mut page = changes(&db, space, &url).await?;
        page["viewerUserId"] = json!(user.id);
        page["teamId"] = json!(team.id);
        page["canManage"] = json!(
            write_mode::writable(&env)? && !team.read_only() && team.allows("work.memory.manage")
        );
        page
    } else if method == Method::Post {
        let action = url
            .path()
            .strip_prefix("/v1/team-memory/")
            .ok_or(Failure(404, "NOT_FOUND"))?;
        write_mode::require_write(&env)?;
        if action != "retract" {
            team.grant("work.sync.use")?;
            require(!team.read_only(), 409, "TEAM_SYNC_READ_ONLY")?;
        }
        let input = serde_json::from_slice(&bounded_body(&mut req, 128 * 1024).await?)?;
        mutate(&db, &team, space, &user.id, action, &input).await?
    } else {
        return Err(Failure(404, "NOT_FOUND"));
    };
    team.access.verify(&db).await?;
    Ok(Response::from_json(&value)?)
}
