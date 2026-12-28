# Independent Windows embedding experiment. No real project or save files.
define config.name = "InkScene preview"
define config.window_title = "InkScene Story Preview"
define config.screen_width = 1280
define config.screen_height = 720
define config.save_directory = None
define config.has_sound = False
define config.has_music = False
define config.has_voice = False
define config.developer = False
define config.autosave_on_quit = False
define config.autosave_on_choice = False
define config.autosave_on_input = False
define config.quit_action = Quit(confirm=False)
define config.allow_skipping = False
define config.keymap["fullscreen"] = []
define config.keymap["game_menu"] = []
define config.keymap["screenshot"] = []
define config.keymap["help"] = []
define config.keymap["hide_windows"] = []
define config.keymap["accessibility"] = []

init python in host:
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
    dpi = api("GetDpiForWindow",uint,hwnd)
    title = api("GetWindowTextW",ct.c_int,hwnd,wt.LPWSTR,ct.c_int)
    same_window = api("IsWindow",boolean,hwnd)
    is_minimized = api("IsIconic",boolean,hwnd)
    parent = int(os.environ["PREVIEW_HWND"])
    parent_pid = int(os.environ["PREVIEW_HOST"])
    folder = os.environ["PREVIEW_DIR"]
    win = None
    last = None
    visible = False
    ticks = 0
    def owned(h, pid):
        value = uint()
        return same_window(h) and owner(h, ct.byref(value)) and value.value == pid
    @ct.WINFUNCTYPE(boolean, hwnd, wt.LPARAM)
    def find(h, arg):
        global win
        if owned(h, os.getpid()):
            buf = ct.create_unicode_buffer(256)
            title(h,buf,256)
            if buf.value.startswith("InkScene Story Preview"):
                win = h
                return False
        return True
    def out(text):
        with open(os.path.join(folder,"status.tmp"),"w") as f:
            f.write(text)
        os.replace(os.path.join(folder,"status.tmp"),os.path.join(folder,"status"))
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
        global last, visible, ticks
        if not owned(parent,parent_pid) or get_parent(win)!=parent or os.path.isfile(os.path.join(folder,"exit")):
            renpy.quit()
            return
        if is_minimized(parent):
            return
        r = wt.RECT()
        if not bounds(parent,ct.byref(r)) or r.right<10 or r.bottom<100:
            return
        top = round(46 * dpi(parent) / 96)
        size = (r.right, r.bottom-top, top)
        if size != last or (not visible and ticks>=2):
            visible = ticks>=2
            if not position(win,0,0,top if visible else r.bottom+10,size[0],size[1],0x70):
                raise ct.WinError(ct.get_last_error())
            last = size
            if visible:
                check = wt.RECT()
                if not bounds(win,ct.byref(check)) or (check.right,check.bottom) != size[:2]:
                    raise RuntimeError("Invalid child geometry")
                out("ready %d %d %d" % size)
        ticks += 1
    def tick():
        global ticks
        try:
            if ticks == 2 and os.environ.get("PREVIEW_TEST"):
                renpy.screenshot(os.path.join(folder,"story.png"))
            sync()
        except Exception as e:
            out("error "+repr(e))
            renpy.quit()

default line_index = 0
init python:
    import os
    with open(os.path.join(os.environ["PREVIEW_DIR"],"story.txt"),encoding="utf-8") as stream:
        story_lines = stream.read().splitlines()

screen story_demo():
    add "art.jpg" xysize (1280,720)
    for i in range(80):
        add Solid("#081114%02x" % int(230*(i/79.0)**1.45)) xpos 0 ypos (240+i*6) xysize (1280,6)
    text story_lines[line_index] font "zh.otf" size 28 color "#fffaf0" xpos 110 ypos 550 xmaximum 1060 outlines [(1,"#15171870",0,1)]
    text "◇" font "zh.otf" size 25 color "#d0ebdf" xpos 1170 ypos 630
    timer 0.08 repeat True action Function(host.tick, _update_screens=False)
    key "K_ESCAPE" action Return()
    key "K_LEFT" action SetVariable("line_index",max(0,line_index-1))
    key "dismiss" action If(line_index+1<len(story_lines),SetVariable("line_index",line_index+1),Return())

label start:
    $ host.attach()
    call screen story_demo
    $ renpy.quit()
    return
