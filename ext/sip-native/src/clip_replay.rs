//! [INPUT]: 仅测试构建读取本机快照生成的剪藏请求。
//! [OUTPUT]: 独立书库写入 Markdown。逐篇回读并报告错误与耗时。
//! [POS]: 浏览器提取器的离线回放。每组单独进程，禁止缺文回抓和图片下载。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use anyhow::ensure;
use std::{fs, io::Write};

#[test]
#[ignore = "显式提供离线回放目录，每组单独运行"]
fn replay_saved_clips() -> Result<()> {
    let base = PathBuf::from(std::env::var("SIP_CLIP_REPLAY")?);
    let data = tempfile::tempdir()?;
    let state = Arc::new(crate::test_state::make_test_state(data.path()));
    let folder = data.path().join("clips");
    set_clip_folder(&state, folder.to_str().unwrap())?;
    let mut out = fs::File::create_new(base.join("saved.jsonl"))?;
    for line in fs::read_to_string(base.join("requests.jsonl"))?.lines() {
        let mut payload: Value = serde_json::from_str(line)?;
        let start = std::time::Instant::now();
        let saved = state.rt.block_on(async {
            ensure!(payload["kind"] != "media", "仅允许网页");
            prepare_clip_html(&mut payload)?;
            let body = non_empty_str(&payload, "markdown").unwrap_or_default();
            ensure!(
                !strip_leading_yaml_frontmatter(body).trim().is_empty(),
                "无正文"
            );
            let receipt = ingest_clipped_document(&state, &payload).await?;
            let file = Path::new(receipt["filePath"].as_str().unwrap());
            ensure!(
                file.parent() == Some(folder.canonicalize()?.as_path()),
                "路径越界"
            );
            Ok::<_, anyhow::Error>(fs::read_to_string(file)?)
        });
        let mut row = json!({"id": payload["id"], "ms": start.elapsed().as_secs_f64()*1000.});
        match saved {
            Ok(md) => row["md"] = json!(md),
            Err(e) => row["error"] = json!(e.to_string()),
        }
        writeln!(out, "{row}")?;
    }
    Ok(())
}

#[test]
fn scope_never_refetches_or_replaces_supplied_markdown() -> Result<()> {
    let video = crate::readability::scoped_markdown(
        "<video src='/view.mp4'></video>",
        "https://example.org/page",
    )?;
    assert!(video.contains("https://example.org/view.mp4"));
    let bare = crate::readability::scoped_markdown(
        "<pre><span># 示例</span>\n    x = 1\n\n\n    y = 2</pre>",
        "https://example.org/",
    )?;
    assert!(
        bare.starts_with("```") && bare.contains("# 示例\n    x = 1\n\n\n    y = 2"),
        "{bare}"
    );
    let mut payload = json!({"url":"https://example.org/guide/", "clipScope":"article",
        "html":"<p>短摘录<a href='part'>链接</a></p><a href='javascript:evil()'>文字</a><form>表单</form>"});
    prepare_clip_html(&mut payload)?;
    let body = payload["markdown"].as_str().unwrap();
    assert!(body.contains("短摘录") && body.contains("https://example.org/guide/part"));
    assert!(!body.contains("evil") && !body.contains("表单"));
    payload["html"] = json!("<script>bad()</script>");
    payload["markdown"] = json!("手改版");
    prepare_clip_html(&mut payload)?;
    assert_eq!(payload["markdown"], "手改版");
    payload["markdown"] = Value::Null;
    assert!(prepare_clip_html(&mut payload).is_err());
    payload["clipScope"] = json!("future");
    payload["html"] = json!("<p>短摘录</p>");
    assert!(prepare_clip_html(&mut payload).is_err());
    Ok(())
}
