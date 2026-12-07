import atexit
from collections import deque
from datetime import datetime, timezone, timedelta
import html
import json
import os
import re
import shutil
import subprocess
import threading
import time
import platform
import tarfile
import urllib.error
import urllib.request


def ensure_node20() -> str:
    local_bin = "/tmp/node20/bin"
    if os.path.isdir(local_bin):
        os.environ["PATH"] = f"{local_bin}:{os.environ.get('PATH', '')}"
    node_path = shutil.which("node")
    if node_path:
        try:
            ver = subprocess.check_output([node_path, "-v"], text=True, timeout=5).strip()
            if int(ver.lstrip("v").split(".")[0]) >= 20:
                return ver
        except Exception:
            pass
    arch = "arm64" if platform.machine().lower() in ("aarch64", "arm64") else "x64"
    url = f"https://nodejs.org/dist/v20.18.1/node-v20.18.1-linux-{arch}.tar.xz"
    tgz = "/tmp/node20.tar.xz"
    urllib.request.urlretrieve(url, tgz)
    with tarfile.open(tgz, "r:xz") as tf:
        tf.extractall("/tmp")
    if os.path.exists("/tmp/node20"):
        shutil.rmtree("/tmp/node20")
    os.rename(f"/tmp/node-v20.18.1-linux-{arch}", "/tmp/node20")
    os.environ["PATH"] = f"{local_bin}:{os.environ.get('PATH', '')}"
    return subprocess.check_output([f"{local_bin}/node", "-v"], text=True, timeout=5).strip()

import gradio as gr

try:
    import spaces  # type: ignore
    HAS_SPACES = True
except Exception:
    spaces = None
    HAS_SPACES = False

INTERNAL_PORT = "7862"
HEALTH_BASE = f"http://127.0.0.1:{INTERNAL_PORT}"
IST_TZ = timezone(timedelta(hours=5, minutes=30))
CONTAINER_BOOT_MONO = time.monotonic()
CONTAINER_BOOT_IST = datetime.now(IST_TZ).strftime("%Y-%m-%d %H:%M:%S IST")

SECRET_PATTERNS = [
    re.compile(r"(mongodb(?:\+srv)?://[^\s\"']+|postgres(?:ql)?://[^\s\"']+|rediss?://[^\s\"']+)", re.I),
    re.compile(r"\b\d{8,12}:[A-Za-z0-9_-]{25,}\b"),
    re.compile(r"\b(AIza[0-9A-Za-z_-]{20,}|hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,})\b"),
    re.compile(r"enc:v1:[0-9a-fA-F:]+"),
]


def _optional_gpu(fn):
    if HAS_SPACES and hasattr(spaces, "GPU"):
        return spaces.GPU(duration=15)(fn)
    return fn


def redact(text: str) -> str:
    cleaned = text or ""
    for pat in SECRET_PATTERNS:
        cleaned = pat.sub("[REDACTED]", cleaned)
    return cleaned


def format_duration(seconds: int) -> str:
    sec = max(0, int(seconds))
    days, rem = divmod(sec, 86400)
    hours, rem = divmod(rem, 3600)
    mins, secs = divmod(rem, 60)
    if days > 0:
        return f"{days}d {hours:02d}h {mins:02d}m {secs:02d}s"
    return f"{hours:02d}h {mins:02d}m {secs:02d}s"


def fetch_json(path: str) -> dict:
    try:
        with urllib.request.urlopen(f"{HEALTH_BASE}{path}", timeout=2.0) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            parsed = json.loads(exc.read().decode("utf-8"))
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
        return {"ok": False, "error": str(exc)}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
