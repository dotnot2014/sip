//! [INPUT]: 独立临时目录、Tokio 和三座本地数据库。
//! [OUTPUT]: 不查询系统账户。make_test_state 提供独立的 SipState 和标题快照。
//! [POS]: 供问答、翻译和 WebDAV 测试共用。只在测试构建中加载。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{book_db::BookDb, book_server::BookAssetServer, rss_db::RssDb, state::SipState};
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, atomic::AtomicUsize},
};

pub(crate) fn make_test_state(dir: &Path) -> SipState {
    // 合成数据不读取日常账户。避免系统弹窗卡住后台测试。
    subcast_core::llm::set_no_keychain(true);
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    std::fs::create_dir_all(dir).unwrap();
    let rss_db = RssDb::open(&dir.join("sip-rss.db")).unwrap();
    let book_db = Arc::new(Mutex::new(
        BookDb::open(&dir.join("sip-books.db"), dir).unwrap(),
    ));
    let book_server = BookAssetServer::start(&rt, Arc::clone(&book_db), dir.to_path_buf()).unwrap();
    let subcast = Arc::new(subcast_core::ctx::CoreCtx::open(Some(dir.join("media"))).unwrap());
    SipState {
        rt,
        rss_db: Mutex::new(rss_db),
        rss_readers: Vec::new(),
        rss_read_cursor: AtomicUsize::new(0),
        book_db,
        book_server,
        subcast,
        tasks: Arc::new(Mutex::new(HashMap::new())),
        streams: Arc::new(Mutex::new(HashMap::new())),
        stream_statuses: Arc::new(Mutex::new(HashMap::new())),
        translate_handles: Arc::new(Mutex::new(HashMap::new())),
        local_keys: Mutex::new(HashMap::new()),
        preview_articles: Arc::new(Mutex::new(HashMap::new())),
        preview_order: Arc::new(Mutex::new(std::collections::VecDeque::new())),
        stream_rank_sessions: Mutex::new(HashMap::new()),
        stream_rank_order: Mutex::new(std::collections::VecDeque::new()),
        stream_profile_cache: Mutex::new(None),
        media_titles: Default::default(),
        rearview: Arc::new(crate::rearview::RearviewLedger::new(dir)),
        data_dir: dir.to_path_buf(),
    }
}
