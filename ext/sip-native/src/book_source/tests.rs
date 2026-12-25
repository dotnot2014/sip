//! [INPUT]: 合成书源、离线样本和独立的 BookDb。
//! [OUTPUT]: 验证规则、换源、登录隔离与 EPUB 章节顺序。
//! [POS]: 由 sip-native 的单元测试入口加载。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use super::catalog::{format_add_book_failure, select_failover_candidates};
use super::*;

#[test]
fn parses_xiu2_style_sources_and_explore_formats() {
    let raw = r#"[
      {
        "bookSourceName": "速读谷",
        "bookSourceUrl": "https://www.sudugu.co",
        "enabled": true,
        "exploreUrl": "最近更新::/top/lastupdate/{{page}}.html\n玄幻小说::/fenlei/1/{{page}}/",
        "searchUrl": "/search/,{\"method\":\"POST\",\"charset\":\"gbk\",\"body\":\"key={{key}}\"}",
        "ruleSearch": {
          "bookList": "class.bookbox",
          "name": "tag.a.0@text",
          "author": "class.author.0@text##作者：",
          "bookUrl": "tag.a.0@href"
        }
      }
    ]"#;
    let (list, skipped) = parse_sources_json(raw).unwrap();
    assert_eq!(skipped, 0);
    assert_eq!(list.len(), 1);
    let cats = parse_explore_url(list[0].explore_url.as_deref().unwrap());
    assert_eq!(cats.len(), 2);
    assert_eq!(cats[0].title, "最近更新");
    let (u, opt) = parse_url_option(list[0].search_url.as_deref().unwrap());
    assert_eq!(u, "/search/");
    assert_eq!(opt.method, "POST");
    assert_eq!(opt.charset.as_deref(), Some("gbk"));
}

#[test]
fn rule_engine_supports_default_xpath_and_json_bare_fields() {
    let html = r#"<html><body>
      <div class="bookbox"><a href="/book/123.html">诡秘之主</a><span class="author">作者：爱潜水的乌贼</span></div>
      <div class="prenext"><span><a href="/book/123/2.html">下一页</a></span></div>
    </body></html>"#;
    let p = EvalPayload::from_source(html);
    let mut ctx = EvalContext {
        base_url: "https://www.sudugu.co/".to_string(),
        ..Default::default()
    };
    let items = eval_rule_list(&p, "class.bookbox", &mut ctx, None);
    assert_eq!(items.len(), 1);
    assert_eq!(
        eval_rule_string(&items[0], "tag.a.0@text", &mut ctx, None, false),
        "诡秘之主"
    );
    assert_eq!(
        eval_rule_string(&items[0], "class.author.0@text##作者：", &mut ctx, None, false),
        "爱潜水的乌贼"
    );
    assert_eq!(
        eval_rule_string(&items[0], "tag.a.0@href", &mut ctx, None, true),
        "https://www.sudugu.co/book/123.html"
    );
    assert_eq!(
        eval_rule_string(
            &p,
            "//div[@class='prenext']/span/a[text()='下一页']/@href",
            &mut ctx,
            None,
            true
        ),
        "https://www.sudugu.co/book/123/2.html"
    );

    let json_str = r#"{"data":[{"bookName":"道诡异仙","author":"狐尾的笔"}]}"#;
    let jp = EvalPayload::from_source(json_str);
    let jitems = eval_rule_list(&jp, "$.data[*]", &mut ctx, None);
    assert_eq!(jitems.len(), 1);
    assert_eq!(
        eval_rule_string(&jitems[0], "bookName", &mut ctx, None, false),
        "道诡异仙"
    );
}

#[test]
fn blocks_ssrf_and_encodes_gbk_queries() {
    assert!(net::validate_safe_url("http://127.0.0.1:8765/").is_err());
    assert!(net::validate_safe_url("http://169.254.169.254/latest/meta-data/").is_err());
    assert!(net::validate_safe_url("http://192.168.1.10/").is_err());
    assert!(net::validate_safe_url("http://localhost:8080/").is_err());
    assert!(net::validate_safe_url("https://www.sudugu.co/").is_ok());

    let gbk = encode_query_with_charset("诡秘", Some("gbk"));
    assert!(!gbk.is_empty() && gbk.contains('%'));
    assert_ne!(gbk, encode_query_with_charset("诡秘", Some("utf-8")));
}

