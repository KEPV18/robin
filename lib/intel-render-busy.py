"""Read a real i915 render-engine busy-time counter when perf access is allowed."""
import ctypes
import os
import platform
import struct
import sys
import time
from pathlib import Path

pmu = Path(sys.argv[1])
syscall = {'x86_64': 298, 'aarch64': 241}.get(platform.machine())
if syscall is None:
    sys.exit(1)
try:
    config = int((pmu/'events/rcs0-busy').read_text().strip().split('=')[1], 0)
    if (pmu/'events/rcs0-busy.unit').read_text().strip() != 'ns':
        sys.exit(1)
    attr = ctypes.create_string_buffer(128)
    struct.pack_into('IIQ', attr, 0, int((pmu/'type').read_text()), 128, config)
    cpu = int((pmu/'cpumask').read_text().split(',')[0].split('-')[0])
    fd = ctypes.CDLL(None).syscall(syscall, ctypes.byref(attr), -1, cpu, -1, 8)
    if fd < 0:
        sys.exit(1)
    with os.fdopen(fd, 'rb', buffering=0) as counter:
        start = time.monotonic_ns()
        first = struct.unpack('Q',counter.read(8))[0]
        time.sleep(.20)
        last = struct.unpack('Q',counter.read(8))[0]
        print(min(100,round(100*(last-first)/(time.monotonic_ns()-start))))
except (OSError, ValueError, struct.error):
    sys.exit(1)
