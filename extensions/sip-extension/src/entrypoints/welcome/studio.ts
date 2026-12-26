/**
 * [INPUT]: mascot 提供歪头猫、爪子与抚摸交互。
 * [OUTPUT]: 欢迎页和原生侧栏共用的书桌插画。
 * [POS]: 书页盖住猫身，爪子在书上。仅小猫接收指针。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mascot } from "./mascot.ts";

export const studio = `
<figure class="studio">
  <div class="drawing">
    <svg class="scenery" viewBox="0 0 500 300" aria-hidden="true">
      <defs>
        <linearGradient id="day" x2="0" y2="1">
          <stop stop-color="#ffb051"/><stop offset="1" stop-color="#ffe0a5"/>
        </linearGradient>
        <clipPath id="arch"><path d="M66 260V205a184 184 0 0 1 368 0v55Z"/></clipPath>
      </defs>
      <g clip-path="url(#arch)">
        <path fill="url(#day)" d="M60 0h380v260H60z"/>
        <circle cx="253" cy="177" r="138" fill="#fff0b0" opacity=".4"/>
        <circle cx="253" cy="177" r="109" fill="#fff3c9" opacity=".45"/>
        <path fill="#fff1cd" d="M44 167q19-24 44-19c15-34 53-32 64 0q24-3 37 19ZM324 126q10-11 22-9c9-26 41-23 44 0q22-5 26 9Z"/>
        <path fill="#ed8f44" d="M0 175q100-36 231 41 127-100 245-47v109H0Z"/>
        <path fill="#d7713c" d="M22 191q124-45 268 59 76-80 184-47v90H22Z"/>
      </g>
      <ellipse cx="248" cy="267" rx="224" ry="15" fill="#b76726" opacity=".14"/>
      <g fill="none" stroke="#77604d" stroke-linecap="round" stroke-width="2.6">
        <path d="M98 250q-6-55-42-79m37 58q7-42 29-51M397 244q8-53 37-73"/>
      </g>
      <path fill="#668273" d="M86 209Q36 194 40 153q45 14 46 56M96 235q-38 6-56-29 38-3 56 29M98 210q0-34 34-47-1 35-34 47M405 212q-1-34 38-55-2 43-38 55"/>
      <path fill="#92a48c" d="M92 225q25-32 50-29-13 31-50 29M416 196q-25-7-24-41 26 9 24 41M409 229q13-31 55-36-11 36-55 36"/>
    </svg>
    ${mascot}
    <svg class="book" viewBox="0 0 500 300" aria-hidden="true">
      <g stroke-linejoin="round" stroke-linecap="round">
        <path d="M94 195q83-23 158 8 74-32 150-9l2 72q-76-12-152 12-76-23-159-9Z" fill="#92442d" stroke="#92442d" stroke-width="8"/>
        <path d="M100 190q82-20 152 8 75-29 145-11v72q-75-12-145 13-79-21-152-8Z" fill="#f2caa0" stroke="#ce8a4d" stroke-width="3"/>
        <path d="M106 183q78-22 146 11v74q-70-32-146-11Z" fill="#fff8dc"/>
        <path d="M252 194q65-34 139-15v72q-76-13-139 17Z" fill="#fffcef"/>
        <path d="M252 195v71" stroke="#dda367" stroke-width="3"/>
        <g fill="none" stroke="#e7bd87" stroke-width="3">
          <path d="M132 205q42-10 96 4M132 220q42-10 96 4M132 235q32-7 65-2"/>
          <path d="M277 208q38-14 93-10M277 223q39-14 93-10M277 238q32-12 56-11"/>
        </g>
        <path fill="#fa7334" d="M335 177l17-2 2 103-10-9-8 11Z"/>
        <path d="M394 223q-32-5-22 19 4 10 24 9" fill="none" stroke="#bd622f" stroke-width="7"/>
        <path d="M384 218h57q0 44-17 48h-25q-15-4-15-48" fill="#fd8b3c"/>
        <ellipse cx="412.5" cy="218" rx="28" ry="6.2" fill="#ffca80"/>
        <ellipse cx="412.5" cy="219" rx="23" ry="4.1" fill="#663b2c"/>
        <path d="M412 253q-17-11-10-17 5-4 10 3 6-7 10-3 7 7-10 17" fill="#fff2ca"/>
        <path class="steam" d="M406 206c-12-10 8-14-1-25m14 21c-8-8 5-12 0-18" fill="none" stroke="#ffefd0" stroke-width="3"/>
      </g>
    </svg>
  </div>
</figure>`;