class SamosaSupervisor:
    def __init__(self) -> None:
        self.proc: subprocess.Popen | None = None
        self.lock = threading.Lock()
        self.logs: deque[str] = deque(maxlen=400)
        self.spawned_mono: float | None = None
        self.healthy_mono: float | None = None
        self.started_ist: str | None = None
        self.restart_count = 0
        self.last_exit_code: int | None = None
        self.manual_stop = False
        self.last_build_status = "Pending initial check"
        self.node_version = self._detect_node()

    def _detect_node(self) -> str:
        try:
            return ensure_node20()
        except Exception as exc:
            print(f"[Node20 Setup Warning] {exc}", flush=True)
            return "unknown"

    def append_log(self, line: str) -> None:
        ts = datetime.now(IST_TZ).strftime("%H:%M:%S")
        entry = f"[{ts}] {redact(line.rstrip())}"
        self.logs.append(entry)
        print(entry, flush=True)

    def _reader_worker(self, pipe) -> None:
        skip_gramjs_timeout = 0
        try:
            for line in iter(pipe.readline, ""):
                if not line:
                    continue
                stripped = line.strip()
                if stripped == "Error: TIMEOUT":
                    skip_gramjs_timeout = 5
                    continue
                if skip_gramjs_timeout > 0 and stripped.startswith("at "):
                    skip_gramjs_timeout -= 1
                    continue
                skip_gramjs_timeout = 0
                self.append_log(line)
        except Exception:
            pass

    def run_npm_task(self, args: list[str], timeout: int = 180) -> tuple[bool, str]:
        if not shutil.which("npm"):
            return False, "npm binary not found in environment."
        self.append_log(f"$ npm {' '.join(args)}")
        try:
            res = subprocess.run(
                ["npm", *args],
                capture_output=True,
                text=True,
                timeout=timeout,
                env={**os.environ, "PORT": INTERNAL_PORT, "npm_config_cache": "/tmp/.npm", "HOME": "/tmp"},
            )
            combined = redact((res.stdout or "") + "\n" + (res.stderr or "")).strip()
            for ln in combined.splitlines()[-25:]:
                self.append_log(ln)
            return res.returncode == 0, combined or f"Exited with code {res.returncode}"
        except Exception as exc:
            msg = redact(str(exc))
            self.append_log(f"Task error: {msg}")
            return False, msg

    def ensure_built(self) -> bool:
        if not os.path.isdir("node_modules"):
            self.append_log("Installing Node.js dependencies...")
            ok, _ = self.run_npm_task(["install", "--no-audit", "--no-fund"], timeout=240)
            if not ok:
                self.last_build_status = "Dependency install failed"
                return False
        needs_build = not os.path.isfile("dist/index.js")
        if not needs_build:
            dist_mt = os.path.getmtime("dist/index.js")
            for wf in ("package.json", "tsconfig.json"):
                if os.path.isfile(wf) and os.path.getmtime(wf) > dist_mt:
                    needs_build = True
            if not needs_build and os.path.isdir("src"):
                for r, _, fs_list in os.walk("src"):
                    if any(fn.endswith(".ts") and os.path.getmtime(os.path.join(r, fn)) > dist_mt for fn in fs_list):
                        needs_build = True
                        break
        if needs_build:
            self.append_log("Compiling TypeScript runtime...")
            ok, _ = self.run_npm_task(["run", "build"], timeout=120)
            self.last_build_status = "Built (dist/index.js ready)" if ok else "Build failed"
            return ok
        self.last_build_status = "Ready (dist/index.js)"
        return True

    def start(self, is_restart: bool = False) -> str:
        with self.lock:
            if self.proc and self.proc.poll() is None:
                return f"Already running (PID {self.proc.pid})"
            self.manual_stop = False
            missing = [
                k for k in ("API_ID", "API_HASH", "BOT_TOKEN", "ENCRYPTION_KEY", "OWNER_IDS", "MONGO_PRIMARY_URI")
                if not (os.environ.get(k) or "").strip()
            ]
            if missing:
                msg = f"Missing Space Secrets: {', '.join(missing)}"
                self.last_build_status = msg
                self.append_log(f"⚠️ {msg} — Add them in Space Settings -> Variables and secrets.")
                return msg
            if not self.ensure_built():
                return f"Cannot start: {self.last_build_status}"
            env = {**os.environ, "PORT": INTERNAL_PORT, "NODE_ENV": "production"}
            self.proc = subprocess.Popen(
                ["node", "--expose-gc", "dist/index.js"],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                bufsize=1,
                env=env,
            )
            self.spawned_mono = time.monotonic()
            self.healthy_mono = None
            self.started_ist = datetime.now(IST_TZ).strftime("%Y-%m-%d %H:%M:%S IST")
            if is_restart:
                self.restart_count += 1
            self.append_log(f"Samosa runtime started (PID {self.proc.pid}, port {INTERNAL_PORT})")
            threading.Thread(target=self._reader_worker, args=(self.proc.stdout,), daemon=True).start()
            return f"Started Samosa runtime (PID {self.proc.pid})"

    def stop(self) -> str:
        with self.lock:
            self.manual_stop = True
            if not self.proc or self.proc.poll() is not None:
                self.proc = None
                self.spawned_mono = None
                self.healthy_mono = None
                return "Runtime is already stopped"
            pid = self.proc.pid
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
            self.last_exit_code = self.proc.returncode
            self.proc = None
            self.spawned_mono = None
            self.healthy_mono = None
            self.append_log(f"Samosa runtime stopped (PID {pid})")
            return f"Stopped runtime (PID {pid})"

    def restart(self) -> str:
        self.stop()
        time.sleep(0.4)
        return self.start(is_restart=True)
    def status_snapshot(self) -> dict:
        running = bool(self.proc and self.proc.poll() is None)
        container_up_s = int(time.monotonic() - CONTAINER_BOOT_MONO)
        healthz = fetch_json("/healthz") if running else {"status": "stopped"}
        readyz = fetch_json("/readyz") if running else {"ready": False}

        health_ok = running and (healthz.get("status") == "ok" or healthz.get("ok") is True or healthz.get("alive") is True)
        if health_ok and self.healthy_mono is None:
            self.healthy_mono = time.monotonic()

        node_reported_up = healthz.get("uptimeSeconds") or healthz.get("uptime")
        if isinstance(node_reported_up, (int, float)) and node_reported_up > 0:
            runtime_up_s = int(node_reported_up)
        elif health_ok and self.healthy_mono is not None:
            runtime_up_s = int(time.monotonic() - self.healthy_mono)
        elif running and self.spawned_mono is not None:
            runtime_up_s = int(time.monotonic() - self.spawned_mono)
        else:
            runtime_up_s = 0

        state_label = "ONLINE" if health_ok else ("BOOTING" if running else "STOPPED")
        return {
            "bot": "Samosa",
            "state": state_label,
            "runtime_running": running,
            "pid": self.proc.pid if running and self.proc else None,
            "runtime_uptime": format_duration(runtime_up_s),
            "runtime_uptime_seconds": runtime_up_s,
            "container_uptime": format_duration(container_up_s),
            "container_uptime_seconds": container_up_s,
            "started_at": self.started_ist,
            "container_booted_at": CONTAINER_BOOT_IST,
            "restart_count": self.restart_count,
            "last_exit_code": self.last_exit_code,
            "node": self.node_version,
            "build": self.last_build_status,
            "healthz": healthz,
            "readyz": readyz,
        }


