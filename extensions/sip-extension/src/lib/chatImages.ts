/**
 * [INPUT]: 正文容器 DOM、来源网址与图片二进制 Blob。
 * [OUTPUT]: 提取去重后的正文图片列表（最多 16 张），支持常规等比压缩与超长图重叠切分（1280×1600）。
 * [POS]: 吸收自乔木剪藏 chat-images.ts，为伴读大脑提供多模态读图与来源标注能力。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface PageArticleImage {
  index: number;
  url: string;
  alt: string;
}

export interface ImageTileRect {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

export const MAX_ARTICLE_IMAGES = 16;
export const MAX_IMAGE_TILES = 6;
const MAX_PIXEL_AREA = 40_000_000;

export function extractPageImages(root: ParentNode, sourceUrl: string): PageArticleImage[] {
  const seen = new Set<string>();
  const out: PageArticleImage[] = [];
  const imgs = Array.from(root.querySelectorAll("img"));
  for (const img of imgs) {
    if (out.length >= MAX_ARTICLE_IMAGES) break;
    if (img.closest?.(".sip-ext-root,.sip-ext-gloss")) continue;
    const raw =
      img.getAttribute("src")?.trim() ||
      img.getAttribute("data-src")?.trim() ||
      img.getAttribute("data-original")?.trim() ||
      "";
    if (!raw) continue;
    let url: URL;
    try {
      url = new URL(raw, sourceUrl);
    } catch {
      continue;
    }
    if (!["http:", "https:", "data:"].includes(url.protocol)) continue;
    if (url.username || url.password) continue;
    if (url.protocol === "data:" && !/^data:image\/(png|jpeg|webp|gif|avif);base64,/i.test(raw)) {
      continue;
    }
    // 跳过极小装饰图标
    const w = Number(img.getAttribute("width")) || (img as HTMLImageElement).naturalWidth || 0;
    const h = Number(img.getAttribute("height")) || (img as HTMLImageElement).naturalHeight || 0;
    if (w > 0 && h > 0 && (w < 64 || h < 64)) continue;
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    out.push({
      index: out.length + 1,
      url: url.href,
      alt: (img.getAttribute("alt") || "").replace(/\s+/g, " ").trim().slice(0, 160),
    });
  }
  return out;
}

/** 普通图缩至 1600px 内；高宽比 > 2.5 的长图按 1280 宽、1600 高、80px 重叠切片。 */
export function computeImageTiles(width: number, height: number): ImageTileRect[] {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error("图片尺寸无效");
  }
  if (width * height > MAX_PIXEL_AREA) {
    throw new Error("图片分辨率过大，请选择其他图片。");
  }
  const isLong = height > width * 2.5;
  const scale = isLong ? Math.min(1, 1280 / width) : Math.min(1, 1600 / Math.max(width, height));
  const step = isLong ? Math.floor(1600 / scale) : height;
  const overlap = isLong ? Math.floor(80 / scale) : 0;
  const tiles: ImageTileRect[] = [];
  for (let y = 0; y < height; y += Math.max(1, step - overlap)) {
    tiles.push({
      x: 0,
      y,
      width,
      height: Math.min(step, height - y),
      scale,
    });
    if (y + step >= height) break;
    if (tiles.length >= MAX_IMAGE_TILES) break;
  }
  return tiles;
}

export async function compressAndTileImageBlob(blob: Blob): Promise<string[]> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    throw new Error("当前环境不支持图片压缩");
  }
  const bitmap = await createImageBitmap(blob);
  try {
    const tiles = computeImageTiles(bitmap.width, bitmap.height);
    const dataUrls: string[] = [];
    for (const tile of tiles) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(tile.width * tile.scale));
      canvas.height = Math.max(1, Math.round(tile.height * tile.scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法创建图片画布");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(
        bitmap,
        tile.x,
        tile.y,
        tile.width,
        tile.height,
        0,
        0,
        canvas.width,
        canvas.height,
      );
      dataUrls.push(canvas.toDataURL("image/jpeg", 0.88));
      canvas.width = 0;
      canvas.height = 0;
    }
    return dataUrls;
  } finally {
    bitmap.close();
  }
}
