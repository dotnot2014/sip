# PM-003: SQLite FTS5 文本主键在 VACUUM 后的隐式 rowid 漂移与全表扫描

- **严重级别**：P1（性能与检索正确性）
- **涉及模块**：`ext/sip-native/src/rss_fts.rs`、`ext/sip-native/src/rss_db.rs`

## 现象与根因

1. `articles` 与 `highlights` 主表使用文本主键（`TEXT PRIMARY KEY`），在执行 `VACUUM` 后 SQLite 可重排隐式 `rowid`，导致按主表 `rowid` 关联的 FTS5 索引失配。
2. 若在触发器或删除路径中直接执行 `DELETE FROM articles_fts WHERE article_id = ?`，由于 `article_id` 是 `UNINDEXED` 列，SQLite 只能退化为整张 FTS5 虚拟表全表扫描，大库下每次更新都会造成数十毫秒阻塞。

## 修复

- 在 `ext/sip-native/src/rss_fts.rs` 中升级为 `fts5_document_keys_v2`：维护独立映射表 `article_search_keys(docid INTEGER PRIMARY KEY, item_id TEXT NOT NULL UNIQUE)` 和 `highlight_search_keys`。
- 写入、更新与软删触发器一律先通过 `item_id` 唯一索引查出 `docid`，再按 FTS `rowid` 精准删除，彻底杜绝 `UNINDEXED` 全虚拟表扫描。
- 新增 `ext/sip-native/src/perf_baseline.rs` 的 `sqlite_explain_query_plan_guards`，自动断言高频查询计划命中复合索引与 `article_search_keys` 索引。

## 教训

- FTS5 表的 `UNINDEXED` 列不能用于 `WHERE` 删除条件。
- 涉及大表查询和索引修改后，务必跑一次 `scripts/perf-baseline.sh` 核对 `EXPLAIN QUERY PLAN`。