supervisor = SamosaSupervisor()
atexit.register(supervisor.stop)


def is_authorized(passcode: str) -> bool:
    expected = (os.environ.get("PANEL_PASS") or "").strip()
    if not expected:
        owners = [x.strip() for x in (os.environ.get("OWNER_IDS") or "").split(",") if x.strip()]
        expected = owners[0] if owners else ""
    if not expected:
        return True
    return (passcode or "").strip() == expected


def render_kpi_cards(snap: dict) -> str:
    state = snap["state"]
    color = "#16a34a" if state == "ONLINE" else ("#d97706" if state == "BOOTING" else "#dc2626")
    deps = snap.get("readyz", {}).get("dependencies") or snap.get("healthz", {}).get("dependencies") or []
    pills = []
    for d in deps:
        name = html.escape(str(d.get("name", "dep")))
        ok = bool(d.get("healthy", d.get("ok", d.get("state") in ("HEALTHY", "UNCONFIGURED"))))
        bg = "#14532d" if ok else "#7f1d1d"
        icon = "●" if ok else "○"
        pills.append(f"<span style='background:{bg};color:#fff;padding:3px 9px;border-radius:12px;font-size:12px;margin-right:6px'>{icon} {name}</span>")
    pills_html = "".join(pills) if pills else "<span style='opacity:0.75;font-size:12px'>Awaiting /readyz probe...</span>"

    missing = [
        k for k in ("API_ID", "API_HASH", "BOT_TOKEN", "ENCRYPTION_KEY", "OWNER_IDS", "MONGO_PRIMARY_URI")
        if not (os.environ.get(k) or "").strip()
    ]
    alert_html = (
        f"<div style='background:#7f1d1d;color:#fff;padding:10px 14px;border-radius:8px;margin-bottom:8px;font-size:13px'>"
        f"<b>⚠️ Action Required:</b> Add missing Secrets in Space Settings → Variables and secrets: "
        f"<code>{html.escape(', '.join(missing))}</code></div>"
        if missing else ""
    )
    card = "border:1px solid rgba(128,128,128,0.28);border-radius:10px;padding:12px;background:rgba(128,128,128,0.06)"
    return f"""
    {alert_html}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin:6px 0 10px 0">
      <div style="{card}"><div style="font-size:12px;opacity:0.75">RUNTIME STATUS</div><div style="font-size:18px;font-weight:700;color:{color}">{state}</div><div style="font-size:12px;opacity:0.8">PID: {snap['pid'] or '—'} | {snap['node']}</div></div>
      <div style="{card}"><div style="font-size:12px;opacity:0.75">NODE RUNTIME UPTIME</div><div style="font-size:18px;font-weight:700">{snap['runtime_uptime']}</div><div style="font-size:11px;opacity:0.75">Started: {snap['started_at'] or '—'}</div></div>
      <div style="{card}"><div style="font-size:12px;opacity:0.75">CONTAINER UPTIME</div><div style="font-size:18px;font-weight:700">{snap['container_uptime']}</div><div style="font-size:11px;opacity:0.75">Boot: {snap['container_booted_at']}</div></div>
      <div style="{card}"><div style="font-size:12px;opacity:0.75">STABILITY & RESTARTS</div><div style="font-size:18px;font-weight:700">{snap['restart_count']} restart(s)</div><div style="font-size:11px;opacity:0.75">Last exit: {snap['last_exit_code'] if snap['last_exit_code'] is not None else 'none'}</div></div>
    </div>
    <div style="{card};margin-bottom:8px"><div style="font-size:12px;opacity:0.75;margin-bottom:6px">SUBSYSTEM HEALTH</div>{pills_html}</div>
    """