#[test]
fn chapter_matching_and_zero_offset_epub_spine() {
    let (num, norm) = solidify::normalize_chapter_title("第一百二十六章 灰雾之上的回声（精校）");
    assert_eq!(num, Some(126));
    assert!(norm.contains("灰雾之上的回声"));

    let cands = vec![
        "124 旧日手记".to_string(),
        "125 灵摆占卜".to_string(),
        "126 灰雾之上的回声".to_string(),
    ];
    assert_eq!(
        solidify::match_chapter_index(1, "第一百二十六章 灰雾之上的回声", &cands),
        Some(2)
    );

    let ch0 = solidify::render_canonical_chapter_xhtml(0, "第一章 绯红", &["窗外洒下绯红月光。".to_string()]);
    let epub = solidify::build_zero_offset_epub_bytes(
        "诡秘之主",
        "爱潜水的乌贼",
        &[("第一章 绯红".to_string(), ch0)],
        None,
        "image/png",
    )
    .unwrap();
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(epub)).unwrap();
    let mut opf = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("OEBPS/content.opf").unwrap(), &mut opf).unwrap();
    assert!(opf.contains("<spine>\n    <itemref idref=\"ch-0\"/>"));
}

#[test]
fn purify_strips_watermarks_and_applies_custom_rules() {
    let raw = "<p>正经内容第一段。</p><p>天才一秒记住本站地址：www.demo.com，最快更新！</p><p>定制广告句</p>";
    let rules = vec![db::PurifyRuleRow {
        id: "1".into(),
        scope: "global".into(),
        name: "test".into(),
        pattern: "定制广告句".into(),
        replacement: "".into(),
        is_regex: false,
        enabled: true,
        created_at: 0,
    }];
    let (ps, _) = solidify::purify_chapter_html(raw, None, &rules, true);
    assert_eq!(ps, vec!["正经内容第一段。".to_string()]);
}

#[test]
fn explore_rule_falls_back_when_empty_object() {
    let raw = r#"{
      "bookSourceUrl": "https://example.com",
      "bookSourceName": "得奇示例",
      "ruleExplore": {},
      "ruleSearch": {
        "bookList": "class.item",
        "name": "tag.a.0@text",
        "bookUrl": "tag.a.0@href"
      }
    }"#;
    let (parsed, _) = parse_sources_json(raw).unwrap();
    let eff = effective_explore_rule(&parsed[0]).expect("should fall back to ruleSearch");
    assert_eq!(eff.book_list.as_deref(), Some("class.item"));
    assert_eq!(eff.name.as_deref(), Some("tag.a.0@text"));
}

#[test]
fn rule_engine_supports_shorthand_slices_own_text_and_attrs() {
    let html = r#"<html><body>
      <div class="box">
        <a href="/book/1.html" onclick="go('/book/99.html')">书名一</a>
        <img data-lazy="/covers/1.jpg" alt="封面"/>
        <p>直属文字<span>子标签文字</span></p>
        <p>第二段作者</p>
        <div class="tags"><span>玄幻</span><span>连载</span><span>爽文</span></div>
      </div>
      <table id="tbl"><tbody>
        <tr><td>表头</td></tr>
        <tr><td>第一本</td></tr>
        <tr><td>第二本</td></tr>
      </tbody></table>
    </body></html>"#;
    let p = EvalPayload::from_source(html);
    let mut ctx = EvalContext {
        base_url: "https://www.sudugu.cc/".to_string(),
        ..Default::default()
    };
    let box_items = eval_rule_list(&p, "class.box", &mut ctx, None);
    assert_eq!(box_items.len(), 1);
    let item = &box_items[0];
    assert_eq!(
        eval_rule_string(item, "a.0@href", &mut ctx, None, true),
        "https://www.sudugu.cc/book/1.html"
    );
    assert_eq!(eval_rule_string(item, "p.1@text", &mut ctx, None, false), "第二段作者");
    assert_eq!(eval_rule_string(item, "p.0@ownText", &mut ctx, None, false), "直属文字");
    assert_eq!(
        eval_rule_string(item, "class.tags@tag.span[0:1]@text", &mut ctx, None, false),
        "玄幻\n连载"
    );
    assert_eq!(
        eval_rule_string(item, "img@data-lazy", &mut ctx, None, true),
        "https://www.sudugu.cc/covers/1.jpg"
    );
    assert_eq!(
        eval_rule_string(item, "a.0@onclick", &mut ctx, None, false),
        "go('/book/99.html')"
    );
    let a_el = eval_rule_list(item, "a.0", &mut ctx, None);
    assert_eq!(
        eval_rule_string(&a_el[0], "@onclick", &mut ctx, None, false),
        "go('/book/99.html')"
    );
    let rows = eval_rule_list(&p, "#tbl@tbody@tr!0", &mut ctx, None);
    assert_eq!(rows.len(), 2);
    assert_eq!(eval_rule_string(&rows[0], "td.0@text", &mut ctx, None, false), "第一本");
}

