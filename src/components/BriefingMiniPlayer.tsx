/**
 * [INPUT]: depends on GlobalMiniPlayer from "./GlobalMiniPlayer"
 * [OUTPUT]: re-exports GlobalMiniPlayer as BriefingMiniPlayer for backwards compatibility
 * [POS]: Compatibility shim delegating to the unified draggable GlobalMiniPlayer capsule
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export { GlobalMiniPlayer as BriefingMiniPlayer, GlobalMiniPlayer } from "./GlobalMiniPlayer";
