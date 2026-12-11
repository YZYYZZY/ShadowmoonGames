import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isShell } from "../lib/format";

export interface Game {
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

export interface DetectInfo {
  steamRoot: string;
  steamLibraries: number;
  epic: boolean;
}

export interface ScrapeInfo {
  ok: boolean;
  name: string;
  shortDescription: string;
  developers: string[];
  publishers: string[];
  genres: string[];
  releaseDate: string;
  metacritic: number | null;
  isFree: boolean;
  headerImage?: string;
}

const isTauri = isShell();

/* ---------------- 刮削缓存 ---------------- */

const SCRAPE_URL = "https://shadowmoon-web.pages.dev/api/games/scrape";

/** 7 天。简介和类型几乎不变，反复请求既慢又容易被限流 */
const SCRAPE_TTL = 7 * 24 * 3600 * 1000;
const SCRAPE_KEY = "shadowmoon.games.scraped";

type ScrapeCache = Record<string, { at: number; info: ScrapeInfo }>;

function loadScrapeCache(): ScrapeCache {
  try {
    const raw = localStorage.getItem(SCRAPE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as ScrapeCache;
    const now = Date.now();
    const out: ScrapeCache = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && v.info && now - v.at < SCRAPE_TTL) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function saveScrapeCache(c: ScrapeCache): void {
  try {
    localStorage.setItem(SCRAPE_KEY, JSON.stringify(c));
  } catch {
    /* 配额满了就放弃缓存，不影响功能 */
  }
}

/* ---------------- 时长格式化 ---------------- */

/** 秒 → 「12.5 小时」/「48 分钟」。0 显示空，交给调用方决定怎么表达「没有」 */
export function humanPlaytime(secs: number): string {
  if (!secs || secs < 60) return "";
  const h = secs / 3600;
  if (h >= 1) return `${h >= 100 ? Math.round(h) : h.toFixed(1)} 小时`;
  return `${Math.round(secs / 60)} 分钟`;
}

/* ---------------- 主 hook ---------------- */

export function useLibrary() {
  const [games, setGames] = useState<Game[]>([]);
  const [loading, setLoading] = useState(false);
  const [info, setInfo] = useState<DetectInfo | null>(null);
  const [scraped, setScraped] = useState<Record<string, ScrapeInfo>>(() => {
    const c = loadScrapeCache();
    const out: Record<string, ScrapeInfo> = {};
    for (const [k, v] of Object.entries(c)) out[k] = v.info;
    return out;
  });
  const [scraping, setScraping] = useState(false);
  /** 本地计时（秒），键是 game.id */
  const [playtime, setPlaytime] = useState<Record<string, number>>({});
  /** Steam 自己的统计（秒 + 最后游玩），键是 appid */
  const [steamStats, setSteamStats] = useState<Record<string, { seconds: number; lastPlayed: number }>>({});

  /** 正在玩的那一个。null = 没在玩 */
  const [session, setSession] = useState<{ id: string; name: string; startedAt: number } | null>(null);
  const flushedRef = useRef(0);
  const sessionRef = useRef<{ id: string; startedAt: number } | null>(null);

  const scan = useCallback(async () => {
    setLoading(true);
    try {
      if (!isTauri) {
        setGames(DEMO_GAMES);
        setInfo({ steamRoot: "C:\\Program Files (x86)\\Steam", steamLibraries: 2, epic: true });
        return;
      }
      const list = await invoke<Game[]>("scan_games");
      setGames(list);
      setInfo(await invoke<DetectInfo>("detect_info"));
    } finally {
      setLoading(false);
    }
  }, []);

  // 时长：本地账本 + Steam 统计，各拿一次
  useEffect(() => {
    if (!isTauri) {
      setPlaytime(DEMO_PLAYTIME);
      return;
    }
    void (async () => {
      try {
        setPlaytime(await invoke<Record<string, number>>("playtime_all"));
        setSteamStats(await invoke<Record<string, { seconds: number; lastPlayed: number }>>("steam_playtimes"));
      } catch {
        /* 读不到就当没有，不影响浏览 */
      }
    })();
  }, []);

  useEffect(() => {
    void scan();
  }, [scan]);

  /* ---------------- 会话计时 ---------------- */

  const flushSession = useCallback(async () => {
    const s = sessionRef.current;
    if (!s) return;
    const total = Math.floor((Date.now() - s.startedAt) / 1000);
    const delta = total - flushedRef.current;
    if (delta <= 0) return;
    flushedRef.current = total;

    setPlaytime((p) => ({ ...p, [s.id]: (p[s.id] ?? 0) + delta }));
    if (isTauri) {
      try {
        await invoke("playtime_add", { id: s.id, seconds: delta });
      } catch {
        /* 写失败就退回内存值，下次会话还能补 */
      }
    }
  }, []);

  const startSession = useCallback(
    (g: Game) => {
      // 切换游戏前先把上一段结算掉，否则那段时间会粘到新游戏头上
      void flushSession();
      flushedRef.current = 0;
      sessionRef.current = { id: g.id, startedAt: Date.now() };
      setSession({ id: g.id, name: g.name, startedAt: Date.now() });
    },
    [flushSession]
  );

  const stopSession = useCallback(() => {
    void flushSession();
    flushedRef.current = 0;
    sessionRef.current = null;
    setSession(null);
  }, [flushSession]);

  // 每 15 秒看一次：够及时，又不至于频繁写盘。
  // 累计满 60 秒才落盘——写盘次数是「每秒一次」和「每分钟一次」的 60 倍差距，
  // 而丢掉的那部分最多 60 秒，对这个功能完全无所谓。
  useEffect(() => {
    if (!session) return;
    const tick = window.setInterval(() => {
      const s = sessionRef.current;
      if (!s) return;
      const total = Math.floor((Date.now() - s.startedAt) / 1000);
      if (total - flushedRef.current >= 60) void flushSession();
    }, 15_000);
    return () => window.clearInterval(tick);
  }, [session, flushSession]);

  // 关窗口前把最后一段存下来
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void flushSession();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onHide);
    };
  }, [flushSession]);

  /* ---------------- 刮削 ---------------- */

  const mergeScrape = useCallback((items: Record<string, ScrapeInfo>) => {
    if (!Object.keys(items).length) return;
    setScraped((prev) => ({ ...prev, ...items }));
    const c = loadScrapeCache();
    const now = Date.now();
    for (const [k, v] of Object.entries(items)) c[k] = { at: now, info: v };
    saveScrapeCache(c);
  }, []);

  /** 批量刮削。Steam 的 appdetails 支持一次问多个，别一个游戏发一次请求 */
  const scrape = useCallback(
    async (appids: string[]) => {
      const want = Array.from(new Set(appids.filter(Boolean)));
      if (!want.length) return;
      setScraping(true);
      try {
        // 每批 20 个：再多 Steam 会返回很大一坨，也不好失败重试
        for (let i = 0; i < want.length; i += 20) {
          const chunk = want.slice(i, i + 20);
          const res = await fetch(`${SCRAPE_URL}?appids=${encodeURIComponent(chunk.join(","))}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const raw = (await res.json()) as
            | { apps?: Record<string, ScrapeInfo> }
            | Record<string, ScrapeInfo>;
          // 兼容两种返回形状：{ apps: {...} } 或直接 { appid: {...} }
          const map =
            (raw as { apps?: Record<string, ScrapeInfo> }).apps ??
            (raw as Record<string, ScrapeInfo>);
          mergeScrape(map);
        }
      } finally {
        setScraping(false);
      }
    },
    [mergeScrape]
  );

  /* ---------------- 时长汇总 ---------------- */

  /**
   * Steam 游戏优先用 Steam 的数字：它是「真实总时长」，含以前玩的；
   * 本地计时只能记到「从本应用启动的那部分」，先用它兜底。
   */
  const totalSeconds = useCallback(
    (g: Game): number => {
      const local = playtime[g.id] ?? 0;
      if (g.source === "steam" && g.appid) {
        const s = steamStats[g.appid]?.seconds ?? 0;
        return Math.max(s, local);
      }
      return local;
    },
    [playtime, steamStats]
  );

  const lastPlayedOf = useCallback(
    (g: Game): number => {
      const local = g.lastPlayed;
      const steam = g.source === "steam" ? (steamStats[g.appid]?.lastPlayed ?? 0) : 0;
      return Math.max(local, steam);
    },
    [steamStats]
  );

  /** 总时长（用于「今年玩了多久」这种汇总） */
  const libraryTotal = useMemo(() => games.reduce((s, g) => s + totalSeconds(g), 0), [games, totalSeconds]);

  return {
    games,
    loading,
    info,
    scan,
    scraped,
    scraping,
    scrape,
    playtime,
    totalSeconds,
    lastPlayedOf,
    libraryTotal,
    session,
    startSession,
    stopSession,
    flushSession,
  };
}

/* ---------------- 预览用假数据 ---------------- */

const now = Date.now();

export const DEMO_GAMES: Game[] = [
  { id: "steam:570", name: "Dota 2", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/570/header.jpg", size: 42e9, lastPlayed: now - 3600_000, appid: "570", exe: "" },
  { id: "steam:730", name: "Counter-Strike 2", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/730/header.jpg", size: 28e9, lastPlayed: now - 86400_000, appid: "730", exe: "" },
  { id: "steam:1091500", name: "Cyberpunk 2077", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/1091500/header.jpg", size: 72e9, lastPlayed: now - 5 * 86400_000, appid: "1091500", exe: "" },
  { id: "steam:271590", name: "Grand Theft Auto V", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/271590/header.jpg", size: 105e9, lastPlayed: 0, appid: "271590", exe: "" },
  { id: "steam:413150", name: "Stardew Valley", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/413150/header.jpg", size: 1.2e9, lastPlayed: now - 12 * 86400_000, appid: "413150", exe: "" },
  { id: "steam:1174180", name: "Red Dead Redemption 2", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/1174180/header.jpg", size: 120e9, lastPlayed: 0, appid: "1174180", exe: "" },
  { id: "epic:Sugar", name: "Fortnite", source: "epic", path: "", cover: "", size: 0, lastPlayed: 0, appid: "Sugar", exe: "" },
  { id: "steam:292030", name: "The Witcher 3", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/292030/header.jpg", size: 50e9, lastPlayed: now - 40 * 86400_000, appid: "292030", exe: "" },
  { id: "steam:1245620", name: "ELDEN RING", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/1245620/header.jpg", size: 60e9, lastPlayed: now - 2 * 86400_000, appid: "1245620", exe: "" },
  { id: "steam:1145360", name: "Hades", source: "steam", path: "", cover: "https://cdn.cloudflare.steamstatic.com/steam/apps/1145360/header.jpg", size: 15e9, lastPlayed: now - 20 * 86400_000, appid: "1145360", exe: "" },
];

const DEMO_PLAYTIME: Record<string, number> = {
  "steam:570": 612 * 3600,
  "steam:730": 148 * 3600,
  "steam:1091500": 42 * 3600,
  "steam:271590": 0,
  "steam:413150": 96 * 3600,
  "steam:1174180": 0,
  "epic:Sugar": 8 * 3600,
  "steam:292030": 130 * 3600,
  "steam:1245620": 77 * 3600,
  "steam:1145360": 24 * 3600,
};
