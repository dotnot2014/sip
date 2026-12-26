/**
 * [INPUT]: standalone/oauth.ts PKCE, JWT, callback matching, browser checks, and error formatting.
 * [OUTPUT]: Verifies OAuth PKCE security invariants, manual callback fallback, Safari disablement, and 1455 port conflict hints.
 * [POS]: Unit test suite for standalone OAuth adapter.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  formatOAuthError,
  isMatchingCallbackUrl,
  isOAuthSupportedBrowser,
  jwtClaims,
  openSignInFlow,
  pkcePair,
  randomString,
} from "../src/lib/standalone/oauth.ts";

test("randomString and pkcePair produce valid S256 challenge", async () => {
  const s = randomString(32);
  assert.equal(s.length, 32);
  const { verifier, challenge } = await pkcePair();
  assert.equal(verifier.length, 64);
  assert.ok(/^[A-Za-z0-9\-_]+$/.test(challenge), "challenge must be base64url without padding");
  assert.notEqual(verifier, challenge);
});

test("jwtClaims decodes payload safely and ignores malformed tokens", () => {
  const payload = Buffer.from(JSON.stringify({ email: "joe@example.com", exp: 2_000_000_000 })).toString("base64url");
  const claims = jwtClaims(`hdr.${payload}.sig`);
  assert.equal(claims.email, "joe@example.com");
  assert.equal(claims.exp, 2_000_000_000);
  assert.deepEqual(jwtClaims("not-a-jwt"), {});
});

test("isMatchingCallbackUrl matches localhost and 127.0.0.1 with same port and path", () => {
  assert.equal(isMatchingCallbackUrl("http://127.0.0.1:1455/auth/callback?code=abc&state=1", "http://localhost:1455/auth/callback"), true);
  assert.equal(isMatchingCallbackUrl("http://localhost:1455/auth/callback?code=abc", "http://127.0.0.1:1455/auth/callback"), true);
  assert.equal(isMatchingCallbackUrl("http://127.0.0.1:9999/auth/callback?code=abc", "http://127.0.0.1:1455/auth/callback"), false);
  assert.equal(isMatchingCallbackUrl("https://evil.example/auth/callback?code=abc", "http://127.0.0.1:1455/auth/callback"), false);
});

test("isOAuthSupportedBrowser disables OAuth on Safari MV2 and enables on Chrome/Edge", () => {
  const chromeUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
  const edgeUa = "Mozilla/5.0 AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0";
  const safariUa = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
  assert.equal(isOAuthSupportedBrowser(chromeUa), true);
  assert.equal(isOAuthSupportedBrowser(edgeUa), true);
  assert.equal(isOAuthSupportedBrowser(safariUa), false);
});

test("openSignInFlow supports manual submitUrl fallback and rejects mismatched URLs", async () => {
  const handle = openSignInFlow("chatgpt", "https://auth.openai.com/api/accounts/authorize", "http://127.0.0.1:1455/auth/callback", null, 5000);
  assert.equal(handle.submitUrl("https://example.com/bad"), false);
  assert.equal(handle.submitUrl("http://127.0.0.1:1455/auth/callback?code=ok&state=xyz"), true);
  const resolved = await handle.result;
  assert.equal(resolved.searchParams.get("code"), "ok");
});

test("formatOAuthError explains port 1455 conflict and suggests API Key fallback", () => {
  const res = formatOAuthError("codex", new Error("EADDRINUSE on port 1455"));
  assert.equal(res.ok, false);
  assert.equal(res.fallbackToApiKey, true);
  assert.match(res.error ?? "", /1455/);
  assert.match(res.error ?? "", /Codex CLI/);
});
