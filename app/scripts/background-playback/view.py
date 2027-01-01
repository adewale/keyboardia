"""Run Playwright's Linux WebKit in a real GTK widget. Only the widget can hide it."""
import os
import select
import sys
import time
from ctypes import CDLL, c_char_p, c_int, c_ssize_t, c_void_p
from urllib.parse import urlsplit


def bind(lib, name, result, *args):
    function = getattr(lib, name)
    function.restype = result
    function.argtypes = args
    return function


def main(url):
    if urlsplit(url).hostname != "127.0.0.1":
        raise ValueError("Only loopback probes are supported")
    gtk = CDLL("libgtk-4.so.1")
    glib = CDLL("libglib-2.0.so.0")
    webkit = CDLL("libwebkitgtk-6.0.so.4")
    bind(gtk, "gtk_init", None)()
    widget = bind(gtk, "gtk_window_new", c_void_p)()
    view = bind(webkit, "webkit_web_view_new", c_void_p)()
    settings = bind(webkit, "webkit_web_view_get_settings", c_void_p, c_void_p)(view)
    # The gesture gate is covered separately. Never inject desktop keyboard or mouse input.
    bind(webkit, "webkit_settings_set_media_playback_requires_user_gesture",
         None, c_void_p, c_int)(settings, False)
    bind(gtk, "gtk_window_set_default_size", None, c_void_p, c_int, c_int)(widget, 780, 600)
    bind(gtk, "gtk_window_set_child", None, c_void_p, c_void_p)(widget, view)
    show = bind(gtk, "gtk_window_present", None, c_void_p)
    visible = bind(gtk, "gtk_widget_set_visible", None, c_void_p, c_int)
    iterate = bind(glib, "g_main_context_iteration", c_int, c_void_p, c_int)
    show(widget)
    bind(webkit, "webkit_web_view_load_uri", None, c_void_p, c_char_p)(view, url.encode())
    deadline = time.monotonic() + 60
    try:
        while time.monotonic() < deadline:
            if select.select([sys.stdin], [], [], 0)[0]:
                command = os.read(sys.stdin.fileno(), 1)
                if command == b"p":
                    bind(webkit, "webkit_web_view_evaluate_javascript", None,
                         c_void_p, c_char_p, c_ssize_t, c_char_p, c_char_p,
                         c_void_p, c_void_p, c_void_p)(
                             view, b"window.begin()", -1, None, None, None, None, None)
                elif command == b"h":
                    visible(widget, False)
                elif command == b"s":
                    show(widget)
                elif command == b"q":
                    return
                else:
                    raise RuntimeError("Lost probe controller")
            if not iterate(None, False):
                time.sleep(.002)
        raise TimeoutError("WebKit did not finish the background playback probe")
    finally:
        bind(gtk, "gtk_window_destroy", None, c_void_p)(widget)


if __name__ == "__main__":
    main(sys.argv[1])
