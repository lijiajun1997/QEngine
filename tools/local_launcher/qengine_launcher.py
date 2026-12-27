"""QEngine desktop launcher: starts the local Qwen4 engine on the RTX 2080 Ti, keeps the daily
statistics, and serves the monitoring dashboard.

One process, standard library only. It:
  1. starts the QEngine server with the tuned configuration (see launcher_config.json),
  2. polls the server's /api/stats every 2 s and accumulates the counters into a daily file,
  3. serves a single-page dashboard on 127.0.0.1:9394 (the same origin as the proxied stats,
     so no CORS), and opens it in Edge in app mode (a window without browser chrome),
  4. keeps the server's lifetime tied to it: closing the launcher stops the server.

The dashboard is a plain file next to this script (dashboard.html) - edit it and reload.
"""
import json
import os
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "launcher_config.json")
DAILY = os.path.join(HERE, "daily_stats.json")
DASH = os.path.join(HERE, "dashboard.html")
STARTUP = os.path.join(HERE, "startup.html")
ICON = os.path.join(HERE, "local_model_launcher.ico")
STATE = os.path.join(HERE, "launcher_state.json")
TIMING = os.path.join(HERE, "launcher_timing.json")

# a console program started from a windowless process (pythonw) would open a console window
# of its own: no window, no flashing cmd
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0

DEFAULT_CONFIG = {
    "server": {
        "python": r"E:\ai\qe-env\Scripts\python.exe",
        "app": r"E:\ai\QEngine\server\app.py",
        "model": r"E:\ai\models\Qwen4-35B-A3B-INT4-DenseINT4-QEngine",
        "engine_lib": r"E:\ai\QEngine\build-rtx2080ti-z7\qflash_q35.dll",
        "host": "127.0.0.1",
        "port": 8080,
        "metrics_port": 9393,
        "max_ctx": 262144,
        "devices": "0",
        "vision": True,
    },
    "env": {
        "FLASH_MAX_SEQS": "2",
        "FLASH_KV": "ram",
        "FLASH_KV_BITS": "4",
        "FLASH_KV_CACHE_BLOCKS": "65536",
        "FLASH_EC_MARGIN_MB": "320",
        "FLASH_KV_RAM_LAZY": "1",
        "FLASH_KV_ARCHIVE_GB": "6",
        "FLASH_PREFIX_GB": "0",
        "FLASH_ARCHIVE_EARLY": "0",
        "QE_MEM_MARGIN_GB": "4",
        "FLASH_NGRAM_PIN": "0",
        "FLASH_MTP_CONF": "0",
        "FLASH_MTP_K": "3",
        "FLASH_DFLASH": "0",
        "FLASH_GRAPH_MB": "64",
        "QE_HOST_RESERVE_GB": "5",
    },
    "dashboard": {"host": "127.0.0.1", "port": 9394, "open": True},
    "poll_seconds": 2.0,
}


def load_config():
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    try:
        with open(CONFIG, encoding="utf-8") as f:
            user = json.load(f)
        for k, v in user.items():
            if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                cfg[k].update(v)
            else:
                cfg[k] = v
    except FileNotFoundError:
        pass
    except Exception as e:
        print("the config file is not readable (%s); the defaults are used" % e, flush=True)
    return cfg


def today_key():
    return time.strftime("%Y-%m-%d")


