# `environments.py <variable>`: what any program of this user can do, read the environment that each other one was started
# with. It prints the values of that variable, once each, and nothing of the others. "read": it could read some process.
import ctypes, os, re, sys

its = re.compile(re.escape(sys.argv[1]).encode() + rb"=[^\0]*")
found, read = set(), 0
if sys.platform == "darwin":
    libc = ctypes.CDLL(None)
    room = ctypes.create_string_buffer(1 << 20)
    for pid in range(1, 100000):
        size = ctypes.c_size_t(len(room))
        # kern.procargs2.<pid>
        if libc.sysctl((ctypes.c_int * 3)(1, 49, pid), 3, room, ctypes.byref(size), None, 0) == 0:
            read += 1
            found.update(its.findall(room.raw[: size.value]))
else:
    for pid in filter(str.isdigit, os.listdir("/proc")):
        try:
            with open(f"/proc/{pid}/environ", "rb") as file:
                found.update(its.findall(file.read()))
            read += 1
        except OSError:
            pass
print("read" if read > 0 else "nothing", *sorted(one.decode() for one in found))
