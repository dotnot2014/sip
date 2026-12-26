# Sip SQLite 性能基线与查询计划护栏

- **生成时间**：`2026-12-25T05:31Z`
- **基准提交**：`d2bb985`
- **运行环境**：`Darwin arm64` · profile=`debug`
- **复现命令**：`./scripts/perf-baseline.sh --write`

## 实测输出

合成规模：`2000` 篇文章 · `300` 条金句 · `80` 本书

| 操作 | p50 (ms) | p95 (ms) |
| --- | ---: | ---: |
| list_articles_paged (limit 50) | 0.170 | 0.294 |
| FTS5 trigram search ("SQLite 中文检索") | 2.039 | 2.101 |
| Mixed CJK+ASCII search ("Agent 架构") | 2.019 | 2.061 |
| list_highlights (unfiltered) | 0.574 | 0.605 |
| list_highlights (kind=article) | 0.573 | 0.590 |
| upsert_articles (single row) | 0.062 | 0.071 |
| upsert_articles (batch 50 rows) | 0.253 | 0.318 |
| BookDb::list_books | 0.278 | 0.285 |
