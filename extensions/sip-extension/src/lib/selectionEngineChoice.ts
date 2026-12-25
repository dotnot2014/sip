/**
 * [INPUT]: 选区卡引擎操作、网页设置与后台保存回执。
 * [OUTPUT]: 区分本次引擎和划词默认。对比避开当前请求和实际来源。
 * [POS]: 选区卡提供结果来源。只有显式保存会修改以后划词的偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ExtSettings, TranslateEngine } from "./types.ts";

type EngineSettings = Pick<ExtSettings, "translateEngine" | "selectionTranslateEngine">;

export const SELECTION_ENGINE_LABELS: Record<TranslateEngine, string> = {
  auto: "智能",
  ai: "AI",
  google: "谷歌",
  microsoft: "微软",
  bilibili: "B 站",
};

// 先避开实际出译文的服务，再避开本轮已请求的服务。对比只走免费引擎。
export function comparisonEngine(requested: TranslateEngine, returned?: string): TranslateEngine {
  const source = returned?.trim().toLowerCase();
  const google = requested === "google" || source === "google" || source === "google2";
  const microsoft = requested === "microsoft" || source === "microsoft" || source === "bing" || source === "edge";
  return !google ? "google" : !microsoft ? "microsoft" : "bilibili";
}

export class SelectionEngineChoice {
  current: TranslateEngine = "auto";
  saving = false;
  message = "";
  private card = 0;
  private choice = 0;
  private readonly readSettings: () => EngineSettings;
  private readonly persist: (engine: TranslateEngine | null) => Promise<void>;

  constructor(
    readSettings: () => EngineSettings,
    persist: (engine: TranslateEngine | null) => Promise<void>,
  ) {
    this.readSettings = readSettings;
    this.persist = persist;
  }

  get defaultEngine(): TranslateEngine | null {
    return this.readSettings().selectionTranslateEngine;
  }

  begin(): void {
    const settings = this.readSettings();
    this.card += 1;
    this.current = settings.selectionTranslateEngine ?? settings.translateEngine;
    this.message = "";
  }

  select(engine: TranslateEngine): boolean {
    if (this.current === engine) return false;
    this.choice += 1;
    this.current = engine;
    return true;
  }

  async setDefault(engine: TranslateEngine | null): Promise<boolean> {
    if (this.saving || this.defaultEngine === engine) return false;
    const card = this.card;
    const choice = this.choice;
    this.saving = true;
    this.message = "";
    try {
      await this.persist(engine);
      if (card !== this.card) return false;
      return engine === null && choice === this.choice && this.select(this.readSettings().translateEngine);
    } catch {
      if (card === this.card) this.message = "保存失败，请重试";
      return false;
    } finally {
      this.saving = false;
    }
  }
}
