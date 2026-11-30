import atexit
from collections import deque
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
import gradio as gr

try:
    import spaces  # type: ignore
    HAS_SPACES = True
except Exception:
    spaces = None
    HAS_SPACES = False


def _optional_gpu(fn):
    if HAS_SPACES and hasattr(spaces, "GPU"):
        return spaces.GPU(duration=15)(fn)
    return fn


INTERNAL_PORT = "7862"
HEALTH_BASE = f"http://127.0.0.1:{INTERNAL_PORT}"

SECRET_PATTERNS = [
    re.compile(r"(mongodb(?:\+srv)?://[^\s\"']+|postgres(?:ql)?://[^\s\"']+|rediss?://[^\s\"']+)", re.I),
    re.compile(r"\b\d{8,12}:[A-Za-z0-9_-]{25,}\b"),
    re.compile(r"\b(AIza[0-9A-Za-z_-]{20,}|hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,})\b"),
    re.compile(r"enc:v1:[0-9a-fA-F:]+"),
]


def redact(text: str) -> str:
    cleaned = text or ""
    for pat in SECRET_PATTERNS:
        cleaned = pat.sub("[REDACTED]", cleaned)
    return cleaned


def fetch_json(path: str) -> dict:
    try:
        with urllib.request.urlopen(f"{HEALTH_BASE}{path}", timeout=2.5) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
