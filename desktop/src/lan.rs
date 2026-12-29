use super::*;
use mdns_sd::{ServiceDaemon, ServiceInfo};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{Seek, SeekFrom},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};
use tiny_http::{Request, Response, Server, SslConfig};

pub fn port() -> u16 {
    // Let an isolated smoke profile run beside an installed player.
    if std::env::var_os("PLAYERIUM_SMOKE").is_some()
        && std::env::var_os("PLAYERIUM_LAN_TEST").is_some() { 49736 } else { 48736 }
}
const BLOCK: u64 = 4 * 1024 * 1024;
const MAX_EXCHANGE: u64 = 64 * 1024 * 1024;
pub fn digest(data: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub fn hash(p: &Path) -> Result<String> {
    let mut h = Sha256::new();
    std::io::copy(&mut fs::File::open(p)?, &mut h)?;
    Ok(format!("{:x}", h.finalize()))
}
fn valid(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn ips() -> Vec<String> {
    let mut list: Vec<String> = local_ip_address::list_afinet_netifas()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(_, a)| match a {
            std::net::IpAddr::V4(v) if v.is_private() => Some(v.to_string()),
            _ => None,
        })
        .collect();
    list.sort_by_key(|ip| {
        if ip.starts_with("192.168.") { 0 }
        else if ip.starts_with("10.") { 1 }
        else { 2 }
    });
    list.dedup();
    list
}
#[derive(Default)]
struct State {
    peers: Value,
    invite: Option<(String, Instant)>,
    out: Value,
    inbox: HashMap<String, Value>,
    files: HashMap<String, PathBuf>,
    need: HashMap<String, u64>,
    online: HashMap<String, Instant>,
}
pub struct Lan {
    pub control: control::Control,
    pub root: PathBuf,
    pin: String,
    state: Mutex<State>,
    server: Mutex<Option<Arc<Server>>>,
    mdns: Mutex<Option<ServiceDaemon>>,
}
impl Lan {
    pub fn authorized(&self, id: &str) -> bool {
        self.state.lock().unwrap().peers[id] == true
    }
    pub fn new(root: PathBuf) -> Result<Arc<Self>> {
        fs::create_dir_all(&root)?;
        let key = root.join("identity.json");
        if !key.exists() {
            let c = rcgen::generate_simple_self_signed(vec!["playerium.local".into()])?;
            save(
                &key,
                &json!({"key":c.key_pair.serialize_pem(),"cert":c.cert.pem(),"pin":digest(c.cert.der())}),
            )?;
        }
        let pin = load(&key)?["pin"].as_str().ok_or("identity")?.to_owned();
        let peers = if root.join("peers.json").exists() {
            load(&root.join("peers.json"))?
        } else {
            json!({})
        };
        Ok(Arc::new(Self {
            control: Default::default(),
            root,
            pin,
            state: Mutex::new(State {
                peers,
                ..Default::default()
            }),
            server: Mutex::new(None),
            mdns: Mutex::new(None),
        }))
    }
    fn listen(self: &Arc<Self>) -> Result<()> {
        let mut slot = self.server.lock().unwrap();
        if slot.is_some() {
            return Ok(());
        }
        let v = load(&self.root.join("identity.json"))?;
        let server = Arc::new(Server::https(
            ("0.0.0.0", port()),
            SslConfig {
                certificate: v["cert"].as_str().ok_or("cert")?.into(),
                private_key: v["key"].as_str().ok_or("key")?.into(),
            },
        )?);
        *slot = Some(server.clone());
        let _ = control::serve(self.clone(), &v);
        if let Ok(d) = ServiceDaemon::new() {
            let name = format!("Playerium-{}", &self.pin[..12]);
            if let Ok(info) = ServiceInfo::new(
                "_playerium._tcp.local.",
                &name,
                &format!("{name}.local."),
                "",
                port(),
                None,
            ) {
                let _ = d.register(info.enable_addr_auto());
            }
            *self.mdns.lock().unwrap() = Some(d);
        }
        let app = self.clone();
        std::thread::spawn(move || {
            let active = Arc::new(AtomicUsize::new(0));
            for mut req in server.incoming_requests() {
                if active.load(Ordering::Relaxed) >= 12 {
                    let _ = req.respond(Response::from_string("busy").with_status_code(503));
                    continue;
                }
                let (app, active) = (app.clone(), active.clone());
                active.fetch_add(1, Ordering::Relaxed);
                std::thread::spawn(move || {
                    let response = match app.handle(&mut req) {
                        Ok(data) => Response::from_data(data),
                        Err((code, msg)) => Response::from_string(msg).with_status_code(code),
                    };
                    let _ = req.respond(response);
                    active.fetch_sub(1, Ordering::Relaxed);
                });
            }
        });
        Ok(())
    }
    pub fn call(self: &Arc<Self>, op: &str, a: &Value) -> Result<Value> {
        let mut s = self.state.lock().unwrap();
        match op {
            "controlStart" => {
                if s.peers.as_object().is_some_and(|p| !p.is_empty()) {
                    self.listen()?;
                }
                Ok(Value::Null)
            }
            "control" => {
                let id = a["id"].as_str().ok_or("id")?;
                if s.peers[id] != true {
                    return Err("auth".into());
                }
                self.control.send(id, &a["data"])
            }
            "status" => {
                let peers = s.peers.as_object().ok_or("peers")?.keys().map(|id| {
                    let recent = s.online.get(id).is_some_and(|t| t.elapsed().as_secs() < 60);
                    json!({"id":id,"online":recent || self.control.connected(id)})
                }).collect::<Vec<_>>();
                Ok(json!(peers))
            }
            "forget" => {
                let id = a["id"].as_str().ok_or("id")?;
                s.peers.as_object_mut().unwrap().remove(id);
                s.inbox.remove(id);
                s.online.remove(id);
                self.control.disconnect(id);
                s.invite = None;
                save(&self.root.join("peers.json"), &s.peers)?;
                Ok(Value::Null)
            }
            "qr" => {
                self.listen()?;
                let secret = digest(rand::random::<[u8; 32]>());
                s.invite = Some((secret.clone(), Instant::now()));
                let addresses = ips();
                let payload = json!({"v":1,"pin":self.pin,"secret":secret,"ips":addresses});
                let qr = qrcode::QrCode::new(payload.to_string())?
                    .render::<qrcode::render::svg::Color>()
                    .min_dimensions(300, 300)
                    .build();
                Ok(
                    json!({"image":format!("data:image/svg+xml;base64,{}",B64.encode(qr)),"ips":addresses}),
                )
            }
            "exchange" => {
                self.listen()?;
                s.out = a["state"].clone();
                s.need = serde_json::from_value(a["need"].clone())?;
                Ok(json!(s.inbox.values().collect::<Vec<_>>()))
            }
            "setNeed" => {
                s.need = serde_json::from_value(a["need"].clone())?;
                Ok(json!(true))
            }
            "pause" => {
                s.out = Value::Null;
                s.need.clear();
                s.inbox.clear();
                Ok(Value::Null)
            }
            "receive" => {
                let h = a["hash"].as_str().ok_or("hash")?;
                if !valid(h) {
                    return Err("hash".into());
                }
                let p = self.root.join(h);
                if a["cover"] == true {
                    if !p.is_file() {
                        return Ok(Value::Null);
                    }
                    return Ok(json!(B64.encode(fs::read(p)?)));
                }
                let ext = a["ext"].as_str().ok_or("ext")?;
                if !audio(ext) {
                    return Err("ext".into());
                }
                let dest = self.root.join(format!("{h}.{ext}"));
                if !dest.exists() {
                    if !p.is_file() {
                        return Ok(Value::Null);
                    }
                    fs::rename(p, &dest)?
                }
                Ok(json!(dest))
            }
            _ => Err("operation".into()),
        }
    }
    pub fn register(&self, p: PathBuf) -> Result<Value> {
        let h = hash(&p)?;
        let n = p.metadata()?.len();
        self.state.lock().unwrap().files.insert(h.clone(), p);
        Ok(json!({"hash":h,"size":n}))
    }
    pub fn register_cached(&self, h: &str, p: PathBuf, expected_size: u64) -> Result<bool> {
        if !valid(h) || !p.is_file() {
            return Ok(false);
        }
        let meta = p.metadata()?;
        if meta.len() != expected_size {
            return Ok(false);
        }
        self.state.lock().unwrap().files.insert(h.to_owned(), p);
        Ok(true)
    }
    fn handle(&self, r: &mut Request) -> std::result::Result<Vec<u8>, (u16, &'static str)> {
        if !matches!(r.remote_addr().map(|a|a.ip()),Some(std::net::IpAddr::V4(v)) if v.is_private()||v.is_loopback())
        {
            return Err((403, "lan"));
        }
        let header = |name: &'static str| {
            r.headers()
                .iter()
                .find(|h| h.field.equiv(name))
                .map(|h| h.value.as_str().to_string())
                .unwrap_or_default()
        };
        let token = header("X-Device");
        if !valid(&token) {
            return Err((401, "token"));
        }
        let id = digest(&token);
        let mut s = self.state.lock().unwrap();
        if r.url() == "/pair"
            && s.invite.as_ref().is_some_and(|(key, t)| {
                *key == header("X-Invite") && t.elapsed() < Duration::from_secs(180)
            })
        {
            s.peers[&id] = json!(true);
            save(&self.root.join("peers.json"), &s.peers).map_err(|_| (500, "save"))?;
            s.invite = None;
        }
        if s.peers[&id] != true {
            return Err((403, "auth"));
        }
        s.online.insert(id.clone(), Instant::now());
        if r.url() != "/pair" && s.out.is_null() {
            return Err((503, "paused"));
        }
        if r.url() == "/pair" {
            return Ok(b"ok".to_vec());
        }
        let url = r.url().to_owned();
        if url == "/exchange" {
            drop(s);
            let mut data = vec![];
            r.as_reader()
                .take(MAX_EXCHANGE + 1)
                .read_to_end(&mut data)
                .map_err(|_| (400, "read"))?;
            if data.len() as u64 > MAX_EXCHANGE {
                return Err((413, "limit"));
            }
            let v: Value = serde_json::from_slice(&data).map_err(|_| (400, "json"))?;
            let mut s = self.state.lock().unwrap();
            if s.peers[&id] != true {
                return Err((403, "auth"));
            }
            s.inbox.insert(id, v);
            return serde_json::to_vec(&json!({"state":s.out,"need":s.need}))
                .map_err(|_| (500, "encode"));
        }
        let mut parts = url.trim_start_matches('/').split('/');
        let op = parts.next().unwrap();
        let h = parts.next().ok_or((400, "hash"))?;
        if !valid(h) {
            return Err((400, "hash"));
        }
        let offset = parts.next().unwrap_or("0").parse::<u64>().map_err(|_| (400, "offset"))?;
        if op == "get" {
            let shared = s.out["tracks"].as_object().is_some_and(|tracks| {
                tracks.contains_key(h) || tracks.values().any(|t| t["cover"]["value"]["hash"] == h)
            });
            let artwork = s.out["images"]
                .as_object()
                .is_some_and(|images| images.values().any(|entry| entry["value"]["hash"] == h));
            if !shared && !artwork {
                return Err((404, "not shared"));
            }
            let path = s.files.get(h).cloned().ok_or((404, "missing"))?;
            drop(s);
            let mut f = fs::File::open(path).map_err(|_| (404, "missing"))?;
            f.seek(SeekFrom::Start(offset)).map_err(|_| (400, "seek"))?;
            let mut data = vec![];
            f.take(BLOCK).read_to_end(&mut data).map_err(|_| (500, "read"))?;
            return Ok(data);
        }
        let size = *s.need.get(h).ok_or((404, "not requested"))?;
        let p = self.root.join(format!("{h}.part"));
        let len = p.metadata().map(|m| m.len()).unwrap_or(0);
        if op == "offset" {
            return Ok(if self.root.join(h).exists() {
                size
            } else {
                len
            }
            .to_string()
            .into_bytes());
        }
        if op != "put"
            || len != offset
            || size > 4_294_967_296
            || size <= len
            || fs2::available_space(&self.root).map_err(|_| (500, "space"))? < size - len + 16777216
        {
            return Err((409, "range"));
        }
        drop(s);
        let mut data = vec![];
        r.as_reader()
            .take(BLOCK + 1)
            .read_to_end(&mut data)
            .map_err(|_| (400, "read"))?;
        let received = data.len() as u64;
        if received == 0 || received > BLOCK || received > size - len {
            return Err((400, "block"));
        }
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&p)
            .map_err(|_| (500, "write"))?
            .write_all(&data)
            .map_err(|_| (500, "write"))?;
        if len + received == size {
            if hash(&p).map_err(|_| (500, "hash"))? != h {
                let _ = fs::remove_file(p);
                return Err((422, "checksum"));
            }
            fs::rename(p, self.root.join(h)).map_err(|_| (500, "rename"))?;
        }
        Ok(b"ok".to_vec())
    }
}
