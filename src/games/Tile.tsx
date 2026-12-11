import { useState } from "react";

import type { Game } from "./useLibrary";

/** 封面加载失败时用首字母，比一个灰方块有辨识度 */
export function Cover({ game, className = "" }: { game: Game; className?: string }) {
  const [failed, setFailed] = useState(false);
  const letter =
    game.name.replace(/[^A-Za-z0-9\u4e00-\u9fa5]/g, "").charAt(0) || "?";

  if (!game.cover || failed) {
    return (
      <div className={`cover fallback ${className}`}>
        <span>{letter.toUpperCase()}</span>
      </div>
    );
  }
  return (
    <div className={`cover ${className}`}>
      <img src={game.cover} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />
    </div>
  );
}

interface TileProps {
  game: Game;
  selected: boolean;
  playtime: string;
  sourceLabel: string;
  /** 正在玩的时候角上留一个点 */
  playing: boolean;
  onSelect: () => void;
  onPlay: () => void;
}

/**
 * 一个卡片在四个主题里长得都不一样，但结构只有这一份。
 * 变形全部交给 CSS（`[data-theme]` 作用域），组件不感知主题——
 * 否则「加一个主题」就变成「改一遍组件」，早晚会漏掉某个分支。
 */
export function Tile({ game, selected, playtime, sourceLabel, playing, onSelect, onPlay }: TileProps) {
  return (
    <button
      type="button"
      className={`tile${selected ? " on" : ""}${playing ? " playing" : ""}`}
      data-id={game.id}
      onClick={onSelect}
      onDoubleClick={onPlay}
      title={`${game.name}\n双击启动`}
    >
      <div className="tile-art">
        <Cover game={game} />
        {playing && <span className="tile-live" aria-label="正在运行" />}
      </div>
      <div className="tile-info">
        <div className="tile-name">{game.name}</div>
        <div className="tile-sub">
          <span className="src">{sourceLabel}</span>
          {playtime && <span>{playtime}</span>}
        </div>
      </div>
    </button>
  );
}
