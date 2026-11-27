#!/usr/bin/env python3
"""Local HTTPS server for the EditorLM Office.js feasibility test on macOS.

Serves the task pane on https://localhost:3443, hands each Office application a
scripted list of commands and writes every result to report.jsonl. Steps that need
the tester to do something first wait for Enter in this terminal.
"""
import argparse
import base64
import json
import ssl
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HERE = Path(__file__).resolve().parent
ICON = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAALUlEQVR4nGNUTX7NQEvARFPTRy0YtWDUglELRi0YtWDUglELRi0YtWDUAioCAB/xAbN+QqEHAAAAAElFTkSuQmCC")
PLAN = {
    "word": [
        ("info", None), ("read", None), ("selection", "Click inside the FIRST paragraph of the document (cursor there), then press Enter here."),
        ("tracked_insert", None), ("replace_in_paragraph", None), ("comment", None), ("tracked_list", None),
        ("concurrency", "Press Enter, then immediately keep TYPING in the first paragraph for about 12 seconds."),
        ("selection", None), ("undo_probe", "Press Enter, then press Cmd+Z once in Word and note what disappeared."),
        ("autoshow", None),
    ],
    "excel": [
        ("info", None), ("write", None), ("read", None), ("note", None),
        ("busy_probe", "Double-click any cell so it is in edit mode, leave it open, then press Enter here. After 10 seconds press Esc in Excel."),
        ("autoshow", None),
    ],
    "powerpoint": [
        ("info", None), ("shapes", None), ("set_text", None), ("notes", None), ("autoshow", None),
    ],
}


class State:
    def __init__(self, report):
        self.lock = threading.Lock()
        self.report = report
        self.positions = {host: 0 for host in PLAN}
        self.confirmed = set()
        self.prompting = set()

    def next_command(self, host):
        with self.lock:
            steps = PLAN.get(host)
            if steps is None:
                return {"done": True}
            position = self.positions[host]
            if position >= len(steps):
                return {"done": True}
            name, prompt = steps[position]
            key = (host, position)
            if prompt and key not in self.confirmed:
                if key not in self.prompting:
                    self.prompting.add(key)
                    threading.Thread(target=self.ask, args=(key, host, prompt), daemon=True).start()
                return {}
            self.positions[host] += 1
            return {"id": "%s-%d" % (host, position + 1), "name": name}

    def ask(self, key, host, prompt):
        print("\n[%s] %s" % (host.upper(), prompt), flush=True)
        sys.stdin.readline()
        with self.lock:
            self.confirmed.add(key)

    def record(self, result):
        with self.lock:
            with self.report.open("a", encoding="utf-8") as handle:
                handle.write(json.dumps(result, ensure_ascii=False) + "\n")
        mark = "OK  " if result.get("ok") else "FAIL"
        detail = result.get("error") or json.dumps(result.get("result"), ensure_ascii=False)[:300]
        print("%s %-10s %-22s %s" % (mark, result.get("host"), result.get("name"), detail), flush=True)


def handler_for(state):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def send(self, status, body, kind):
            self.send_response(status)
            self.send_header("Content-Type", kind)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            url = urlparse(self.path)
            if url.path in ("/", "/taskpane.html"):
                self.send(200, (HERE / "taskpane.html").read_bytes(), "text/html; charset=utf-8")
            elif url.path == "/taskpane.js":
                self.send(200, (HERE / "taskpane.js").read_bytes(), "text/javascript; charset=utf-8")
            elif url.path == "/icon-32.png":
                self.send(200, ICON, "image/png")
            elif url.path == "/next":
                host = parse_qs(url.query).get("host", [""])[0]
                self.send(200, json.dumps(state.next_command(host)).encode(), "application/json")
            else:
                self.send(404, b"not found", "text/plain")

        def do_POST(self):
            if urlparse(self.path).path != "/result":
                self.send(404, b"not found", "text/plain")
                return
            length = min(int(self.headers.get("Content-Length", "0")), 1_000_000)
            try:
                state.record(json.loads(self.rfile.read(length)))
            except ValueError:
                pass
            self.send(200, b"{}", "application/json")
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cert", required=True)
    parser.add_argument("--key", required=True)
    parser.add_argument("--report", required=True)
    parser.add_argument("--port", type=int, default=3443)
    args = parser.parse_args()
    state = State(Path(args.report))
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler_for(state))
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(args.cert, args.key)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    print("EditorLM test server on https://localhost:%d — report: %s" % (args.port, args.report), flush=True)
    print("Open Word, Excel and PowerPoint as described in README_HE.md. Ctrl+C stops the server.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped. Send the contents of %s to the developer." % args.report)


if __name__ == "__main__":
    main()
