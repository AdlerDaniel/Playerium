use super::*;
use rustls::{Certificate, PrivateKey, ServerConfig, ServerConnection, StreamOwned};
use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::{Duration, Instant};

type Proxy = tao::event_loop::EventLoopProxy<String>;
type Connections = HashMap<String, (u64, SyncSender<Vec<u8>>)>;
#[derive(Default)]
pub struct Control {
    pub proxy: Mutex<Option<Proxy>>,
    clients: Mutex<Connections>,
}
impl Control {
    pub fn connected(&self, id: &str) -> bool {
        self.clients.lock().unwrap().contains_key(id)
    }
    pub fn send(&self, id: &str, data: &Value) -> Result<Value> {
        let bytes = serde_json::to_vec(data)?;
        if bytes.len() > 1024 * 1024 {
            return Err("queue too large".into());
        }
        let clients = self.clients.lock().unwrap();
        let tx = &clients.get(id).ok_or("offline")?.1;
        tx.try_send(bytes).map_err(|_| "offline")?;
        Ok(json!(true))
    }
    pub fn disconnect(&self, id: &str) {
        self.clients.lock().unwrap().remove(id);
    }
    fn event(&self, id: &str, data: Value) {
        if let Some(proxy) = self.proxy.lock().unwrap().as_ref() {
            let args = json!([id, data]);
            let _ = proxy.send_event(format!("window.playeriumControl?.(...{args})"));
        }
    }
}
pub fn serve(lan: Arc<lan::Lan>, identity: &Value) -> Result<()> {
    let cert = rustls_pemfile::certs(&mut identity["cert"].as_str().ok_or("cert")?.as_bytes())?
        .into_iter()
        .map(Certificate)
        .collect();
    let key =
        rustls_pemfile::pkcs8_private_keys(&mut identity["key"].as_str().ok_or("key")?.as_bytes())?
            .pop()
            .ok_or("key")?;
    let cfg = Arc::new(
        ServerConfig::builder()
            .with_safe_defaults()
            .with_no_client_auth()
            .with_single_cert(cert, PrivateKey(key))?,
    );
    let listener = TcpListener::bind(("0.0.0.0", lan::port() + 1))?;
    std::thread::spawn(move || {
        let active = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        for stream in listener.incoming().flatten() {
            if !matches!(stream.peer_addr().map(|addr|addr.ip()),Ok(std::net::IpAddr::V4(v)) if v.is_private()||v.is_loopback())
            {
                continue;
            }
            use std::sync::atomic::Ordering::Relaxed;
            if active.load(Relaxed) >= 16 {
                continue;
            }
            let (app, config, count) = (lan.clone(), cfg.clone(), active.clone());
            count.fetch_add(1, Relaxed);
            std::thread::spawn(move || {
                let _ = session(app, config, stream);
                count.fetch_sub(1, Relaxed);
            });
        }
    });
    Ok(())
}
fn session(app: Arc<lan::Lan>, cfg: Arc<ServerConfig>, socket: TcpStream) -> Result<()> {
    socket.set_nodelay(true)?;
    socket.set_read_timeout(Some(Duration::from_secs(5)))?;
    socket.set_write_timeout(Some(Duration::from_secs(5)))?;
    let mut tls = StreamOwned::new(ServerConnection::new(cfg)?, socket);
    let mut token = [0; 64];
    tls.read_exact(&mut token)?;
    let id = lan::digest(token);
    if !app.authorized(&id) {
        return Err("auth".into());
    }
    let channel = &app.control;
    let generation = rand::random::<u64>();
    let (tx, rx) = sync_channel(48);
    channel
        .clients
        .lock()
        .unwrap()
        .insert(id.clone(), (generation, tx));
    channel.event(&id, json!({"type":"connected"}));
    let result = (|| -> Result<()> {
        tls.sock.set_read_timeout(Some(Duration::from_millis(12)))?;
        let mut buf = [0; 16384];
        let mut frame = Vec::new();
        let mut last = Instant::now();
        let mut next_ping = last;
        loop {
            if last.elapsed() > Duration::from_secs(25) || !app.authorized(&id) {
                break;
            }
            // Independent of the renderer, library transfers and automatic sync.
            if Instant::now() >= next_ping {
                tls.write_all(b"{\"type\":\"ping\"}\n")?;
                tls.flush()?;
                next_ping = Instant::now() + Duration::from_secs(6);
            }
            loop {
                match rx.try_recv() {
                    Ok(bytes) => {
                        tls.write_all(&bytes)?;
                        tls.write_all(b"\n")?;
                        tls.flush()?;
                    }
                    Err(std::sync::mpsc::TryRecvError::Disconnected) => return Ok(()),
                    Err(_) => break,
                }
            }
            let n = match tls.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) =>
                {
                    continue
                }
                Err(e) => return Err(e.into()),
            };
            for byte in &buf[..n] {
                if *byte == 10 {
                    let msg: Value = serde_json::from_slice(&frame)?;
                    frame.clear();
                    last = Instant::now();
                    if msg["type"] != "pong" && msg["type"] != "connected" && msg["type"] != "disconnected" {
                        channel.event(&id, msg);
                    }
                } else if frame.len() < 1024 * 1024 {
                    frame.push(*byte)
                } else {
                    return Err("frame".into());
                }
            }
        }
        Ok(())
    })();
    let mut clients = channel.clients.lock().unwrap();
    if clients.get(&id).map(|p| p.0) == Some(generation) {
        clients.remove(&id);
        channel.event(&id, json!({"type":"disconnected"}));
    }
    result
}
