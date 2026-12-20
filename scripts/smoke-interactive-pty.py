#!/usr/bin/env python3
"""Launch a packaged AUREL binary in a pseudo-terminal and verify screen safety.

The working directory and agent directory have no theme/ folder, so this also
proves that built-in themes are embedded in the executable.
"""

import fcntl
import os
import pty
import select
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time


def read_until(proc, master, output, marker, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        ready, _, _ = select.select([master], [], [], 0.1)
        if ready:
            try:
                chunk = os.read(master, 65536)
            except OSError:
                break
            if not chunk:
                break
            output.extend(chunk)
        if marker in bytes(output).decode("utf-8", "replace"):
            return True
        if proc.poll() is not None and not ready:
            return False
    return marker in bytes(output).decode("utf-8", "replace")


def drain(master, output, seconds):
    deadline = time.time() + seconds
    while time.time() < deadline:
        ready, _, _ = select.select([master], [], [], 0.1)
        if not ready:
            continue
        try:
            chunk = os.read(master, 65536)
        except OSError:
            break
        if not chunk:
            break
        output.extend(chunk)


def fail(proc, master, output, message):
    print(f"FAIL: {message}", file=sys.stderr)
    try:
        os.killpg(os.getpgid(proc.pid), 9)
    except OSError:
        pass
    lines = bytes(output).decode("utf-8", "replace").splitlines()
    print("\n".join(lines[-20:]), file=sys.stderr)
    sys.exit(1)


def main():
    if len(sys.argv) != 2:
        print("usage: smoke-interactive-pty.py <binary>", file=sys.stderr)
        return 2
    binary = os.path.abspath(sys.argv[1])
    if not os.path.exists(binary):
        print(f"binary not found: {binary}", file=sys.stderr)
        return 2

    root = tempfile.mkdtemp(prefix="aurel-pty-smoke-")
    try:
        work = os.path.join(root, "project")
        home = os.path.join(root, "home")
        os.makedirs(work)
        os.makedirs(home)
        env = dict(os.environ)
        env.update(
            {
                "TERM": "xterm-256color",
                "COLORTERM": "truecolor",
                "LANG": "C.UTF-8",
                "HOME": home,
                "PI_CODING_AGENT_DIR": os.path.join(home, ".aurel"),
                "PI_OFFLINE": "1",
                "AUREL_OFFLINE": "1",
            }
        )

        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
        proc = subprocess.Popen(
            [binary],
            cwd=work,
            env=env,
            stdin=slave,
            stdout=slave,
            stderr=slave,
            close_fds=True,
            start_new_session=True,
        )
        os.close(slave)
        output = bytearray()

        if not read_until(proc, master, output, "explain this repository", 30):
            fail(proc, master, output, "interactive welcome did not render")
        print("startup rendered, process alive")

        os.write(master, b"/settings\r")
        if not read_until(proc, master, output, "Auto-compact", 10):
            fail(proc, master, output, "/settings did not open")
        if proc.poll() is not None:
            fail(proc, master, output, "process exited while opening /settings")
        print("/settings opened, process alive")

        os.write(master, b"\x1b")
        drain(master, output, 1.0)
        if proc.poll() is not None:
            fail(proc, master, output, "process exited after closing /settings with Escape")
        print("/settings closed with Escape, process alive")

        os.write(master, b"/theme\r")
        if not read_until(proc, master, output, "parchment", 10):
            fail(proc, master, output, "/theme did not list embedded built-in themes")
        if proc.poll() is not None:
            fail(proc, master, output, "process exited while opening /theme")
        print("/theme opened, process alive")

        os.write(master, b"\x1b")
        drain(master, output, 0.7)
        if proc.poll() is not None:
            fail(proc, master, output, "process exited after closing /theme with Escape")
        print("/theme closed with Escape, process alive")

        os.write(master, b"/quit\r")
        deadline = time.time() + 8
        while time.time() < deadline and proc.poll() is None:
            drain(master, output, 0.2)
        if proc.poll() is None:
            fail(proc, master, output, "/quit did not exit after returning to the prompt")
        if proc.returncode != 0:
            fail(proc, master, output, f"process exited with code {proc.returncode}")
        text = bytes(output).decode("utf-8", "replace")
        if "uncaughtException" in text or "ENOENT" in text:
            fail(proc, master, output, "crash markers found in terminal output")
        print("/quit exited cleanly with code 0")
        return 0
    finally:
        shutil.rmtree(root, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
