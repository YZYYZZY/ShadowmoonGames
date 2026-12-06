import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useI18n, PreferenceControls } from "./lib/i18n";
import { isShell } from "./lib/format";

interface Game {
  id: string;
  name: string;
  source: string;
  path: string;
  cover: string;
  size: number;
  lastPlayed: number;
  appid: string;
  exe: string;
}

interface DetectInfo {
  steamRoot: string;
  steamLibraries: number;
  epic: boolean;
}

const isTauri = isShell();

/** 刮削回来的资料（走自家 Pages Functions 中转，不直连 Steam） */
const SCRAPE_URL = "https://shadowmoon-web.pages.dev/api/games/scrape";

interface ScrapeInfo {
  ok: boolean;
  name: string;
  shortDescription: string;
  developers: string[];
  publishers: string[];
  genres: string[];
  releaseDate: string;
  metacritic: number | null;
  isFree: boolean;
}

/** 浏览器预览用的假数据 */
const DEMO: Game[] = [
  { id: "steam:570", name: "Dota 2", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/570/header.jpg", size: 42e9, lastPlayed: Date.now() - 3600_000, appid: "570", exe: "" },
  { id: "steam:730", name: "Counter-Strike 2", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/730/header.jpg", size: 28e9, lastPlayed: Date.now() - 86400_000, appid: "730", exe: "" },
  { id: "steam:1091500", name: "Cyberpunk 2077", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/1091500/header.jpg", size: 72e9, lastPlayed: Date.now() - 5 * 86400_000, appid: "1091500", exe: "" },
  { id: "steam:271590", name: "Grand Theft Auto V", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/271590/header.jpg", size: 105e9, lastPlayed: 0, appid: "271590", exe: "" },
  { id: "steam:413150", name: "Stardew Valley", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/413150/header.jpg", size: 1.2e9, lastPlayed: Date.now() - 12 * 86400_000, appid: "413150", exe: "" },
  { id: "steam:1174180", name: "Red Dead Redemption 2", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/1174180/header.jpg", size: 120e9, lastPlayed: 0, appid: "1174180", exe: "" },
  { id: "epic:Sugar", name: "Fortnite", source: "epic", path: "", cover: "", size: 0, lastPlayed: 0, appid: "Sugar", exe: "" },
  { id: "steam:292030", name: "The Witcher 3", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/292030/header.jpg", size: 50e9, lastPlayed: 0, appid: "292030", exe: "" },
];

const SRC_LABEL: Record<string, string> = { steam: "Steam", epic: "Epic", manual: "手动" };

function humanSize(bytes: number): string {
  if (!bytes) return "";
  const gb = bytes / 1024 / 1024 / 1024;
  return gb >= 1 ? `${gb.toFixed(gb >= 10 ? 0 : 1)} GB` : `${(bytes / 1024 / 1024).toFixed(0)} MB`;
}

function ago(ts: number, t: (k: string, v?: Record<string, string | number>) => string): string {
  if (!ts) return t("从未");
  const mins = Math.floor((Date.now() - ts) / 60000);
  if (mins < 1) return t("刚刚");
  if (mins < 60) return t("{n} 分钟前", { n: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return t("{n} 小时前", { n: hrs });
  return t("{n} 天前", { n: Math.floor(hrs / 24) });
}

/** 封面加载失败时用首字母，比一个灰色方块有辨识度 */
function Cover({ game }: { game: Game }) {
  const [failed, setFailed] = useState(false);
  const letter = game.name.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, "").charAt(0) || "?";

  if (!game.cover || failed) {
    return (
      <div className="cover fallback">
        <span>{letter.toUpperCase()}</span>
      </div>
    );
  }
  return (
    <div className="cover">
      <img src={game.cover} alt="" loading="lazy" onError={() => setFailed(true)} />
    </div>
  );
}

export default function App() {
  const { t, td } = useI18n();
  const [games, setGames] = useState<Game[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [selected, setSelected] = useState<string>("");
  const [info, setInfo] = useState<DetectInfo | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [newExe, setNewExe] = useState("");
  const [toast, setToast] = useState<{ msg: string; bad?: boolean } | null>(null);
  const [scraped, setScraped] = useState<Record<string, ScrapeInfo>>({});
  const [scraping, setScraping] = useState(false);
  const toastTimer = useRef<number | null>(null);

  const notify = useCallback((msg: string, bad = false) => {
    setToast({ msg, bad });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const scan = useCallback(async () => {
    setLoading(true);
    try {
      if (!isTauri) {
        setGames(DEMO);
        setInfo({ steamRoot: "C:\\Program Files (x86)\\Steam", steamLibraries: 2, epic: true });
        return;
      }
      const list = await invoke<Game[]>("scan_games");
      setGames(list);
      setInfo(await invoke<DetectInfo>("detect_info"));
    } catch (e) {
      notify(String(e), true);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void scan();
  }, [scan]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return games.filter(
      (g) =>
        (!sourceFilter || g.source === sourceFilter) &&
        (!q || g.name.toLowerCase().includes(q))
    );
  }, [games, query, sourceFilter]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { "": games.length };
    for (const g of games) c[g.source] = (c[g.source] ?? 0) + 1;
    return c;
  }, [games]);

  const play = useCallback(
    async (g: Game) => {
      try {
        if (!isTauri) {
          notify(t("预览模式：这里会启动 {name}", { name: g.name }));
          return;
        }
        await invoke("launch_game", { id: g.id, source: g.source, appid: g.appid, exe: g.exe });
        notify(t("正在启动 {name}", { name: g.name }));
      } catch (e) {
        notify(String(e), true);
      }
    },
    [notify, t]
  );

  const addGame = useCallback(async () => {
    if (!newName.trim() || !newExe.trim()) return;
    try {
      if (!isTauri) {
        setGames((prev) => [
          { id: `manual:${prev.length + 1}`, name: newName.trim(), source: "manual", path: "", cover: "", size: 0, lastPlayed: 0, appid: "", exe: newExe },
          ...prev,
        ]);
      } else {
        await invoke<Game[]>("add_manual_game", { name: newName.trim(), exe: newExe });
        await scan();
      }
      setAdding(false);
      setNewName("");
      setNewExe("");
    } catch (e) {
      notify(String(e), true);
    }
  }, [newName, newExe, scan, notify]);

  const pickExe = useCallback(async () => {
    if (!isTauri) return;
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "程序", extensions: ["exe"] }],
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
        if (!isTauri) {
          setGames((prev) => prev.filter((x) => x.id !== g.id));
        } else {
          await invoke<Game[]>("remove_manual_game", { id: g.id });
          await scan();
        }
        setSelected("");
      } catch (e) {
        notify(String(e), true);
      }
    },
    [scan, notify, t]
  );

  const selectedGame = games.find((g) => g.id === selected) ?? null;

  // 选中 Steam 游戏时拉一次资料。有缓存就不再请求——
  // 游戏简介一年也不变，反复打 Steam 既慢又容易被限流。
  useEffect(() => {
    if (!selectedGame || selectedGame.source !== "steam") return;
    const id = selectedGame.appid;
    if (!id || scraped[id]) return;

    let alive = true;
    setScraping(true);
    fetch(`${SCRAPE_URL}?appid=${encodeURIComponent(id)}`)
      .then((r) => r.json())
      .then((d: ScrapeInfo & { ok: boolean }) => {
        if (!alive || !d.ok) return;
        setScraped((prev) => ({ ...prev, [id]: d }));
      })
      .catch(() => {
        /* 刮不到就算了，封面和名字本来就有 */
      })
      .finally(() => {
        if (alive) setScraping(false);
      });

    return () => {
      alive = false;
    };
  }, [selectedGame, scraped]);

  return (
    <div className="app">
      <header className="topbar" data-tauri-drag-region>
        <span className="brand">Shadowmoon <b>Games</b></span>
        <span className="spacer" data-tauri-drag-region />
        <button className="btn" onClick={() => void scan()} disabled={loading}>
          {loading ? t("扫描中") : games.length ? t("重新扫描") : t("扫描")}
        </button>
        <button className="btn" onClick={() => setAdding(true)}>{t("添加")}</button>
        <PreferenceControls />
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
      </header>

      <div className="toolbar">
        <div className="filters">
          <button className={`chip${sourceFilter === "" ? " on" : ""}`} onClick={() => setSourceFilter("")}>
            {t("全部")} <b>{counts[""] ?? 0}</b>
          </button>
          {["steam", "epic", "manual"].map((s) =>
            counts[s] ? (
              <button key={s} className={`chip${sourceFilter === s ? " on" : ""}`} onClick={() => setSourceFilter(s)}>
                {SRC_LABEL[s]} <b>{counts[s]}</b>
              </button>
            ) : null
          )}
        </div>
        <span className="spacer" />
        <input
          className="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("搜索")}
          spellCheck={false}
        />
      </div>

      <div className="grid-wrap">
        {filtered.length === 0 ? (
          <div className="empty">
            <p>{games.length ? t("没有匹配的游戏") : t("点扫描看看本机装了什么")}</p>
            {info && games.length === 0 && (
              <p className="hint-line">
                {info.steamRoot
                  ? `${t("检测到")} ${info.steamLibraries} ${t("个 Steam 库")}`
                  : t("未检测到 Steam")}
                {" · "}
                {info.epic ? "Epic ✓" : t("未检测到 Epic")}
              </p>
            )}
          </div>
        ) : (
          <div className="grid">
            {filtered.map((g) => (
              <button
                key={g.id}
                className={`card${selected === g.id ? " on" : ""}`}
                onClick={() => setSelected(g.id)}
                onDoubleClick={() => void play(g)}
                title={`${g.name}${g.path ? `\n${g.path}` : ""}`}
              >
                <Cover game={g} />
                <div className="meta">
                  <div className="nm">{g.name}</div>
                  <div className="sub">
                    <span className="src">{SRC_LABEL[g.source] ?? g.source}</span>
                    {g.size > 0 && <span>{humanSize(g.size)}</span>}
                    {g.lastPlayed > 0 && <span>{ago(g.lastPlayed, t)}</span>}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {selectedGame && (
        <div className="dock">
          <div className="dock-info">
            <div className="dock-nm">{selectedGame.name}</div>
            <div className="dock-sub">
              {SRC_LABEL[selectedGame.source] ?? selectedGame.source}
              {selectedGame.size > 0 && ` · ${humanSize(selectedGame.size)}`}
              {selectedGame.lastPlayed > 0 && ` · ${t("最近游玩")} ${ago(selectedGame.lastPlayed, t)}`}
              {(() => {
                const info = scraped[selectedGame.appid];
                if (!info) return scraping ? ` · ${t("读取资料中")}` : "";
                const bits = [...(info.developers ?? []), ...(info.genres ?? [])].filter(Boolean);
                return bits.length ? ` · ${bits.join(" / ")}` : "";
              })()}
            </div>
            {(() => {
              const info = scraped[selectedGame.appid];
              return info?.shortDescription ? (
                <div className="dock-desc">{info.shortDescription}</div>
              ) : null;
            })()}
          </div>
          <button className="btn primary" onClick={() => void play(selectedGame)}>{t("启动")}</button>
          {selectedGame.source === "manual" && (
            <button className="btn ghost" onClick={() => void removeManual(selectedGame)}>{t("移除")}</button>
          )}
        </div>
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
