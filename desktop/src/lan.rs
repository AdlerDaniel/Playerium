use super::*;
use mdns_sd::{ServiceDaemon, ServiceInfo};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io::{Seek, SeekFrom},
    time::{Duration, Instant},
};
use tiny_http::{Request, Response, Server, SslConfig};

pub fn port() -> u16 {
    // Let an isolated smoke profile run beside an installed player.
    if std::env::var_os("PLAYERIUM_SMOKE").is_some()
        && std::env::var_os("PLAYERIUM_LAN_TEST").is_some() { 49736 } else { 48736 }
}
const BLOCK: u64 = 1024 * 1024;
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
    local_ip_address::list_afinet_netifas()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(_, a)| match a {
            std::net::IpAddr::V4(v) if v.is_private() => Some(v.to_string()),
            _ => None,
        })
        .collect()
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
            for mut req in server.incoming_requests() {
                let r = app.handle(&mut req);
                let _ = req.respond(match r {
                    Ok(data) => Response::from_data(data),
                    Err(_) => Response::from_data(vec![]).with_status_code(403),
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
    fn handle(&self, r: &mut Request) -> Result<Vec<u8>> {
        if !matches!(r.remote_addr().map(|a|a.ip()),Some(std::net::IpAddr::V4(v)) if v.is_private()||v.is_loopback())
        {
            return Err("lan".into());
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
            return Err("token".into());
        }
        let id = digest(&token);
        let mut s = self.state.lock().unwrap();
        if r.url() == "/pair"
            && s.invite.as_ref().is_some_and(|(key, t)| {
                *key == header("X-Invite") && t.elapsed() < Duration::from_secs(180)
            })
        {
            s.peers[&id] = json!(true);
            save(&self.root.join("peers.json"), &s.peers)?;
            s.invite = None;
        }
        if s.peers[&id] != true {
            return Err("auth".into());
        }
        if r.url() != "/pair" && s.out.is_null() {
            return Err("paused".into());
        }
        s.online.insert(id.clone(), Instant::now());
        if r.url() == "/pair" {
            return Ok(b"ok".to_vec());
        }
        let url = r.url().to_owned();
        if url == "/exchange" {
            drop(s);
            let mut data = vec![];
            r.as_reader().take(16777217).read_to_end(&mut data)?;
            if data.len() > 16777216 {
                return Err("limit".into());
            }
            let v: Value = serde_json::from_slice(&data)?;
            let mut s = self.state.lock().unwrap();
            if s.peers[&id] != true {
                return Err("auth".into());
            }
            s.inbox.insert(id, v);
            return Ok(serde_json::to_vec(&json!({"state":s.out,"need":s.need}))?);
        }
        let mut parts = url.trim_start_matches('/').split('/');
        let op = parts.next().unwrap();
        let h = parts.next().ok_or("hash")?;
        if !valid(h) {
            return Err("hash".into());
        }
        let offset = parts.next().unwrap_or("0").parse::<u64>()?;
        if op == "get" {
            let shared = s.out["tracks"].as_object().is_some_and(|tracks| {
                tracks.contains_key(h) || tracks.values().any(|t| t["cover"]["value"]["hash"] == h)
            });
            let artwork = s.out["images"]
                .as_object()
                .is_some_and(|images| images.values().any(|entry| entry["value"]["hash"] == h));
            if !shared && !artwork {
                return Err("not shared".into());
            }
            let mut f = fs::File::open(s.files.get(h).ok_or("missing")?)?;
            drop(s);
            f.seek(SeekFrom::Start(offset))?;
            let mut data = vec![];
            f.take(BLOCK).read_to_end(&mut data)?;
            return Ok(data);
        }
        let size = *s.need.get(h).ok_or("not requested")?;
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
            || fs2::available_space(&self.root)? < size - len + 16777216
        {
            return Err("range".into());
        }
        drop(s);
        let mut data = vec![];
        r.as_reader().take(BLOCK + 1).read_to_end(&mut data)?;
        if data.len() as u64 != (size - len).min(BLOCK) {
            return Err("block".into());
        }
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&p)?
            .write_all(&data)?;
        if len + data.len() as u64 == size {
            if hash(&p)? != h {
                fs::remove_file(p)?;
                return Err("checksum".into());
            }
            fs::rename(p, self.root.join(h))?;
        }
        Ok(b"ok".to_vec())
    }
}
