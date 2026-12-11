/**
 * 界面主题。
 *
 * 四个主题共用一份数据和一个组件树——主题只决定「怎么摆」与「用什么色」。
 * 如果每个主题各写一套界面，改一个功能要改四遍，很快就会只改一个然后开始漂移。
 *
 * 关于「仿制」的边界：这里借用的是**布局语言**（竖排列表 / 横向焦点 / 方块网格），
 * 配色和图标全部来自 Shadowmoon 自己的体系，不使用任何平台的商标或标识。
 * 认得出「这是主机风格」就够了，不需要也不应该让人误以为是官方界面。
 */

export type ThemeId = "default" | "steam" | "switch" | "ps5";

export interface ThemeMeta {
  id: ThemeId;
  /** 显示名 */
  name: string;
  /** 一句话说明这个主题的特点 */
  hint: string;
  /** 切成这个主题时默认要不要全屏 */
  fullscreen: boolean;
  /** 内容区排布：grid = 网格，row = 单行横向（主机风格） */
  layout: "grid" | "row";
  /** 卡片比例 */
  aspect: "wide" | "poster" | "square";
}

export const THEMES: ThemeMeta[] = [
  {
    id: "default",
    name: "默认",
    hint: "窗口化，信息密度最高",
    fullscreen: false,
    layout: "grid",
    aspect: "wide",
  },
  {
    id: "steam",
    name: "Steam",
    hint: "左侧竖列导航，横条封面",
    fullscreen: false,
    layout: "grid",
    aspect: "wide",
  },
  {
    id: "switch",
    name: "Switch 2",
    hint: "全屏，横向方块图标",
    fullscreen: true,
    layout: "row",
    aspect: "square",
  },
  {
    id: "ps5",
    name: "PS5",
    hint: "全屏，横向大卡与背景氛围",
    fullscreen: true,
    layout: "row",
    aspect: "poster",
  },
];

export function themeMeta(id: ThemeId): ThemeMeta {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** 把主题写到 <html data-theme>，CSS 靠它切变量 */
export function applyTheme(id: ThemeId): void {
  document.documentElement.dataset.theme = id;
}

const KEY = "shadowmoon.games.theme";

export function loadTheme(): ThemeId {
  // ?theme=ps5 可以直接指定：调界面和截图对比时省得每次都点一遍
  try {
    const q = new URLSearchParams(location.search).get("theme");
    if (THEMES.some((t) => t.id === q)) return q as ThemeId;
  } catch {
    /* 非浏览器环境，忽略 */
  }
  const v = typeof localStorage !== "undefined" ? localStorage.getItem(KEY) : null;
  return THEMES.some((t) => t.id === v) ? (v as ThemeId) : "default";
}

export function saveTheme(id: ThemeId): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* 隐私模式写不进去，无所谓 */
  }
}
