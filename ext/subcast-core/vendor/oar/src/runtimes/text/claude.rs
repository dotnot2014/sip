//! [INPUT]: Sip 为本轮问题提供按原文排序的 JPEG 附件。
//! [OUTPUT]: 将附件编码为 claude 图片内容块。
//! [POS]: Sip 对内嵌 OAR 的本机问答适配。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use std::path::Path;

pub struct Claude;

impl Client<Claude> {
    /// Claude binds system instructions and model to the running process.
    /// Keep the prompt file alive for the lifetime of this client.
    pub fn claude(opts: Options, instructions: &Path, model: Option<&str>) -> Result<Self> {
        let path = instructions
            .to_str()
            .filter(|_| instructions.is_absolute())
            .ok_or_else(|| Error::invalid("use an absolute UTF-8 system prompt filename"))?;
        let mut args = vec![
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--tools",
            "",
            "--strict-mcp-config",
            "--no-session-persistence",
            "--system-prompt-file",
            path,
        ];
        if let Some(id) = model {
            args.extend(["--model", id]);
        }
        let peer = Peer::open(
            &opts,
            args.into_iter().map(String::from).collect(),
            Codec::Stream,
        )?;
        Ok(Self {
            peer,
            protocol: Claude,
        })
    }

    /// Continue the conversation on this process. Returns the result text
    /// only when the peer supplied no text deltas.
    pub async fn prompt(
        &mut self,
        text: &str,
        cancel: impl Future<Output = ()>,
        on_delta: impl FnMut(&str),
    ) -> Result<String> {
        self.prompt_with_images(text, &[], cancel, on_delta).await
    }

    pub async fn prompt_with_images(
        &mut self,
        text: &str,
        images: &[String],
        cancel: impl Future<Output = ()>,
        mut on_delta: impl FnMut(&str),
    ) -> Result<String> {
        let mut parts = vec![json!({"type":"text","text":text})];
        for data in images {
            parts.push(json!({"type":"image","source":{"type":"base64","media_type":"image/jpeg","data":data}}));
        }
        let peer = &self.peer;
        let mut turn = peer.listen();
        let mut fallback = None;
        let result = peer
            .run(
                async {
                    peer.wire
                        .send(&json!({"type":"user","message":{"role":"user","content":if images.is_empty() { json!(text) } else { Value::Array(parts) }}}))
                        .await?;
                    turn.collect(
                        |packet| {
                            let p = &packet.native;
                            if p["parent_tool_use_id"].is_string() {
                                return Step::Ignore;
                            }
                            match packet.method.as_str() {
                                "stream_event"
                                    if p["event"]["type"] == "content_block_delta"
                                        && p["event"]["delta"]["type"] == "text_delta" =>
                                {
                                    p["event"]["delta"]["text"]
                                        .as_str()
                                        .map_or(Step::Progress, Step::Delta)
                                }
                                "result" if p["is_error"] == true => Step::Failed(
                                    p["result"].as_str().unwrap_or("Claude Code failed"),
                                ),
                                "result" => {
                                    fallback = p["result"].as_str().map(str::to_owned);
                                    Step::Done
                                }
                                _ => Step::Progress,
                            }
                        },
                        &mut on_delta,
                    )
                    .await
                },
                cancel,
            )
            .await;
        let text = turn.finish(result)?;
        if text.is_empty()
            && let Some(fallback) = fallback
        {
            on_delta(&fallback);
            return Ok(fallback);
        }
        Ok(text)
    }
}
