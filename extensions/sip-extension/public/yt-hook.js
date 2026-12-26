/**
 * [INPUT]: 浏览器页面中的播放器字幕响应。
 * [OUTPUT]: 通过 postMessage 提供字幕地址、格式和正文。
 * [POS]: 由早期内容脚本注入页面上下文。字幕解析留在隔离内容脚本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(() => {
  if (window.__SIP_YT_HOOK_INSTALLED__) return;
  window.__SIP_YT_HOOK_INSTALLED__ = true;

  function emitMessage(type, url, body) {
    if (!url || !body || typeof body !== "string" || body.length < 16) return;
    window.postMessage(
      { source: "sip-yt-hook", type, url: String(url), body },
      "*",
    );
  }

  function classifySubtitleUrl(url, body) {
    if (!url || typeof url !== "string") return null;
    if (url.includes("/api/timedtext")) return "TIMEDTEXT";
    if (
      url.includes("aisubtitle.hdslb.com") ||
      (url.includes("hdslb.com") && url.includes("subtitle"))
    ) {
      return "BILI_SUBTITLE";
    }
    if (
      url.includes("nflxvideo.net") &&
      typeof body === "string" &&
      (body.trimStart().startsWith("<tt") ||
        body.includes("WEBVTT") ||
        body.includes("<p begin="))
    ) {
      return "NETFLIX_SUBTITLE";
    }
    return null;
  }

  function extractVideoIdFromUrl(u) {
    try {
      const parsed = new URL(u || location.href, location.origin);
      return parsed.searchParams.get("v") || "";
    } catch {
      return "";
    }
  }

  function emitPlayerTracks() {
    const host = location.hostname || "";
    if (host.includes("youtube.com")) {
      try {
        const player = document.getElementById("movie_player");
        const resp =
          (player && typeof player.getPlayerResponse === "function" && player.getPlayerResponse()) ||
          window.ytInitialPlayerResponse ||
          null;
        const tracks =
          resp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        const audioTracks =
          resp?.captions?.playerCaptionsTracklistRenderer?.audioTracks || [];
        const defaultAudioIdx =
          typeof resp?.captions?.playerCaptionsTracklistRenderer?.defaultAudioTrackIndex === "number"
            ? resp.captions.playerCaptionsTracklistRenderer.defaultAudioTrackIndex
            : 0;
        const videoId =
          resp?.videoDetails?.videoId || extractVideoIdFromUrl(location.href);
        const defaultAudioLanguage =
          resp?.videoDetails?.defaultAudioLanguage ||
          audioTracks?.[defaultAudioIdx]?.audioTrackId ||
          "";
        window.postMessage(
          {
            source: "sip-yt-hook",
            type: "TRACKS",
            videoId,
            defaultAudioLanguage,
            tracks: Array.isArray(tracks)
              ? tracks.map((t) => ({
                  baseUrl: t?.baseUrl || "",
                  languageCode: t?.languageCode || "",
                  kind: t?.kind || "",
                  name: t?.name?.simpleText || "",
                }))
              : [],
          },
          "*",
        );
      } catch {
        // Ignore player access errors
      }
    } else if (host.includes("bilibili.com")) {
      try {
        const state = window.__INITIAL_STATE__ || {};
        const cid =
          state.videoData?.cid ||
          state.epInfo?.cid ||
          state.videoData?.pages?.[0]?.cid ||
          "";
        const bvid = state.bvid || state.videoData?.bvid || "";
        window.postMessage(
          { source: "sip-yt-hook", type: "BILI_META", bvid, cid },
          "*",
        );
      } catch {
        // Ignore Bilibili state errors
      }
    }
  }

  // Hook fetch
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      const p = origFetch.apply(this, args);
      if (
        reqUrl &&
        (reqUrl.includes("/api/timedtext") ||
          reqUrl.includes("hdslb.com") ||
          reqUrl.includes("nflxvideo.net"))
      ) {
        p.then((res) => {
          try {
            res
              .clone()
              .text()
              .then((text) => {
                const kind = classifySubtitleUrl(reqUrl, text);
                if (kind) emitMessage(kind, reqUrl, text);
              })
              .catch(() => {});
          } catch {
            // Ignore clone errors
          }
        }).catch(() => {});
      }
      return p;
    };
  }

  // Hook XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__sipUrl = typeof url === "string" ? url : String(url || "");
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (
      this.__sipUrl &&
      (this.__sipUrl.includes("/api/timedtext") ||
        this.__sipUrl.includes("hdslb.com") ||
        this.__sipUrl.includes("nflxvideo.net"))
    ) {
      this.addEventListener("load", () => {
        try {
          if (typeof this.responseText === "string") {
            const kind = classifySubtitleUrl(this.__sipUrl, this.responseText);
            if (kind) emitMessage(kind, this.__sipUrl, this.responseText);
          }
        } catch {
          // Ignore binary responseType
        }
      });
    }
    return origSend.apply(this, args);
  };

  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    if (ev.data?.source === "sip-yt-content" && ev.data?.type === "REQUEST_PLAYER_TRACKS") {
      emitPlayerTracks();
    }
  });
})();
