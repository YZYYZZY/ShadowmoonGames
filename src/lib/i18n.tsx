import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  BACKEND_EN,
  COMMON_EN,
  getPrefs,
  localeTag,
  setLocale,
  setTheme,
  subscribe,
  translate,
  translateDynamic,
  type Dict,
  type ThemeMode,
  type Vars,
} from "../../../../packages/i18n/prefs";

/** Games 专属文案 */
const GAMES_EN: Dict = {
  "游戏库": "Library",
  "扫描": "Scan",
  "扫描中": "Scanning",
  "重新扫描": "Rescan",
  "添加": "Add",
  "添加游戏": "Add game",
  "移除": "Remove",
  "启动": "Play",
  "搜索": "Search",
  "全部": "All",
  "没有游戏": "No games",
  "点扫描看看本机装了什么": "Hit Scan to see what's installed",
  "检测到": "Detected",
  "个 Steam 库": "Steam libraries",
  "未检测到 Steam": "Steam not found",
  "未检测到 Epic": "Epic not found",
  "最近游玩": "Last played",
  "从未": "Never",
  "程序路径": "Executable",
  "游戏名": "Name",
  "取消": "Cancel",
  "确定": "OK",
  "个游戏": "games",
  "选择可执行文件": "Choose executable",
  "{n} 小时前": "{n}h ago",
  "{n} 天前": "{n}d ago",
  "刚刚": "just now",
  "{n} 分钟前": "{n}m ago",
  "本机安装": "installed",
  "读取资料中": "Loading info",

  // 视图与主题
  "界面": "Appearance",
  "全部游戏": "All games",
  "库": "Library",
  "墙": "Wall",
  "平台": "Platform",
  "状态": "Status",
  "类型": "Genre",
  "资料": "Metadata",
  "排序": "Sort",
  "名称": "Name",
  "游玩时长": "Playtime",
  "占用空间": "Size",
  "全屏": "Fullscreen",
  "默认": "Default",
  "Switch 2": "Switch 2",
  "PS5": "PS5",
  "窗口化，信息密度最高": "Windowed, densest info",
  "左侧竖列导航，横条封面": "Left column nav, banner covers",
  "全屏，横向方块图标": "Fullscreen, row of square icons",
  "全屏，横向大卡与背景氛围": "Fullscreen, big cards with backdrop",

  // 分类
  "最近七天玩过": "Played this week",
  "从未启动": "Never launched",
  "一个月没动": "Untouched for a month",
  "超过 20 小时": "Over 20 hours",
  "补齐全部资料": "Fetch missing metadata",
  "补齐了 {n} 个游戏的资料": "Fetched metadata for {n} games",
  "资料都是最新的": "Metadata is up to date",
  "读取中…": "Loading…",

  // 详情
  "媒体均分": "Metacritic",
  "开发商": "Developer",
  "打开文件夹": "Open folder",
  "刷新资料": "Refresh",
  "正在运行": "Running",
  "没记录": "No record",
  "小时": "h",
  "分钟": "min",
  "小时前": "h ago",
  "分钟前": "m ago",
  "天前": "d ago",
  "正在读取资料…": "Loading metadata…",
  "还没有这个游戏的资料": "No metadata yet",
  "这个平台没有公开的资料接口": "No public metadata API for this platform",

  // 提示
  "没有匹配的游戏": "Nothing matches",
  "这里没有符合条件的游戏": "Nothing here",
  "双击启动 · Esc 退出全屏": "Double-click to play · Esc to leave fullscreen",
  "← → 选择 · 双击启动": "← → to move · double-click to play",
  "结束计时": "Stop timer",
  "程序": "Programs",
  "预览模式：这里会启动 {name}": "Preview: would launch {name}",
  "预览模式：这里会打开 {path}": "Preview: would open {path}",
  "预览模式下不能真的添加，装上应用后才行": "Adding needs the installed app, not the preview",
  "正在启动 {name}": "Launching {name}",
  "把 {name} 从库里移除？（不会删游戏文件）": "Remove {name} from the library? (game files stay)",

  // 主机界面
  "新闻": "News",
  "相册": "Album",
  "商店": "Store",
  "设置": "Settings",
  "详情": "Details",
  "开始游戏": "Start",
  "累计游玩": "Total",
  "本机": "This PC",
  "选择一个游戏": "Pick a game",
  "还没玩过": "Not played yet",
  "正在扫描磁盘…": "Scanning library…",
  "个已有资料": "with metadata",
};

const EN: Dict = { ...COMMON_EN, ...GAMES_EN };



export function useI18n() {
  const prefs = useSyncExternalStore(subscribe, getPrefs, getPrefs);
  const t = useCallback((zh: string, vars?: Vars) => translate(zh, vars, prefs.locale, EN), [prefs.locale]);
  const td = useCallback((text: string) => translateDynamic(text, prefs.locale, BACKEND_EN), [prefs.locale]);
  return { ...prefs, t, td, tag: localeTag(prefs.locale) };
}

/* ---------------- 偏好控件 ---------------- */

const NEXT_THEME: Record<ThemeMode, ThemeMode> = {
  dark: "light",
  light: "system",
  system: "dark",
};

function MoonIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" />
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

function SystemIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <rect x="3" y="4" width="18" height="13" rx="1" />
      <path d="M8 21h8M12 17v4" />
    </svg>
  );
}

function SlidersIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </svg>
  );
}

export function PreferencePanel({ variant = "inline" }: { variant?: "inline" | "popover" }) {
  const { theme, locale, t } = useI18n();
  const themes: ThemeMode[] = ["dark", "light", "system"];
  return (
    <div className={variant === "popover" ? "pref-pop" : "pref-inline"}>
      <div className="pref-section">
        <span className="grow">{t("外观")}</span>
        <div className="pref-seg">
          {themes.map((m) => (
            <button key={m} className={theme === m ? "on" : ""} onClick={() => setTheme(m)}>
              {m === "dark" ? t("黑夜") : m === "light" ? t("白昼") : t("跟随系统")}
            </button>
          ))}
        </div>
      </div>
      <div className="pref-section">
        <span className="grow">{t("语言")}</span>
        <div className="pref-seg">
          <button className={locale === "zh" ? "on" : ""} onClick={() => setLocale("zh")}>中文</button>
          <button className={locale === "en" ? "on" : ""} onClick={() => setLocale("en")}>English</button>
        </div>
      </div>
    </div>
  );
}

export function PreferenceControls() {
  const { theme, locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const label = theme === "dark" ? t("外观：黑夜") : theme === "light" ? t("外观：白昼") : t("外观：跟随系统");

  return (
    <div className="pref-group" ref={ref}>
      <button className="pref-btn" title={label} aria-label={label} onClick={() => setTheme(NEXT_THEME[theme])}>
        {theme === "dark" ? <MoonIcon /> : theme === "light" ? <SunIcon /> : <SystemIcon />}
      </button>
      <button
        className="pref-btn mono"
        title={t("切换语言")}
        aria-label={t("切换语言")}
        onClick={() => setLocale(locale === "zh" ? "en" : "zh")}
      >
        {locale === "zh" ? "中" : "EN"}
      </button>
      <button className="pref-btn" title={t("外观")} aria-label={t("外观")} onClick={() => setOpen((v) => !v)}>
        <SlidersIcon />
      </button>
      {open && <PreferencePanel variant="popover" />}
    </div>
  );
}
