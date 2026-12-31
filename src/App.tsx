import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useI18n, PreferenceControls } from "./lib/i18n";
import { isShell } from "./lib/format";
import { useLibrary, humanPlaytime, type Game } from "./games/useLibrary";
import { Tile, GameLogo } from "./games/Tile";
import { Detail, humanSize } from "./games/Detail";
import { buildCategories, matchCategory, sortGames, SORT_LABEL, type SortKey } from "./games/categories";
import { THEMES, applyTheme, loadTheme, saveTheme, themeMeta, type ThemeId } from "./games/theme";

const isTauri = isShell();

const SRC_LABEL: Record<string, string> = { steam: "Steam", epic: "Epic", manual: "手动" };

function clock(secs: number): string {
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export default function App() {
  const { t, td } = useI18n();
  const lib = useLibrary();

  const [theme, setTheme] = useState<ThemeId>(loadTheme);
  const [themeOpen, setThemeOpen] = useState(false);
  const [view, setView] = useState<"library" | "wall">("library");
  const [cat, setCat] = useState("all");
  const [sort, setSort] = useState<SortKey>("recent");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState("");
  const [detailOpen, setDetailOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newExe, setNewExe] = useState("");
  const [toast, setToast] = useState<{ msg: string; bad?: boolean } | null>(null);
  const [tick, setTick] = useState(Date.now());
  const toastTimer = useRef<number | null>(null);

  const meta = themeMeta(theme);
  const sourceLabel = useCallback((s: string) => td(SRC_LABEL[s] ?? s), [td]);

  const notify = useCallback((msg: string, bad = false) => {
    setToast({ msg, bad });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  /* ---------------- 主题与全屏 ---------------- */

  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (!isTauri) return;
    // 主机风格主题默认全屏，退出全屏时要能回到可拖动的窗口
    void invoke("win_set_fullscreen", { on: meta.fullscreen }).catch(() => {});
  }, [meta.fullscreen]);

  // Esc 退出全屏：全屏时没有窗口按钮，必须留一条退路
  useEffect(() => {
    if (!meta.fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isTauri) void invoke("win_set_fullscreen", { on: false }).catch(() => {});
        setTheme("default");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [meta.fullscreen]);

  // 运行计时和主机状态栏的时间都要走秒，两种场景才需要每秒刷新
  useEffect(() => {
    if (!lib.session && meta.layout !== "row") return;
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [lib.session, meta.layout]);

  /* ---------------- 分类 ---------------- */

  const catCtx = useMemo(
    () => ({
      genresOf: (g: Game) => lib.scraped[g.appid]?.genres ?? [],
      lastPlayedOf: lib.lastPlayedOf,
      totalSeconds: lib.totalSeconds,
      sourceLabel: SRC_LABEL,
    }),
    [lib.scraped, lib.lastPlayedOf, lib.totalSeconds]
  );

  const groups = useMemo(() => buildCategories(lib.games, catCtx), [lib.games, catCtx]);

  const totalSize = useMemo(() => lib.games.reduce((sum, g) => sum + g.size, 0), [lib.games]);
  const scrapedCount = Object.keys(lib.scraped).length;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = lib.games.filter((g) => matchCategory(g, cat, catCtx) && (!q || g.name.toLowerCase().includes(q)));
    return sortGames(list, sort, catCtx);
  }, [lib.games, cat, catCtx, query, sort]);

  /* ---------------- 主机风格的焦点 ---------------- */

  // 横排布局一进来就该有焦点，否则画面空着，不知道「选中」是什么样子
  useEffect(() => {
    if (meta.layout !== "row") return;
    if (selected && filtered.some((g) => g.id === selected)) return;
    if (filtered[0]) setSelected(filtered[0].id);
  }, [meta.layout, filtered, selected]);

  useEffect(() => {
    if (meta.layout !== "row") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const idx = filtered.findIndex((g) => g.id === selected);
      const next = e.key === "ArrowRight" ? Math.min(filtered.length - 1, idx + 1) : Math.max(0, idx - 1);
      if (filtered[next]) setSelected(filtered[next].id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [meta.layout, filtered, selected]);

  // 焦点必须留在视野中间：主机界面靠「聚光灯」告诉你在哪，
  // 用方向键走出屏幕却不滚动，是最容易让人失去方向感的做法
  useEffect(() => {
    if (meta.layout !== "row" || !selected) return;
    const el = document.querySelector<HTMLElement>(`.row-track [data-id="${CSS.escape(selected)}"]`);
    el?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [selected, meta.layout]);

  /* ---------------- 操作 ---------------- */

  const play = useCallback(
    async (g: Game) => {
      try {
        if (!isTauri) {
          notify(t("预览模式：这里会启动 {name}", { name: g.name }));
          lib.startSession(g);
          return;
        }
        await invoke("launch_game", { id: g.id, source: g.source, appid: g.appid, exe: g.exe });
        lib.startSession(g);
        notify(t("正在启动 {name}", { name: g.name }));
      } catch (e) {
        notify(String(e), true);
      }
    },
    [lib, notify, t]
  );

  const openFolder = useCallback(
    async (g: Game) => {
      try {
        if (!isTauri) {
          notify(t("预览模式：这里会打开 {path}", { path: g.path || "—" }));
          return;
        }
        await invoke("open_folder", { path: g.path });
      } catch (e) {
        notify(String(e), true);
      }
    },
    [notify, t]
  );

  const addGame = useCallback(async () => {
    if (!newName.trim() || !newExe.trim()) return;
    if (!isTauri) {
      notify(t("预览模式下不能真的添加，装上应用后才行"));
      return;
    }
    try {
      await invoke("add_manual_game", { name: newName.trim(), exe: newExe });
      await lib.scan();
      setAdding(false);
      setNewName("");
      setNewExe("");
    } catch (e) {
      notify(String(e), true);
    }
  }, [newName, newExe, lib, notify, t]);

  const pickExe = useCallback(async () => {
    if (!isTauri) return;
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: t("程序"), extensions: ["exe"] }],
      });
      if (typeof picked === "string") {
        setNewExe(picked);
        if (!newName) setNewName(picked.split(/[\\/]/).pop()?.replace(/\.exe$/i, "") ?? "");
      }
    } catch (e) {
      notify(String(e), true);
    }
  }, [newName, notify, t]);

  const removeManual = useCallback(
    async (g: Game) => {
      if (!window.confirm(t("把 {name} 从库里移除？（不会删游戏文件）", { name: g.name }))) return;
      try {
        if (isTauri) {
          await invoke("remove_manual_game", { id: g.id });
          await lib.scan();
        }
        setDetailOpen(false);
        setSelected("");
      } catch (e) {
        notify(String(e), true);
      }
    },
    [lib, notify, t]
  );

  const refetchScrape = useCallback(
    async (g: Game) => {
      if (g.source !== "steam" || !g.appid) return;
      try {
        await lib.scrape([g.appid]);
      } catch (e) {
        notify(String(e), true);
      }
    },
    [lib, notify]
  );

  /** 补齐全部资料：批量问，一次 20 个 */
  const scrapeAll = useCallback(async () => {
    const ids = lib.games.filter((g) => g.source === "steam" && g.appid && !lib.scraped[g.appid]).map((g) => g.appid);
    if (!ids.length) {
      notify(t("资料都是最新的"));
      return;
    }
    try {
      await lib.scrape(ids);
      notify(t("补齐了 {n} 个游戏的资料", { n: ids.length }));
    } catch (e) {
      notify(String(e), true);
    }
  }, [lib, notify, t]);

  const selectedGame = lib.games.find((g) => g.id === selected) ?? null;
  /** Steam 主题顶部横幅用：优先当前选中，否则列表第一个 */
  const heroGame = filtered.find((g) => g.id === selected) ?? filtered[0] ?? null;
  const playingId = lib.session?.id ?? "";
  const sessionSecs = lib.session ? Math.floor((tick - lib.session.startedAt) / 1000) : 0;

  // 打开详情时才刮：只是悬停/浏览不该产生任何网络请求
  const detailAppid = detailOpen && selectedGame?.source === "steam" ? selectedGame.appid : "";
  useEffect(() => {
    if (!detailAppid) return;
    if (lib.scraped[detailAppid]) return;
    void lib.scrape([detailAppid]).catch(() => {
      /* 刮不到就算了，封面和名字本来就在本地 */
    });
  }, [detailAppid, lib.scraped, lib.scrape]);

  /* ---------------- 渲染片段 ---------------- */

  const categoryNav = (
    <nav className="cats">
      <button className={`cat${cat === "all" ? " on" : ""}`} onClick={() => setCat("all")}>
        <span>{t("全部游戏")}</span>
        <b>{lib.games.length}</b>
      </button>
      {groups.map((grp) => (
        <div className="cat-group" key={grp.key}>
          <div className="cat-label">{t(grp.label)}</div>
          {grp.items.map((it) => (
            <button
              key={it.key}
              className={`cat${cat === it.key ? " on" : ""}`}
              onClick={() => setCat(it.key)}
              title={it.label}
            >
              <span>{it.label}</span>
              <b>{it.count}</b>
            </button>
          ))}
        </div>
      ))}
      <div className="cat-group">
        <div className="cat-label">{t("资料")}</div>
        <button className="cat action" onClick={() => void scrapeAll()} disabled={lib.scraping}>
          <span>{lib.scraping ? t("读取中…") : t("补齐全部资料")}</span>
        </button>
      </div>
    </nav>
  );

  const tileList = (list: Game[]) =>
    list.map((g) => (
      <Tile
        key={g.id}
        game={g}
        selected={selected === g.id}
        playtime={lib.totalSeconds(g) >= 60 ? `${Math.round(lib.totalSeconds(g) / 3600 * 10) / 10} ${t("小时")}` : ""}
        sourceLabel={sourceLabel(g.source)}
        playing={playingId === g.id}
        onSelect={() => {
          setSelected(g.id);
          setDetailOpen(true);
        }}
        onPlay={() => void play(g)}
      />
    ));

  const themePicker = themeOpen && (
    <div className="theme-pop" onMouseLeave={() => setThemeOpen(false)}>
      <div className="theme-pop-label">{t("界面")}</div>
      {THEMES.map((th) => (
        <button
          key={th.id}
          className={`theme-item${theme === th.id ? " on" : ""}`}
          onClick={() => {
            setTheme(th.id);
            setThemeOpen(false);
          }}
        >
          <span className="theme-name">{t(th.name)}</span>
          <span className="theme-hint">{t(th.hint)}</span>
          {th.fullscreen && <span className="theme-tag">{t("全屏")}</span>}
        </button>
      ))}
    </div>
  );

  const winControls = (
    <div className="win-controls">
      <button className="wc" aria-label={t("最小化")} onClick={() => isTauri && void invoke("win_minimize")}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 5h6" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
      <button className="wc" aria-label={t("最大化")} onClick={() => isTauri && void invoke("win_toggle_maximize")}>
        <svg width="10" height="10" viewBox="0 0 10 10"><rect x="2" y="2" width="6" height="6" fill="none" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
      <button className="wc close" aria-label={t("关闭")} onClick={() => isTauri && void invoke("win_close")}>
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="m2 2 6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.2" /></svg>
      </button>
    </div>
  );

  const sessionBar = lib.session && (
    <div className="session">
      <span className="session-dot" />
      <span className="session-name">{lib.session.name}</span>
      <span className="session-time">{clock(sessionSecs)}</span>
      <button className="session-stop" onClick={() => lib.stopSession()}>
        {t("结束计时")}
      </button>
    </div>
  );

  // 详情层两个分支都要用：窗口模式是右侧抽屉，主机模式是全屏层（CSS 负责区分）
  const detailPanel = selectedGame && detailOpen && (
    <Detail
      game={selectedGame}
      info={lib.scraped[selectedGame.appid]}
      scraping={lib.scraping}
      seconds={lib.totalSeconds(selectedGame)}
      lastPlayed={lib.lastPlayedOf(selectedGame)}
      playing={playingId === selectedGame.id}
      sourceLabel={sourceLabel(selectedGame.source)}
      onClose={() => setDetailOpen(false)}
      onPlay={() => void play(selectedGame)}
      onScrape={() => void refetchScrape(selectedGame)}
      onOpenFolder={() => void openFolder(selectedGame)}
      onRemove={() => void removeManual(selectedGame)}
    />
  );

  /* ---------------- 组装 ---------------- */

  return (
    <div className={`app theme-${theme} layout-${meta.layout} view-${view}`}>
      {meta.fullscreen ? (
        <>
          {/* 主机风格：极简顶栏 + 横向内容 + 底部信息条 */}
          <header className="console-top"
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const el = e.target as HTMLElement;
          if (el.closest("button, input, a, select, .pref-group")) return;
          void import("@tauri-apps/api/core")
            .then(({ invoke }) => invoke("win_start_drag"))
            .catch(() => {});
        }}
        >
            {theme === "switch" && (
              <div className="sw-icons">
                {/* 装饰性功能行：主机系统里这五个圆图标是固定不动的，
                    少了它整屏就只剩一排方块，认不出是什么系统 */}
                <span className="sw-ic" title={t("新闻")}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <rect x="3" y="5" width="18" height="14" rx="2" />
                    <path d="M7 9h6M7 13h4M17 9v6" />
                  </svg>
                </span>
                <span className="sw-ic" title={t("相册")}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <rect x="3" y="5" width="18" height="14" rx="2" />
                    <path d="m5 16 4-4 3 3 3-3 4 4" />
                    <circle cx="15" cy="9.5" r="1.2" />
                  </svg>
                </span>
                <span className="sw-ic" title={t("商店")}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M5 8h14l-1.2 11H6.2L5 8Z" />
                    <path d="M9 8V6a3 3 0 0 1 6 0v2" />
                  </svg>
                </span>
                <span className="sw-ic" title={t("设置")}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <circle cx="12" cy="12" r="3.2" />
                    <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
                  </svg>
                </span>
                <span className="sw-ic" title={t("关闭")}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d="M12 4v8" />
                    <path d="M7.5 7a7 7 0 1 0 9 0" />
                  </svg>
                </span>
              </div>
            )}
            {theme === "ps5" && <span className="brand ps-brand">Shadowmoon <b>Games</b></span>}
            <div className="console-cats">
              <button className={`cat${cat === "all" ? " on" : ""}`} onClick={() => setCat("all")}>
                {t("全部游戏")}
              </button>
              {groups.slice(0, 2).map((grp) =>
                grp.items.slice(0, 3).map((it) => (
                  <button key={it.key} className={`cat${cat === it.key ? " on" : ""}`} onClick={() => setCat(it.key)}>
                    {it.label}
                  </button>
                ))
              )}
            </div>
            <span className="spacer" />
            {sessionBar}
            <button className="btn" onClick={() => setThemeOpen((v) => !v)}>{t("界面")}</button>
            <button className="btn" onClick={() => void lib.scan()} disabled={lib.loading}>
              {lib.loading ? t("扫描中") : t("重新扫描")}
            </button>
          </header>
          {themePicker}

          <div
            className="console-stage"
            style={
              theme === "ps5" && selectedGame?.cover
                ? ({ "--ps-bg": `url("${selectedGame.cover}")` } as CSSProperties)
                : undefined
            }
          >
            {filtered.length === 0 ? (
              <div className="empty">
                <p>{lib.games.length ? t("这里没有符合条件的游戏") : t("点扫描看看本机装了什么")}</p>
              </div>
            ) : (
              <div className="row-track">{tileList(filtered)}</div>
            )}
          </div>

          <footer className={theme === "ps5" ? "console-foot ps-foot" : "console-foot sw-foot"}>
            {theme === "ps5" ? (
              <>
                <div className="ps-titles">
                  {selectedGame ? (
                    <GameLogo key={selectedGame.id} game={selectedGame} className="ps-logo" />
                  ) : (
                    <div className="ps-name">{t("选择一个游戏")}</div>
                  )}
                  {selectedGame && lib.totalSeconds(selectedGame) >= 60 && (
                    <div className="ps-sub">
                      {t("游玩时长")} {humanPlaytime(lib.totalSeconds(selectedGame))}
                    </div>
                  )}
                </div>
                <button
                  className="ps-play"
                  disabled={!selectedGame}
                  onClick={() => selectedGame && void play(selectedGame)}
                >
                  {selectedGame && playingId === selectedGame.id ? t("正在运行") : t("开始游戏")}
                </button>
                <button
                  className="ps-more"
                  disabled={!selectedGame}
                  onClick={() => selectedGame && setDetailOpen(true)}
                  aria-label={t("详情")}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
                    <circle cx="3" cy="8" r="1.4" />
                    <circle cx="8" cy="8" r="1.4" />
                    <circle cx="13" cy="8" r="1.4" />
                  </svg>
                </button>
                <span className="spacer" />
                <span className="ps-hint">{t("← → 选择 · 双击启动 · Esc 退出全屏")}</span>
              </>
            ) : (
              <>
                <span className="sw-user">
                  <span className="sw-avatar" />
                  {t("本机")}
                </span>
                <span className="spacer" />
                <span className="sw-mid">
                  {t("累计游玩")} {humanPlaytime(lib.libraryTotal) || "—"} · {lib.games.length} {t("个游戏")}
                </span>
                <span className="spacer" />
                <span className="sw-right">
                  {new Date(tick).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}
                  <span className="sw-bars" aria-hidden>
                    <i /><i /><i />
                  </span>
                </span>
              </>
            )}
          </footer>

          {detailPanel}
        </>
      ) : (
        <>
          {/* 窗口风格：顶栏 + 工具条 + 网格；steam 主题额外有左侧分类栏 */}
          <header className="topbar" data-tauri-drag-region
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          const el = e.target as HTMLElement;
          if (el.closest("button, input, a, select, .pref-group")) return;
          void import("@tauri-apps/api/core")
            .then(({ invoke }) => invoke("win_start_drag"))
            .catch(() => {});
        }}
        >
            <span className="brand">Shadowmoon <b>Games</b></span>
            {sessionBar}
            <span className="spacer" data-tauri-drag-region />
            <button className="btn" onClick={() => setThemeOpen((v) => !v)}>{t("界面")}</button>
            <button className="btn" onClick={() => void lib.scan()} disabled={lib.loading}>
              {lib.loading ? t("扫描中") : lib.games.length ? t("重新扫描") : t("扫描")}
            </button>
            <button className="btn" onClick={() => setAdding(true)}>{t("添加")}</button>
            <PreferenceControls />
            {winControls}
          </header>
          {themePicker}

          {/* Steam 的顶部状态条：真机这里常年挂着下载/好友状态。
              我们没有那些数据，就照实显示自己的——扫描状态和资料进度 */}
          {theme === "steam" && (
            <div className="steam-statusbar">
              <span className={`ss-pip${lib.loading ? " busy" : ""}`} />
              <span className="ss-text">
                {lib.loading
                  ? t("正在扫描磁盘…")
                  : `${lib.games.length} ${t("个游戏")}${totalSize > 0 ? ` · ${humanSize(totalSize)}` : ""}`}
              </span>
              <span className="spacer" />
              <span className="ss-right">
                {lib.scraping ? t("正在读取资料…") : `${scrapedCount} ${t("个已有资料")}`}
              </span>
            </div>
          )}

          <div className="body">
            {theme === "steam" && (
              <aside className="sidebar">
                <div className="side-head">{t("库")}</div>
                <div className="side-list">
                  {filtered.map((g) => (
                    <button
                      key={g.id}
                      className={`side-item${selected === g.id ? " on" : ""}${playingId === g.id ? " live" : ""}`}
                      onClick={() => {
                        setSelected(g.id);
                        setDetailOpen(true);
                      }}
                      onDoubleClick={() => void play(g)}
                      title={g.name}
                    >
                      <span className="side-thumb">
                        {g.cover ? <img src={g.cover} alt="" loading="lazy" /> : <b>{g.name.charAt(0)}</b>}
                      </span>
                      <span className="side-name">{g.name}</span>
                      {playingId === g.id && <span className="side-live" />}
                    </button>
                  ))}
                </div>
                <div className="side-groups">{categoryNav}</div>
              </aside>
            )}

            <div className="main">
              <div className="toolbar">
                <div className="filters view-switch">
                  <button className={`chip${view === "library" ? " on" : ""}`} onClick={() => setView("library")}>
                    {t("库")}
                  </button>
                  <button className={`chip${view === "wall" ? " on" : ""}`} onClick={() => setView("wall")}>
                    {t("墙")}
                  </button>
                </div>
                {theme !== "steam" && (
                  <div className="filters cats-row">
                    <button className={`chip${cat === "all" ? " on" : ""}`} onClick={() => setCat("all")}>
                      {t("全部")} <b>{lib.games.length}</b>
                    </button>
                    {groups.map((grp) =>
                      grp.items.map((it) => (
                        <button
                          key={it.key}
                          className={`chip${cat === it.key ? " on" : ""}`}
                          onClick={() => setCat(it.key)}
                        >
                          {it.label} <b>{it.count}</b>
                        </button>
                      ))
                    )}
                  </div>
                )}
                <span className="spacer" />
                <select
                  className="sort"
                  value={sort}
                  onChange={(e) => setSort(e.target.value as SortKey)}
                  aria-label={t("排序")}
                >
                  {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
                    <option key={k} value={k}>{t(SORT_LABEL[k])}</option>
                  ))}
                </select>
                <input
                  className="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t("搜索")}
                  spellCheck={false}
                />
              </div>

              {/* Steam 的辨识度一半在这条横幅上：大图 + 一行字 + 一个蓝按钮 */}
              {theme === "steam" && view === "library" && heroGame && (
                <div
                  className="steam-hero"
                  style={
                    heroGame.cover
                      ? { backgroundImage: `linear-gradient(90deg, #0e1621 6%, rgba(14,22,33,0.55) 55%, rgba(14,22,33,0) 100%), url("${heroGame.cover}")` }
                      : undefined
                  }
                >
                  <div className="steam-hero-inner">
                    <div className="steam-hero-name">{heroGame.name}</div>
                    <div className="steam-hero-sub">
                      {(() => {
                        const secs = lib.totalSeconds(heroGame);
                        const lp = lib.lastPlayedOf(heroGame);
                        const bits: string[] = [];
                        if (secs >= 60) bits.push(`${t("游玩时长")} ${humanPlaytime(secs)}`);
                        if (lp > 0) bits.push(t("最近游玩"));
                        if (heroGame.size > 0) bits.push(`${heroGame.size / 1024 ** 3 >= 10 ? Math.round(heroGame.size / 1024 ** 3) : (heroGame.size / 1024 ** 3).toFixed(1)} GB`);
                        return bits.join(" · ") || t("还没玩过");
                      })()}
                    </div>
                    <div className="steam-hero-actions">
                      <button className="steam-play" onClick={() => void play(heroGame)}>
                        {playingId === heroGame.id ? t("正在运行") : t("开始游戏")}
                      </button>
                      <button className="steam-more" onClick={() => { setSelected(heroGame.id); setDetailOpen(true); }}>
                        {t("详情")}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <div className="grid-wrap">
                {filtered.length === 0 ? (
                  <div className="empty">
                    <p>{lib.games.length ? t("没有匹配的游戏") : t("点扫描看看本机装了什么")}</p>
                    {lib.info && lib.games.length === 0 && (
                      <p className="hint-line">
                        {lib.info.steamRoot
                          ? `${t("检测到")} ${lib.info.steamLibraries} ${t("个 Steam 库")}`
                          : t("未检测到 Steam")}
                        {" · "}
                        {lib.info.epic ? "Epic ✓" : t("未检测到 Epic")}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className={view === "wall" ? "wall" : "grid"}>{tileList(filtered)}</div>
                )}
              </div>

              {detailPanel}
            </div>
          </div>
        </>
      )}

      {adding && (
        <div className="mask" onClick={() => setAdding(false)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <h3>{t("添加游戏")}</h3>
            <label className="field">
              <span>{t("游戏名")}</span>
              <input value={newName} onChange={(e) => setNewName(e.target.value)} spellCheck={false} />
            </label>
            <label className="field">
              <span>{t("程序路径")}</span>
              <div className="row">
                <input value={newExe} readOnly placeholder="…" />
                <button className="btn" onClick={() => void pickExe()}>{t("选择可执行文件")}</button>
              </div>
            </label>
            <div className="actions">
              <button className="btn ghost" onClick={() => setAdding(false)}>{t("取消")}</button>
              <button className="btn primary" onClick={() => void addGame()}>{t("确定")}</button>
            </div>
          </div>
        </div>
      )}

      {toast && <div className={`toast${toast.bad ? " bad" : ""}`}>{td(toast.msg)}</div>}
    </div>
  );
}
