import type { Game } from "./useLibrary";

const DAY = 86_400_000;

export interface CatItem {
  key: string;
  label: string;
  count: number;
}

export interface CatGroup {
  key: string;
  label: string;
  items: CatItem[];
}

export interface CatContext {
  genresOf: (g: Game) => string[];
  lastPlayedOf: (g: Game) => number;
  totalSeconds: (g: Game) => number;
  sourceLabel: Record<string, string>;
}

/** 状态类的四个筐。阈值都取「人会有感觉」的整数，不是精确统计 */
const STATE_RULES: Record<string, (g: Game, ctx: CatContext) => boolean> = {
  recent: (g, ctx) => {
    const t = ctx.lastPlayedOf(g);
    return t > 0 && Date.now() - t <= 7 * DAY;
  },
  never: (g, ctx) => ctx.lastPlayedOf(g) === 0,
  stale: (g, ctx) => {
    const t = ctx.lastPlayedOf(g);
    return t > 0 && Date.now() - t > 30 * DAY;
  },
  heavy: (g, ctx) => ctx.totalSeconds(g) >= 20 * 3600,
};

export const STATE_LABEL: Record<string, string> = {
  recent: "最近七天玩过",
  never: "从未启动",
  stale: "一个月没动",
  heavy: "超过 20 小时",
};

export function buildCategories(games: Game[], ctx: CatContext): CatGroup[] {
  const groups: CatGroup[] = [];

  // 平台
  const srcCount: Record<string, number> = {};
  for (const g of games) srcCount[g.source] = (srcCount[g.source] ?? 0) + 1;
  const srcItems: CatItem[] = Object.entries(srcCount)
    .map(([k, n]) => ({ key: `source:${k}`, label: ctx.sourceLabel[k] ?? k, count: n }))
    .sort((a, b) => b.count - a.count);
  if (srcItems.length) groups.push({ key: "source", label: "平台", items: srcItems });

  // 状态
  const stateItems: CatItem[] = Object.entries(STATE_RULES)
    .map(([k, fn]) => ({
      key: `state:${k}`,
      label: STATE_LABEL[k],
      count: games.filter((g) => fn(g, ctx)).length,
    }))
    .filter((x) => x.count > 0);
  if (stateItems.length) groups.push({ key: "state", label: "状态", items: stateItems });

  // 类型：只统计已经刮到资料的，没刮的部分不该凭空出现在分类里
  const genreCount: Record<string, number> = {};
  for (const g of games) {
    for (const genre of ctx.genresOf(g)) {
      const k = genre.trim();
      if (k) genreCount[k] = (genreCount[k] ?? 0) + 1;
    }
  }
  const genreItems: CatItem[] = Object.entries(genreCount)
    .filter(([, n]) => n >= 1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 14)
    .map(([k, n]) => ({ key: `genre:${k}`, label: k, count: n }));
  if (genreItems.length) groups.push({ key: "genre", label: "类型", items: genreItems });

  return groups;
}

export function matchCategory(g: Game, key: string, ctx: CatContext): boolean {
  if (!key || key === "all") return true;
  const [kind, value] = key.split(/:(.+)/);
  switch (kind) {
    case "source":
      return g.source === value;
    case "state":
      return (STATE_RULES[value] ?? (() => true))(g, ctx);
    case "genre":
      return ctx.genresOf(g).some((x) => x.trim() === value);
    default:
      return true;
  }
}

const SORTS: Record<string, (a: Game, b: Game, ctx: CatContext) => number> = {
  recent: (a, b, ctx) => ctx.lastPlayedOf(b) - ctx.lastPlayedOf(a),
  name: (a, b) => a.name.localeCompare(b.name, "zh-CN"),
  playtime: (a, b, ctx) => ctx.totalSeconds(b) - ctx.totalSeconds(a),
  size: (a, b) => b.size - a.size,
};

export type SortKey = keyof typeof SORTS;

export const SORT_LABEL: Record<SortKey, string> = {
  recent: "最近游玩",
  name: "名称",
  playtime: "游玩时长",
  size: "占用空间",
};

export function sortGames(list: Game[], key: SortKey, ctx: CatContext): Game[] {
  const fn = SORTS[key] ?? SORTS.recent;
  return [...list].sort((a, b) => fn(a, b, ctx));
}
