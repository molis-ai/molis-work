#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Failure(pub(crate) u16, pub(crate) &'static str);
pub(crate) type ApiResult<T> = std::result::Result<T, Failure>;
impl From<worker::Error> for Failure {
    fn from(_: worker::Error) -> Self {
        Self(503, "SYNC_UNAVAILABLE")
    }
}
impl From<serde_json::Error> for Failure {
    fn from(_: serde_json::Error) -> Self {
        Self(400, "INVALID_JSON")
    }
}
pub(crate) fn require(ok: bool, status: u16, code: &'static str) -> ApiResult<()> {
    if ok {
        Ok(())
    } else {
        Err(Failure(status, code))
    }
}
