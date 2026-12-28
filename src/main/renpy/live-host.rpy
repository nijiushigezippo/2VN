# Optional Windows host. Detached and exported games do not use any native handle.
init 900 python in inkscene_host:
    import os
    _constant = True
    enabled = bool(os.environ.get("INKSCENE_HOST"))
    if enabled:
        import os, ctypes as ct
        from ctypes import wintypes as wt
        user = ct.WinDLL("user32", use_last_error=True)
        def api(name, result, *args):
            fn = getattr(user, name)
            fn.restype, fn.argtypes = result, list(args)
            return fn
        hwnd, uint, lng, boolean = wt.HWND, wt.UINT, wt.LONG, wt.BOOL
        owner = api("GetWindowThreadProcessId", uint, hwnd, ct.POINTER(uint))
        set_parent = api("SetParent", hwnd, hwnd, hwnd)
        get_parent = api("GetParent", hwnd, hwnd)
        style = api("GetWindowLongW", lng, hwnd, ct.c_int)
        set_style = api("SetWindowLongW", lng, hwnd, ct.c_int, lng)
        bounds = api("GetClientRect", boolean, hwnd, ct.POINTER(wt.RECT))
        position = api("SetWindowPos", boolean, hwnd, hwnd, ct.c_int, ct.c_int, ct.c_int, ct.c_int, uint)
        maximized = api("IsZoomed", boolean, hwnd)
        post = api("PostMessageW", boolean, hwnd, uint, wt.WPARAM, wt.LPARAM)
        cursor = api("GetCursorPos", boolean, ct.POINTER(wt.POINT))
        release = api("ReleaseCapture", boolean)
        title = api("GetWindowTextW",ct.c_int,hwnd,wt.LPWSTR,ct.c_int)
        same_window = api("IsWindow",boolean,hwnd)
        is_minimized = api("IsIconic",boolean,hwnd)
        parent = int(os.environ["INKSCENE_HOST"])
        parent_pid = int(os.environ["INKSCENE_HOST_PID"])
        start_frame = None
        win = None
        last = None
        visible = False
        reveal_frame = None
    
        def owned(h, pid):
            value = uint()
            return same_window(h) and owner(h, ct.byref(value)) and value.value == pid
        @ct.WINFUNCTYPE(boolean, hwnd, wt.LPARAM)
        def find(h, arg):
            global win
            if owned(h, os.getpid()):
                buf = ct.create_unicode_buffer(256)
                title(h,buf,256)
                if buf.value.startswith("2VN Live"):
                    win = h
                    return False
            return True
        def drag():
            # Only the book title is draggable. Let Windows perform the actual move.
            if not owned(parent, parent_pid) or get_parent(win) != parent:
                return
            pt = wt.POINT()
            if cursor(ct.byref(pt)):
                release()
                post(parent, 0x00A1, 2, ((pt.y & 65535) << 16) | (pt.x & 65535))

        def attach():
            if not owned(parent,parent_pid):
                raise RuntimeError("Host unavailable")
            user.EnumWindows(find,0)
            if not win:
                raise RuntimeError("Missing SDL window")
            # Modify only this process's own rendering window.
            set_style(win,-16,(style(win,-16) & ~0x80cf0000) | 0x40000000)
            set_style(win,-20,style(win,-20) & ~0x40000)
            set_parent(win,parent)
            if get_parent(win) != parent:
                raise ct.WinError(ct.get_last_error())
            sync()
        def sync():
            global last, visible, reveal_frame
            if not owned(parent,parent_pid) or get_parent(win)!=parent:
                renpy.quit()
                return
            if is_minimized(parent):
                return
            r = wt.RECT()
            if not bounds(parent,ct.byref(r)) or r.right<10 or r.bottom<100:
                return
            # The SDL surface owns the whole client area, including the floating controls.
            size = (r.right, r.bottom, 0)
            first = (not visible and start_frame is not None and renpy.store.inkscene_live.latest[2]
                     and renpy.display.interface.frame_time != start_frame)
            if size != last or first:
                visible = visible or first
                if not position(win,0,0,0 if visible else r.bottom+10,size[0],size[1],0x70):
                    raise ct.WinError(ct.get_last_error())
                last = size
                renpy.store.inkscene_ui.resize(size[0], size[1])
                if visible:
                    check = wt.RECT()
                    if not bounds(win,ct.byref(check)) or (check.right,check.bottom) != size[:2]:
                        raise RuntimeError("Invalid child geometry")
                    # The first frame was rendered below the host's client area.
                    # Moving an idle SDL window on-screen need not cause a swap.
                    # Draw again at the final position before removing the cover.
                    renpy.display.interface.force_redraw = True
                    if first or reveal_frame is not None:
                        reveal_frame = renpy.display.interface.frame_time
            if reveal_frame is not None and renpy.display.interface.frame_time != reveal_frame:
                reveal_frame = None
                renpy.store.inkscene_live.command("mounted")
                renpy.display.interface.force_redraw = True
                if api("GetForegroundWindow",hwnd)() == parent:
                    user.SetFocus(ct.c_void_p(win))
        def tick():
            try:
                sync()
            except Exception as exc:
                renpy.log("2VN host unavailable: " + repr(exc))
                renpy.quit()
        def begin():
            try:
                attach()
            except Exception as exc:
                renpy.log("2VN attach failed: " + repr(exc))
                renpy.quit()
        # Use the entire drawable. Layer transforms independently preserve the
        # aspect ratio of scenery, characters, closeups and interactive screens.
        renpy.config.adjust_view_size = lambda w, h: (max(w, 1), max(h, 1))
        ui = renpy.store.inkscene_ui
        for layer in ("inkscene_live_background", "inkscene_live_effects", "inkscene_live_characters", "inkscene_live_cg", "screens"):
            renpy.config.layer_transforms.setdefault(layer, []).append(ui.layer_for(layer))
        renpy.config.window_title = "2VN Live"
        renpy.game.preferences.fullscreen = False
        renpy.config.keymap["fullscreen"] = []
        renpy.config.display_start_callbacks.append(begin)
        renpy.config.periodic_callbacks.append(tick)