def load_daily():
    try:
        with open(DAILY, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def human_time(s):
    """the uptime as text: 6小时20分15秒"""
    if not s and s != 0:
        return "—"
    s = int(s)
    d, s = divmod(s, 86400)
    h, s = divmod(s, 3600)
    m, s = divmod(s, 60)
    out = ""
    if d:
        out += "%d天" % d
    if h:
        out += "%d小时" % h
    if m and not d:
        out += "%d分" % m
    out += "%d秒" % s
    return out


def estimate_start():
    """how long the start takes on this machine: the median of the last starts (seconds)"""
    try:
        with open(TIMING, encoding="utf-8") as f:
            d = json.load(f)
        s = sorted(float(x) for x in (d.get("samples") or []) if float(x) > 1)
        if s:
            return round(s[len(s) // 2], 1)
    except Exception:
        pass
    return 30.0


def record_start(seconds):
    """the measured start time joins the samples the next estimate is made of"""
    try:
        d = {}
        try:
            with open(TIMING, encoding="utf-8") as f:
                d = json.load(f)
        except Exception:
            d = {}
        s = [float(x) for x in (d.get("samples") or []) if float(x) > 1][-9:]
        s.append(round(float(seconds), 1))
        with open(TIMING, "w", encoding="utf-8") as f:
            json.dump({"samples": s}, f, indent=1)
    except Exception:
        pass


def save_daily(d):
    tmp = DAILY + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=1)
    os.replace(tmp, DAILY)


# the startup stages: the keyword in the engine's log, the percentage, the label
STAGES = [
    ("==== qengine server start", 2, "启动引擎进程"),
    ("model qwen4-35b-a3b", 5, "识别模型与分词器"),
    ("vision encoder on", 7, "准备视觉编码器"),
    ("tensors mapped", 11, "映射权重张量"),
    ("host memory the cards may map", 15, "规划主机内存预算"),
    ("expert tiers", 21, "规划专家分层"),
    ("host -> card link", 27, "测试主机到显卡带宽"),
    ("cards: GPU0", 33, "识别显卡与拓扑"),
    ("parallel mode", 37, "选择并行模式"),
    ("KV in RAM", 50, "规划 KV 缓存与显存"),
    ("GPU0 group load", 64, "加载专家分组"),
    ("GPU0: weights", 80, "加载权重与专家组"),
    ("weights loaded", 86, "权重就绪"),
    ("n-gram table INT8 mapped", 93, "映射 n-gram 表"),
    ("page cache paged out", 97, "回收文件页缓存"),
    ("ready, context", 100, "引擎就绪"),
]


class Startup:
    """the progress of the engine's start: parsed from its log"""

    def __init__(self):
        self.lock = threading.Lock()
        self.t0 = time.time()
        self.log_path = os.path.join(HERE, "launcher_server.log")
        self.pct = 0
        self.label = "准备中"
        self.done = False
        self.error = None
        self.reached = []          # the stages that are done
        self.lines = []            # the log tail
        self.estimated = estimate_start()

    def update(self, ready=False, failed=False):
        lines = []
        try:
            with open(self.log_path, "rb") as f:
                f.seek(0, os.SEEK_END)
                size = f.tell()
                f.seek(max(0, size - 96 * 1024))
                raw = f.read().decode("utf-8", "replace")
            lines = raw.split("\n")
        except Exception:
            pass
        pct, label, reached = 0, "准备中", []
        for kw, p, name in STAGES:
            if any(kw in l for l in lines):
                pct, label = max(pct, p), name
                reached.append(name)
        if ready:
            pct, label = 100, "引擎就绪"
            if "引擎就绪" not in reached:
                reached.append("引擎就绪")
        with self.lock:
            self.pct = max(self.pct, pct)
            self.label = label
            self.reached = reached
            self.lines = [l.rstrip() for l in lines[-14:] if l.strip()]
            if ready:
                self.done = True
            if failed:
                self.error = "引擎进程退出了"

    def snapshot(self):
        with self.lock:
            elapsed = round(time.time() - self.t0, 1)
            return {"pct": self.pct, "label": self.label, "done": self.done,
                    "error": self.error, "elapsed": elapsed, "estimated": self.estimated,
                    "remaining": max(0.0, round(self.estimated - elapsed, 1)),
                    "stages": [{"name": n, "pct": p} for _, p, n in STAGES],
                    "reached": self.reached, "lines": self.lines}


class Stats:
    """the accumulated counters of the server, plus the daily file"""

    def __init__(self):
        self.lock = threading.Lock()
        self.last = None          # the server's global counters of the previous poll
        self.daily = load_daily()
        self.today = None
        self.max_prefill = 0.0
        self.max_decode = 0.0
        self.snap = {}

    def _blank(self):
        return {"requests": 0, "errors": 0, "prompt_tokens": 0, "cached_tokens": 0,
                "prefill_tokens": 0, "prefill_s": 0.0, "gen_tokens": 0, "decode_s": 0.0,
                "images": 0, "energy_j": 0.0, "max_prefill_tok_s": 0.0, "max_decode_tok_s": 0.0}

    def update(self, st):
        g = st.get("global") or {}
        with self.lock:
            key = today_key()
            if key not in self.daily:
                self.daily[key] = self._blank()
            day = self.daily[key]
            if self.last:
                # the server's counters reset when it restarts: the delta is then the whole value
                for k in ("requests", "errors", "prompt_tokens", "cached_tokens", "prefill_tokens",
                          "gen_tokens", "images"):
                    d = (g.get(k) or 0) - (self.last.get(k) or 0)
                    day[k] += d if d >= 0 else (g.get(k) or 0)
                for k in ("prefill_s", "decode_s", "energy_j"):
                    d = (g.get(k) or 0) - (self.last.get(k) or 0)
                    day[k] += d if d >= 0 else (g.get(k) or 0)
            self.last = dict(g)
            # the peaks of the day
            for r in (st.get("recent") or []):
                if (r.get("prefill_tps") or 0) > day["max_prefill_tok_s"]:
                    day["max_prefill_tok_s"] = r["prefill_tps"]
                if (r.get("tps") or 0) > day["max_decode_tok_s"]:
                    day["max_decode_tok_s"] = r["tps"]
            for h in (st.get("history") or []):
                if (h.get("pre") or 0) > day["max_prefill_tok_s"]:
                    day["max_prefill_tok_s"] = h["pre"]
                if (h.get("dec") or 0) > day["max_decode_tok_s"]:
                    day["max_decode_tok_s"] = h["dec"]
            # the days that are over
            for k in list(self.daily.keys()):
                if k < key and self.daily[k].get("requests", 0) == 0:
                    del self.daily[k]
            self.today = key
            eng = st.get("engine") or {}
            self.snap = {
                "day": key,
                "today": day,
                "days": sorted(self.daily.keys())[-14:],
                "all_days": {k: self.daily[k] for k in sorted(self.daily.keys())[-14:]},
                # the live part of the server's stats: the page fetches it in the same request
                "gpus": st.get("gpus") or [],
                "host_memory": st.get("host_memory") or {},
                "recent": st.get("recent") or [],
                "history": (st.get("history") or [])[-300:],
                "records": st.get("records") or {},
                "cache_src": g.get("cache_src") or {},
                "steps": g.get("steps"), "seq_steps": g.get("seq_steps"),
                "image_tokens": g.get("image_tokens"),
                "drops": st.get("history_drops") or {},
                "sched": st.get("sched") or {},
                "loop_guard": st.get("loop_guard") or {},
                "thinking": st.get("thinking") or {},
                "engine_extra": {
                    "slots": len(eng.get("slots") or []) or eng.get("slots"),
                    "slot_list": [{"active": s.get("active"), "used": s.get("used"),
                                   "paused": s.get("paused"), "prio": s.get("prio"),
                                   "vram": s.get("vram")} for s in (eng.get("slots") or [])],
                    "slots_dynamic": eng.get("slots_dynamic") or {},
                    "pool_pages": eng.get("pool_pages"), "paused": eng.get("paused"),
                    "read_tok_s": eng.get("read_tok_s"), "events": eng.get("events") or {},
                },
                "server": {
                    "uptime_s": g.get("uptime_s"), "requests": g.get("requests"),
                    "errors": g.get("errors"), "pool_tokens": eng.get("pool_tokens"),
                    "max_context": eng.get("max_context"),
                    "archive_mb": round(eng.get("archives", {}).get("ram_bytes", 0) / 1e6, 1),
                    "conversations": len(eng.get("conversations") or []),
                    "tokens_per_step": (st.get("rate") or {}).get("tokens_per_step"),
                },
                "live": {
                    "tok_s_1": (st.get("rate") or {}).get("tok_s_1"),
                    "tok_s_10": (st.get("rate") or {}).get("tok_s_10"),
                    "tok_s_60": (st.get("rate") or {}).get("tok_s_60"),
                    "step_ms": (st.get("rate") or {}).get("step_ms"),
                    "tokens_per_step": (st.get("rate") or {}).get("tokens_per_step"),
                },
                "uptime_text": human_time(g.get("uptime_s")),
            }
            save_daily(self.daily)


class Launcher:
    def __init__(self, cfg):
        self.cfg = cfg
        self.proc = None
        self.stats = Stats()
        self.startup = Startup()
        self.stop_flag = threading.Event()

    # --- the server
    def start_server(self):
        s = self.cfg["server"]
        env = dict(os.environ)
        env.update(self.cfg["env"])
        env["PATH"] = r"E:\ai\cuda-12.9.1\bin;E:\ai\qe-env\Scripts;" + env.get("PATH", "")
        env["PYTHONUNBUFFERED"] = "1"
        cmd = [s["python"], s["app"],
               "--model", s["model"], "--engine-lib", s["engine_lib"],
               "--devices", s["devices"], "--host", s["host"], "--port", str(s["port"]),
               "--max-ctx", str(s["max_ctx"]), "--metrics-port", str(s["metrics_port"])]
        if s.get("vision"):
            cmd += ["--vision", "1", "--vision-device", "cpu"]
        self.log = open(os.path.join(HERE, "launcher_server.log"), "w", encoding="utf-8", errors="replace")
        print("starting the engine: %s" % " ".join(cmd), flush=True)
        self.proc = subprocess.Popen(cmd, cwd=r"E:\ai", env=env, stdout=self.log,
                                     stderr=subprocess.STDOUT, creationflags=NO_WINDOW)

    def stop_server(self):
        if self.proc and self.proc.poll() is None:
            print("stopping the engine", flush=True)
            self.proc.terminate()
            try:
                self.proc.wait(timeout=20)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        elif not getattr(self, "started_here", True):
            # the engine was already running (started by hand): the dashboard's stop button
            # stops it too: the process that listens on the API port
            self.kill_by_port(self.cfg["server"]["port"])
        if getattr(self, "log", None):
            try:
                self.log.close()
            except Exception:
                pass

    @staticmethod
    def kill_by_port(port):
        """the pid that listens on the port (Windows: netstat)"""
        try:
            out = subprocess.run(["netstat", "-ano"], capture_output=True, text=True,
                                 timeout=15, creationflags=NO_WINDOW).stdout
            pids = set()
            for line in out.split("\n"):
                parts = line.split()
                if len(parts) >= 5 and parts[0].upper() == "TCP" and parts[1].endswith(":%d" % port) \
                        and parts[3].upper() == "LISTENING":
                    pids.add(parts[-1])
            for pid in pids:
                print("stopping the engine (pid %s)" % pid, flush=True)
                subprocess.run(["taskkill", "/F", "/T", "/PID", pid], capture_output=True,
                               creationflags=NO_WINDOW)
        except Exception as e:
            print("the engine on the port could not be stopped: %s" % e, flush=True)

    # --- the collector
    def poll_loop(self):
        url = "http://127.0.0.1:%d/api/stats" % self.cfg["server"]["metrics_port"]
        while not self.stop_flag.is_set():
            try:
                with urllib.request.urlopen(url, timeout=8) as r:
                    self.stats.update(json.loads(r.read().decode("utf-8")))
                self.startup.update(ready=True)
            except Exception:
                self.startup.update()
            self.stop_flag.wait(self.cfg["poll_seconds"])

    # --- the dashboard
    def serve(self):
        d = self.cfg["dashboard"]
        launcher = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _send(self, code, body, ctype="application/json; charset=utf-8", cache="no-store"):
                if isinstance(body, str):
                    body = body.encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", cache)
                self.end_headers()
                self.wfile.write(body)

            def do_GET(self):
                path = self.path.split("?")[0].split("#")[0]
                if path.startswith("/api/startup"):
                    launcher.startup.update(ready=launcher.stats.snap.get("server") is not None
                                            and (launcher.stats.snap.get("server") or {}).get("uptime_s") is not None)
                    self._send(200, json.dumps(launcher.startup.snapshot(), ensure_ascii=False))
                    return
                if path.startswith("/api/dashboard"):
                    with launcher.stats.lock:
                        self._send(200, json.dumps(launcher.stats.snap, ensure_ascii=False))
                    return
                if path.startswith("/api/stats"):
                    try:
                        with urllib.request.urlopen(
                                "http://127.0.0.1:%d/api/stats" % launcher.cfg["server"]["metrics_port"],
                                timeout=8) as r:
                            self._send(200, r.read().decode("utf-8"))
                    except Exception as e:
                        self._send(503, json.dumps({"error": str(e)}))
                    return
                if path in ("/", "/index.html"):
                    # the redesigned panel is the default one
                    try:
                        with open(os.path.join(HERE, "dashboard_v2.html"), encoding="utf-8") as f:
                            self._send(200, f.read(), "text/html; charset=utf-8")
                    except Exception as e:
                        self._send(500, "the dashboard file is missing: %s" % e, "text/plain; charset=utf-8")
                    return
                if path in ("/v1", "/v1.html"):
                    try:
                        with open(DASH, encoding="utf-8") as f:
                            self._send(200, f.read(), "text/html; charset=utf-8")
                    except Exception as e:
                        self._send(500, "the dashboard file is missing: %s" % e, "text/plain; charset=utf-8")
                    return
                if path in ("/startup", "/startup.html"):
                    try:
                        with open(STARTUP, encoding="utf-8") as f:
                            self._send(200, f.read(), "text/html; charset=utf-8")
                    except Exception as e:
                        self._send(500, "the startup page is missing: %s" % e, "text/plain; charset=utf-8")
                    return
                if path in ("/v2", "/v2.html"):
                    # the redesign, side by side with the current one
                    try:
                        with open(os.path.join(HERE, "dashboard_v2.html"), encoding="utf-8") as f:
                            self._send(200, f.read(), "text/html; charset=utf-8")
                    except Exception as e:
                        self._send(500, "the preview is missing: %s" % e, "text/plain; charset=utf-8")
                    return
                if path.endswith(".html") and "/" not in path[1:]:
                    # any html file next to the launcher (the dev probe, a second panel)
                    f = os.path.join(HERE, path[1:])
                    if os.path.isfile(f):
                        try:
                            with open(f, encoding="utf-8") as fh:
                                self._send(200, fh.read(), "text/html; charset=utf-8")
                        except Exception as e:
                            self._send(500, "not readable: %s" % e, "text/plain; charset=utf-8")
                        return
                if path == "/favicon.ico":
                    try:
                        with open(ICON, "rb") as f:
                            self._send(200, f.read(), "image/x-icon")
                    except Exception:
                        self._send(404, "not found", "text/plain; charset=utf-8")
                    return
                self._send(404, "not found", "text/plain; charset=utf-8")

            def do_POST(self):
                if self.path.split("?")[0] == "/api/stop":
                    launcher.stop_flag.set()
                    # not a daemon thread: the reply has to leave before the process goes
                    threading.Thread(target=launcher.shutdown, daemon=False).start()
                    self._send(200, json.dumps({"stopping": True}))
                    return
                self._send(404, "not found", "text/plain; charset=utf-8")

        httpd = ThreadingHTTPServer((d["host"], d["port"]), H)
        httpd.daemon_threads = True

        def quiet_error(request, client_address):
            """the browser drops the keep-alive connection now and then: that is not an error"""
            import sys as _s
            exc = _s.exc_info()[1]
            if isinstance(exc, (ConnectionResetError, BrokenPipeError, ConnectionAbortedError)):
                return
            ThreadingHTTPServer.handle_error(httpd, request, client_address)

        httpd.handle_error = quiet_error
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        return httpd

    def shutdown(self):
        time.sleep(0.6)
        self.stop_server()
        try:
            with open(STATE, "w", encoding="utf-8") as f:
                json.dump({"stopped_at": time.time()}, f)
        except Exception:
            pass
        os._exit(0)


def open_dashboard(url):
    edges = [r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
             r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"]
    # its own profile: the dashboard window is independent of the user's browser (and the
    # single-instance hand-over of a running Edge would drop the --app URL)
    ud = os.path.join(HERE, "dl", "edge_launcher_profile")
    try:
        os.makedirs(ud, exist_ok=True)
    except Exception:
        ud = None
    for e in edges:
        if os.path.exists(e):
            cmd = [e, "--app=" + url, "--window-size=1920,1150",
                   "--disable-features=Translate,OptimizationHints"]
            if ud:
                cmd.append("--user-data-dir=" + ud)
            try:
                subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 creationflags=NO_WINDOW)
                return True
            except Exception:
                pass
    try:
        import webbrowser
        webbrowser.open(url)
        return True
    except Exception:
        return False


def port_busy(host, port):
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(1.0)
    try:
        s.connect((host, port))
        return True
    except Exception:
        return False
    finally:
        s.close()


def popup(title, text, kind=0x10):
    """a message box (pythonw has no console: a silent failure would be invisible)"""
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, text, title, kind)
    except Exception:
        pass


def log_setup():
    """the launcher's own log goes to a file: pythonw has no console, and a closed stdout pipe
    (the shell that started it is gone) must not kill the launcher"""
    path = os.path.join(HERE, "launcher.log")
    f = open(path, "a", encoding="utf-8", errors="replace")

    class Tee:
        def __init__(self, *streams):
            self.streams = streams

        def write(self, s):
            for st in self.streams:
                try:
                    st.write(s)
                    st.flush()
                except Exception:
                    pass
            return len(s)

        def flush(self):
            for st in self.streams:
                try:
                    st.flush()
                except Exception:
                    pass

    sys.stdout = Tee(sys.__stdout__, f) if sys.__stdout__ else f
    sys.stderr = Tee(sys.__stderr__, f) if sys.__stderr__ else f
    return f


def main():
    cfg = load_config()
    l = Launcher(cfg)
    print("QEngine launcher", flush=True)
    s = cfg["server"]
    d = cfg["dashboard"]
    # the dashboard port is the lock: it is bound before the engine starts, so a second
    # launcher finds it taken and only opens the dashboard (a second engine would fight
    # the first one for the VRAM)
    if port_busy(d["host"], d["port"]):
        url0 = "http://%s:%d/" % (d["host"], d["port"])
        print("another launcher is running: the dashboard only (%s)" % url0, flush=True)
        if d.get("open"):
            open_dashboard(url0)
        return
    threading.Thread(target=l.poll_loop, daemon=True).start()
    httpd = l.serve()
    url = "http://%s:%d/" % (cfg["dashboard"]["host"], cfg["dashboard"]["port"])
    surl = "http://%s:%d/startup" % (cfg["dashboard"]["host"], cfg["dashboard"]["port"])
    # an engine on the port already (started by hand): do not start a second one
    if port_busy(s["host"], s["port"]):
        print("an engine already listens on %s:%d: the dashboard only" % (s["host"], s["port"]), flush=True)
        l.started_here = False
        if cfg["dashboard"].get("open"):
            open_dashboard(url)
    else:
        # the startup page goes up first: the wait is visible, not a blank window.
        # It moves on to the dashboard by itself when the engine is up.
        l.startup_page_open = bool(cfg["dashboard"].get("open")) and open_dashboard(surl)
        l.start_server()
        l.started_here = True
    print("the dashboard: %s" % url, flush=True)
    # the engine needs a while to load (the model, then the ViT on the CPU)
    deadline = time.time() + 600
    ready = False
    while time.time() < deadline and not l.stop_flag.is_set():
        if l.proc and l.proc.poll() is not None:
            break
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/health" % cfg["server"]["port"], timeout=5):
                ready = True
                break
        except Exception:
            time.sleep(3)
    if l.proc and l.proc.poll() is not None:
        popup("QEngine 启动失败",
              "引擎进程退出了 (code %s)。\n日志: %s\n\n模型 44 GB 首次加载约需 30 秒；\n"
              "如果端口被占用，请先关闭旧的引擎。"
              % (l.proc.returncode, os.path.join(HERE, "launcher_server.log")), 0x10)
        print("the engine exited during the start (%s)" % l.proc.returncode, flush=True)
        return
    print("the engine is ready" if ready else "the engine did not answer yet (it is still loading)", flush=True)
    if ready and getattr(l, "started_here", False):
        took = round(time.time() - l.startup.t0, 1)
        record_start(took)
        print("the start took %.1f s (the estimate was %.1f s)" % (took, l.startup.estimated), flush=True)
    # the startup page moves on to the dashboard by itself: only open a second window when there
    # was no startup page (dashboard.open off, or the user closed it before the engine was up)
    if cfg["dashboard"].get("open") and not getattr(l, "startup_page_open", False):
        open_dashboard(url)
    try:
        while not l.stop_flag.is_set():
            time.sleep(1)
            if l.proc and l.proc.poll() is not None:
                print("the engine exited (%s); the launcher stops too" % l.proc.returncode, flush=True)
                break
    except KeyboardInterrupt:
        pass
    except Exception as e:
        # a hiccup in the loop must not take the launcher (and with it the dashboard) down
        import traceback
        print("the launcher's loop failed: %s" % e, flush=True)
        traceback.print_exc()
        try:
            while not l.stop_flag.is_set():
                time.sleep(2)
        except Exception:
            pass
    if getattr(l, "started_here", True):
        l.stop_server()


if __name__ == "__main__":
    log_setup()
    main()
