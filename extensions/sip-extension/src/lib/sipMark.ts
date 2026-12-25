/**
 * [INPUT]: 图标边长。小号折带扩大留白中的字形。
 * [OUTPUT]: sipMark 在独立 SVG 或网页 ShadowRoot 内绘制同一个 S。
 * [POS]: 工具栏位图和网页入口共用几何与颜色。网页无需额外请求图片。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const tile = `M8 0
  C11.5 0 13.25 0 14.625 1.375
  S16 4.5 16 8 16 13.25 14.625 14.625 11.5 16 8 16 2.75 16 1.375 14.625 0 11.5 0 8 0 2.75 1.375 1.375 4.5 0 8 0Z`;
const ribbon = `M12.18 3.54
  C12.18 3 11.97 2.72 11.43 2.51
  C10.48 2.15 9.28 2 8.09 2
  C5.16 2 3.36 3.32 3.36 5.51
  C3.36 7.29 4.57 8.35 6.9 9.03
  L8.64 9.55
  C9.56 9.82 9.88 10.04 9.88 10.53
  C9.88 11.14 9.31 11.5 8.04 11.5
  C6.86 11.5 5.64 11.17 4.46 10.57
  C4.04 10.36 3.67 10.51 3.67 10.97
  V12.46
  C3.67 13 3.88 13.28 4.42 13.49
  C5.42 13.85 6.68 14 7.99 14
  C10.92 14 12.72 12.68 12.72 10.49
  C12.72 8.71 11.51 7.65 9.18 6.97
  L7.44 6.45
  C6.52 6.18 6.2 5.96 6.2 5.47
  C6.2 4.86 6.77 4.5 8.04 4.5
  C9.11 4.5 10.21 4.83 11.39 5.43
  C11.81 5.64 12.18 5.49 12.18 5.03Z`;

// -- 工具栏最小档加宽 S。让上下边界落在第 2 与第 14 行。 --
export function sipMark(size: number): string {
  const tiny = size <= 24;
  const scale = tiny ? "1.042 1" : "1 .965";
  const shadow = size < 40 ? "" :
    `<path fill="#871807" opacity=".23" transform="translate(.15 .3)" d="${ribbon}"/>`;
  const folds = tiny ? `
    <stop stop-color="#fff"/>
    <stop offset=".52" stop-color="#fff"/>
    <stop offset=".52" stop-color="#fff3cf"/>
    <stop offset="1" stop-color="#fff2c8"/>` : `
    <stop stop-color="#fff"/>
    <stop offset=".21" stop-color="#fffaf2"/>
    <stop offset=".21" stop-color="#ffe3c2"/>
    <stop offset=".51" stop-color="#fff"/>
    <stop offset=".51" stop-color="#ffdfa4"/>
    <stop offset=".794" stop-color="#ffefc5"/>
    <stop offset=".794" stop-color="#ffd57a"/>
    <stop offset="1" stop-color="#ffc55c"/>`;
  return `<svg aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="${size}" height="${size}">
    <defs>
      <linearGradient id="orange" x1=".14" y1="0" x2=".8" y2="1">
        <stop stop-color="#ff9522"/>
        <stop offset=".52" stop-color="#e64b09"/>
        <stop offset="1" stop-color="#ce2e09"/>
      </linearGradient>
      <linearGradient id="fold" x1=".2" y1="0" x2=".79" y2="1">${folds}</linearGradient>
    </defs>
    <path fill="url(#orange)" d="${tile}"/>
    <g transform="translate(8 8) scale(${scale}) translate(-8.04 -8)">
      ${shadow}
      <path fill="url(#fold)" d="${ribbon}"/>
    </g>
  </svg>`;
}
