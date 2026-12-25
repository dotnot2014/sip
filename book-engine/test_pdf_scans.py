#!/usr/bin/env python3
"""
[INPUT]: Playwright、Pillow 和已打包的离线阅读资源。
[OUTPUT]: 逐列核对 JPEG 2000、JBIG2 和 CCITT 图像的黑白分界。
[POS]: 验证 WebAssembly 正常解码和强制初始化失败后的离线绘制。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import gzip
from io import BytesIO
from pathlib import Path
from struct import pack

from PIL import Image
from playwright.sync_api import sync_playwright

ASSETS = Path(__file__).resolve().parents[1] / "ext/sip-native/assets/book-engine"


def images():
    # 每列左右各半，独立检查两侧，避免空白图也通过。
    image = Image.new("L", (64, 64), 255)
    image.paste(0, (0, 0, 32, 64))
    jpeg = BytesIO()
    image.save(jpeg, "JPEG2000")
    yield b"/JPXDecode", 8, jpeg.getvalue()

    tiff = BytesIO()
    image.convert("1").save(tiff, "TIFF", compression="group4")
    tags = Image.open(tiff).tag_v2
    offset, size = tags[273][0], tags[279][0]
    fax = tiff.getvalue()[offset:offset + size]

    # PDF 内嵌的 JBIG2 顺序段。通用区域用同一份 Group 4 数据。
    def segment(number, kind, data):
        return pack(">IBBBI", number, kind, 0, 1, len(data)) + data

    info = segment(1, 48, pack(">IIIIBH", 64, 64, 0, 0, 0, 0))
    region = segment(2, 38, pack(">IIIIBB", 64, 64, 0, 0, 0, 1) + fax)
    yield b"/JBIG2Decode", 1, info + region + segment(3, 49, b"")
    yield b"/CCITTFaxDecode /DecodeParms << /K -1 /Columns 64 /Rows 64 >>", 1, fax


def sample():
    def stream(meta, data):
        return b"<< %s /Length %d >>\nstream\n%s\nendstream" % (meta, len(data), data)

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 192 64] /Contents 4 0 R "
        b"/Resources << /XObject << /A 5 0 R /B 6 0 R /C 7 0 R >> >> >>",
        stream(b"", b"q 64 0 0 64 0 0 cm /A Do Q q 64 0 0 64 64 0 cm /B Do Q q 64 0 0 64 128 0 cm /C Do Q"),
    ]
    for codec, depth, data in images():
        objects.append(stream(b"/Type /XObject /Subtype /Image /Width 64 /Height 64 "
                              b"/ColorSpace /DeviceGray /BitsPerComponent %d /Filter %s" % (depth, codec), data))
    pdf = bytearray(b"%PDF-1.7\n")
    refs = bytearray(b"xref\n0 8\n0000000000 65535 f \n")
    for i, obj in enumerate(objects, 1):
        refs.extend(b"%010d 00000 n \n" % len(pdf))
        pdf.extend(b"%d 0 obj\n%s\nendobj\n" % (i, obj))
    return bytes(pdf + refs + b"trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % len(pdf))


def check(browser, script, fallback):
    page = browser.new_page()
    files = {
        "index.html": ("text/html", (ASSETS / "index.html").read_bytes()),
        "book-engine.js": ("application/javascript", script),
        "book-engine.css": ("text/css", (ASSETS / "book-engine.css").read_bytes()),
        "sample.pdf": ("application/pdf", sample()),
    }
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if "Unable to decode image" in m.text else None)

    def respond(route):
        mime, body = files[route.request.url.split("/")[-1]]
        route.fulfill(content_type=mime, body=body)

    page.route("http://sip.test/**", respond)
    page.add_init_script("""window.nsh = {postMessage() {}};
        window.attempts = window.successes = 0;
        const instantiate = WebAssembly.instantiate;
        WebAssembly.instantiate = async (...args) => {
            attempts++;
            if (window.forceFallback) throw new WebAssembly.CompileError("test");
            const module = await instantiate(...args);
            successes++;
            return module;
        };""")
    if fallback:
        page.add_init_script("window.forceFallback = true")
    page.goto("http://sip.test/engine/index.html")
    page.evaluate("""() => __sipBookController.openBook({url:'/sample.pdf', fileName:'sample.pdf'})""")
    img = page.locator(".sip-pdf-page-img").first
    img.evaluate("img => img.decode()", timeout=10000)
    pixels = Image.open(BytesIO(img.screenshot())).convert("L")
    row = [pixels.getpixel((pixels.width * i // 12, pixels.height // 2)) for i in range(1, 12, 2)]
    attempts, successes = page.evaluate("[attempts, successes]")
    assert attempts >= 2 and successes == (0 if fallback else attempts), (attempts, successes)
    page.close()
    print("JS" if fallback else "WASM", "JPX / JBIG2 / CCITT", row)
    assert not errors, errors
    assert all(abs(a - b) > 150 for a, b in zip(row[::2], row[1::2])), row


if __name__ == "__main__":
    script = gzip.decompress((ASSETS / "book-engine.js.gz").read_bytes())
    assert script == (ASSETS / "book-engine.js").read_bytes()
    with sync_playwright() as driver:
        with driver.webkit.launch() as browser:
            check(browser, script, fallback=False)
            check(browser, script, fallback=True)
