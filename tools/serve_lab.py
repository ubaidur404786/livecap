"""Serve extension/ on http://127.0.0.1:8770 with cross-origin isolation, to run the lab outside Chrome's
extension system (same headers the manifest asks for, so WASM threads work).

  python tools/serve_lab.py      then open http://127.0.0.1:8770/lab/lab.html
"""
import http.server
from functools import partial
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent / "extension"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm"}

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 8770), partial(Handler, directory=str(ROOT)))
    print("Lab on http://127.0.0.1:8770/lab/lab.html")
    srv.serve_forever()
