use crate::error::{ApiResult, Failure, require};
use crate::validation::string;
use serde_json::{Value, json};
use worker::*;

pub(crate) fn event(row: &Value) -> ApiResult<Value> {
    Ok(
        json!({"operationId":row["operation"],"key":row["key"],"base":row["base"],"value":serde_json::from_str::<Value>(row["value"].as_str().ok_or(Failure(503,"INVALID_STORAGE"))?)?,"attachments":serde_json::from_str::<Value>(row["attachments"].as_str().ok_or(Failure(503,"INVALID_STORAGE"))?)?,"revision":row["revision"]}),
    )
}

pub(crate) async fn body(req: &mut Request) -> ApiResult<Value> {
    let bytes = req.bytes().await?;
    require(bytes.len() <= 530_000, 413, "ITEM_TOO_LARGE")?;
    Ok(serde_json::from_slice(&bytes)?)
}

const BATCH_BYTES: usize = 2 * 1024 * 1024;

pub(super) async fn changes_body(req: &mut Request) -> ApiResult<Value> {
    use wasm_bindgen::JsCast;
    use worker::{
        js_sys::{Reflect, Uint8Array},
        wasm_bindgen_futures::JsFuture,
        web_sys::ReadableStreamDefaultReader,
    };
    let declared = req
        .headers()
        .get("Content-Length")?
        .and_then(|len| len.parse::<u64>().ok());
    require(
        declared.is_none_or(|len| len <= BATCH_BYTES as u64),
        413,
        "ITEM_TOO_LARGE",
    )?;
    let stream = req.inner().body().ok_or(Failure(400, "INVALID_JSON"))?;
    let reader: ReadableStreamDefaultReader = stream.get_reader().unchecked_into();
    let mut bytes = Vec::new();
    loop {
        let item = JsFuture::from(reader.read()).await.map_err(Error::from)?;
        if Reflect::get(&item, &"done".into())
            .map_err(Error::from)?
            .as_bool()
            == Some(true)
        {
            break;
        }
        let chunk: Uint8Array = Reflect::get(&item, &"value".into())
            .map_err(Error::from)?
            .unchecked_into();
        let count = chunk.length() as usize;
        if count > BATCH_BYTES - bytes.len() {
            let _ = reader.cancel();
            return Err(Failure(413, "ITEM_TOO_LARGE"));
        }
        let start = bytes.len();
        bytes.resize(start + count, 0);
        chunk.copy_to(&mut bytes[start..]);
    }
    let input: Value = serde_json::from_slice(&bytes)?;
    require(
        input.get("changes").is_some() || bytes.len() <= 530_000,
        413,
        "ITEM_TOO_LARGE",
    )?;
    Ok(input)
}

pub(crate) fn digest_field<'a>(value: &'a Value, field: &str) -> ApiResult<&'a str> {
    let text = string(value, field, 64)?;
    require(
        text.len() == 64
            && text
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        400,
        "INVALID_DIGEST",
    )?;
    Ok(text)
}
