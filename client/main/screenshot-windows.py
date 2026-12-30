"""One user-requested snapshot. Write uncompressed top-down BGRX to stdout."""
import ctypes as c
from ctypes import wintypes as w
import struct
import sys


user = c.WinDLL("user32", use_last_error=True)
gdi = c.WinDLL("gdi32", use_last_error=True)
monitor_callback = c.WINFUNCTYPE(w.BOOL, w.HANDLE, w.HDC, c.POINTER(w.RECT), w.LPARAM)


def bind(lib, name, result, *arguments):
    function = getattr(lib, name)
    function.restype = result
    function.argtypes = arguments
    return function


set_dpi = bind(user, "SetThreadDpiAwarenessContext", w.HANDLE, w.HANDLE)
enumerate_monitors = bind(user, "EnumDisplayMonitors", w.BOOL, w.HDC, c.c_void_p, monitor_callback, w.LPARAM)
get_dc = bind(user, "GetDC", w.HDC, w.HWND)
release_dc = bind(user, "ReleaseDC", c.c_int, w.HWND, w.HDC)
create_dc = bind(gdi, "CreateCompatibleDC", w.HDC, w.HDC)
delete_dc = bind(gdi, "DeleteDC", w.BOOL, w.HDC)
create_dib = bind(gdi, "CreateDIBSection", w.HBITMAP, w.HDC, c.c_void_p, w.UINT,
                  c.POINTER(c.c_void_p), w.HANDLE, w.DWORD)
select_object = bind(gdi, "SelectObject", w.HANDLE, w.HDC, w.HANDLE)
delete_object = bind(gdi, "DeleteObject", w.BOOL, w.HANDLE)
bit_blt = bind(gdi, "BitBlt", w.BOOL, w.HDC, c.c_int, c.c_int, c.c_int, c.c_int,
               w.HDC, c.c_int, c.c_int, w.DWORD)
flush = bind(gdi, "GdiFlush", w.BOOL)


def checked(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


def capture():
    checked(set_dpi(-4))  # DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    monitors = []

    @monitor_callback
    def collect(_monitor, _dc, bounds, _data):
        rect = bounds.contents
        monitors.append((rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top))
        return True

    checked(enumerate_monitors(None, None, collect, 0))
    if not 1 <= len(monitors) <= 16 or any(
            not 0 < length <= 32768 for rect in monitors for length in rect[2:]):
        raise ValueError("Invalid monitor geometry")
    if sum(width * height * 4 for _, _, width, height in monitors) > 64 * 1024 * 1024:
        raise ValueError("Desktop too large")

    desktop = checked(get_dc(None))
    memory = None
    bitmaps = []
    try:
        memory = checked(create_dc(desktop))
        for x, y, width, height in monitors:
            # BITMAPINFOHEADER: negative height selects a top-down, 32-bit BI_RGB DIB.
            info = struct.pack("<IiiHHIIiiII", 40, width, -height, 1, 32, 0, 0, 0, 0, 0, 0)
            pixels = c.c_void_p()
            bitmap = checked(create_dib(desktop, info, 0, c.byref(pixels), None, 0))
            bitmaps.append((bitmap, pixels.value, width * height * 4))
            previous = checked(select_object(memory, bitmap))
            try:
                # SRCCOPY | CAPTUREBLT includes layered windows.
                checked(bit_blt(memory, 0, 0, width, height, desktop, x, y, 0x40CC0020))
            finally:
                checked(select_object(memory, previous))
        checked(flush())

        # Freeze every display before the first potentially blocking pipe write.
        output = sys.stdout.buffer
        output.write(struct.pack("<I", len(monitors)))
        for rect in monitors:
            output.write(struct.pack("<iiII", *rect))
        for _, address, length in bitmaps:
            output.write((c.c_ubyte * length).from_address(checked(address)))
        output.flush()
    finally:
        if memory:
            delete_dc(memory)
        for bitmap, _, _ in bitmaps:
            delete_object(bitmap)
        release_dc(None, desktop)


# Preparing the helper only loads libraries. EOF, cancellation and any other
# byte exit without ever opening a desktop DC or reading screen pixels.
if __name__ == "__main__" and sys.stdin.buffer.read(1) == b"1":
    capture()
