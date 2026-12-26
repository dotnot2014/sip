/**
 * [INPUT]: 选区卡引擎操作、网页设置与后台保存回执。
 * [OUTPUT]: 区分本次多引擎并行勾选集合、主引擎和划词默认。对比避开当前请求和实际来源。
 * [POS]: 选区卡提供 Bob 式多引擎并行勾选与持久化。只有显式保存会修改默认偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ExtSettings, TranslateEngine } from "./types.ts";

type EngineSettings = Pick<ExtSettings, "translateEngine" | "selectionTranslateEngine"> &
  Partial<Pick<ExtSettings, "selectionEngines">>;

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
  activeEngines: TranslateEngine[] = ["auto"];
  saving = false;
  message = "";
  private card = 0;
  private choice = 0;
  private readonly readSettings: () => EngineSettings;
  private readonly persist: (engine: TranslateEngine | null) => Promise<void>;
  private readonly persistEngines?: (engines: TranslateEngine[] | null) => Promise<void>;

  constructor(
    readSettings: () => EngineSettings,
    persist: (engine: TranslateEngine | null) => Promise<void>,
    persistEngines?: (engines: TranslateEngine[] | null) => Promise<void>,
  ) {
    this.readSettings = readSettings;
    this.persist = persist;
    this.persistEngines = persistEngines;
  }

  get defaultEngine(): TranslateEngine | null {
    return this.readSettings().selectionTranslateEngine;
  }

  begin(): void {
    const settings = this.readSettings();
    this.card += 1;
    const savedList = settings.selectionEngines;
    if (Array.isArray(savedList) && savedList.length > 0) {
      this.activeEngines = Array.from(new Set(savedList));
    } else {
      this.activeEngines = [settings.selectionTranslateEngine ?? settings.translateEngine];
    }
    this.current = this.activeEngines[0];
    this.message = "";
  }

  select(engine: TranslateEngine): boolean {
    if (this.current === engine && this.activeEngines.length === 1 && this.activeEngines[0] === engine) {
      return false;
    }
    this.choice += 1;
    this.current = engine;
    this.activeEngines = [engine];
    return true;
  }

  setPrimary(engine: TranslateEngine): boolean {
    if (!this.activeEngines.includes(engine)) return false;
    this.choice += 1;
    this.current = engine;
    return true;
  }

  toggleEngine(engine: TranslateEngine): { changed: boolean; added: boolean; engines: TranslateEngine[] } {
    const idx = this.activeEngines.indexOf(engine);
    if (idx >= 0) {
      if (this.activeEngines.length <= 1) {
        return { changed: false, added: false, engines: [...this.activeEngines] };
      }
      this.choice += 1;
      this.activeEngines = this.activeEngines.filter((e) => e !== engine);
      if (this.current === engine) {
        this.current = this.activeEngines[0];
      }
      const settings = this.readSettings();
      const baseDefault = settings.selectionTranslateEngine ?? settings.translateEngine;
      const toStore =
        this.activeEngines.length === 1 && this.activeEngines[0] === baseDefault
          ? null
          : [...this.activeEngines];
      void this.persistEngines?.(toStore)?.catch(() => {});
      return { changed: true, added: false, engines: [...this.activeEngines] };
    }
    this.choice += 1;
    this.activeEngines = [...this.activeEngines, engine];
    void this.persistEngines?.([...this.activeEngines])?.catch(() => {});
    return { changed: true, added: true, engines: [...this.activeEngines] };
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