#[test]
fn parses_sudugu_explore_html_snippet() {
    let html = r#"<html><body>
      <div class="item">
        <div class="image"><a href="/123/"><img src="/c.jpg" alt="道诡异仙"/></a></div>
        <div class="itemtxt">
          <h3><a href="/123/">道诡异仙</a></h3>
          <p>作者：狐尾的笔</p>
          <p>诡异的世界里，李火旺分不清哪边才是真实。</p>
        </div>
      </div>
    </body></html>"#;
    let src: LegadoBookSource = serde_json::from_str(
        r#"{
      "bookSourceUrl": "https://www.sudugu.cc",
      "bookSourceName": "速读谷",
      "ruleExplore": {
        "bookList": "class.item",
        "name": "tag.img@alt",
        "author": "class.itemtxt@p.0@text##作者：",
        "coverUrl": "tag.img@src",
        "intro": "class.itemtxt@p.1@text",
        "bookUrl": "tag.a.0@href"
      }
    }"#,
    )
    .unwrap();
    let rule = effective_explore_rule(&src).unwrap();
    let books = parse_book_list_items(&src, &rule, html, "https://www.sudugu.cc/", "", 1, 120, None);
    assert_eq!(books.len(), 1);
    assert_eq!(books[0].name, "道诡异仙");
    assert_eq!(books[0].author, "狐尾的笔");
    assert_eq!(books[0].book_url, "https://www.sudugu.cc/123/");
    assert_eq!(books[0].cover_url, "https://www.sudugu.cc/c.jpg");
    assert!(books[0].intro.contains("李火旺"));
}

#[test]
fn evaluates_kuwo_json_template_and_init_rules() {
    let search_json = r#"{"data":[{"book_id":"4791144003250203","title":"纵天神帝","author_name":"仙禽","cover_url":"https://openbookcover.yuewen.com/c.jpg"}]}"#;
    let src: LegadoBookSource = serde_json::from_str(
        r#"{
      "bookSourceUrl": "http://appi.kuwo.cn",
      "bookSourceName": "酷我小说",
      "ruleSearch": {
        "bookList": "$.data",
        "name": "$.title",
        "author": "$.author_name",
        "coverUrl": "$.cover_url",
        "bookUrl": "/novels/api/book/{{$.book_id}}"
      },
      "ruleBookInfo": {
        "init": "$.data",
        "name": "$.title",
        "tocUrl": "/novels/api/book/{{$.book_id}}/chapters?paging=0"
      }
    }"#,
    )
    .unwrap();
    let books = parse_book_list_items(
        &src,
        src.rule_search.as_ref().unwrap(),
        search_json,
        "http://appi.kuwo.cn/novels/api/book/search",
        "神",
        1,
        100,
        None,
    );
    assert_eq!(books.len(), 1);
    assert_eq!(books[0].name, "纵天神帝");
    assert_eq!(
        books[0].book_url,
        "http://appi.kuwo.cn/novels/api/book/4791144003250203"
    );

    let info_json = r#"{"data":{"book_id":"4791144003250203","title":"纵天神帝"}}"#;
    let p = EvalPayload::from_source(info_json);
    let mut ctx = EvalContext {
        base_url: "http://appi.kuwo.cn/novels/api/book/4791144003250203".to_string(),
        ..Default::default()
    };
    let init_p = rule_engine::eval_rule_payload(&p, "$.data", &mut ctx, None);
    assert_eq!(eval_rule_string(&init_p, "$.title", &mut ctx, None, false), "纵天神帝");
    assert_eq!(
        eval_rule_string(
            &init_p,
            "/novels/api/book/{{$.book_id}}/chapters?paging=0",
            &mut ctx,
            None,
            true
        ),
        "http://appi.kuwo.cn/novels/api/book/4791144003250203/chapters?paging=0"
    );
}

