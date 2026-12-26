use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tempfile::NamedTempFile;

const MAX_SOURCE: usize = 8 * 1024 * 1024;
const MAX_ASSET: usize = 64 * 1024 * 1024;
const MAX_NODES: usize = 50_000;
const IGNORED: &[&str] = &[".git", ".svn", ".hg", ".dev-rust", "node_modules", "target"];

#[derive(Serialize, Debug)]
pub struct Node {
    pub name: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub children: Option<Vec<Node>>,
}

// A prefix declared by multiple mods is ambiguous. Never guess a write target.
type Prefixes = HashMap<String, Option<String>>;

pub struct Project {
    root: PathBuf,
    prefixes: Mutex<Option<Prefixes>>,
    saving: Mutex<()>,
}

fn linked(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 != 0 // FILE_ATTRIBUTE_REPARSE_POINT includes junctions
    }
    #[cfg(not(windows))]
    {
        meta.is_symlink()
    }
}

fn valid_part(part: &str) -> bool {
    if part.is_empty()
        || part.ends_with(['.', ' '])
        || part.contains(['<', '>', ':', '"', '/', '\\', '|', '?', '*'])
        || part.chars().any(|c| c.is_ascii_control())
        || part.encode_utf16().count() > 255
        || IGNORED.iter().any(|s| part.eq_ignore_ascii_case(s))
    {
        return false;
    }
    // Windows devices remain reserved even with an extension, e.g. NUL.png.
    let base = part
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_uppercase();
    if matches!(
        base.as_str(),
        "CON" | "CONIN$" | "CONOUT$" | "PRN" | "AUX" | "NUL" | "CLOCK$"
    ) {
        return false;
    }
    !matches!(
        base.strip_prefix("COM")
            .or_else(|| base.strip_prefix("LPT")),
        Some("0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
    )
}

fn read_limited(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|e| format!("无法打开文件 · {e}"))?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("读取失败 · {e}"))?;
    if bytes.len() > limit {
        return Err(format!("文件超过 {} MiB 限制", limit / 1024 / 1024));
    }
    Ok(bytes)
}

#[derive(Default)]
struct Scan {
    count: usize,
    prefixes: Prefixes,
}

impl Scan {
    fn add_prefix(&mut self, file: &Path, parent: &str) {
        let Ok(bytes) = read_limited(file, 512) else {
            return;
        };
        let Ok(text) = String::from_utf8(bytes) else {
            return;
        };
        let prefix = text
            .trim_start_matches('\u{feff}')
            .trim()
            .replace('\\', "/")
            .to_ascii_lowercase();
        if prefix.split('/').all(valid_part) {
            self.prefixes
                .entry(prefix)
                .and_modify(|p| *p = None)
                .or_insert_with(|| Some(parent.to_owned()));
        }
    }

    fn list(&mut self, dir: &Path, parent: &str, depth: usize) -> Result<Vec<Node>, String> {
        if depth > 48 {
            return Err("目录超过 48 层，请直接打开模组子目录".into());
        }
        let entries = fs::read_dir(dir).map_err(|e| format!("无法读取目录 {parent} · {e}"))?;
        let mut nodes = Vec::new();
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !valid_part(&name) {
                continue;
            }
            let Ok(meta) = entry.metadata() else { continue };
            if linked(&meta) || !(meta.is_dir() || meta.is_file()) {
                continue;
            }
            self.count += 1;
            if self.count > MAX_NODES {
                return Err("文件和目录超过 50,000 个，请直接打开模组子目录".into());
            }
            let path = if parent.is_empty() {
                name.clone()
            } else {
                format!("{parent}/{name}")
            };
            let children = if meta.is_dir() {
                Some(self.list(&entry.path(), &path, depth + 1)?)
            } else {
                if name.eq_ignore_ascii_case("$PBOPREFIX$") {
                    self.add_prefix(&entry.path(), parent);
                }
                None
            };
            nodes.push(Node {
                name,
                path,
                children,
            });
        }
        nodes.sort_by_cached_key(|node| (node.children.is_none(), node.name.to_lowercase()));
        Ok(nodes)
    }
}

impl Project {
    pub fn open(root: &Path) -> Result<Self, String> {
        let root = root
            .canonicalize()
            .map_err(|e| format!("无法打开项目 · {e}"))?;
        if !root.is_dir() {
            return Err("请选择模组所在的文件夹".into());
        }
        Ok(Self {
            root,
            prefixes: Mutex::new(None),
            saving: Mutex::new(()),
        })
    }

