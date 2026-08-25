#!/usr/bin/env python3
"""Static dev server for Nebula Strike (no-cache, explicit root so it works from any cwd)."""
import os, sys
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8765

class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript'}
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, max-age=0')
        super().end_headers()
    def log_message(self, fmt, *args):
        msg = fmt % args
        if ' 200 ' in msg or ' 304 ' in msg:
            return
        sys.stderr.write(f"{self.address_string()} {msg}\n")

if __name__ == '__main__':
    httpd = ThreadingHTTPServer(('127.0.0.1', PORT), partial(Handler, directory=ROOT))
    print(f"Serving {ROOT} at http://127.0.0.1:{PORT}/", flush=True)
    httpd.serve_forever()