#[test]
fn evaluates_yueyou_onclick_js_without_encoding_intermediate_spaces() {
    let html = r#"<html><body>
      <div class="v-list-item flex" onclick="newWebView('/b/226013.html', '', '')">
        <div class="v-title">乡村神医</div>
        <img src="https://cdn.p.yueyouxs.com/wap/226013/a.jpg"/>
      </div>
    </body></html>"#;
    let src: LegadoBookSource = serde_json::from_str(
        r#"{
      "bookSourceUrl": "http://m.suixkan.com",
      "bookSourceName": "阅友小说",
      "ruleSearch": {
        "bookList": ".v-list-item",
        "name": ".v-title@text",
        "coverUrl": "img@src",
        "bookUrl": "@onclick@js:result.match(/\\('(.*?)', '', ''\\)/)[1]"
      }
    }"#,
    )
    .unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    let js_env = JsExecEnv {
        state_ref: None,
        rt_handle: rt.handle().clone(),

        source_origin: "http://m.suixkan.com".to_string(),
        source_url: "http://m.suixkan.com".to_string(),
        concurrent_rate: String::new(),
        header_json: None,
        intent: ExecutionIntent::InteractiveUser,
    };
    let books = parse_book_list_items(
        &src,
        src.rule_search.as_ref().unwrap(),
        html,
        "http://m.suixkan.com/s/1.html",
        "神医",
        1,
        180,
        Some(&js_env),
    );
    assert_eq!(books.len(), 1);
    assert_eq!(books[0].book_url, "http://m.suixkan.com/b/226013.html");
    assert_eq!(books[0].cover_url, "https://cdn.p.yueyouxs.com/wap/226013/a.jpg");
}

#[test]
fn parses_sonovel_rules_and_expands_github_urls() {
    let sonovel_json = r##"[
      {
        "url": "http://www.ibiqugu.net/",
        "name": "香书小说",
        "search": {
          "url": "http://www.ibiqugu.net/modules/article/waps.php",
          "method": "post",
          "data": "{searchkey: %s}",
          "result": "#checkform > table > tbody > tr",
          "bookName": "td.even > a",
          "author": "td:nth-of-type(3)",
          "latestChapter": "td.odd > a"
        },
        "toc": { "item": "#list > dl > dd > a" },
        "chapter": {
          "content": "#content",
          "filterTxt": "\\(本章完\\)"
        }
      },
      {
        "url": "https://disabled.example.com",
        "name": "禁用源",
        "disabled": true,
        "search": { "url": "https://disabled.example.com/s", "result": ".item" }
      }
    ]"##;
    assert!(sniff_is_legado_source_json(sonovel_json));
    let (parsed, skipped) = parse_sources_json(sonovel_json).unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(skipped, 1);
    let s = &parsed[0];
    assert_eq!(s.book_source_name, "香书小说");
    assert!(s.search_url.as_deref().unwrap().contains("searchkey={{key}}"));
    assert!(
        s.rule_book_info
            .as_ref()
            .unwrap()
            .name
            .as_deref()
            .unwrap()
            .contains("og:novel:book_name")
    );
    assert_eq!(
        s.rule_toc.as_ref().unwrap().chapter_list.as_deref(),
        Some("#list > dl > dd > a")
    );
    assert_eq!(
        s.rule_content.as_ref().unwrap().replace_regex.as_deref(),
        Some("##\\(本章完\\)")
    );

    let yuedu = net::expand_subscription_candidates("https://github.com/XIU2/Yuedu");
    assert!(yuedu.iter().any(|u| u.ends_with("/shuyuan")));
    let sonovel = net::expand_subscription_candidates("https://github.com/freeok/so-novel");
    assert!(sonovel.iter().any(|u| u.ends_with("/bundle/rules/main.json")));
    let blob =
        net::expand_subscription_candidates("https://github.com/freeok/so-novel/blob/main/bundle/rules/main.json");
    assert!(
        blob.iter()
            .any(|u| u.contains("raw.githubusercontent.com/freeok/so-novel/main/bundle/rules/main.json"))
    );
}

#[test]
fn selects_failover_candidates_with_author_priority_and_dedup() {
    let groups = vec![
        json!({
            "title": "无关书籍",
            "author": "一叶青天",
            "sources": [{ "sourceUrl": "https://other.example", "bookUrl": "https://other.example/x", "sourceName": "无关源" }]
        }),
        json!({
            "title": "盖世帝尊",
            "author": "其他作者",
            "sources": [{ "sourceUrl": "https://title-only.example/", "bookUrl": "https://title-only.example/b1", "sourceName": "同名源" }]
        }),
        json!({
            "title": "盖世帝尊",
            "author": "一叶青天",
            "sources": [
                { "sourceUrl": "https://dead.example/", "bookUrl": "https://dead.example/404", "sourceName": "原死链源" },
                { "sourceUrl": "https://exact.example", "bookUrl": "https://exact.example/b2", "sourceName": "精确源" },
                { "sourceUrl": "https://exact.example/", "bookUrl": "https://exact.example/dup", "sourceName": "精确源重复" }
            ]
        }),
    ];
    let picked = select_failover_candidates(&groups, "https://dead.example", "盖世帝尊", "一叶青天");
    assert_eq!(picked.len(), 2);
    assert_eq!(picked[0].0, "https://exact.example");
    assert_eq!(picked[0].1, "https://exact.example/b2");
    assert_eq!(picked[1].0, "https://title-only.example");
}

