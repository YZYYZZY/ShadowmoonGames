//! Shadowmoon Games
//!
//! 扫描本机已安装的游戏，不用登录任何平台账号。
//!
//! 数据全部来自本地文件：
//!   Steam → 注册表里的 SteamPath + libraryfolders.vdf + appmanifest_*.acf
//!   Epic  → LauncherInstalled.dat
//!
//! 为什么不调平台 API：那需要登录、需要 token，而且会知道你在玩什么。
//! 本地文件里已经有足够信息了，多一步联网都是多余的。

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;

/* ---------------- 数据结构 ---------------- */

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    /// 唯一键：source:appid
    pub id: String,
    pub name: String,
    /// steam / epic / manual
    pub source: String,
    /// 安装目录（可能为空，比如只有快捷方式）
    pub path: String,
    /// 封面 URL（Steam 有公开 CDN，Epic 没有）
    pub cover: String,
    /// 占用字节
    pub size: u64,
    /// 最后游玩时间（毫秒），0 表示未知
    pub last_played: u64,
    /// Steam appid 或 Epic AppName
    pub appid: String,
    /// 可执行文件（manual 用）
    pub exe: String,
}

/* ---------------- 简易 VDF 解析 ---------------- */

/// 从 VDF 文本里取 `"key"  "value"` 的 value。
/// 不写完整 parser —— 我们只需要几个固定字段，多余的能力等于多余的 bug。
fn vdf_value(text: &str, key: &str) -> Option<String> {
    let needle = format!("\"{}\"", key);
    let mut start = 0usize;

    while let Some(pos) = text[start..].find(&needle) {
        let after = start + pos + needle.len();
        let rest = &text[after..];

        // 跳过空白（含换行和 tab）
        let trimmed = rest.trim_start();
        if let Some(stripped) = trimmed.strip_prefix('"') {
            if let Some(end) = stripped.find('"') {
                let v = &stripped[..end];
                if !v.is_empty() {
                    return Some(v.to_string());
                }
            }
        }
        start = after;
    }
    None
}

/// 取所有同名 key 的取值（libraryfolders.vdf 里有多个 "path"）
fn vdf_values(text: &str, key: &str) -> Vec<String> {
    let needle = format!("\"{}\"", key);
    let mut out = Vec::new();
    let mut start = 0usize;

    while let Some(pos) = text[start..].find(&needle) {
        let after = start + pos + needle.len();
        let rest = text[after..].trim_start();
        if let Some(stripped) = rest.strip_prefix('"') {
            if let Some(end) = stripped.find('"') {
                let v = &stripped[..end];
                if !v.is_empty() {
                    out.push(v.to_string());
                }
            }
        }
        start = after;
    }
    out
}

/* ---------------- Steam ---------------- */

