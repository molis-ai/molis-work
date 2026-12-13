use super::{
    blob_store as store, policy_store,
    protocol::{body, digest_field},
    quota,
};
use crate::digest;
use crate::error::{ApiResult, Failure, require};
use crate::http::query;
use crate::validation::{fields, integer, string};
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::*;

enum Parts {
    All,
    One(i64),
    None,
}

struct Snapshot {
    selected: bool,
    blob: Option<Value>,
    parts: Vec<Value>,
}

impl Snapshot {
    fn visible(&self) -> ApiResult<&Value> {
        require(self.selected, 403, "COLLECTION_DISABLED")?;
        self.blob.as_ref().ok_or(Failure(404, "SYNC_BLOB_MISSING"))
    }
}

struct BlobKey<'a> {
    space: &'a str,
    digest: &'a str,
    namespace: &'a str,
}

impl BlobKey<'_> {
    // Run a guarded mutation, if supplied, and observe its outcome in the same D1 transaction.
    async fn snapshot(
        &self,
        db: &D1Database,
        writes: Vec<D1PreparedStatement>,
        parts: Parts,
    ) -> ApiResult<Snapshot> {
        policy_store::validate_namespace(self.namespace)?;
        let mut statements = writes;
        let offset = statements.len();
        statements.push(
            db.prepare(policy_store::SELECT_ENABLED)
                .bind(&[self.space.into(), self.namespace.into()])?,
        );
        let key = [self.space.into(), self.digest.into()];
        statements.push(db.prepare("SELECT size,ready,generation FROM sync_blobs WHERE space=? AND digest=? AND deleting=0").bind(&key)?);
        match parts {
            Parts::All => statements.push(db.prepare("SELECT part,checksum FROM sync_blob_parts WHERE space=? AND digest=? ORDER BY part").bind(&key)?),
            Parts::One(part) => statements.push(db.prepare("SELECT part,checksum,generation FROM sync_blob_parts WHERE space=? AND digest=? AND part=?").bind(&[self.space.into(), self.digest.into(), JsValue::from_f64(part as f64)])?),
            Parts::None => {}
        }
        let results = db.batch(statements).await.map_err(|error| {
            if super::d1_message(&error).contains("SYNC_QUOTA_EXCEEDED") {
                Failure(413, "SYNC_QUOTA_EXCEEDED")
            } else {
                Failure::from(error)
            }
        })?;
        let [selection, blob, rest @ ..] = results
            .get(offset..)
            .ok_or(Failure(503, "INVALID_STORAGE"))?
        else {
            return Err(Failure(503, "INVALID_STORAGE"));
        };
        let parts = match rest {
            [result] => result.results()?,
            [] if matches!(parts, Parts::None) => Vec::new(),
            _ => return Err(Failure(503, "INVALID_STORAGE")),
        };
        Ok(Snapshot {
            selected: !selection.results::<Value>()?.is_empty(),
            blob: blob.results()?.pop(),
            parts,
        })
    }
}

async fn status(db: &D1Database, space: &str, digest: &str, namespace: &str) -> ApiResult<Value> {
    let state = BlobKey {
        space,
        digest,
        namespace,
    }
    .snapshot(db, Vec::new(), Parts::All)
    .await?;
    let row = state.visible()?;
    Ok(json!({"digest":digest,"size":row["size"],"ready":row["ready"]==1,"parts":state.parts}))
}

