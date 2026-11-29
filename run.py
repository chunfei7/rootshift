"""ROOTSHIFT: start the whole demo from one terminal.

    python run.py            AI service + backend + website
    python run.py --no-ai    skip the AI service (rule-based explanations only)

Ctrl+C stops everything.
"""
import argparse
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
COLOURS = {"ai": "\033[35m", "backend": "\033[36m", "web": "\033[32m"}
RESET = "\033[0m"


def port_in_use(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


def pipe(name, proc, quiet):
    for raw in proc.stdout:
        line = raw.rstrip()
        # The website server logs every file request; only show its errors.
        if quiet and " 200 " in line or quiet and " 304 " in line:
            continue
        if line:
            print(f"{COLOURS[name]}[{name:7}]{RESET} {line}", flush=True)
    code = proc.poll()
    if code not in (None, 0) and not stopping:
        print(f"{COLOURS[name]}[{name:7}]{RESET} stopped unexpectedly (exit {code})", flush=True)


stopping = False


def main():
    global stopping
    parser = argparse.ArgumentParser(description="Start the ROOTSHIFT demo")
    parser.add_argument("--no-ai", action="store_true", help="do not start the AI service")
    args = parser.parse_args()
    if args.no_ai:
        os.environ["ROOTSHIFT_MORNING_AI"] = "off"

    node = shutil.which("node")
    if not node:
        sys.exit("Node.js is not installed or not on PATH.")
    if not (ROOT / "backend" / "node_modules").exists():
        sys.exit("Backend dependencies missing. Run: cd backend && npm install")

    services = [
        ("backend", 3000, [node, "app.js"], ROOT / "backend", False),
        ("web", 8000, [sys.executable, "-m", "http.server", "8000", "--bind", "127.0.0.1"], ROOT, True),
    ]
    if not args.no_ai:
        services.insert(0, ("ai", 8001, [sys.executable, "-m", "uvicorn", "ai_service.api_service:app",
                                          "--host", "127.0.0.1", "--port", "8001"], ROOT, False))

    busy = [f"{name} (port {port})" for name, port, *_ in services if port_in_use(port)]
    if busy:
        sys.exit("Already running: " + ", ".join(busy) + ". Close the old terminal(s) first.")

    procs = []
    for name, _, cmd, cwd, quiet in services:
        proc = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, encoding="utf-8", errors="replace", bufsize=1)
        procs.append(proc)
        threading.Thread(target=pipe, args=(name, proc, quiet), daemon=True).start()

    time.sleep(3)
    print(f"\n  ROOTSHIFT is running:  http://localhost:8000/frontend/\n  Press Ctrl+C to stop.\n", flush=True)

    try:
        while all(p.poll() is None for p in procs):
            time.sleep(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        stopping = True
        print("\nStopping...", flush=True)
        for p in procs:
            if p.poll() is None:
                p.terminate()
        for p in procs:
            try:
                p.wait(timeout=5)
            except subprocess.TimeoutExpired:
                p.kill()


def _stop(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    if sys.platform == "win32":
        os.system("")  # turn on coloured output in older Windows consoles
    # Ctrl+C (and a normal kill) always stops every service.
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)
    main()
