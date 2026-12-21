"""Reply to each primary-screen rectangle with one foreground fullscreen bit."""
import ctypes as c
import os
import sys


def covers(screen, x, y, width, height):
    left, top, w, h = screen
    return (x <= left and y <= top and x + width >= left + w and y + height >= top + h)


def bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn


def windows(owner):
    from ctypes import wintypes as w

    user = c.WinDLL("user32")
    # Compare native pixels even on a desktop with mixed scale factors.
    if hasattr(user, "SetThreadDpiAwarenessContext"):
        bind(user, "SetThreadDpiAwarenessContext", w.HANDLE, w.HANDLE)(-4)
    else:
        user.SetProcessDPIAware()
    foreground = bind(user, "GetForegroundWindow", w.HWND)
    shell = bind(user, "GetShellWindow", w.HWND)
    pid_of = bind(user, "GetWindowThreadProcessId", w.DWORD, w.HWND, c.POINTER(w.DWORD))
    name_of = bind(user, "GetClassNameW", c.c_int, w.HWND, w.LPWSTR, c.c_int)
    zoomed = bind(user, "IsZoomed", w.BOOL, w.HWND)
    window_long = bind(user, "GetWindowLongW", w.LONG, w.HWND, c.c_int)
    client_rect = bind(user, "GetClientRect", w.BOOL, w.HWND, c.POINTER(w.RECT))
    to_screen = bind(user, "ClientToScreen", w.BOOL, w.HWND, c.POINTER(w.POINT))
    metric = bind(user, "GetSystemMetrics", c.c_int, c.c_int)

    def probe(screen):
        window = foreground()
        pid, kind = w.DWORD(), c.create_unicode_buffer(128)
        if not window or window == shell() or not pid_of(window, c.byref(pid)) or pid.value == owner:
            return False
        if not name_of(window, kind, len(kind)) or kind.value in {
            "Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd",
        }:
            return False
        # A maximized overlapped window may cover the work area plus invisible
        # resize borders. A borderless fullscreen window has no WS_CAPTION.
        if zoomed(window) and window_long(window, -16) & 0x00C00000 == 0x00C00000:
            return False
        # Windows places the primary display at (0,0). Its actual physical size
        # can be one pixel smaller than a DIP round trip at fractional scaling.
        width, height = metric(0), metric(1)
        if width > 0 and height > 0:
            screen = (0, 0, width, height)
        rect, origin = w.RECT(), w.POINT()
        return (client_rect(window, c.byref(rect)) and to_screen(window, c.byref(origin))
                and covers(screen, origin.x, origin.y, rect.right, rect.bottom))

    return probe


def x11(owner):
    x = c.CDLL("libX11.so.6")
    ptr, xid, integer, size = c.c_void_p, c.c_ulong, c.c_int, c.c_uint
    display = bind(x, "XOpenDisplay", ptr, c.c_char_p)(None)
    if not display:
        return None
    root = bind(x, "XDefaultRootWindow", xid, ptr)(display)
    atom = bind(x, "XInternAtom", xid, ptr, c.c_char_p, integer)
    active, pid, state, full = [atom(display, key, 0) for key in (
        b"_NET_ACTIVE_WINDOW", b"_NET_WM_PID", b"_NET_WM_STATE", b"_NET_WM_STATE_FULLSCREEN")]
    # The active window can disappear between X requests. Keep the handler
    # alive for as long as this dedicated process uses the connection.
    handler = c.CFUNCTYPE(integer, ptr, ptr)(lambda *_: 0)
    bind(x, "XSetErrorHandler", ptr, type(handler))(handler)
    prop = bind(x, "XGetWindowProperty", integer, ptr, xid, xid, c.c_long, c.c_long, integer, xid,
                c.POINTER(xid), c.POINTER(integer), c.POINTER(xid), c.POINTER(xid), c.POINTER(ptr))
    free = bind(x, "XFree", integer, ptr)
    geometry = bind(x, "XGetGeometry", integer, ptr, xid, c.POINTER(xid), c.POINTER(integer),
                    c.POINTER(integer), *([c.POINTER(size)] * 4))
    translate = bind(x, "XTranslateCoordinates", integer, ptr, xid, xid, integer, integer,
                     c.POINTER(integer), c.POINTER(integer), c.POINTER(xid))

    def values(window, key):
        kind, fmt, count, tail, data = xid(), integer(), xid(), xid(), ptr()
        status = prop(display, window, key, 0, 64, 0, 0, c.byref(kind), c.byref(fmt),
                      c.byref(count), c.byref(tail), c.byref(data))
        try:
            if status or not data or fmt.value != 32:
                return []
            # Xlib returns format-32 values in native longs, including on LP64.
            return c.cast(data, c.POINTER(xid))[:count.value]
        finally:
            if data:
                free(data)

    def probe(screen, _keep_handler=handler):
        current = values(root, active)
        if not current or not current[0]:
            return False
        window = current[0]
        if full not in values(window, state) or owner in values(window, pid):
            return False
        parent, left, top = xid(), integer(), integer()
        width, height, border, depth = size(), size(), size(), size()
        return (geometry(display, window, c.byref(parent), c.byref(left), c.byref(top),
                         c.byref(width), c.byref(height), c.byref(border), c.byref(depth))
                and translate(display, window, root, 0, 0, c.byref(left), c.byref(top), c.byref(parent))
                and covers(screen, left.value, top.value, width.value, height.value))

    return probe


def serve(probe):
    for line in sys.stdin:
        try:
            rect = tuple(map(int, line.split()))
            hidden = len(rect) == 4 and min(rect[2:]) > 0 and probe(rect)
        except (ValueError, OSError):
            hidden = False
        print("1" if hidden else "0", flush=True)


def main(owner):
    if sys.platform == "win32":
        probe = windows(owner)
    elif sys.platform == "linux" and os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY"):
        probe = x11(owner)
    else:
        return
    if probe:
        serve(probe)


if __name__ == "__main__":
    try:
        main(int(sys.argv[1]))
    except (OSError, AttributeError):
        # Missing platform APIs or disconnected parent. EOF restores visibility.
        pass