fn steam_root() -> Option<PathBuf> {
    // 优先注册表（用户可能装在非默认位置）
    if let Ok(hkcu) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey("Software\\Valve\\Steam")
    {
        if let Ok(p) = hkcu.get_value::<String, _>("SteamPath") {
            let path = PathBuf::from(p.replace('/', "\\"));
            if path.exists() {
                return Some(path);
            }
        }
    }

    for guess in [
        "C:\\Program Files (x86)\\Steam",
        "C:\\Program Files\\Steam",
        "D:\\Steam",
    ] {
        let p = PathBuf::from(guess);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

/// 所有 Steam 库根目录（含主库和额外挂载的盘）
fn steam_libraries(root: &Path) -> Vec<PathBuf> {
    let mut libs = vec![root.to_path_buf()];
    let vdf = root.join("steamapps").join("libraryfolders.vdf");

    if let Ok(text) = std::fs::read_to_string(&vdf) {
        for p in vdf_values(&text, "path") {
            let pb = PathBuf::from(p.replace("\\\\", "\\"));
            if pb.exists() && !libs.iter().any(|x| x == &pb) {
                libs.push(pb);
            }
        }
    }
    libs
}

fn scan_steam() -> Vec<Game> {
    let Some(root) = steam_root() else {
        return Vec::new();
    };

    let mut games = Vec::new();

    for lib in steam_libraries(&root) {
        let apps_dir = lib.join("steamapps");
        let Ok(entries) = std::fs::read_dir(&apps_dir) else {
            continue;
        };

        for entry in entries.flatten() {
            let p = entry.path();
            let fname = p.file_name().and_then(|s| s.to_str()).unwrap_or("");

            // 只要 appmanifest_*.acf（游戏本体），跳过 appmanifest_228980（Steamworks 运行时）
            if !fname.starts_with("appmanifest_") || !fname.ends_with(".acf") {
                continue;
            }

            let Ok(text) = std::fs::read_to_string(&p) else {
                continue;
            };

            let appid = vdf_value(&text, "appid").unwrap_or_default();
            let name = vdf_value(&text, "name").unwrap_or_default();
            let installdir = vdf_value(&text, "installdir").unwrap_or_default();
            let size = vdf_value(&text, "SizeOnDisk")
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);
            let last = vdf_value(&text, "LastPlayed")
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(0);

            if name.is_empty() || appid.is_empty() {
                continue;
            }

            games.push(Game {
                id: format!("steam:{appid}"),
                name,
                source: "steam".into(),
                path: apps_dir.join("common").join(&installdir).to_string_lossy().to_string(),
                // Steam 的封面是公开 CDN，不需要 key
                cover: format!("https://cdn.cloudflare.steamstatic.com/steam/apps/{appid}/header.jpg"),
                size,
                last_played: last * 1000,
                appid,
                exe: String::new(),
            });
        }
    }

    games
}

/* ---------------- Epic ---------------- */

#[derive(Deserialize)]
struct EpicEntry {
    #[serde(rename = "InstallLocation")]
    install_location: Option<String>,
    #[serde(rename = "AppName")]
    app_name: Option<String>,
    #[serde(rename = "AppVersion")]
    _app_version: Option<String>,
}

#[derive(Deserialize)]
struct EpicFile {
    #[serde(rename = "InstallationList")]
    list: Vec<EpicEntry>,
}

/// Epic 的 AppName 是内部代号（如 "Sugar" 是 Fortnite），
/// 但安装目录名通常可读，用它当显示名。没有封面 API，前端用首字母占位。
fn epic_display_name(install_location: &str, app_name: &str) -> String {
    Path::new(install_location)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| app_name.to_string())
}

fn scan_epic() -> Vec<Game> {
    let dat = PathBuf::from("C:\\ProgramData\\Epic\\UnrealEngineLauncher\\LauncherInstalled.dat");
    let Ok(text) = std::fs::read_to_string(&dat) else {
        return Vec::new();
    };
    let Ok(parsed) = serde_json::from_str::<EpicFile>(&text) else {
        return Vec::new();
    };

    parsed
        .list
        .into_iter()
        .filter_map(|e| {
            let app = e.app_name?;
            let loc = e.install_location?;
            if loc.is_empty() {
                return None;
            }
            Some(Game {
                id: format!("epic:{app}"),
                name: epic_display_name(&loc, &app),
                source: "epic".into(),
                path: loc,
                cover: String::new(),
                size: 0,
                last_played: 0,
                appid: app,
                exe: String::new(),
            })
        })
        .collect()
}

/* ---------------- 手动添加 ---------------- */

fn manual_file() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("Shadowmoon").join("games-manual.json")
}

fn scan_manual() -> Vec<Game> {
    let Ok(text) = std::fs::read_to_string(manual_file()) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<Game>>(&text).unwrap_or_default()
}

fn save_manual(list: &[Game]) -> Result<(), String> {
    let p = manual_file();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(list).map_err(|e| format!("序列化失败：{e}"))?;
    std::fs::write(&p, text).map_err(|e| format!("写入失败：{e}"))
}

/* ---------------- 命令 ---------------- */

#[tauri::command]
fn scan_games() -> Vec<Game> {
    let mut all = scan_steam();
    all.extend(scan_epic());
    all.extend(scan_manual());

    // 最近玩的排前面，没记录过的按名字排
    all.sort_by(|a, b| {
        b.last_played
            .cmp(&a.last_played)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    all
}

/// 只报数量，用于界面上「为什么我只扫到 3 个游戏」这种疑问
#[derive(Serialize)]
struct DetectInfo {
    steam_root: String,
    steam_libraries: usize,
    epic: bool,
}

#[tauri::command]
fn detect_info() -> DetectInfo {
    let root = steam_root();
    DetectInfo {
        steam_root: root
            .as_ref()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        steam_libraries: root.as_ref().map(|r| steam_libraries(r).len()).unwrap_or(0),
        epic: Path::new("C:\\ProgramData\\Epic\\UnrealEngineLauncher\\LauncherInstalled.dat").exists(),
    }
}

#[tauri::command]
fn launch_game(id: String, source: String, appid: String, exe: String) -> Result<(), String> {
    let _ = id;
    match source.as_str() {
        // 交给平台自己启动：能正确处理 DRM、云存档、手柄配置
        "steam" => Command::new("cmd")
            .args(["/c", "start", "", &format!("steam://rungameid/{appid}")])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("启动失败：{e}")),
        "epic" => Command::new("cmd")
            .args(["/c", "start", "", &format!("com.epicgames.launcher://apps/{appid}?action=launch&silent=true")])
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("启动失败：{e}")),
        _ => {
            if exe.is_empty() {
                return Err("没有可执行文件".into());
            }
            Command::new(&exe)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("启动失败：{e}"))
        }
    }
}

