/**
 * [INPUT]: video_stage_runtime 的正式注入入口、内置补画和本地素材。
 * [OUTPUT]: 验证初始化脚本的先后顺序、原画不变和补画素材边界。
 * [POS]: 与运行时一起编译。真实像素和画笔撤销另用浏览器核验。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::*;

#[test]
fn local_cutaway_uses_only_bound_assets_and_escapes_script_text() {
    let mut plan = VideoDirectorPlan::default();
    plan.scenes.push(crate::video_prompt::VideoScene {
        narration: "数据 </script><div>".into(),
        image_refs: vec!["a".into(), "remote".into()],
        ..Default::default()
    });
    let assets = [
        ("a", "./assets/a.jpg"),
        ("b", "./assets/b.jpg"),
        ("remote", "https://example.org/topic.jpg"),
    ]
    .map(|(id, src)| VideoAssetMeta {
        id: id.into(),
        rel_path: src.into(),
        ..Default::default()
    });
    let html = build_fallback_stage_html(&plan, &assets, 1080, 1920);
    assert!(html.contains("./assets/a.jpg"));
    assert!(!html.contains("./assets/b.jpg") && !html.contains("https://example.org"));
    assert!(!html.contains("</script><div>"));
    assert_eq!(html.matches("</script>").count(), 1);
}

#[test]
fn only_preload_pattern_guard_around_author_scripts() {
    let wrap = |raw: &str| {
        wrap_stage_html_with_runtime(
            raw,
            &VideoDirectorPlan::default(),
            &[],
            1920,
            1080,
            4.0,
            true,
            false,
            false,
            false,
            &[],
        )
    };
    let layer = include_str!("video_stage_matte.js");
    let plain = wrap("<body><script>window.__sipVideoSeek=()=>{};</script></body>");
    assert!(!plain.contains(layer));

    let source = "<script>ctx.fillStyle=ctx.createPattern(tile,'repeat');</script>";
    let page = wrap(&format!("<head>{source}</head><body></body>"));
    let install = page.find(layer).unwrap();
    let author = page.find(source).unwrap();
    let finish = page.find("?.__sipFinishMatte?.()").unwrap();
    let start = page.find("const userSeek =").unwrap();
    assert_eq!(page.matches(layer).count(), 1);
    assert!(install < author && author < finish && finish < start);
}