    pub fn name(&self) -> String {
        self.root
            .file_name()
            .unwrap_or(self.root.as_os_str())
            .to_string_lossy()
            .into_owned()
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn tree(&self) -> Result<Vec<Node>, String> {
        let mut scan = Scan::default();
        let nodes = scan.list(&self.root, "", 0)?;
        *self.prefixes.lock().map_err(|_| "目录索引不可用")? = Some(scan.prefixes);
        Ok(nodes)
    }

    // Validate every component before accessing it. Checking only the final
    // canonical path would also accept a link redirecting to another mod file.
    fn local_path(&self, path: &str) -> Result<Option<PathBuf>, String> {
        if path.len() > 32768 || (!path.is_empty() && !path.split('/').all(valid_part)) {
            return Err("无效的项目相对路径".into());
        }
        let mut file = self.root.clone();
        for part in path.split_terminator('/') {
            file.push(part);
            match fs::symlink_metadata(&file) {
                Ok(meta) if linked(&meta) => return Err("无法通过链接访问文件".into()),
                Ok(_) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(e) => return Err(format!("无法访问 {path} · {e}")),
            }
        }
        let file = file
            .canonicalize()
            .map_err(|e| format!("无法定位文件 · {e}"))?;
        if !file.starts_with(&self.root) {
            return Err("路径超出项目范围".into());
        }
        Ok(Some(file))
    }

    fn local_file(&self, path: &str) -> Result<Option<PathBuf>, String> {
        match self.local_path(path)? {
            Some(file) if !file.is_file() => Err("请选择项目内的文件".into()),
            file => Ok(file),
        }
    }

    fn resolve(&self, path: &str) -> Result<PathBuf, String> {
        if let Some(file) = self.local_file(path)? {
            return Ok(file);
        }
        if self
            .prefixes
            .lock()
            .map_err(|_| "目录索引不可用")?
            .is_none()
        {
            self.tree()?;
        }
        let index = self.prefixes.lock().map_err(|_| "目录索引不可用")?;
        let lower_path = path.to_ascii_lowercase();
        // Longest PBO prefix wins. The physical path has priority above.
        for (i, _) in path.rmatch_indices('/') {
            let Some(folder) = index.as_ref().and_then(|map| map.get(&lower_path[..i])) else {
                continue;
            };
            let folder = folder
                .as_ref()
                .ok_or("多个模组使用相同的 PBO 前缀，请打开单个模组")?;
            let rel = if folder.is_empty() {
                path[i + 1..].to_owned()
            } else {
                format!("{folder}{}", &path[i..])
            };
            if let Some(file) = self.local_file(&rel)? {
                return Ok(file);
            }
            break;
        }
        Err(format!("找不到文件 {path}"))
    }

    pub fn read(&self, path: &str) -> Result<Vec<u8>, String> {
        read_limited(&self.resolve(path)?, MAX_ASSET)
    }

    /// Publish converted PAA bytes to a real tree folder, never a PBO alias.
    pub fn create_paa(
        &self,
        dir: &str,
        original_name: &str,
        data: &[u8],
    ) -> Result<String, String> {
        let (stem, ext) = original_name.rsplit_once('.').ok_or("请选择 PNG 图片")?;
        if !ext.eq_ignore_ascii_case("png")
            || !valid_part(original_name)
            || stem.is_empty()
            || stem.ends_with(['.', ' '])
        {
            return Err("请使用有效的 PNG 文件名".into());
        }
        if data.is_empty() || data.len() > MAX_ASSET {
            return Err("PAA 数据为空或超过 64 MiB 限制".into());
        }
        let folder = self
            .local_path(dir)?
            .filter(|p| p.is_dir())
            .ok_or("请选择项目中的现有文件夹")?;
        let fail = |e: io::Error| format!("无法保存 PAA 贴图 · {e}");
        let mut temp = NamedTempFile::new_in(&folder).map_err(fail)?;
        temp.write_all(data).map_err(fail)?;
        temp.as_file().sync_all().map_err(fail)?;

        for n in 1..=MAX_NODES {
            let name = if n == 1 {
                format!("{stem}.paa")
            } else {
                format!("{stem}_{n}.paa")
            };
            if !valid_part(&name) {
                return Err("贴图文件名过长，请缩短 PNG 文件名".into());
            }
            let target = folder.join(&name);
            if target.symlink_metadata().is_ok() {
                continue;
            }
            if self.local_path(dir)?.as_ref() != Some(&folder) {
                return Err("目标文件夹已变更，请重新选择".into());
            }
            // Another import may have claimed the same name since the check.
            match temp.persist_noclobber(target) {
                Ok(_) => {
                    return Ok(if dir.is_empty() {
                        name
                    } else {
                        format!("{dir}/{name}")
                    })
                }
                Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => temp = e.file,
                Err(e) => return Err(fail(e.error)),
            }
        }
        Err("同名贴图过多，请重命名 PNG 文件".into())
    }

    fn editable(&self, path: &str) -> Result<PathBuf, String> {
        let file = self.resolve(path)?;
        let ext = file
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        if !matches!(ext.to_ascii_lowercase().as_str(), "html" | "htm" | "css") {
            return Err("仅支持编辑 HTML 和 CSS 文件".into());
        }
        Ok(file)
    }

    pub fn source(&self, path: &str) -> Result<String, String> {
        String::from_utf8(read_limited(&self.editable(path)?, MAX_SOURCE)?)
            .map_err(|_| "源文件必须使用 UTF-8 编码".into())
    }

    pub fn save(&self, path: &str, expected: &str, content: &str) -> Result<(), String> {
        let _guard = self.saving.lock().map_err(|_| "保存暂不可用")?;
        let file = self.editable(path)?;
        let bom = if expected.starts_with('\u{feff}') && !content.starts_with('\u{feff}') {
            "\u{feff}"
        } else {
            ""
        };
        if content.len() + bom.len() > MAX_SOURCE {
            return Err("源文件超过 8 MiB 限制".into());
        }
        let write_error = |e: io::Error| format!("保存 {path} 失败 · {e}");
        let perms = file.metadata().map_err(write_error)?.permissions();
        if perms.readonly() {
            return Err("文件为只读，无法保存".into());
        }
        let mut temp =
            NamedTempFile::new_in(file.parent().ok_or("无效路径")?).map_err(write_error)?;
        temp.write_all(bom.as_bytes()).map_err(write_error)?;
        temp.write_all(content.as_bytes()).map_err(write_error)?;
        temp.as_file().set_permissions(perms).map_err(write_error)?;
        temp.as_file().sync_all().map_err(write_error)?;
        if self.editable(path)? != file || read_limited(&file, MAX_SOURCE)? != expected.as_bytes() {
            return Err("文件已在其他位置修改，请刷新预览后重试".into());
        }
        temp.persist(file).map_err(|e| write_error(e.error))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn tree_is_relative_sorted_and_skips_generated_directories() {
        let dir = tempdir().unwrap();
        for folder in ["gui", "assets", ".git", "node_modules", "target"] {
            fs::create_dir(dir.path().join(folder)).unwrap();
        }
        fs::write(dir.path().join("gui/首页.html"), "首页").unwrap();
        fs::write(dir.path().join("config.cpp"), "").unwrap();
        let project = Project::open(dir.path()).unwrap();
        assert_eq!(project.root(), dir.path().canonicalize().unwrap());
        assert_eq!(
            project.name(),
            dir.path().file_name().unwrap().to_string_lossy()
        );
        let tree = serde_json::to_value(project.tree().unwrap()).unwrap();
        assert_eq!(tree.as_array().unwrap().len(), 3);
        assert_eq!(tree[0]["name"], "assets");
        assert_eq!(tree[1]["children"][0]["path"], "gui/首页.html");
        assert!(tree[2].get("children").is_none());
    }

    #[test]
    fn save_preserves_bom_and_rejects_stale_edits() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("首页.HTML");
        let original = "\u{feff}<h1>初始值</h1>\r\n";
        let updated = "<h1>新值</h1>\r\n";
        fs::write(&file, original).unwrap();
        let project = Project::open(dir.path()).unwrap();
        assert_eq!(project.source("首页.HTML").unwrap(), original);
        project.save("首页.HTML", original, updated).unwrap();
        assert!(project.save("首页.HTML", original, "过期").is_err());
        assert_eq!(
            fs::read_to_string(&file).unwrap(),
            format!("\u{feff}{updated}")
        );
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn rejects_unsafe_paths_and_uneditable_files() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("config.cpp"), "original").unwrap();
        fs::write(dir.path().join("invalid.css"), [0xff]).unwrap();
        let project = Project::open(dir.path()).unwrap();
        for path in [
            "",
            "../config.cpp",
            "./config.cpp",
            "/config.cpp",
            "C:/config.cpp",
            "config.cpp:ads",
            r"..\config.cpp",
            ".git/config",
            "target/index.html",
        ] {
            assert!(project.read(path).is_err(), "{path}");
        }
        assert!(project.save("config.cpp", "original", "changed").is_err());
        assert!(project.source("invalid.css").is_err());
        assert_eq!(project.read("config.cpp").unwrap(), b"original");
    }

