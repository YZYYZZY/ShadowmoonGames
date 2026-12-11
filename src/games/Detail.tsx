import { useI18n } from "../lib/i18n";
import { Cover } from "./Tile";
import type { Game, ScrapeInfo } from "./useLibrary";

export function humanSize(bytes: number): string {
  if (!bytes) return "";
  const gb = bytes / 1024 / 1024 / 1024;
  return gb >= 1 ? `${gb.toFixed(gb >= 10 ? 0 : 1)} GB` : `${(bytes / 1024 / 1024).toFixed(0)} MB`;
}

function playtimeText(secs: number, t: (k: string) => string): string {
  if (!secs || secs < 60) return t("没记录");
  const h = secs / 3600;
  if (h >= 1) return `${h >= 100 ? Math.round(h) : h.toFixed(1)} ${t("小时")}`;
  return `${Math.round(secs / 60)} ${t("分钟")}`;
}

interface Props {
  game: Game;
  info: ScrapeInfo | undefined;
  scraping: boolean;
  seconds: number;
  lastPlayed: number;
  playing: boolean;
  sourceLabel: string;
  onClose: () => void;
  onPlay: () => void;
  onScrape: () => void;
  onOpenFolder: () => void;
  onRemove: () => void;
}

export function Detail({
  game,
  info,
  scraping,
  seconds,
  lastPlayed,
  playing,
  sourceLabel,
  onClose,
  onPlay,
  onScrape,
  onOpenFolder,
  onRemove,
}: Props) {
  const { t } = useI18n();

  const agoText = (() => {
    if (!lastPlayed) return t("从未");
    const mins = Math.floor((Date.now() - lastPlayed) / 60000);
    if (mins < 1) return t("刚刚");
    if (mins < 60) return `${mins} ${t("分钟前")}`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs} ${t("小时前")}`;
    return `${Math.floor(hrs / 24)} ${t("天前")}`;
  })();

  const developers = info?.developers?.filter(Boolean) ?? [];
  const genres = info?.genres?.filter(Boolean) ?? [];

  return (
    <aside className="detail" aria-label={game.name}>
      {/* 背景氛围图：主机主题下它是整屏底图，窗口主题下是一块模糊衬底 */}
      <div className="detail-hero">
        {game.cover ? <img src={game.cover} alt="" /> : <div className="detail-hero-blank" />}
      </div>

      <div className="detail-body">
        <div className="detail-head">
          <Cover game={game} className="detail-cover" />
          <div className="detail-title">
            <h2>{game.name}</h2>
            <div className="detail-line">
              {sourceLabel}
              {genres.length > 0 && ` · ${genres.slice(0, 2).join(" / ")}`}
              {info?.releaseDate && ` · ${info.releaseDate}`}
            </div>
            {info?.metacritic != null && (
              <div className={`detail-score${info.metacritic >= 75 ? " good" : info.metacritic < 60 ? " bad" : ""}`}>
                {info.metacritic}
                <span>{t("媒体均分")}</span>
              </div>
            )}
          </div>
          <button className="detail-close" onClick={onClose} aria-label={t("关闭")}>
            <svg width="12" height="12" viewBox="0 0 12 12">
              <path d="m2 2 8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.3" />
            </svg>
          </button>
        </div>

        {info?.shortDescription ? (
          <p className="detail-desc">{info.shortDescription}</p>
        ) : (
          <p className="detail-desc muted">
            {scraping
              ? t("正在读取资料…")
              : game.source === "steam"
              ? t("还没有这个游戏的资料")
              : t("这个平台没有公开的资料接口")}
          </p>
        )}

        <dl className="detail-stats">
          <div>
            <dt>{t("游玩时长")}</dt>
            <dd>{playtimeText(seconds, t)}</dd>
          </div>
          <div>
            <dt>{t("最近游玩")}</dt>
            <dd>{agoText}</dd>
          </div>
          <div>
            <dt>{t("占用空间")}</dt>
            <dd>{humanSize(game.size) || "—"}</dd>
          </div>
          {developers.length > 0 && (
            <div>
              <dt>{t("开发商")}</dt>
              <dd>{developers.slice(0, 2).join(", ")}</dd>
            </div>
          )}
        </dl>

        <div className="detail-actions">
          <button className={`btn primary block${playing ? " live" : ""}`} onClick={onPlay}>
            {playing ? t("正在运行") : t("启动")}
          </button>
          <div className="detail-minor">
            {game.path && (
              <button className="btn ghost" onClick={onOpenFolder}>
                {t("打开文件夹")}
              </button>
            )}
            {game.source === "steam" && (
              <button className="btn ghost" onClick={onScrape} disabled={scraping}>
                {t("刷新资料")}
              </button>
            )}
            {game.source === "manual" && (
              <button className="btn ghost danger" onClick={onRemove}>
                {t("移除")}
              </button>
            )}
          </div>
        </div>
      </div>
    </aside>
  );
}
