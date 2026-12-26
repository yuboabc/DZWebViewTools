use crate::{encode, paa, project::Project};
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU8, Ordering};
use std::{
    collections::{HashMap, VecDeque},
    io::Read,
    sync::{Arc, Mutex},
    thread,
    time::Instant,
};
use tiny_http::{Header, Method, Request, Response, Server};

const UI: &str = "/_dz/";
const VIEW_CSP: &str = "sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline' http: https:; img-src http: https: data:; font-src http: https: data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const UI_CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

fn secret() -> String {
    let mut bytes = [0; 24];
    getrandom::fill(&mut bytes).expect("系统随机数不可用");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

// Source snapshots are the actual bytes served to the renderer. A subsequent
// editor save checks the on-disk text against that snapshot before replacing it.
#[derive(Default)]
struct Page {
    id: String,
    compat: bool,
    sources: HashMap<String, String>,
    requests: VecDeque<Value>,
    seq: usize,
}

struct Workspace {
    project: Project,
    page: Page,
    progress: Arc<AtomicU8>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Params {
    page: String,
    compat: bool,
    path: String,
    expected: String,
    content: Option<String>,
    since: usize,
}

impl Workspace {
    fn info(&self) -> Result<Value, String> {
        Ok(
            json!({"name":self.project.name(), "root":self.project.root().to_string_lossy().trim_start_matches(r"\\?\"), "tree":self.project.tree()?}),
        )
    }

    fn source(&mut self, path: &str) -> Result<String, String> {
        if let Some(old) = self.page.sources.get(path) {
            return Ok(old.clone());
        }
        let data = self.project.source(path)?;
        if self.page.sources.values().map(String::len).sum::<usize>() + data.len()
            > 64 * 1024 * 1024
        {
            return Err("本页源码超过 64 MiB".into());
        }
        self.page.sources.insert(path.into(), data.clone());
        Ok(data)
    }

    fn api(&mut self, action: &str, p: Params) -> Result<Value, String> {
        match action {
            "progress" => Ok(json!(self.progress.load(Ordering::Relaxed).min(100))),
            "tree" => self.info(),
            "preview" => {
                if !html(&p.path) {
                    return Err("请选择 HTML 文件".into());
                }
                let source = self.project.source(&p.path)?;
                let id = secret();
                self.page = Page {
                    id: id.clone(),
                    compat: p.compat,
                    ..Page::default()
                };
                self.page.sources.insert(p.path, source.clone());
                Ok(json!({"page":id,"source":source}))
            }
            _ if p.page.is_empty() || self.page.id != p.page => {
                Err("页面已切换，请刷新后重试".into())
            }
            "source" => Ok(json!(self.source(&p.path)?)),
            "data" => {
                if !matches!(extension(&p.path).as_str(), "json" | "c") {
                    return Err("无法读取页面数据".into());
                }
                let data = self.project.read(&p.path)?;
                Ok(json!(String::from_utf8(data)
                    .map_err(|_| "数据文件需要 UTF-8 编码")?
                    .trim_start_matches('\u{feff}')))
            }
            "save" => {
                let content = p.content.ok_or("缺少保存内容")?;
                self.project.save(&p.path, &p.expected, &content)?;
                if let Some(source) = self.page.sources.get_mut(&p.path) {
                    *source = content;
                }
                Ok(json!(true))
            }
            "network" => Ok(Value::Array(
                self.page
                    .requests
                    .iter()
                    .filter(|r| r["id"].as_u64().unwrap_or(0) > p.since as u64)
                    .cloned()
                    .collect(),
            )),
            _ => Err("无效操作".into()),
        }
    }

    fn asset(&mut self, path: &str) -> Result<(&'static str, Vec<u8>), String> {
        match extension(path).as_str() {
            "html" | "htm" => Ok(("text/html; charset=utf-8", self.source(path)?.into_bytes())),
            "css" => {
                let mut css = self.source(path)?;
                if self.page.compat {
                    css = image_variables(&css, path, &self.page.id);
                }
                Ok(("text/css; charset=utf-8", css.into_bytes()))
            }
            "paa" => Ok(("image/png", paa::decode(&self.project.read(path)?)?)),
            "jpeg" | "jpg" | "png" | "gif" | "bmp" | "svg" | "webp" | "avif" | "ico" | "woff"
            | "woff2" | "ttf" | "otf" | "json" => Ok((
                mime_guess::from_path(path)
                    .first_raw()
                    .unwrap_or("application/octet-stream"),
                self.project.read(path)?,
            )),
            _ => Err("不支持此资源格式".into()),
        }
    }
}

// A relative URL stored in a custom property belongs to the defining CSS file
// in DZWebView. Resolve simple image variables before the browser first paints.
// The source map and optimistic writer still use the untouched snapshot.
fn image_variables(css: &str, path: &str, page: &str) -> String {
    let mut prefix = format!("/_view/{page}/");
    if let Some((dir, _)) = path.rsplit_once('/') {
        for segment in dir.split('/') {
            prefix.push_str(&utf8_percent_encode(segment, NON_ALPHANUMERIC).to_string());
            prefix.push('/');
        }
    }
    let mut result = String::with_capacity(css.len());
    for part in css.split_inclusive([';', '{', '}']) {
        let insert = part
            .trim_start()
            .strip_prefix("--")
            .and_then(|decl| decl.split_once(':'))
            .filter(|(key, _)| {
                key.trim_end()
                    .chars()
                    .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
            })
            .and_then(|(_, value)| value.trim_start().strip_prefix("url("))
            .map(|s| s.trim_start().trim_start_matches(['"', '\'']))
            .filter(|s| !s.starts_with(['/', '#', '\\', ')']) && !s.contains(':'));
        if let Some(rest) = insert {
            result.push_str(&part[..part.len() - rest.len()]);
            result.push_str(&prefix);
            result.push_str(rest);
        } else {
            result.push_str(part);
        }
    }
    result
}

#[test]
fn variables_use_the_declaring_directory() {
    let css = ":root { --pic: url('../images/a.paa'); --remote: url(https://example.org/test); background: url(x) }";
    let shown = image_variables(css, "shared/css/colors.css", "p");
    assert_eq!(
        shown,
        css.replace("../images", "/_view/p/shared/css/../images")
    );
}

fn extension(path: &str) -> String {
    path.rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default()
}
fn html(path: &str) -> bool {
    matches!(extension(path).as_str(), "html" | "htm")
}

fn header<'a>(req: &'a Request, name: &'static str) -> &'a str {
    req.headers()
        .iter()
        .find(|h| h.field.equiv(name))
        .map(|h| h.value.as_str())
        .unwrap_or("")
}
fn reply(req: Request, status: u16, mime: &str, data: Vec<u8>, csp: &str) {
    let mut res = Response::from_data(data).with_status_code(status);
    for (name, value) in [
        ("Content-Type", mime),
        ("Content-Security-Policy", csp),
        ("Cache-Control", "no-store"),
        ("X-Content-Type-Options", "nosniff"),
        ("Referrer-Policy", "same-origin"),
        ("Cross-Origin-Resource-Policy", "same-origin"),
    ] {
        res.add_header(Header::from_bytes(name, value).unwrap());
    }
    let _ = req.respond(res);
}
fn reject(req: Request) {
    reply(req, 403, "text/plain", Vec::new(), UI_CSP);
}

type State = Arc<Mutex<Workspace>>;

#[cfg(windows)]
fn pick(state: &State) -> Result<Value, String> {
    let initial = state.lock().unwrap().project.root().to_owned();
    let Some(root) = rfd::FileDialog::new()
        .set_title("打开模组项目")
        .set_directory(initial)
        .pick_folder()
    else {
        return Ok(Value::Null);
    };
    let next = Workspace {
        project: Project::open(&root)?,
        page: Page::default(),
        progress: Arc::new(AtomicU8::new(100)),
    };
    let info = next.info()?;
    *state.lock().unwrap() = next;
    Ok(info)
}

#[cfg(not(windows))]
fn pick(_: &State) -> Result<Value, String> {
    Err("请通过启动参数指定项目目录".into())
}

// 100 is idle. Work outside the project mutex so progress reads and the
// preview remain responsive during mip generation and block compression.
fn convert(req: &mut Request, state: &State) -> Result<Value, String> {
    let decode_header = |key| {
        percent_decode_str(header(req, key))
            .decode_utf8()
            .map(|s| s.into_owned())
            .map_err(|_| "文件名编码无效")
    };
    let name = decode_header("X-DZ-Name")?;
    let dir = decode_header("X-DZ-Dir")?;
    let source = decode_header("X-DZ-Source")?;
    if extension(&name) != "png" || (!source.is_empty() && extension(&source) != "png") {
        return Err("仅可转换 PNG 图片".into());
    }
    let progress = state.lock().unwrap().progress.clone();
    progress
        .compare_exchange(100, 0, Ordering::Relaxed, Ordering::Relaxed)
        .map_err(|_| "正在转换其他文件")?;
    let result = (|| {
        const LIMIT: u64 = 64 * 1024 * 1024;
        let bytes = if source.is_empty() {
            let mut data = Vec::new();
            req.as_reader()
                .take(LIMIT + 1)
                .read_to_end(&mut data)
                .map_err(|e| e.to_string())?;
            if data.len() as u64 > LIMIT {
                return Err("PNG 超过 64 MiB".into());
            }
            data
        } else {
            state.lock().unwrap().project.read(&source)?
        };
        let paa = encode::encode(&bytes, |p| progress.store(p.min(99), Ordering::Relaxed))?;
        let ws = state.lock().unwrap();
        if !Arc::ptr_eq(&ws.progress, &progress) {
            return Err("项目已切换，已取消写入".into());
        }
        let path = ws.project.create_paa(&dir, &name, &paa)?;
        Ok(json!({"path":path}))
    })();
    progress.store(100, Ordering::Relaxed);
    result
}

fn command(req: &mut Request, state: &State, action: &str) -> Result<Value, String> {
    if action == "convert" {
        return convert(req, state);
    }
    if action == "open" {
        return pick(state);
    }
    let mut buf = Vec::new();
    req.as_reader()
        .take(48 * 1024 * 1024)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    let p = serde_json::from_slice(&buf).map_err(|_| "参数无效或过大")?;
    state.lock().unwrap().api(action, p)
}

fn handle(mut req: Request, state: &State, host: &str, key: &str) {
    if header(&req, "Host") != host {
        return reject(req);
    }
    let url = req.url().to_owned();
    let (raw, query) = url.split_once('?').unwrap_or((&url, ""));
    if let Some(action) = raw.strip_prefix("/_dz/api/") {
        if req.method() != &Method::Post
            || header(&req, "X-DZ-Session") != key
            || header(&req, "Origin") != format!("http://{host}")
        {
            return reject(req);
        }
        let (status, out) = match command(&mut req, state, action) {
            Ok(value) => (200, value),
            Err(e) => (400, json!({"error":e})),
        };
        return reply(
            req,
            status,
            "application/json",
            out.to_string().into_bytes(),
            UI_CSP,
        );
    }
    if req.method() != &Method::Get {
        return reject(req);
    }
    if let Some(file) = raw.strip_prefix(UI) {
        let (mime, bytes): (&str, &[u8]) = match file {
            "" => (
                "text/html; charset=utf-8",
                include_bytes!("../web/index.html"),
            ),
            "app.js" => ("application/javascript", include_bytes!("../dist/app.js")),
            "app.css" => ("text/css", include_bytes!("../dist/app.css")),
            "inspector.svg" => ("image/svg+xml", include_bytes!("../web/inspector.svg")),
            _ => return reject(req),
        };
        return reply(req, 200, mime, bytes.to_vec(), UI_CSP);
    }
    let start = Instant::now();
    let mut ws = state.lock().unwrap();
    let prefix = format!("/_view/{}/", ws.page.id);
    if ws.page.id.is_empty() || header(&req, "Sec-Fetch-Site") != "same-origin" {
        return reject(req);
    }
    let Some(encoded) = raw.strip_prefix(&prefix).or_else(|| {
        // Root-relative PBO paths have no view prefix. Accept subresources
        // initiated by our preview, never top-level navigations.
        let dest = header(&req, "Sec-Fetch-Dest");
        if matches!(dest, "image" | "style" | "font") && !raw.starts_with("/_view/") {
            raw.strip_prefix('/')
        } else {
            None
        }
    }) else {
        return reject(req);
    };
    let Ok(path) = percent_decode_str(encoded).decode_utf8() else {
        return reject(req);
    };
    let (status, mime, data) = match ws.asset(&path) {
        Ok((mime, data)) => (200, mime, data),
        Err(e) => (404, "text/plain; charset=utf-8", e.into_bytes()),
    };
    let page = &mut ws.page;
    page.seq += 1;
    if page.requests.len() >= 1500 {
        page.requests.pop_front();
    }
    page.requests.push_back(json!({"id":page.seq, "url":if query.is_empty(){path.to_string()}else{format!("{path}?{query}")},
        "status":status, "mime":mime,"size":data.len(),"duration":start.elapsed().as_secs_f64()*1000.0,
        "error":if status!=200{String::from_utf8_lossy(&data).to_string()}else{String::new()}}));
    drop(ws);
    reply(req, status, mime, data, VIEW_CSP);
}

pub fn serve(project: Project) -> Result<String, String> {
    let server = Arc::new(Server::http("127.0.0.1:0").map_err(|e| e.to_string())?);
    let host = server.server_addr().to_string();
    let key = secret();
    let state = Arc::new(Mutex::new(Workspace {
        project,
        page: Page::default(),
        progress: Arc::new(AtomicU8::new(100)),
    }));
    for _ in 0..4 {
        let (server, state, host, key) = (server.clone(), state.clone(), host.clone(), key.clone());
        thread::spawn(move || {
            for req in server.incoming_requests() {
                handle(req, &state, &host, &key)
            }
        });
    }
    Ok(format!("http://{host}{UI}#{key}"))
}
