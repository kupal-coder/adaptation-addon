#!/usr/bin/env python3
"""Simple download server: serves the .mcaddon + bundle as real file downloads.

Fix for the plain http.server preview: browsers show binary files inline in
the preview iframe instead of downloading them. This server sends
Content-Disposition: attachment and provides a download page with buttons.
"""
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import unquote, urlparse

ROOT = os.path.dirname(os.path.abspath(__file__))
FILES = {
    "/download/Adaptation_v1.0.0.mcaddon": "Adaptation_v1.0.0.mcaddon",
    "/download/DeathAdaptation_v1.0.0_download.zip": "DeathAdaptation_v1.0.0_download.zip",
}

INDEX = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Death Adaptation v1.0.0 — Download</title>
<style>
  body { font-family: system-ui, sans-serif; background: #111; color: #eee;
         display: flex; align-items: center; justify-content: center;
         min-height: 100vh; margin: 0; padding: 20px; box-sizing: border-box; }
  .card { background: #1c1c1c; border: 1px solid #333; border-radius: 12px;
          padding: 28px; max-width: 520px; width: 100%; text-align: center; }
  h1 { font-size: 22px; margin: 0 0 8px; }
  p { color: #aaa; font-size: 14px; line-height: 1.5; }
  a.btn { display: block; margin: 14px 0; padding: 16px; border-radius: 10px;
          background: #2e7d32; color: #fff; font-size: 17px; font-weight: 700;
          text-decoration: none; }
  a.btn:hover { background: #388e3c; }
  a.btn.secondary { background: #333; }
  a.btn.secondary:hover { background: #444; }
  .note { font-size: 13px; color: #888; margin-top: 16px; }
</style>
</head>
<body>
<div class="card">
  <h1>Death Adaptation v1.0.0</h1>
  <p>Full mod — Behavior Pack + Resource Pack in one file.<br>
     Requires Minecraft Bedrock 1.26.10+</p>
  <a class="btn" href="/download/Adaptation_v1.0.0.mcaddon" download="Adaptation_v1.0.0.mcaddon">⬇ Download .mcaddon (46 KB)</a>
  <a class="btn secondary" href="/download/DeathAdaptation_v1.0.0_download.zip" download="DeathAdaptation_v1.0.0_download.zip">⬇ Download bundle ZIP (83 KB)</a>
  <p class="note">Tap a button above — the file will save to your device.<br>
  Then open the .mcaddon in Minecraft, activate both packs, die, type /adapt:menu</p>
</div>
</body>
</html>
"""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print("%s - %s" % (self.client_address[0], fmt % args), flush=True)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/" or path == "/index.html":
            body = INDEX.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        name = FILES.get(path)
        if name:
            full = os.path.join(ROOT, name)
            if os.path.isfile(full):
                size = os.path.getsize(full)
                self.send_response(200)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Disposition", f'attachment; filename="{name}"')
                self.send_header("Content-Length", str(size))
                self.end_headers()
                with open(full, "rb") as f:
                    while True:
                        chunk = f.read(65536)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                return
        self.send_error(404, "Not found")

    def do_HEAD(self):
        self.do_GET()


if __name__ == "__main__":
    server = HTTPServer(("0.0.0.0", 8765), Handler)
    print("Download server on 0.0.0.0:8765", flush=True)
    server.serve_forever()