@_optional_gpu
def ui_device_probe() -> str:
    info = {
        "runtime_mode": "CPU-Only Node.js + Optional ZeroGPU Probe",
        "spaces_detected": HAS_SPACES,
        "cuda_available": False,
        "device": "CPU",
    }
    try:
        import torch  # type: ignore
        info["cuda_available"] = bool(torch.cuda.is_available())
        if info["cuda_available"]:
            info["device"] = torch.cuda.get_device_name(0)
    except Exception:
        pass
    return json.dumps(info, indent=2)


def ui_refresh_status() -> tuple[str, str]:
    snap = supervisor.status_snapshot()
    return render_kpi_cards(snap), json.dumps(snap, indent=2)


def ui_control_action(action: str, passcode: str) -> tuple[str, str, str]:
    if not is_authorized(passcode):
        cards, payload = ui_refresh_status()
        return "⛔ Invalid Control Passcode (enter PANEL_PASS or primary OWNER_ID).", cards, payload
    if action == "start":
        msg = supervisor.start(is_restart=False)
    elif action == "restart":
        msg = supervisor.restart()
    else:
        msg = supervisor.stop()
    time.sleep(0.8)
    cards, payload = ui_refresh_status()
    return f"✅ {msg}", cards, payload


def ui_get_logs(level_filter: str, search_query: str) -> str:
    lines = list(supervisor.logs)
    if level_filter == "WARN / ERROR":
        lines = [l for l in lines if any(k in l.lower() for k in ("warn", "error", "fail", "exception"))]
    elif level_filter == "BOT / TELEGRAM":
        lines = [l for l in lines if any(k in l.lower() for k in ("telegram", "bot", "session", "command", "dmui"))]
    elif level_filter == "SPEED / RESOURCE":
        lines = [l for l in lines if any(k in l.lower() for k in ("speed", "resource", "cache", "heap"))]
    q = (search_query or "").strip().lower()
    if q:
        lines = [l for l in lines if q in l.lower()]
    return "\n".join(lines[-150:]) or "No matching logs recorded yet."