#[test]
fn formats_add_book_404_failure_cleanly() {
    let msg = format_add_book_failure("HTTP 404", true);
    assert!(msg.contains("404"));
    assert!(msg.contains("其他可用书源"));
    assert!(!msg.contains("Error:"));
    let msg_no_fb = format_add_book_failure("HTTP 404", false);
    assert!(msg_no_fb.contains("请尝试其他书源"));
}

#[test]
fn run_blocking_on_handle_avoids_nested_runtime_panic() {
    let cur_rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let cur_val = cur_rt.block_on(async {
        let handle = tokio::runtime::Handle::current();
        js_sandbox::run_blocking_on_handle(&handle, async { 42 })
    });
    assert_eq!(cur_val, Some(42));

    let mt_rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let mt_val = mt_rt.block_on(async {
        let handle = tokio::runtime::Handle::current();
        js_sandbox::run_blocking_on_handle(&handle, async { 99 })
    });
    assert_eq!(mt_val, Some(99));
}

#[test]
fn login_requires_the_same_secure_origin() {
    let mut src = LegadoBookSource {
        book_source_url: "https://books.example.org".into(),
        ..Default::default()
    };
    assert!(sources::login_target(&src).is_ok());
    for url in [
        "http://books.example.org",
        "https://images.example.org",
        "https://books.example.org:444",
    ] {
        src.login_url = Some(url.into());
        assert!(sources::login_target(&src).is_err());
    }
}

#[test]
fn source_cookies_require_the_matching_origin_and_path() {
    let dir = tempfile::tempdir().unwrap();
    let db = crate::book_db::BookDb::open(&dir.path().join("books.db"), dir.path()).unwrap();
    let origin = "https://books.example.org";
    for (domain, name, expires) in [
        ("books.example.org", "id", 0),
        ("example.org", "parent", 0),
        ("", "empty", 0),
        ("books.example.org", "expired", 1),
    ] {
        db::save_cookie_pair(&db, origin, domain, "/novel", name, "test", expires).unwrap();
    }
    let cookie = |url: &str| db::get_cookie_header(&db, origin, &reqwest::Url::parse(url).unwrap());
    assert_eq!(cookie("https://books.example.org/novel/1"), "id=test");
    assert_eq!(cookie("https://books.example.org/novel"), "id=test");
    for url in [
        "https://books.example.org/novels",
        "https://books.example.org:444/novel",
        "http://books.example.org/novel",
        "https://images.example.org/novel",
    ] {
        assert_eq!(cookie(url), "");
    }
}

#[test]
fn subscriptions_keep_the_requested_host_or_official_raw_host() {
    let raw = "https://raw.githubusercontent.com/user/repo/main/file?ref=test";
    assert_eq!(net::expand_subscription_candidates(raw), vec![raw]);
    let repo = net::expand_subscription_candidates("https://github.com/user/repo");
    assert!(
        !repo.is_empty()
            && repo
                .iter()
                .all(|x| x.starts_with("https://raw.githubusercontent.com/user/repo/"))
    );
}

#[tokio::test]
async fn script_cannot_read_native_credentials_or_fetch_local_addresses() {
    let env = JsExecEnv {
        state_ref: None,
        rt_handle: tokio::runtime::Handle::current(),
        source_origin: "https://books.example.org".into(),
        source_url: "https://books.example.org".into(),
        concurrent_rate: String::new(),
        header_json: None,
        intent: ExecutionIntent::InteractiveUser,
    };
    let ctx = EvalContext::default();
    let run = |code: &str| js_sandbox::eval_js(&env, code, "", "", &ctx);
    let code = "['a', cookie.getCookie('https://books.example.org'), java.getCookie('https://books.example.org'), java.ajax('http://localhost/'), 'b'].join('')";
    assert_eq!(run(code).unwrap(), "ab");
    assert!(run(&"a".repeat(256 * 1024 + 1)).is_err());
}
