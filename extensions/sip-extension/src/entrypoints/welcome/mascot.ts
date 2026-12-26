/**
 * [INPUT]: 橙底歪头猫的耳朵、眼睛与鼻尖轮廓。页面提供指针和固定状态。
 * [OUTPUT]: 绘制探头小猫。注视指针、回应抚摸和固定成功。
 * [POS]: 指南页局部插画。交互不读写浏览器设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const paw = `<path fill="#201d26" d="M2 13C1 2 8 0 14 0c8 0 12 6 12 14 0 7-5 10-12 10S2 21 2 13"/>
  <path d="M10 17q-1 3 0 6m7-6q-1 3 0 6" stroke="#514950" stroke-width="1.45" stroke-linecap="round" fill="none"/>`;

export const mascot = `
  <svg class="doodles" viewBox="0 0 100 100" aria-hidden="true">
    <g stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <path d="M19 16l-5-3m7-2-1-4m-3 14-4 .4"/>
      <g class="setup">
        <path d="M68 13c8-3 16 5 11 9-4 3-9-2-5-4 5-3 12 6 1 14"/>
        <path d="m75 27-.4 5.3 5.5-.2"/>
      </g>
    </g>
    <g class="hearts" fill="#f46946">
      <path d="M65 10c-5-8-11 0 1 6 8-9 1-12-1-6"/>
      <path d="M75 19c-1-6-9-3-2 5 10-3 6-10 2-5"/>
      <path d="M15 23c-4-6-8 0 0 5 8-6 2-10 0-5"/>
    </g>
  </svg>
  <button type="button" id="cat" aria-label="摸摸 Sip 小猫">
    <svg viewBox="0 13 110 90" aria-hidden="true">
      <path fill="#201d26" d="M10 106 9.5 40Q9.5 34.5 14.5 36.2L38 45Q50 40 62 40.5L78.5 21.5Q82.5 17 85 22.5L94 49Q106 64 104 88L103 106Z"/>
      <g transform="rotate(-11 54 74)">
        <g class="eyes">
          <ellipse cx="36" cy="73" rx="14.5" ry="15.8" fill="#fff3c4"/>
          <ellipse cx="72" cy="73" rx="14.5" ry="15.8" fill="#fff3c4"/>
          <g class="pupils" fill="#201d26">
            <ellipse cx="36" cy="73" rx="7.4" ry="10.1"/>
            <ellipse cx="72" cy="73" rx="7.4" ry="10.1"/>
            <circle cx="33.5" cy="68" r="1.8" fill="white"/>
            <circle cx="69.5" cy="68" r="1.8" fill="white"/>
          </g>
        </g>
        <g class="smile">
          <path d="M26 76q9-15 19 0m18 0q10-15 19 0" fill="none" stroke="#fff3c4" stroke-width="3.4" stroke-linecap="round"/>
          <ellipse fill="#e18c76" cx="30" cy="85" rx="6" ry="2.9"/>
          <ellipse fill="#e18c76" cx="78" cy="85" rx="6" ry="2.9"/>
        </g>
        <path fill="#f3976c" d="M50.5 84.5Q54 82.8 57.5 84.5Q58 88 54 90.2Q50 88 50.5 84.5Z"/>
      </g>
    </svg>
  </button>
  <svg class="paw left" viewBox="0 0 28 26" aria-hidden="true">${paw}</svg>
  <svg class="paw right" viewBox="0 0 28 26" aria-hidden="true">
    <path fill="#201d26" d="M2 12Q1-2 15 0Q26 1 26 13L26 20H2Z"/>
    <g transform="translate(0 6)">${paw}</g>
  </svg>`;

export function bindMascot() {
  const cat = document.querySelector<HTMLButtonElement>("#cat")!;
  const pupils = cat.querySelector<SVGGElement>(".pupils")!;
  const scene = cat.closest("figure")!;
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let reset: number;
  cat.onclick = () => {
    window.clearTimeout(reset);
    scene.classList.add("petted");
    reset = window.setTimeout(() => scene.classList.remove("petted"), 1500);
  };
  // 在两只眼睛的中心计算视线。指针移出时看回图钉。
  document.addEventListener("pointermove", (event) => {
    if (reduce.matches || event.pointerType === "touch") return;
    const box = cat.getBoundingClientRect();
    const x = event.clientX - box.left - box.width * .5;
    const y = event.clientY - box.top - box.height * .67;
    const distance = Math.max(80, Math.hypot(x, y));
    pupils.style.transform = `translate(${(x * 5 - y) / distance}px, ${(y * 4 + x) / distance}px)`;
  });
  document.documentElement.addEventListener("pointerleave", () => pupils.style.removeProperty("transform"));
}
