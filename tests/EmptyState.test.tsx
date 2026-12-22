/**
 * [INPUT]: EmptyState.tsx fixture and nsh/test open/expect/test.
 * [OUTPUT]: Verifies SipEmptyState wraps action buttons cleanly inside 320px/250px/280px Scroll columns with zero horizontal clipping.
 * [POS]: Layout geometry regression test for SipEmptyState.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("SipEmptyState wraps buttons inside narrow Scroll columns without clipping", async () => {
  using app = await open("./EmptyState.tsx", {
    platform: "macos",
    locale: "zh-CN",
  });
  await app.setViewport(1000, 640);

  await app.waitFor("id:b320-link");

  const assertInsideHost = (hostId: string, buttonIds: string[]) => {
    const host = app.layout(`id:${hostId}`)!;
    expect(host).toBeTruthy();
    const ys: number[] = [];
    for (const id of buttonIds) {
      const box = app.layout(`id:${id}`)!;
      expect(box).toBeTruthy();
      expect(box.clipped).toBe(false);
      expect(box.x).toBeGreaterThanOrEqual(host.x);
      expect(box.x + box.width).toBeLessThanOrEqual(host.x + host.width + 0.5);
      ys.push(box.y);
    }
    return ys;
  };

  const ys320 = assertInsideHost("host-320", ["b320-link", "b320-media", "b320-folder"]);
  expect(ys320.length).toBe(3);

  const ys250 = assertInsideHost("host-250", ["b250-link", "b250-media", "b250-folder"]);
  expect(Math.max(...ys250)).toBeGreaterThan(Math.min(...ys250));

  const ysShelf = assertInsideHost("host-shelf-280", ["bs-import", "bs-restore", "bs-discover"]);
  expect(ysShelf.length).toBe(3);
});
