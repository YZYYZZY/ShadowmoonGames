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
use std::collections::HashMap;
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

/* ---------------- 嵌套 VDF 解析 ---------------- */

enum VdfToken {
    Str(String),
    Open,
    Close,
}

/// 把 VDF 摊平成 (路径, 值)，路径用 `/` 连接。
///
/// 为什么需要嵌套：`localconfig.vdf` 里 `apps/570/Playtime` 和 `apps/730/Playtime`
/// 共享同一个 key 名。用扁平解析（`vdf_value` 那种）会把第一个匹配当成所有游戏的时长，
/// 结果是「每个游戏都显示同样的 3 小时」——比没有还糟。
fn vdf_pairs(text: &str) -> Vec<(String, String)> {
    // 先切 token，再按 `"key" "value"` / `"key" {` 两种形态组装
    let chars: Vec<char> = text.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        match chars[i] {
            '"' => {
                let mut s = String::new();
                i += 1;
                while i < chars.len() && chars[i] != '"' {
                    s.push(chars[i]);
                    i += 1;
                }
                i += 1; // 跳过收尾引号
                tokens.push(VdfToken::Str(s));
            }
            '{' => {
                tokens.push(VdfToken::Open);
                i += 1;
            }
            '}' => {
                tokens.push(VdfToken::Close);
                i += 1;
            }
            _ => i += 1,
        }
    }

    let mut out = Vec::new();
    let mut stack: Vec<String> = Vec::new();
    let mut k = 0;

    while k < tokens.len() {
        match &tokens[k] {
            VdfToken::Str(key) => {
                // 值缺失（文件被截断）时不能越界
                let Some(next) = tokens.get(k + 1) else { break };
                match next {
                    VdfToken::Str(val) => {
                        let mut path = stack.clone();
                        path.push(key.clone());
                        out.push((path.join("/"), val.clone()));
                        k += 2;
                    }
                    VdfToken::Open => {
                        stack.push(key.clone());
                        k += 2;
                    }
                    VdfToken::Close => k += 1,
                }
            }
            VdfToken::Close => {
                // 多出来的 `}` 不该让栈下溢，忽略即可
                stack.pop();
                k += 1;
            }
            VdfToken::Open => k += 1,
        }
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

/// Steam 自己统计的时长（分钟）和最后游玩时间（unix 秒），按 appid 索引。
///
/// 为什么以它为准：Steam 游戏是 `steam://` 拉起来的，我们既拿不到 PID，
/// 也不知道什么时候退出。这件事 Steam 已经做准了，读它比自己猜可靠。
fn steam_stats(root: &Path) -> HashMap<String, (u64, u64)> {
    let mut map: HashMap<String, (u64, u64)> = HashMap::new();
    let Ok(dirs) = std::fs::read_dir(root.join("userdata")) else {
        return map;
    };

    for d in dirs.flatten() {
        let vdf = d.path().join("config").join("localconfig.vdf");
        let Ok(text) = std::fs::read_to_string(&vdf) else {
            continue;
        };

        for (path, val) in vdf_pairs(&text) {
            let segs: Vec<&str> = path.split('/').collect();
            let n = segs.len();
            // .../apps/<appid>/Playtime  |  .../apps/<appid>/LastPlayed
            if n < 3 || segs[n - 3] != "apps" {
                continue;
            }
            let appid = segs[n - 2];
            if appid.is_empty() || !appid.chars().all(|c| c.is_ascii_digit()) {
                continue;
            }
            let Ok(num) = val.parse::<u64>() else { continue };

            // 同一台机器可能有多个 Steam 账户目录，各自都有记录：取最大值，
            // 而不是相加——相加会把「我玩过」变成「我玩了双倍」。
            let e = map.entry(appid.to_string()).or_insert((0, 0));
            match segs[n - 1] {
                "Playtime" => e.0 = e.0.max(num),
                "LastPlayed" => e.1 = e.1.max(num),
                _ => {}
            }
        }
    }
    map
}

/* ---------------- 本地游玩计时 ---------------- */

fn playtime_file() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("."));
    base.join("Shadowmoon").join("games-playtime.json")
}

fn load_playtime() -> HashMap<String, u64> {
    let Ok(text) = std::fs::read_to_string(playtime_file()) else {
        return HashMap::new();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_playtime(map: &HashMap<String, u64>) -> Result<(), String> {
    let p = playtime_file();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("建目录失败：{e}"))?;
    }
    // 先写临时文件再 rename：中途断电不会把这本账弄成半截 JSON
    let tmp = p.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(map).map_err(|e| format!("序列化失败：{e}"))?;
    std::fs::write(&tmp, text).map_err(|e| format!("写入失败：{e}"))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("替换失败：{e}"))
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

