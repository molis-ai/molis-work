use crate::error::{ApiResult, Failure};
use wasm_bindgen::JsCast;
use worker::{
    crypto::{DigestStream, DigestStreamAlgorithm},
    js_sys::{Uint8Array, futures::JsFuture},
    web_sys::WritableStreamDefaultWriter,
};

pub(crate) fn hasher() -> ApiResult<(DigestStream, WritableStreamDefaultWriter)> {
    let stream = DigestStream::new(DigestStreamAlgorithm::Sha256);
    let writer = stream
        .raw()
        .get_writer()
        .map_err(|_| Failure(503, "SYNC_BLOB_UNAVAILABLE"))?
        .unchecked_into();
    Ok((stream, writer))
}
pub(crate) async fn feed(writer: &WritableStreamDefaultWriter, bytes: &[u8]) -> ApiResult<()> {
    JsFuture::from(writer.write_with_chunk(&Uint8Array::from(bytes)))
        .await
        .map_err(|_| Failure(503, "SYNC_BLOB_UNAVAILABLE"))?;
    Ok(())
}
pub(crate) async fn finish(
    stream: DigestStream,
    writer: WritableStreamDefaultWriter,
) -> ApiResult<String> {
    JsFuture::from(writer.close())
        .await
        .map_err(|_| Failure(503, "SYNC_BLOB_UNAVAILABLE"))?;
    Ok(hex::encode(stream.digest().await?.to_vec()))
}
pub(crate) async fn checksum(bytes: &[u8]) -> ApiResult<String> {
    let (stream, writer) = hasher()?;
    feed(&writer, bytes).await?;
    finish(stream, writer).await
}
