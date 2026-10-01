"""Disposable real PTY backend for the loopback SSH regression."""
import base64
import fcntl
import json
import os
import pty
import subprocess
import struct
import sys
import termios
import threading
import time

master, slave = pty.openpty()
def prepare():
    os.setsid()
    fcntl.ioctl(slave, termios.TIOCSCTTY, 0)
child = subprocess.Popen(['/bin/bash', '--noprofile', '--norc', '-i'], stdin=slave, stdout=slave, stderr=slave,
                         preexec_fn=prepare, env={**os.environ, 'TERM': 'xterm-256color', 'PS1': 'fixture$ ', 'LANG': 'C.UTF-8'})
os.close(slave)
def inputs():
    for line in sys.stdin:
        message = json.loads(line)
        if message['type'] == 'resize':
            fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH', message['rows'], message['cols'], 0, 0))
        else:
            for byte in base64.b64decode(message['data']):
                os.write(master, bytes([byte]))
                time.sleep(0.002)
    child.kill()
threading.Thread(target=inputs, daemon=True).start()
try:
    while True:
        data = os.read(master, 65536)
        if not data:
            break
        print(base64.b64encode(data).decode(), flush=True)
except OSError:
    pass
finally:
    child.kill()
    child.wait()