#[tauri::command]
fn add_manual_game(name: String, exe: String) -> Result<Vec<Game>, String> {
    if name.trim().is_empty() || exe.trim().is_empty() {
        return Err("名字和路径都要填".into());
    }
    if !Path::new(&exe).exists() {
        return Err("这个路径不存在".into());
    }

    let mut list = scan_manual();
    if list.iter().any(|g| g.exe == exe) {
        return Err("这个程序已经加过了".into());
    }

    let id = format!("manual:{}", list.len() + 1);
    list.push(Game {
        id,
        name: name.trim().to_string(),
        source: "manual".into(),
        path: Path::new(&exe)
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        cover: String::new(),
        size: 0,
        last_played: 0,
        appid: String::new(),
        exe,
    });
    save_manual(&list)?;
    Ok(list)
}

#[tauri::command]
fn remove_manual_game(id: String) -> Result<Vec<Game>, String> {
    let mut list = scan_manual();
    list.retain(|g| g.id != id);
    save_manual(&list)?;
    Ok(list)
}

/* ---------------- 年度整活契约 ---------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CovenantView {
    launches: u32,
    answered: bool,
    accepted: bool,
    never_ask: bool,
    should_ask: bool,
    first_seen: String,
}

impl From<shadowmoon_covenant::Covenant> for CovenantView {
    fn from(c: shadowmoon_covenant::Covenant) -> Self {
        Self {
            launches: c.launches,
            answered: c.answered,
            accepted: c.accepted,
            never_ask: c.never_ask,
            should_ask: c.should_ask(),
            first_seen: c.first_seen,
        }
    }
}

#[tauri::command]
fn covenant_launch() -> CovenantView {
    shadowmoon_covenant::bump_launch().into()
}

#[tauri::command]
fn covenant_answer(accepted: bool, never: bool) -> CovenantView {
    shadowmoon_covenant::answer(accepted, never).into()
}

/* ---------------- 窗口 ---------------- */

#[tauri::command]
fn win_minimize(window: tauri::Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn win_toggle_maximize(window: tauri::Window) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn win_close(window: tauri::Window) {
    let _ = window.close();
}

#[tauri::command]
fn win_start_drag(window: tauri::Window) {
    let _ = window.start_dragging();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            scan_games,
            detect_info,
            launch_game,
            add_manual_game,
            remove_manual_game,
            covenant_launch,
            covenant_answer,
            win_minimize,
            win_toggle_maximize,
            win_close,
            win_start_drag
        ])
        .run(tauri::generate_context!())
        .expect("error while running Shadowmoon Games");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vdf_reads_simple_value() {
        let t = r#"
"AppState"
{
    "appid"     "570"
    "name"      "Dota 2"
    "SizeOnDisk"  "123456"
}
"#;
        assert_eq!(vdf_value(t, "appid").as_deref(), Some("570"));
        assert_eq!(vdf_value(t, "name").as_deref(), Some("Dota 2"));
        assert_eq!(vdf_value(t, "SizeOnDisk").as_deref(), Some("123456"));
        assert_eq!(vdf_value(t, "nope"), None);
    }

    #[test]
    fn vdf_reads_multiple_paths() {
        let t = r#"
"LibraryFolders"
{
    "0" { "path" "C:\\Steam" }
    "1" { "path" "D:\\SteamLib" }
}
"#;
        let paths = vdf_values(t, "path");
        assert_eq!(paths.len(), 2);
        assert!(paths[1].contains("D:"));
    }

    #[test]
    fn vdf_handles_missing_quotes_gracefully() {
        // 值不是字符串时不该 panic
        let t = r#""key" { "nested" "x" }"#;
        assert_eq!(vdf_value(t, "key"), None);
    }

    #[test]
    fn epic_name_falls_back_to_app_name() {
        assert_eq!(epic_display_name("D:\\Games\\Fortnite", "Sugar"), "Fortnite");
        assert_eq!(epic_display_name("", "Sugar"), "Sugar");
    }
}