def ui_clear_logs(passcode: str) -> str:
    if not is_authorized(passcode):
        return "⛔ Passcode required to clear log buffer."
    supervisor.logs.clear()
    return "Log buffer cleared."


def ui_env_audit() -> str:
    keys = [
        ("API_ID", True),
        ("API_HASH", True),
        ("BOT_TOKEN", True),
        ("ENCRYPTION_KEY", True),
        ("OWNER_IDS", True),
        ("MONGO_PRIMARY_URI", True),
        ("POSTGRES_PRIMARY_URL", False),
        ("GEMINI_API_KEY", False),
        ("OPENAI_API_KEY", False),
        ("PANEL_PASS", False),
    ]
    rows = ["Key | Requirement | Status", "--- | --- | ---"]
    for key, req in keys:
        val = (os.environ.get(key) or "").strip()
        status = f"🟢 Configured ({len(val)} chars)" if val else ("🔴 Missing" if req else "⚪ Optional / Unset")
        rows.append(f"`{key}` | {'Required' if req else 'Optional'} | {status}")
    return "\n".join(rows)


def ui_run_dev_cmd(task: str, passcode: str) -> str:
    if not is_authorized(passcode):
        return "⛔ Passcode required to run build/test tasks."
    mapping = {
        "Typecheck (tsc --noEmit)": ["run", "typecheck"],
        "Build Production (tsc)": ["run", "build"],
        "Run Unit Tests": ["test"],
    }
    args = mapping.get(task, ["run", "typecheck"])
    ok, out = supervisor.run_npm_task(args, timeout=180)
    return f"{'✅ SUCCESS' if ok else '❌ FAILED'}\n{'=' * 40}\n{out[-6000:]}"


ALLOWED_INSPECT_FILES = [
    "package.json",
    "README.md",
    "src/features/register.ts",
    "src/core/resources.ts",
    "src/app/boot.ts",
    "src/app/health.ts",
]


def ui_read_file(rel_path: str) -> str:
    if rel_path not in ALLOWED_INSPECT_FILES or not os.path.isfile(rel_path):
        return "File not available."
    with open(rel_path, "r", encoding="utf-8") as fh:
        return fh.read()


def watchdog_loop() -> None:
    while True:
        time.sleep(8)
        if not supervisor.manual_stop and supervisor.proc and supervisor.proc.poll() is not None:
            supervisor.last_exit_code = supervisor.proc.returncode
            supervisor.append_log(f"Watchdog detected exit (code {supervisor.last_exit_code}); restarting...")
            supervisor.start(is_restart=True)


supervisor.start(is_restart=False)
threading.Thread(target=watchdog_loop, daemon=True).start()