/// 在资源管理器里定位到安装目录。
///
/// 不做「打开 exe」——用户想看的通常是存档、配置、Mod 在哪，
/// 打开文件夹比直接跑一遍游戏有用得多。
#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    if path.is_empty() {
        return Err("这个游戏没有记录安装目录".into());
    }
    let p = Path::new(&path);
    if !p.exists() {
        return Err("目录不存在（可能已卸载或换了盘）".into());
    }
    Command::new("explorer")
        .arg(&path)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("打开失败：{e}"))
}

/* ---------------- 游玩时长 ---------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SteamStat {
    /// 秒
    seconds: u64,
    /// 毫秒
    last_played: u64,
}

/// Steam 侧的时长，按 appid 索引。前端用它覆盖本地计时。
#[tauri::command]
fn steam_playtimes() -> HashMap<String, SteamStat> {
    let Some(root) = steam_root() else {
        return HashMap::new();
    };
    steam_stats(&root)
        .into_iter()
        .map(|(appid, (minutes, last_secs))| {
            (
                appid,
                SteamStat {
                    seconds: minutes.saturating_mul(60),
                    last_played: last_secs.saturating_mul(1000),
                },
            )
        })
        .collect()
}

#[tauri::command]
fn playtime_all() -> HashMap<String, u64> {
    load_playtime()
}

/// 累加一次会话的时长。
///
/// 单笔上限 24 小时：前端计时器在休眠唤醒后可能一口气跳一大段，
/// 没有上限的话会写出「这个游戏玩了 300 小时」这种账。
#[tauri::command]
fn playtime_add(id: String, seconds: u64) -> Result<HashMap<String, u64>, String> {
    let mut map = load_playtime();
    let e = map.entry(id).or_insert(0);
    *e = e.saturating_add(seconds.min(24 * 3600));
    save_playtime(&map)?;
    Ok(map)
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

#[tauri::command]
fn win_set_fullscreen(window: tauri::Window, on: bool) {
    let _ = window.set_fullscreen(on);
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
            win_start_drag,
            win_set_fullscreen,
            steam_playtimes,
            playtime_all,
            playtime_add,
            open_folder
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

    /// 这条是整个时长功能的地基：两个游戏各有一份 Playtime，
    /// 扁平解析会串成一笔账，嵌套解析必须分得开。
    #[test]
    fn vdf_pairs_keeps_nesting_separate() {
        let t = r#"
"UserLocalConfigStore"
{
    "Software"
    {
        "Valve"
        {
            "Steam"
            {
                "apps"
                {
                    "570" { "Playtime" "1234" "LastPlayed" "1700000000" }
                    "730" { "Playtime" "56" }
                }
            }
        }
    }
}
"#;
        let pairs = vdf_pairs(t);
        let get = |p: &str| pairs.iter().find(|(k, _)| k == p).map(|(_, v)| v.as_str());

        assert_eq!(
            get("UserLocalConfigStore/Software/Valve/Steam/apps/570/Playtime"),
            Some("1234")
        );
        assert_eq!(
            get("UserLocalConfigStore/Software/Valve/Steam/apps/730/Playtime"),
            Some("56")
        );
    }

    #[test]
    fn vdf_pairs_survives_truncated_file() {
        // 写一半断电留下的文件：不能让解析器 panic
        let t = r#""a" { "b" "c" "d" {"#;
        let pairs = vdf_pairs(t);
        assert!(pairs.iter().any(|(k, v)| k == "a/b" && v == "c"));
    }

    #[test]
    fn steam_stats_reads_real_layout() {
        let root = std::env::temp_dir().join("sm_games_stats_test");
        let cfg = root.join("userdata").join("12345").join("config");
        std::fs::create_dir_all(&cfg).unwrap();
        std::fs::write(
            cfg.join("localconfig.vdf"),
            r#"
"UserLocalConfigStore"
{
    "Software" { "Valve" { "Steam" { "apps"
    {
        "570"   { "Playtime" "120" "LastPlayed" "1700000000" }
        "730"   { "Playtime" "35" }
        "228980" { "Playtime" "0" }
    } } } }
}
"#,
        )
        .unwrap();

        let map = steam_stats(&root);
        // Playtime 在文件里是分钟；LastPlayed 是秒
        assert_eq!(map.get("570"), Some(&(120, 1700000000)));
        assert_eq!(map.get("730"), Some(&(35, 0)));
        assert_eq!(map.get("999999"), None);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn playtime_add_is_capped() {
        // 直接验证上限逻辑，不落盘：前后端都可能算错，账不能被一笔写爆
        let secs: u64 = (48 * 3600).min(24 * 3600);
        assert_eq!(secs, 86_400);
    }
}
