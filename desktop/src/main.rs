#![windows_subsystem = "windows"]
mod audio;
mod control;
mod lan;
mod mixer;
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use lofty::{
    file::{AudioFile, TaggedFileExt},
    tag::Accessor,
};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tao::{
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::windows::WindowBuilderExtWindows,
    window::{ResizeDirection, WindowBuilder},
};
use wry::{WebContext, WebViewBuilder, WebViewBuilderExtWindows};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
fn load(p: &Path) -> Result<Value> {
    Ok(serde_json::from_slice(&fs::read(p)?)?)
}
fn save(p: &Path, v: &Value) -> Result<()> {
    let tmp = p.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec(v)?)?;
    fs::rename(tmp, p)?;
    Ok(())
}
fn audio(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp3" | "aac" | "m4a" | "flac" | "opus" | "wav" | "ogg"
    )
}
fn extension(p: &Path) -> &str {
    p.extension().and_then(|v| v.to_str()).unwrap_or("")
}
fn display_path(p: &Path) -> String {
    let value = p.to_string_lossy();
    let plain = value.strip_prefix(r"\\?\").unwrap_or(&value);
    if let Some(share) = plain.strip_prefix(r"UNC\") {
        format!(r"\\{share}")
    } else {
        plain.to_string()
    }
}
struct App {
    streams: Arc<audio::Audio>,
    lan: Arc<lan::Lan>,
    profile: PathBuf,
    web: PathBuf,
    roots: Mutex<Vec<PathBuf>>,
}
impl App {
    fn allow(&self, path: &str) -> Result<PathBuf> {
        let p = fs::canonicalize(path)?;
        if !self.roots.lock().unwrap().iter().any(|r| p.starts_with(r))
            || (!p.is_dir() && !audio(extension(&p)))
        {
            return Err("Нет доступа к файлу".into());
        }
        Ok(p)
    }
    fn scan(&self, p: &Path) -> Result<Value> {
        if !p.is_dir() {
            return Err("Папка недоступна".into());
        }
        let mut files = vec![];
        for entry in walkdir::WalkDir::new(p) {
            let e = entry?;
            if !e.file_type().is_file() || !audio(extension(e.path())) {
                continue;
            }
            let m = e.metadata()?;
            let modified = m.modified()?.duration_since(std::time::UNIX_EPOCH)?.as_millis();
            let created = m
                .created()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis())
                .filter(|&ms| ms > 0)
                .unwrap_or(modified);
            files.push(json!({"name":e.file_name().to_string_lossy(),"size":m.len(),"lastModified":modified,"dateCreated":created,"fullPath":display_path(e.path())}));
        }
        Ok(json!(files))
    }
    fn call(&self, op: &str, a: &Value) -> Result<Value> {
        let path = || self.allow(a["path"].as_str().ok_or("path")?);
        match op {
            "pick" => {
                let Some(p) = rfd::FileDialog::new().pick_folder() else {
                    return Ok(Value::Null);
                };
                let p = p.canonicalize()?;
                {
                    let mut roots = self.roots.lock().unwrap();
                    if !roots.contains(&p) {
                        roots.push(p.clone());
                        save(&self.profile.join("roots.json"), &json!(*roots))?
                    }
                }
                Ok(
                    json!({"folderPath":display_path(&p),"folderName":p.file_name().unwrap_or_default().to_string_lossy(),"files":self.scan(&p)?}),
                )
            }
            "scan" => self.scan(&path()?),
            "metadata" => {
                let f = lofty::read_from_path(path()?)?;
                let mut v = json!({"duration":f.properties().duration().as_secs_f64()});
                if let Some(t) = f.primary_tag().or_else(|| f.first_tag()) {
                    v["title"] = json!(t.title());
                    v["artist"] = json!(t.artist());
                    v["album"] = json!(t.album());
                    v["genre"] = json!(t.genre());
                    v["year"] = json!(t.year());
                    v["trackNo"] = json!(t.track());
                    v["embeddedLyrics"] = json!(t.get_string(&lofty::tag::ItemKey::Lyrics));
                    if let Some(pic) = t.pictures().first() {
                        v["image"] = json!(B64.encode(pic.data()));
                    }
                }
                Ok(v)
            }
            "mixer" => mixer::update(&self.web),
            "stream" => self.streams.url(path()?),
            "hash" => self.lan.register(path()?),
            "register" => {
                let h = a["hash"].as_str().ok_or("hash")?;
                let size = a["size"].as_u64().ok_or("size")?;
                let ok = self.lan.register_cached(h, path()?, size)?;
                Ok(json!(ok))
            }
            "stage" => {
                let bytes = B64.decode(a["data"].as_str().ok_or("data")?)?;
                let p = self.lan.root.join(format!("{}.cache", lan::digest(&bytes)));
                if !p.exists() {
                    fs::write(&p, bytes)?
                }
                self.lan.register(p)
            }
            "open" => {
                let url = a["url"].as_str().ok_or("url")?;
                if url.starts_with("https://") {
                    std::process::Command::new("explorer.exe")
                        .arg(url)
                        .spawn()?;
                }
                Ok(Value::Null)
            }
            "migration" => {
                let p = self.profile.join("migration.json");
                if !p.exists() {
                    return Ok(Value::Null);
                }
                let data = load(&p)?;
                let mut roots = self.roots.lock().unwrap();
                for v in data["roots"].as_array().into_iter().flatten() {
                    if let Some(dir) = v.as_str().and_then(|s| fs::canonicalize(s).ok()) {
                        if dir.is_dir() && !roots.contains(&dir) {
                            roots.push(dir)
                        }
                    }
                }
                save(&self.profile.join("roots.json"), &json!(*roots))?;
                Ok(data)
            }
            "music" => {
                let mut cmd = std::process::Command::new(self.web.join("node.exe"));
                let mut child = cmd
                    .creation_flags(0x08000000)
                    .arg(self.web.join("catalog.cjs"))
                    .arg(&self.profile)
                    .arg(dirs::audio_dir().ok_or("music")?)
                    .stdin(std::process::Stdio::piped())
                    .stdout(std::process::Stdio::piped())
                    .spawn()?;
                child.stdin.take().unwrap().write_all(&serde_json::to_vec(
                    &json!({"args":a,"roots":*self.roots.lock().unwrap()}),
                )?)?;
                let v: Value = if a["operation"] == "preview" && a["payload"]["stream"] == true {
                    use std::io::{BufRead, BufReader};
                    let mut result = Value::Null;
                    let reader = BufReader::new(child.stdout.take().unwrap());
                    for line in reader.lines() {
                        let message: Value = serde_json::from_str(&line?)?;
                        if let Some(chunk) = message["chunk"].as_str() {
                            if let Some(proxy) = self.lan.control.proxy.lock().unwrap().as_ref() {
                                let args = json!([a["id"], chunk]);
                                let _ = proxy.send_event(format!("window.playeriumPreviewChunk?.(...{args})"));
                            }
                        } else {
                            result = message;
                        }
                    }
                    child.wait()?;
                    if result.is_null() { return Err("Не удалось получить запись".into()); }
                    result
                } else {
                    serde_json::from_slice(&child.wait_with_output()?.stdout)?
                };
                if let Some(e) = v["error"].as_str() {
                    return Err(e.to_string().into());
                }
                Ok(v["result"].clone())
            }
            _ => self.lan.call(op, a),
        }
    }
}
fn main() {
    if let Err(e) = run() {
        rfd::MessageDialog::new()
            .set_title("Playerium")
            .set_description(e.to_string())
            .show();
    }
}
fn run() -> Result<()> {
    let profile = std::env::var_os("PLAYERIUM_RUST_PROFILE")
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::data_dir().unwrap().join("PlayeriumRust"));
    let web = std::env::current_exe()?.parent().unwrap().join("web");
    let cache = profile.join("listen-cache");
    std::thread::spawn(move || loop {
        if let Ok(files) = std::fs::read_dir(&cache) {
            for file in files.flatten() {
                if file.file_name().to_string_lossy().starts_with("song_")
                    && file.metadata().and_then(|m| m.modified()).ok()
                        .and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() >= 300) {
                    let _ = std::fs::remove_file(file.path());
                }
            }
        }
        std::thread::sleep(std::time::Duration::from_secs(30));
    });
    let lan = lan::Lan::new(profile.join("WiFi"))?;
    let mut roots: Vec<PathBuf> =
        serde_json::from_value(load(&profile.join("roots.json")).unwrap_or(json!([])))?;
    roots.push(lan.root.canonicalize()?);
    if let Some(m) = dirs::audio_dir() {
        fs::create_dir_all(&m)?;
        roots.push(m.canonicalize()?)
    }
    let streams = Arc::new(audio::Audio::default());
    let app = Arc::new(App {
        streams: streams.clone(),
        profile: profile.clone(),
        web: web.clone(),
        lan,
        roots: Mutex::new(roots),
    });
    let event_loop = EventLoopBuilder::<String>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    *app.lan.control.proxy.lock().unwrap() = Some(proxy.clone());
    let window = WindowBuilder::new()
        .with_title("Playerium")
        .with_decorations(false)
        .with_undecorated_shadow(true)
        .with_min_inner_size(tao::dpi::LogicalSize::new(800, 500))
        .with_inner_size(tao::dpi::LogicalSize::new(1240, 800))
        .with_background_color((25, 22, 32, 255))
        .with_visible(false)
        .build(&event_loop)?;
    let mut ctx = WebContext::new(Some(profile.join("webview")));
    let view = WebViewBuilder::new_with_web_context(&mut ctx)
        .with_background_color((25, 22, 32, 255))
        .with_https_scheme(true)
        .with_autoplay(true)
        .with_initialization_script(include_str!("bridge.js"))
        .with_custom_protocol("playerium".into(), move |_, r| {
            let name = r.uri().path().trim_start_matches('/');
            if let Some(key) = name.strip_prefix("audio/") {
                return streams.serve(key, &r).unwrap_or_else(|_| {
                    wry::http::Response::builder()
                        .status(404)
                        .body(Vec::new().into())
                        .unwrap()
                });
            }
            let allowed = ["index.html", "app-branding.js", "MUSIC-NOTICES.md"].contains(&name)
                || ["assets/", "js/", "css/"]
                    .iter()
                    .any(|s| name.starts_with(s));
            let file = if allowed && !name.contains("..") && !name.contains([':', char::from(92)]) {
                fs::read(web.join(name)).ok()
            } else {
                None
            };
            wry::http::Response::builder()
                .status(if file.is_some() { 200 } else { 404 })
                .header(
                    "Content-Type",
                    mime_guess::from_path(name).first_or_octet_stream().as_ref(),
                )
                .body(file.unwrap_or_default().into())
                .unwrap()
        })
        .with_navigation_handler(|s| {
            s.starts_with("https://playerium.localhost/") || s.starts_with("playerium://localhost/")
        })
        .with_ipc_handler(move |req| {
            if req.body().starts_with("frame:") {
                let _ = proxy.send_event(req.body().clone());
                return;
            }
            let Ok(v) = serde_json::from_str::<Value>(req.body()) else {
                return;
            };
            let app = app.clone();
            let proxy = proxy.clone();
            std::thread::spawn(move || {
                let id = v["id"].as_u64().unwrap_or_default();
                let result = match app.call(v["op"].as_str().unwrap_or(""), &v["a"]) {
                    Ok(x) => json!([id, x, null]),
                    Err(e) => json!([id, null, e.to_string()]),
                };
                let _ = proxy.send_event(format!("window.rustDone(...{result})"));
            });
        })
        .with_url("playerium://localhost/index.html")
        .build(&window)?;
    // WebView2 starts loading before its first frame exists. Keep the native
    // surface hidden until the splash is ready, even on a cold browser start.
    let mut maximized = window.is_maximized();
    let mut awaiting_frame = std::env::var_os("PLAYERIUM_SMOKE").is_none();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    event_loop.run(move |event, _, flow| {
        if awaiting_frame && std::time::Instant::now() >= deadline {
            window.set_visible(true);
            awaiting_frame = false;
        }
        *flow = if awaiting_frame {
            ControlFlow::WaitUntil(deadline)
        } else {
            ControlFlow::Wait
        };
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => *flow = ControlFlow::Exit,
            Event::WindowEvent {
                event: WindowEvent::Resized(_),
                ..
            } => {
                if maximized == window.is_maximized() { return; }
                maximized = window.is_maximized();
                let _ = view.evaluate_script(&format!(
                    "window.playeriumFrameState?.({})",
                    window.is_maximized()
                ));
            }
            Event::UserEvent(js) if js.starts_with("frame:") => {
                use ResizeDirection::*;
                match &js[6..] {
                    "ready" => {
                        if awaiting_frame {
                            awaiting_frame = false;
                            window.set_visible(true);
                        }
                    }
                    "close" => *flow = ControlFlow::Exit,
                    "minimize" => window.set_minimized(true),
                    "maximize" => window.set_maximized(!window.is_maximized()),
                    "drag" => {
                        let _ = window.drag_window();
                    }
                    "state" => {
                        let _ = view.evaluate_script(&format!(
                            "window.playeriumFrameState?.({})",
                            window.is_maximized()
                        ));
                    }
                    edge if !window.is_maximized() => {
                        let direction = match edge {
                            "n" => North,
                            "s" => South,
                            "w" => West,
                            "e" => East,
                            "nw" => NorthWest,
                            "ne" => NorthEast,
                            "sw" => SouthWest,
                            "se" => SouthEast,
                            _ => return,
                        };
                        let _ = window.drag_resize_window(direction);
                    }
                    _ => {}
                }
            }
            Event::UserEvent(js) => {
                let _ = view.evaluate_script(&js);
            }
            _ => {}
        }
    })
}