with gr.Blocks(title="Samosa Bot — Control Center") as demo:
    gr.Markdown("# 🥟 Samosa Bot — Operations & Telemetry Control Center")
    with gr.Row():
        passcode_box = gr.Textbox(
            label="Control Passcode (PANEL_PASS or Primary Owner ID)",
            type="password",
            placeholder="Required for Start / Restart / Stop / Build actions",
            scale=3,
        )
        live_poll = gr.Checkbox(label="Live Auto-Refresh (5s)", value=True, scale=1)

    with gr.Tab("📊 Dashboard & Controls"):
        kpi_html = gr.HTML()
        action_feedback = gr.Textbox(label="Last Control Action", interactive=False)
        with gr.Row():
            btn_refresh = gr.Button("🔄 Refresh Now", variant="primary")
            btn_start = gr.Button("▶️ Start")
            btn_restart = gr.Button("🔁 Restart")
            btn_stop = gr.Button("⏹️ Stop", variant="stop")
            btn_probe = gr.Button("🖥️ Compute Probe")
        health_json = gr.Code(label="Full Health & Readiness Payload (/healthz + /readyz)", language="json")
        probe_out = gr.Code(label="Compute Environment", language="json")

        btn_refresh.click(ui_refresh_status, outputs=[kpi_html, health_json])
        btn_start.click(lambda p: ui_control_action("start", p), inputs=[passcode_box], outputs=[action_feedback, kpi_html, health_json])
        btn_restart.click(lambda p: ui_control_action("restart", p), inputs=[passcode_box], outputs=[action_feedback, kpi_html, health_json])
        btn_stop.click(lambda p: ui_control_action("stop", p), inputs=[passcode_box], outputs=[action_feedback, kpi_html, health_json])
        btn_probe.click(ui_device_probe, outputs=[probe_out])
        demo.load(ui_refresh_status, outputs=[kpi_html, health_json])

    with gr.Tab("📜 Live Console Logs"):
        with gr.Row():
            log_filter = gr.Dropdown(
                choices=["ALL", "WARN / ERROR", "BOT / TELEGRAM", "SPEED / RESOURCE"],
                value="ALL",
                label="Category Filter",
            )
            log_search = gr.Textbox(label="Keyword Search", placeholder="Filter by userId, command, error...")
            btn_logs = gr.Button("🔄 Refresh Logs", variant="primary")
            btn_clear_logs = gr.Button("🧹 Clear")
        log_output = gr.Textbox(label="Redacted Runtime Stream (IST Timestamps)", lines=20, max_lines=25, interactive=False)
        btn_logs.click(ui_get_logs, inputs=[log_filter, log_search], outputs=[log_output])
        btn_clear_logs.click(ui_clear_logs, inputs=[passcode_box], outputs=[log_output])

    with gr.Tab("🔐 Env & Secrets Audit"):
        env_md = gr.Markdown()
        btn_env = gr.Button("🔍 Re-Scan Space Secrets", variant="primary")
        btn_env.click(ui_env_audit, outputs=[env_md])
        demo.load(ui_env_audit, outputs=[env_md])

    with gr.Tab("🛠️ Build, Tests & Code"):
        with gr.Row():
            cmd_choice = gr.Dropdown(
                choices=["Typecheck (tsc --noEmit)", "Build Production (tsc)", "Run Unit Tests"],
                value="Typecheck (tsc --noEmit)",
                label="Maintenance Task",
            )
            btn_run_cmd = gr.Button("⚡ Execute", variant="primary")
        cmd_output = gr.Textbox(label="Execution Output", lines=14, interactive=False)
        btn_run_cmd.click(ui_run_dev_cmd, inputs=[cmd_choice, passcode_box], outputs=[cmd_output])

        file_picker = gr.Dropdown(choices=ALLOWED_INSPECT_FILES, value="package.json", label="Read-Only Source Inspector")
        code_viewer = gr.Code(label="File Contents", language="typescript")
        file_picker.change(ui_read_file, inputs=[file_picker], outputs=[code_viewer])

    timer = gr.Timer(5)
    timer.tick(
        lambda active: ui_refresh_status() if active else (gr.skip(), gr.skip()),
        inputs=[live_poll],
        outputs=[kpi_html, health_json],
    )

if __name__ == "__main__":
    demo.launch(server_name="0.0.0.0", server_port=7860)
