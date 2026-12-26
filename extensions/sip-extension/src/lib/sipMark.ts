/**
 * [INPUT]: 图标边长。绘制最新「鲜橘歪头猫」Sip 标志。
 * [OUTPUT]: sipMark 在独立 SVG 或网页 ShadowRoot 内绘制同一个歪头黑猫。
 * [POS]: 网页入口（悬浮球等）共用纯矢量几何与配色，零外部请求且兼容严格 CSP。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
let markUid = 0;

export function sipMark(size: number): string {
  const id = `sip-cat-${++markUid}`;
  return `<svg aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${size}" height="${size}">
    <defs>
      <linearGradient id="${id}-bg" x1="0.18" y1="0" x2="0.82" y2="1">
        <stop offset="0" stop-color="#FFA629"/>
        <stop offset="0.58" stop-color="#FF7F16"/>
        <stop offset="1" stop-color="#EA4E08"/>
      </linearGradient>
      <clipPath id="${id}-clip">
        <rect x="0" y="0" width="100" height="100" rx="22.5" ry="22.5"/>
      </clipPath>
    </defs>
    <g clip-path="url(#${id}-clip)">
      <rect x="0" y="0" width="100" height="100" fill="url(#${id}-bg)"/>
      <path fill="#1E1B24" d="M12 104 L9.5 40 Q9.5 34.5 14.5 36.2 L38 45 Q50 40 62 40.5 L78.5 21.5 Q82.5 17 85 22.5 L94 49 L106 67 L106 106 Z"/>
      <g transform="rotate(-11 54 74)">
        <ellipse cx="36" cy="73" rx="14.5" ry="15.8" fill="#FFF3C4"/>
        <ellipse cx="36.2" cy="73.5" rx="7.2" ry="9.2" fill="#1E1B24"/>
        <ellipse cx="72" cy="73" rx="14.5" ry="15.8" fill="#FFF3C4"/>
        <ellipse cx="71.8" cy="73.5" rx="7.2" ry="9.2" fill="#1E1B24"/>
        <path fill="#F3976C" d="M50.5 84.5 Q54 82.8 57.5 84.5 Q58 88 54 90.2 Q50 88 50.5 84.5 Z"/>
      </g>
    </g>
  </svg>`;
}
