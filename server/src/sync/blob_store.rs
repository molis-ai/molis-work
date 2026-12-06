use crate::digest::checksum;
use crate::error::{ApiResult, Failure, require};
use worker::Bucket;

pub(crate) const CHUNK: usize = 4 * 1024 * 1024;
/// Largest object, in parts. This is a physical per-request floor (C-12 / DoS, which AGENTS
/// allows), not a business quota: `complete` reads every part from R2 and streams them all
/// through SHA-256 in a single request, so the work one request may take on stays fixed however
/// high the operator sets the account quota (`SYNC_QUOTA_BYTES`). 24 parts of 4 MiB is the
/// largest object this Worker has always verified in one request (the old fixed 100000000-byte
/// object limit rounded up to whole parts); the client checks the same count.
pub(crate) const MAX_PARTS: usize = 24;
/// `MAX_PARTS` whole parts: 100663296 bytes. `0001_sync.sql` repeats it in the `sync_blobs` CHECK.
pub(crate) const MAX_BYTES: i64 = (MAX_PARTS * CHUNK) as i64;
pub(crate) fn key(
    space: &str,
    digest: &str,
    generation: &str,
    part: i64,
    checksum: &str,
) -> String {
    format!("{space}/{digest}/{generation}/{part}/{checksum}")
}
/// Check one immutable R2 part via metadata-only HEAD (zero payload bytes transferred).
/// Every part was hashed and length-checked during chunk upload and stored under its checksum key.
pub(crate) async fn head_part(
    bucket: &Bucket,
    object_key: String,
    expected_size: usize,
) -> ApiResult<()> {
    let object = bucket
        .head(object_key)
        .await?
        .ok_or(Failure(503, "SYNC_BLOB_UNAVAILABLE"))?;
    require(
        object.size() == expected_size as u64,
        409,
        "SYNC_BLOB_INCOMPLETE",
    )
}

/// Ordered chunk SHA-256 manifest digest binding total byte size and exact per-part checksums.
pub(crate) async fn parts_manifest_digest(size: usize, checksums: &[&str]) -> ApiResult<String> {
    let mut manifest = format!("molis-blob-parts:v1\n{size}\n");
    for part in checksums {
        manifest.push_str(part);
        manifest.push('\n');
    }
    checksum(manifest.as_bytes()).await
}
pub(crate) async fn read(
    bucket: &Bucket,
    space: &str,
    digest: &str,
    generation: &str,
    part: i64,
    expected: &str,
) -> ApiResult<Vec<u8>> {
    let object = bucket
        .get(key(space, digest, generation, part, expected))
        .execute()
        .await?
        .ok_or(Failure(503, "SYNC_BLOB_UNAVAILABLE"))?;
    let bytes = object
        .body()
        .ok_or(Failure(503, "SYNC_BLOB_UNAVAILABLE"))?
        .bytes()
        .await?;
    require(
        bytes.len() <= CHUNK && checksum(&bytes).await? == expected,
        503,
        "SYNC_BLOB_CORRUPT",
    )?;
    Ok(bytes)
}
