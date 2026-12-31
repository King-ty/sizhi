"""Exercise the actual terminal with the fictional example and an ephemeral secret.

Only the exit code and byte counts are reported on failure. Never print the PTY.
"""
import os
import pty
import secrets
import select
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "skills/legal-verifier/examples/selfcheck.example.json"
EXE = [str(Path(sys.argv[1]).resolve())] if len(sys.argv) > 1 else ["node", str(ROOT / "cli/sizhi.mjs")]


def receive(fd, child, expected=None):
    data = bytearray()
    deadline = time.monotonic() + 90
    while expected is None or expected not in data:
        if time.monotonic() >= deadline:
            raise TimeoutError(f"terminal timed out after {len(data)} bytes")
        if not select.select([fd], [], [], 0.2)[0]:
            if child.poll() is not None:
                break
            continue
        try:
            part = os.read(fd, 65536)
        except OSError:
            break
        if not part:
            break
        data.extend(part)
    if expected is not None and expected not in data:
        raise RuntimeError(f"missing prompt, exit {child.poll()}, bytes {len(data)}")
    return data


def run(home, args, answers, secret):
    env = dict(os.environ, HOME=str(home), USERPROFILE=str(home), SIZHI_CONFIG_DIR=str(home),
               SIZHI_CACHE_DIR=str(home), SIZHI_OFFLINE="1", SIZHI_BASE_URL="http://127.0.0.1:1/")
    master, slave = pty.openpty()
    try:
        child = subprocess.Popen(EXE + ["snapshot"] + args, stdin=slave, stdout=slave, stderr=slave,
                                 env=env, cwd=home, close_fds=True, start_new_session=True)
    finally:
        os.close(slave)
    out = bytearray()
    try:
        for expected, answer in answers:
            out.extend(receive(master, child, expected.encode()))
            os.write(master, (answer + "\n").encode())
        out.extend(receive(master, child))
        code = child.wait(timeout=10)
        if secret.encode() in out:
            raise AssertionError("terminal echoed a secret")
        return code, out
    finally:
        os.close(master)
        if child.poll() is None:
            child.kill()
            child.wait(timeout=5)


def exercise(home):
    secret = secrets.token_hex(24)
    for encrypted, full in [(False, False), (True, True)]:
        stem = "fixture" + str(int(encrypted))
        target = home / (stem + ".sizhi.zip" + (".age" if encrypted else ""))
        answers = [("[y/N]", "y" if full else "n"), ("[Y/n]", "y" if encrypted else "n"), ("留空取消。", stem)]
        if encrypted:
            answers.extend([("无法恢复）", secret), ("再次输入密码", secret)])
        answers.append(("确认保存以上两个文件？[y/N]", "y"))
        code, out = run(home, ["save", str(EXAMPLE), "--offline"], answers, secret)
        assert code == 0 and target.exists(), ("save", code, len(out))
        receipt = Path(str(target) + ".sha256")
        assert receipt.exists() and all(p.stat().st_mode & 0o077 == 0 for p in (target, receipt))
        args = ["replay", str(target), "--receipt", str(receipt), "--offline"]
        if not full:
            args.extend(["--input", str(EXAMPLE)])
        code, out = run(home, args, [("本机解密密码", secret)] if encrypted else [], secret)
        assert code == 0 and b'"matching":true' in out and b'"overall":"pass"' in out, ("replay", code, len(out))
        print("saved and replayed", target.suffix, "no secret echoed")
    answers = [("[y/N]", "n"), ("[Y/n]", "n"), ("留空取消。", "cancel"), ("确认保存以上两个文件？[y/N]", "n")]
    code, _ = run(home, ["save", str(EXAMPLE)], answers, secret)
    assert code == 2 and not list(home.glob("cancel*"))
    print("cancelled without creating a file")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="snapshot-tty-") as tmp:
        exercise(Path(tmp))
