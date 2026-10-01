"""Capture disposable Bash PTY echo for the display regression (no SSH credentials)."""
import fcntl
import json
import os
import pty
import select
import struct
import subprocess
import termios
import time

samples = []
for cols in (20, 32, 80, 21):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 24, cols, 0, 0))
    def prepare():
        os.setsid()
        fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
    child = subprocess.Popen(['/bin/bash', '--noprofile', '--norc', '-i'], stdin=slave, stdout=slave, stderr=slave,
                             env={**os.environ, 'TERM': 'xterm-256color', 'PS1': 'fixture$ '}, preexec_fn=prepare)
    os.close(slave)
    def read_until(needle, limit=3):
        value = b''
        deadline = time.monotonic() + limit
        while time.monotonic() < deadline:
            if select.select([master], [], [], 0.1)[0]:
                value += os.read(master, 65536)
                if needle in value:
                    return value.decode('utf-8')
        raise RuntimeError('PTY response timed out')
    try:
        read_until(b'fixture$ ')
        if cols == 21:
            os.write(master, b"bind 'set horizontal-scroll-mode on'\r")
            read_until(b'fixture$ ')
        command = 'ls -la'
        wrapper = "printf '__DSH_BEG_%s__\\n' abc; " + command + " ; printf '__DSH_END_%s__%d__\\n' abc $?\r"
        for byte in wrapper.encode():
            os.write(master, bytes([byte]))
            time.sleep(0.002)
        raw = read_until(b'__DSH_END_abc__0__')
        samples.append({'cols': cols, 'command': command, 'wrapper': wrapper, 'token': 'abc', 'raw': raw})
    finally:
        child.kill()
        child.wait()
        os.close(master)
print(json.dumps(samples))
