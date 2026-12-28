#!/usr/bin/env python3
"""Runs a command in a pseudo-terminal, types keys when the output shows a prompt, and records the session.

Usage: pty-run.py <out.txt> <out.cast> <cols> <rows> -- <command...>
Keys come from LETTER_DEMO_KEYS as "pattern=>keys;pattern=>keys" (\\r for Enter); each fires once, in order.
Writes the raw transcript (with ANSI) and an asciinema v2 cast with real timings.
"""
import json, os, pty, select, struct, sys, time, fcntl, termios

out_txt, out_cast, cols, rows = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
cmd = sys.argv[sys.argv.index("--") + 1:]
keys = []
for part in filter(None, os.environ.get("LETTER_DEMO_KEYS", "").split(";")):
    pat, k = part.split("=>", 1)
    keys.append((pat, k.encode().decode("unicode_escape"), float(os.environ.get("LETTER_DEMO_KEY_DELAY", "0.9"))))

pid, fd = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
start = time.time()
events, buf, seen = [], b"", ""
pending = None
while True:
    r, _, _ = select.select([fd], [], [], 0.05)
    if fd in r:
        try:
            data = os.read(fd, 4096)
        except OSError:
            break
        if not data:
            break
        buf += data
        text = data.decode("utf-8", "replace")
        events.append([round(time.time() - start, 4), "o", text])
        seen += text
    if keys and pending is None and keys[0][0] in seen:
        pending = (time.time() + keys[0][2], keys[0][1])
        seen = seen[seen.index(keys[0][0]) + len(keys[0][0]):]
        keys.pop(0)
    if pending and time.time() >= pending[0]:
        os.write(fd, pending[1].encode())
        pending = None
    done, status = os.waitpid(pid, os.WNOHANG)
    if done and not r:
        break
with open(out_txt, "wb") as f:
    f.write(buf)
with open(out_cast, "w") as f:
    f.write(json.dumps({"version": 2, "width": cols, "height": rows, "timestamp": int(start), "env": {"TERM": "xterm-256color", "SHELL": "/bin/zsh"}, "title": "npx @letterstory/letter init"}) + "\n")
    for e in events:
        f.write(json.dumps(e) + "\n")
