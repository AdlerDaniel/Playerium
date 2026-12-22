use super::*;
use std::borrow::Cow;
use std::collections::VecDeque;
use std::io::{Seek, SeekFrom};
use wry::http::{Request, Response};

#[derive(Default)]
pub struct Audio(Mutex<VecDeque<(String, PathBuf)>>);
impl Audio {
    pub fn url(&self, path: PathBuf) -> Result<Value> {
        if !path.is_file() || !audio(extension(&path)) {
            return Err("Нет доступа к аудиофайлу".into());
        }
        let mut files = self.0.lock().unwrap();
        let token = lan::digest(rand::random::<[u8; 32]>());
        files.push_front((token.clone(), path));
        files.truncate(128);
        Ok(json!(format!("https://playerium.localhost/audio/{token}")))
    }
    pub fn serve(
        &self,
        key: &str,
        request: &Request<Vec<u8>>,
    ) -> Result<Response<Cow<'static, [u8]>>> {
        let path = self
            .0
            .lock()
            .unwrap()
            .iter()
            .find(|(k, _)| k == key)
            .ok_or("expired")?
            .1
            .clone();
        let mut file = fs::File::open(&path)?;
        let size = file.metadata()?.len();
        let mut response = Response::builder()
            .header(
                "Content-Type",
                mime_guess::from_path(&path)
                    .first_or_octet_stream()
                    .as_ref(),
            )
            .header("Accept-Ranges", "bytes")
            .header("Cache-Control", "no-store");
        let (start, length) = if let Some(range) = request.headers().get("range") {
            let (left, right) = range
                .to_str()?
                .strip_prefix("bytes=")
                .ok_or("range")?
                .split_once('-')
                .ok_or("range")?;
            let start = if left.is_empty() {
                size.saturating_sub(right.parse()?)
            } else {
                left.parse()?
            };
            let end = if right.is_empty() || left.is_empty() {
                size.saturating_sub(1)
            } else {
                right.parse::<u64>()?.min(size.saturating_sub(1))
            };
            if start >= size || start > end {
                return Ok(response
                    .status(416)
                    .header("Content-Range", format!("bytes */{size}"))
                    .body(Vec::new().into())?);
            }
            let end = end.min(start + 2 * 1024 * 1024 - 1);
            response = response
                .status(206)
                .header("Content-Range", format!("bytes {start}-{end}/{size}"));
            (start, end - start + 1)
        } else {
            (0, size)
        };
        let mut data = Vec::new();
        if request.method() != "HEAD" {
            file.seek(SeekFrom::Start(start))?;
            file.take(length).read_to_end(&mut data)?;
        }
        Ok(response
            .header("Content-Length", length)
            .body(data.into())?)
    }
}