    #[test]
    fn imports_paa_to_root_or_folder_and_preserves_existing_files() {
        let dir = tempdir().unwrap();
        let folder = dir.path().join("gui/images");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("松木.v1.PNG"), b"original").unwrap();
        let project = Project::open(dir.path()).unwrap();
        let root = project.create_paa("", "wood.png", b"root").unwrap();
        assert_eq!(root, "wood.paa");
        assert_eq!(project.read(&root).unwrap(), b"root");
        for (name, contents) in [
            ("松木.v1.paa", "first"),
            ("松木.v1_2.paa", "second"),
            ("松木.v1_3.paa", "third"),
        ] {
            let path = project
                .create_paa("gui/images", "松木.v1.PNG", contents.as_bytes())
                .unwrap();
            assert_eq!(path, format!("gui/images/{name}"));
        }
        assert_eq!(fs::read(folder.join("松木.v1.PNG")).unwrap(), b"original");
        assert_eq!(fs::read(folder.join("松木.v1.paa")).unwrap(), b"first");
        assert_eq!(fs::read(folder.join("松木.v1_2.paa")).unwrap(), b"second");
        assert_eq!(fs::read(folder.join("松木.v1_3.paa")).unwrap(), b"third");
        assert_eq!(folder.read_dir().unwrap().count(), 4);
    }

    #[test]
    fn rejects_invalid_import_names_and_paths() {
        let dir = tempdir().unwrap();
        let project = Project::open(dir.path()).unwrap();
        for name in [
            "asset.jpg",
            "asset.png.exe",
            "asset",
            ".png",
            " .png",
            "a?.png",
            "a<.png",
            "../a.png",
            "dir/a.png",
            r"dir\a.png",
            "C:a.png",
            "nul.png",
            "CON .png",
            "LPT3.png",
            "com¹.icon.png",
            "CONOUT$.PNG",
            "AUX.png",
            "t\n.png",
            "a.png ",
        ] {
            assert!(
                project.create_paa("", name, b"texture").is_err(),
                "{name:?}"
            );
        }
        for folder in [
            "..", ".", "missing", "/gui", "gui/..", "C:/gui", "AUX", ".git",
        ] {
            assert!(
                project.create_paa(folder, "a.png", b"texture").is_err(),
                "{folder}"
            );
        }
        assert!(project.create_paa("", "a.png", b"").is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }

    #[test]
    fn resolves_virtual_prefixes_but_refuses_ambiguous_writes() {
        let dir = tempdir().unwrap();
        let project = Project::open(dir.path()).unwrap();
        let create_mod = |name: &str| {
            let folder = dir.path().join(name);
            fs::create_dir(&folder).unwrap();
            fs::write(folder.join("$PBOPREFIX$"), "\u{feff}Demo\\Shop\r\n").unwrap();
            fs::write(folder.join("theme.css"), "a{}").unwrap();
        };
        create_mod("shop-one");
        let path = "demo/shop/theme.css";
        assert_eq!(project.source(path).unwrap(), "a{}");
        project.save(path, "a{}", "b{}").unwrap();
        assert_eq!(project.source("shop-one/theme.css").unwrap(), "b{}");
        create_mod("shop-two");
        project.tree().unwrap();
        assert!(project.save(path, "b{}", "c{}").is_err());
    }

    #[test]
    #[cfg(any(windows, unix))]
    fn does_not_follow_directory_links() {
        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("index.htm"), "private").unwrap();
        let link = dir.path().join("link");
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), &link).unwrap();
        #[cfg(windows)]
        if let Err(error) = std::os::windows::fs::symlink_dir(outside.path(), &link) {
            if error.raw_os_error() == Some(1314) {
                return; // Windows without symlink privilege or Developer Mode
            }
            panic!("{error}");
        }
        let project = Project::open(dir.path()).unwrap();
        assert!(project.tree().unwrap().is_empty());
        assert!(project.read("link/index.htm").is_err());
        assert!(project.create_paa("link", "a.png", b"texture").is_err());
        assert!(!outside.path().join("a.paa").exists());
        assert!(project
            .save("link/index.htm", "private", "changed")
            .is_err());
        assert_eq!(
            fs::read_to_string(outside.path().join("index.htm")).unwrap(),
            "private"
        );
    }
}