async fn reserve(
    db: &D1Database,
    space: &str,
    digest: &str,
    size: i64,
    namespace: &str,
    limit: i64,
) -> ApiResult<Value> {
    // `MAX_BYTES` is the physical per-object floor; the account quota trigger bounds the rest.
    require(
        (1..=store::MAX_BYTES).contains(&size),
        400,
        "INVALID_BLOB_SIZE",
    )?;
    let selection = policy_store::SELECT_ENABLED;
    let insert = db.prepare(format!("INSERT INTO sync_blobs(space,digest,size) SELECT ?,?,? WHERE NOT EXISTS(SELECT 1 FROM sync_blobs WHERE space=? AND digest=?) AND EXISTS({selection})"))
        .bind(&[space.into(), digest.into(), JsValue::from_f64(size as f64), space.into(), digest.into(), space.into(), namespace.into()])?;
    let state = BlobKey {
        space,
        digest,
        namespace,
    }
    .snapshot(
        db,
        vec![quota::prepare_publish(db, space, limit)?, insert],
        Parts::All,
    )
    .await
    .map_err(|failure| {
        if failure == Failure(503, "SYNC_UNAVAILABLE") {
            Failure(503, "SYNC_BLOB_UNAVAILABLE")
        } else {
            failure
        }
    })?;
    let row = state.visible()?;
    require(row["size"] == size, 409, "SYNC_BLOB_CONFLICT")?;
    Ok(json!({"digest":digest,"size":size,"ready":row["ready"]==1,"parts":state.parts}))
}
async fn complete(
    db: &D1Database,
    bucket: &Bucket,
    space: &str,
    digest: &str,
    parts_digest: Option<&str>,
    namespace: &str,
) -> ApiResult<Value> {
    let key = BlobKey {
        space,
        digest,
        namespace,
    };
    let state = key.snapshot(db, Vec::new(), Parts::All).await?;
    let row = state.visible()?;
    if row["ready"] == 1 {
        return Ok(json!({"ready":true}));
    }
    let size = integer(row, "size")? as usize;
    let parts = &state.parts;
    let expected_count = size.div_ceil(store::CHUNK);
    require(parts.len() == expected_count, 409, "SYNC_BLOB_INCOMPLETE")?;
    let generation = string(row, "generation", 32)?;
    let mut checksums = Vec::with_capacity(expected_count);
    for (index, part) in parts.iter().enumerate() {
        require(part["part"] == index, 409, "SYNC_BLOB_INCOMPLETE")?;
        checksums.push(string(part, "checksum", 64)?);
    }
    if expected_count == 1 {
        // Single-part blobs match the whole-object SHA-256 directly from the verified part checksum
        // and confirm R2 object presence/length via metadata-only HEAD.
        require(checksums[0] == digest, 409, "SYNC_BLOB_DIGEST_MISMATCH")?;
        if let Some(expected_manifest) = parts_digest {
            require(
                store::parts_manifest_digest(size, &checksums).await? == expected_manifest,
                409,
                "SYNC_BLOB_DIGEST_MISMATCH",
            )?;
        }
        store::head_part(
            bucket,
            store::key(space, digest, generation, 0, checksums[0]),
            size,
        )
        .await?;
    } else {
        // Fast-fail on missing or mismatched partsDigest before touching R2, then stream parts
        // chunk-by-chunk (<= 4 MiB resident) to enforce S-126 whole-object SHA-256 == digest.
        let expected_manifest = parts_digest.ok_or(Failure(409, "SYNC_BLOB_DIGEST_MISMATCH"))?;
        require(
            store::parts_manifest_digest(size, &checksums).await? == expected_manifest,
            409,
            "SYNC_BLOB_DIGEST_MISMATCH",
        )?;
        let (stream, writer) = digest::hasher()?;
        for (index, checksum) in checksums.iter().enumerate() {
            let expected_size = (size - index * store::CHUNK).min(store::CHUNK);
            let bytes =
                store::read(bucket, space, digest, generation, index as i64, checksum).await?;
            require(bytes.len() == expected_size, 409, "SYNC_BLOB_INCOMPLETE")?;
            digest::feed(&writer, &bytes).await?;
        }
        require(
            digest::finish(stream, writer).await? == digest,
            409,
            "SYNC_BLOB_DIGEST_MISMATCH",
        )?;
    }
    let selection = policy_store::SELECT_ENABLED;
    let args = [
        space.into(),
        digest.into(),
        string(row, "generation", 32)?.into(),
        space.into(),
        namespace.into(),
    ];
    let update = db.prepare(format!("UPDATE sync_blobs SET ready=1 WHERE space=? AND digest=? AND generation=? AND deleting=0 AND EXISTS({selection})"))
        .bind(&args)?;
    let tail = key.snapshot(db, vec![update], Parts::None).await?;
    let current = tail.visible()?;
    require(
        current["generation"] == row["generation"] && current["ready"] == 1,
        409,
        "SYNC_BLOB_CONFLICT",
    )?;
    Ok(json!({"ready":true}))
}
async fn chunk(
    req: &mut Request,
    db: &D1Database,
    bucket: &Bucket,
    space: &str,
    digest: &str,
    part: i64,
    namespace: &str,
) -> ApiResult<Response> {
    let key = BlobKey {
        space,
        digest,
        namespace,
    };
    let state = key.snapshot(db, Vec::new(), Parts::One(part)).await?;
    let row = state.visible()?;
    let size = integer(row, "size")? as usize;
    require(
        part >= 0 && (part as usize) < size.div_ceil(store::CHUNK),
        400,
        "INVALID_PART",
    )?;
    if req.method() == Method::Put {
        let expected = (size - part as usize * store::CHUNK).min(store::CHUNK);
        let declared = req
            .headers()
            .get("Content-Length")?
            .and_then(|s| s.parse::<usize>().ok());
        require(declared == Some(expected), 411, "INVALID_PART_LENGTH")?;
        let bytes = req.bytes().await?;
        require(bytes.len() == expected, 400, "INVALID_PART_SIZE")?;
        let checksum = digest::checksum(&bytes).await?;
        if let Some(previous) = state.parts.first() {
            require(previous["checksum"] == checksum, 409, "SYNC_BLOB_CONFLICT")?;
            return Ok(Response::from_json(&json!({"stored":true}))?);
        }
        require(row["ready"] == 0, 409, "SYNC_BLOB_CONFLICT")?;
        let generation = string(row, "generation", 32)?;
        let object_key = store::key(space, digest, generation, part, &checksum);
        bucket.put(object_key.clone(), bytes).execute().await?;
        // The part is published only while the generation is current, not ready, and the permit still holds.
        let selection = policy_store::SELECT_ENABLED;
        let args = [
            space.into(),
            digest.into(),
            JsValue::from_f64(part as f64),
            checksum.clone().into(),
            generation.into(),
            space.into(),
            digest.into(),
            generation.into(),
            space.into(),
            namespace.into(),
        ];
        let insert = db.prepare(format!("INSERT OR IGNORE INTO sync_blob_parts SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM sync_blobs WHERE space=? AND digest=? AND generation=? AND deleting=0 AND ready=0) AND EXISTS({selection})"))
            .bind(&args)?;
        let tail = key.snapshot(db, vec![insert], Parts::One(part)).await?;
        let recorded = tail
            .parts
            .first()
            .is_some_and(|p| p["checksum"] == checksum && p["generation"] == generation);
        // A competing upload with the same checksum shares the immutable R2 key.
        if !recorded {
            bucket.delete(object_key).await?;
        }
        require(tail.selected, 403, "COLLECTION_DISABLED")?;
        require(
            recorded && tail.blob.is_some_and(|b| b["generation"] == generation),
            409,
            "SYNC_BLOB_CONFLICT",
        )?;
        return Ok(Response::from_json(&json!({"stored":true}))?);
    }
    require(req.method() == Method::Get, 405, "METHOD_NOT_ALLOWED")?;
    require(row["ready"] == 1, 409, "SYNC_BLOB_NOT_READY")?;
    let p = state
        .parts
        .first()
        .ok_or(Failure(503, "SYNC_BLOB_UNAVAILABLE"))?;
    let bytes = store::read(
        bucket,
        space,
        digest,
        string(row, "generation", 32)?,
        part,
        string(p, "checksum", 64)?,
    )
    .await?;
    // Tail check: a seal, withdrawal, deselection or new generation during the R2 await drops the bytes.
    let tail = key.snapshot(db, Vec::new(), Parts::None).await?;
    require(
        tail.visible()?["generation"] == row["generation"],
        409,
        "SYNC_BLOB_CONFLICT",
    )?;
    let mut response = Response::from_bytes(bytes)?;
    response
        .headers_mut()
        .set("Content-Type", "application/octet-stream")?;
    response
        .headers_mut()
        .set("X-Content-Type-Options", "nosniff")?;
    Ok(response)
}
pub(super) async fn handle(
    req: &mut Request,
    env: &Env,
    db: &D1Database,
    space: &str,
    limit: i64,
) -> ApiResult<Response> {
    let url = req.url()?;
    let path = url.path();
    let bucket = env.bucket("FILES")?;
    if path == "/v1/blobs/status" || path == "/v1/blobs/chunk" {
        let namespace = query(&url, "namespace");
        let input = json!({"digest":query(&url, "digest")});
        let digest = digest_field(&input, "digest")?;
        if path == "/v1/blobs/status" {
            require(req.method() == Method::Get, 405, "METHOD_NOT_ALLOWED")?;
            return Ok(Response::from_json(
                &status(db, space, digest, &namespace).await?,
            )?);
        }
        let part = query(&url, "part")
            .parse::<i64>()
            .map_err(|_| Failure(400, "INVALID_PART"))?;
        return chunk(req, db, &bucket, space, digest, part, &namespace).await;
    }
    require(req.method() == Method::Post, 405, "METHOD_NOT_ALLOWED")?;
    let value = body(req).await?;
    let result = match path {
        "/v1/blobs/reserve" => {
            fields(&value, &["namespace", "digest", "size"])?;
            let namespace = string(&value, "namespace", super::policy::NAMESPACE_BYTES)?;
            reserve(
                db,
                space,
                digest_field(&value, "digest")?,
                integer(&value, "size")?,
                namespace,
                limit,
            )
            .await?
        }
        "/v1/blobs/complete" => {
            let has_manifest = value
                .as_object()
                .is_some_and(|o| o.contains_key("partsDigest"));
            if has_manifest {
                fields(&value, &["namespace", "digest", "partsDigest"])?;
            } else {
                fields(&value, &["namespace", "digest"])?;
            }
            let parts_digest = if has_manifest {
                Some(digest_field(&value, "partsDigest")?)
            } else {
                None
            };
            let namespace = string(&value, "namespace", super::policy::NAMESPACE_BYTES)?;
            complete(
                db,
                &bucket,
                space,
                digest_field(&value, "digest")?,
                parts_digest,
                namespace,
            )
            .await?
        }
        _ => return Err(Failure(404, "NOT_FOUND")),
    };
    Ok(Response::from_json(&result)?)
}