class SamosaSupervisor:
    def __init__(self) -> None:
        self.proc: subprocess.Popen | None = None
        self.lock = threading.Lock()
        self.logs: deque[str] = deque(maxlen=300)
        self.started_at: float | None = None
        self.manual_stop = False
        self.last_build_status = "Pending initial check"
        self.node_version = self._detect_node()

    def _detect_node(self) -> str:
        if not shutil.which("node"):
            return "not-installed"
        try:
            out = subprocess.check_output(["node", "-v"], text=True, timeout=5).strip()
            return out
        except Exception:
            return "unknown"

    def append_log(self, line: str) -> None:
        ts = time.strftime("%H:%M:%S")
        self.logs.append(f"[{ts}] {redact(line.rstrip())}")

    def _reader_worker(self, pipe) -> None:
        try:
            for line in iter(pipe.readline, ""):
                if line:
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
                env={**os.environ, "PORT": INTERNAL_PORT},
            )
            combined = redact((res.stdout or "") + "\n" + (res.stderr or "")).strip()
            for ln in combined.splitlines()[-25:]:
                self.append_log(ln)
            ok = res.returncode == 0
            return ok, combined or f"Exited with code {res.returncode}"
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
        if not os.path.isfile("dist/index.js"):
            self.append_log("Compiling TypeScript runtime...")
            ok, _ = self.run_npm_task(["run", "build"], timeout=120)
            self.last_build_status = "Built (dist/index.js ready)" if ok else "Build failed"
            return ok
        self.last_build_status = "Ready (dist/index.js)"
        return True

    def start(self) -> str:
        with self.lock:
            if self.proc and self.proc.poll() is None:
                return f"Already running (PID {self.proc.pid})"
            self.manual_stop = False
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
            self.started_at = time.time()
            self.append_log(f"Samosa runtime started (PID {self.proc.pid}, internal port {INTERNAL_PORT})")
            threading.Thread(target=self._reader_worker, args=(self.proc.stdout,), daemon=True).start()
            return f"Started Samosa runtime (PID {self.proc.pid})"

    def stop(self) -> str:
        with self.lock:
            self.manual_stop = True
            if not self.proc or self.proc.poll() is not None:
                self.proc = None
                self.started_at = None
                return "Runtime is already stopped"
            pid = self.proc.pid
            self.proc.terminate()
            try:
                self.proc.wait(timeout=6)
            except subprocess.TimeoutExpired:
                self.proc.kill()
            self.proc = None
            self.started_at = None
            self.append_log(f"Samosa runtime stopped (PID {pid})")
            return f"Stopped runtime (PID {pid})"

    def restart(self) -> str:
        self.stop()
        time.sleep(0.5)
        return self.start()

    def status_snapshot(self) -> dict:
        running = bool(self.proc and self.proc.poll() is None)
        uptime_s = int(time.time() - self.started_at) if running and self.started_at else 0
        return {
            "bot": "Samosa",
            "runtime_running": running,
            "pid": self.proc.pid if running and self.proc else None,
            "uptime_seconds": uptime_s,
            "node": self.node_version,
            "build": self.last_build_status,
            "healthz": fetch_json("/healthz") if running else {"status": "stopped"},
            "readyz": fetch_json("/readyz") if running else {"ready": False},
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
    badge = (
        f"🟢 **ONLINE** | PID: `{snap['pid']}` | Uptime: `{snap['uptime_seconds']}s` | Node: `{snap['node']}`"
        if snap["runtime_running"]
        else f"🔴 **STOPPED** | Build: `{snap['build']}` | Node: `{snap['node']}`"
    )
    return badge, json.dumps(snap, indent=2)


def ui_control_action(action: str, passcode: str) -> tuple[str, str, str]:
    if not is_authorized(passcode):
        badge, payload = ui_refresh_status()
        return "⛔ Invalid Control Passcode (enter PANEL_PASS or primary OWNER_ID).", badge, payload
    if action == "start":
        msg = supervisor.start()
    elif action == "restart":
        msg = supervisor.restart()
    else:
        msg = supervisor.stop()
    time.sleep(0.8)
    badge, payload = ui_refresh_status()
    return f"✅ {msg}", badge, payload


def ui_get_logs(level_filter: str) -> str:
    lines = list(supervisor.logs)
    if level_filter == "WARN / ERROR":
        lines = [l for l in lines if any(k in l.lower() for k in ("warn", "error", "fail", "exception"))]
    elif level_filter == "BOT / TELEGRAM":
        lines = [l for l in lines if any(k in l.lower() for k in ("telegram", "bot", "session", "command", "dmui"))]
    elif level_filter == "SPEED / RESOURCE":
        lines = [l for l in lines if any(k in l.lower() for k in ("speed", "resource", "cache", "heap"))]
    return "\n".join(lines[-120:]) or "No logs recorded yet."


def ui_clear_logs(passcode: str) -> str:
    if not is_authorized(passcode):
        return "⛔ Passcode required to clear log buffer."
    supervisor.logs.clear()
    return "Log buffer cleared."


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
    prefix = "✅ SUCCESS" if ok else "❌ FAILED"
    return f"{prefix}\n{'=' * 40}\n{out[-6000:]}"


ALLOWED_INSPECT_FILES = [
    "package.json",
    "README.md",
    "src/features/register.ts",
    "src/core/resources.ts",
    "src/app/boot.ts",
]


def ui_read_file(rel_path: str) -> str:
    if rel_path not in ALLOWED_INSPECT_FILES or not os.path.isfile(rel_path):
        return "File not available."
    with open(rel_path, "r", encoding="utf-8") as fh:
        return fh.read()


def watchdog_loop() -> None:
    while True:
        time.sleep(10)
        if not supervisor.manual_stop and supervisor.proc and supervisor.proc.poll() is not None:
            supervisor.append_log("Watchdog detected unexpected exit; restarting Samosa runtime...")
            supervisor.start()


supervisor.start()
threading.Thread(target=watchdog_loop, daemon=True).start()

with gr.Blocks(title="Samosa Bot — Control Center") as demo:
    gr.Markdown("# 🥟 Samosa Bot — Multi-User Telegram & AI Control Center")
    passcode_box = gr.Textbox(
        label="Control Passcode (PANEL_PASS or Primary Owner ID — required for actions)",
        type="password",
        placeholder="Enter passcode to unlock Start / Restart / Stop / Build controls",
    )

    with gr.Tab("Overview & Controls"):
        status_md = gr.Markdown()
        action_feedback = gr.Textbox(label="Last Control Action", interactive=False)
        with gr.Row():
            btn_refresh = gr.Button("🔄 Refresh Status", variant="primary")
            btn_start = gr.Button("▶️ Start Runtime")
            btn_restart = gr.Button("🔁 Restart Runtime")
            btn_stop = gr.Button("⏹️ Stop Runtime", variant="stop")
        health_json = gr.Code(label="Live Runtime, Database & Health Diagnostics", language="json")
        btn_probe = gr.Button("🖥️ Optional Compute / ZeroGPU Probe")
        probe_out = gr.Code(label="Compute Environment", language="json")

        btn_refresh.click(ui_refresh_status, outputs=[status_md, health_json])
        btn_probe.click(ui_device_probe, outputs=[probe_out])
        btn_start.click(lambda p: ui_control_action("start", p), inputs=[passcode_box], outputs=[action_feedback, status_md, health_json])
        btn_restart.click(lambda p: ui_control_action("restart", p), inputs=[passcode_box], outputs=[action_feedback, status_md, health_json])
        btn_stop.click(lambda p: ui_control_action("stop", p), inputs=[passcode_box], outputs=[action_feedback, status_md, health_json])
        demo.load(ui_refresh_status, outputs=[status_md, health_json])

    with gr.Tab("Live Logs"):
        with gr.Row():
            log_filter = gr.Dropdown(
                choices=["ALL", "WARN / ERROR", "BOT / TELEGRAM", "SPEED / RESOURCE"],
                value="ALL",
                label="Log Stream Filter",
            )
            btn_logs = gr.Button("🔄 Refresh Logs", variant="primary")
            btn_clear_logs = gr.Button("🧹 Clear Buffer")
        log_output = gr.Textbox(label="Redacted Runtime Console (Last 120 Lines)", lines=20, max_lines=25, interactive=False)
        btn_logs.click(ui_get_logs, inputs=[log_filter], outputs=[log_output])
        btn_clear_logs.click(ui_clear_logs, inputs=[passcode_box], outputs=[log_output])

    with gr.Tab("Build, Tests & Code"):
        with gr.Row():
            cmd_choice = gr.Dropdown(
                choices=["Typecheck (tsc --noEmit)", "Build Production (tsc)", "Run Unit Tests"],
                value="Typecheck (tsc --noEmit)",
                label="Command",
            )
            btn_run_cmd = gr.Button("⚡ Execute", variant="primary")
        cmd_output = gr.Textbox(label="Command Output", lines=14, interactive=False)
        btn_run_cmd.click(ui_run_dev_cmd, inputs=[cmd_choice, passcode_box], outputs=[cmd_output])

        file_picker = gr.Dropdown(choices=ALLOWED_INSPECT_FILES, value="package.json", label="Read-Only Code & Config Inspector")
        code_viewer = gr.Code(label="File Contents", language="typescript")
        file_picker.change(ui_read_file, inputs=[file_picker], outputs=[code_viewer])

if __name__ == "__main__":
    demo.launch(server_name="0.0.0.0", server_port=7860)
