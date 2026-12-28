# Shared by exports, detached readers and existing embedded live-v6 games.
# All layout coordinates stay in the lossless 1280 x 720 story space.
init 100 python:
    config.window_icon = "2vn-icon.png"

init -5 python in inkscene_ui:
    import time
    from functools import lru_cache
    _constant = True
    ratio = 1.0
    native_text = renpy.config.drawable_resolution_text
    visible = True
    pinned = False
    last_point = None
    last_touch = None
    last_detail = None
    detail_until = 0.
    detail_hint = False
    last_count = None
    complete_until = 0.0
    completed = False

    def live():
        return getattr(renpy.store, "inkscene_live", None)

    def embedded():
        return getattr(getattr(renpy.store, "inkscene_host", None), "enabled", False)

    def status():
        return (live().latest[1] or {}) if live() else {}

    def resize(width, height):
        global ratio
        r = width * 9.0 / max(1, height * 16)
        if abs(ratio-r) > .0001:
            ratio = r
            # The SDK rasterizes glyphs with one uniform pixel ratio. With a
            # nonuniform drawable, use the story grid so glyphs stay square.
            renpy.config.drawable_resolution_text = native_text and abs(r-1.) < .001
            renpy.display.interface.force_redraw = True
            if renpy.store.inkscene_host.visible:
                renpy.restart_interaction()

    def aspect(child, cover=False, bottom=False):
        if abs(ratio - 1) < .0001:
            return child
        x = (max if cover else min)(1., 1. / ratio)
        y = (max if cover else min)(1., ratio)
        return renpy.store.Transform(child, xzoom=x, yzoom=y, xalign=.5, yalign=1.0 if bottom else .5)

    def scenery(child):
        if .8 <= ratio <= 1.25:
            return aspect(child, True)
        return extended(child)

    def extended(child):
        if abs(ratio - 1) < .0001:
            return child
        s = renpy.store
        mat = s.Transform(child, blur=18 if quality() else None, matrixcolor=s.BrightnessMatrix(-.14))
        return s.Fixed(aspect(mat, True), aspect(child), xysize=(1280,720))

    def actors(child):
        return aspect(child, bottom=True)

    def layer_for(layer):
        return {"inkscene_live_background":scenery, "inkscene_live_effects":aspect,
                "inkscene_live_characters":actors, "inkscene_live_cg":extended}.get(layer, aspect)

    def margins():
        # Physical edges in virtual coordinates after the UI has been fitted.
        return round(640 * (max(1.,ratio) - 1)), round(360 * (max(1.,1./ratio) - 1))

    def quality():
        info = renpy.get_renderer_info()
        if info.get("renderer") in ("sw", "angle") or info.get("software") or not info.get("model", True):
            return 0
        if info.get("renderer") == "angle2" or renpy.store.persistent.inkscene_motion == "off":
            return 1
        return 2

    def motion():
        if status().get("glass", {}).get("paused") or renpy.store.persistent.inkscene_motion == "off":
            return 0.
        return .15

    def source():
        s = renpy.store
        if s.inkscene_stage:
            return s.inkscene_stage[0]
        bg = getattr(s, "inkscene_live_backdrop", None)
        if bg:
            return bg[1]
        tone = getattr(s, "inkscene_live_atmosphere", None)
        if tone:
            return "inkscene_atmosphere_%s.png" % tone
        return getattr(s, "inkscene_export_art", None)

    @lru_cache(maxsize=4)
    def frost(path, blur, tier):
        # Only the static scenery gets sampled. Never capture a frame, glyphs or controls.
        s = renpy.store
        w, h = (640,360) if tier == 2 else (320,180)
        small = s.Transform(s.Image(path), xysize=(w,h), fit="cover")
        soft = s.Transform(small, blur=max(1., blur*w/1280.))
        return s.Transform(soft, xysize=(1280,720))

    @lru_cache(maxsize=48)
    def pill(color, radius=10):
        s = renpy.store
        return s.AlphaMask(s.Solid(color), s.Frame("ink_ui_round_%d.png" % radius, radius, radius))

    def surface(x, y, w, h, panel=False):
        prefs = status().get("glass", {})
        density = prefs.get("density", 42)
        blur = prefs.get("blur", 16)
        path = source()
        tier = quality() if blur and path and renpy.loadable(path) else 0
        return glass(path if tier else None, blur, density, tier, x, y, w, h, panel)

    @lru_cache(maxsize=22)
    def glass(path, blur, density, tier, x, y, w, h, panel):
        s = renpy.store
        r = 24 if h >= 48 else 10
        alpha = min(.97, (.51 if panel else .32) + density * .005)
        if not tier:
            alpha = max(alpha, .88 if panel else .74)
        fill = "#0c1722%02x" % round(alpha*255)
        # Extend the sampled area at the edge; controls stay inside the viewport.
        items = []
        if path:
            sample = frost(path, blur, tier)
            items.extend([(0,0), s.Crop((max(0,min(1280-w,x)),max(0,min(720-h,y)),w,h),sample)])
        items.extend([(0,0), s.Solid(fill, xysize=(w,h))])
        face = s.AlphaMask(s.Composite((w,h), *items), s.Frame("ink_ui_round_%d.png" % r, r, r))
        return s.Composite((w,h), (0,0), s.Transform(pill("#f1f7ff4a",r), xysize=(w,h)),
                            (1,1), s.Transform(face, xysize=(w-2,h-2)))

    class TitleDrag(renpy.Displayable):
        def __init__(self, width):
            super().__init__()
            self.width = width

        def render(self, width, height, st, at):
            return renpy.Render(self.width, 44)

        def event(self, ev, x, y, st):
            if 0 <= x < self.width and 0 <= y < 44 and renpy.map_event(ev, "mousedown_1"):
                renpy.store.inkscene_host.drag()
                raise renpy.IgnoreEvent()

    def toggle():
        global pinned, visible, last_touch
        pinned = not pinned
        visible = pinned
        last_touch = time.monotonic()

    def wake():
        global visible, last_touch
        visible = True
        last_touch = time.monotonic()

    def watch():
        global last_touch, last_point, visible, last_count, completed, complete_until
        global last_detail, detail_until, detail_hint
        if renpy.store.main_menu or renpy.context()._menu or not renpy.get_screen("say"):
            last_touch = None
            return
        now = time.monotonic()
        pt = renpy.get_mouse_pos()
        was = (visible, completed, detail_hint)
        stage = renpy.store.inkscene_stage
        detail = stage[0] if stage else None
        if detail != last_detail:
            last_detail = detail
            detail_until = now + 2.8 if detail else 0.
        detail_hint = now < detail_until
        if last_touch is None:
            wake()
            last_touch += 1.5
        if pt != last_point:
            # Point is in the untransformed full viewport.
            at_edge = pt[1] < 91 or pt[1] > 624
            if last_point is not None and at_edge:
                wake()
            last_point = pt
        focused = getattr(renpy.display.focus.get_focused(), "tooltip", None)
        if not pinned and not focused and now - last_touch >= 2.5 and not renpy.get_screen("inkscene_more") and not renpy.get_screen("inkscene_options") and not renpy.get_screen("inkscene_generation"):
            visible = False
        count = status().get("succeeded",0)
        if last_count is not None and count > last_count:
            complete_until = now + 1.8
        last_count = count
        completed = now < complete_until
        if was != (visible, completed, detail_hint):
            renpy.restart_interaction()

    renpy.config.periodic_callbacks.append(watch)

transform ink_reveal(t):
    on show, appear:
        alpha (0.0 if t else 1.0)
        easeout t alpha 1.0
    on hide:
        easein t alpha 0.0

transform ink_pulse:
    alpha 0.55
    ease .85 alpha 1.0
    ease .85 alpha 0.55
    repeat

style vscrollbar:
    xsize 5
    base_bar Solid("#ecf4ff0a")
    thumb Solid("#bfd9d77a")
    unscrollable "hide"

style ink_icon is button:
    padding (0, 0)
    background None
    hover_background inkscene_ui.pill("#ecf7ff26")
    selected_background inkscene_ui.pill("#a6e4d638")
    selected_hover_background inkscene_ui.pill("#a6e4d64c")

style ink_heading is text:
    color "#fffaf0"
    font gui.interface_text_font
    size 24

style ink_note is text:
    color "#bcc9ce"
    font gui.interface_text_font
    size 17
    language "eastasian"

screen ink_button(icon, caption, fn, code, selected_state=None, can_use=None, alt_fn=None):
    button:
        id code
        style "ink_icon"
        xysize (42, 38)
        action fn
        alternate alt_fn
        tooltip caption
        alt caption
        if can_use is not None:
            sensitive can_use
        if selected_state is not None:
            selected selected_state
        add ("ink_ui_" + icon + ".svg") align (.5,.5) xysize (21,21) alpha (.38 if can_use is False else 1.)

screen ink_modal(title, width, height, close_action):
    $ px, py = (1280-width)//2, (720-height)//2
    add Solid("#030912ad") pos (-1280,-720) xysize (3840,2160)
    frame:
        pos (px,py)
        xysize (width, height)
        padding (32, 24)
        background inkscene_ui.surface(px,py,width,height,True)
        at ink_reveal(inkscene_ui.motion())
        fixed:
            text title style "ink_heading" properties inkscene_type(26, 600)
            button:
                xalign 1.0
                xysize (38,38)
                style "ink_icon"
                id "ink_dismiss"
                alt "关闭"
                action close_action
                add "ink_ui_close.svg" align (.5,.5) xysize (19,19)
            add Solid("#ffffff25") pos (0,54) xysize (width-64,1)
            fixed:
                ypos 72
                ysize (height-120)
                transclude


# Override the stock menu in new games and older cached workspaces alike.
init offset = 30

screen quick_menu():
    zorder 100
    if not main_menu and not renpy.context()._menu and quick_menu and (not inkscene_ui.live() or inkscene_position >= 0):
        key "K_u" action Function(inkscene_ui.toggle)
        key "K_o" action Show("inkscene_options")
        $ host = inkscene_ui.embedded()
        $ client = inkscene_ui.live()
        $ mx, my = inkscene_ui.margins()
        $ top_y = 17 - my
        $ right_x = 1260 + mx
        $ full = inkscene_ui.status().get("fullscreen", False)
        $ hint = GetTooltip()
        showif inkscene_ui.visible:
            fixed:
                at ink_reveal(inkscene_ui.motion())
                if client:
                    frame:
                        pos (20-mx, top_y)
                        xysize (118,48)
                        padding (0,0)
                        background inkscene_ui.surface(20-mx,top_y,118,48)
                        button:
                            style "ink_icon"
                            xysize (106,38)
                            align (.5,.5)
                            id "nav_library"
                            tooltip ("返回作品库" if host else "返回 2VN")
                            action Function(client.leave)
                            hbox:
                                align (.5,.5)
                                spacing 8
                                add "ink_ui_library.svg" xysize (18,18) yalign .5
                                text ("作品库" if host else "返回 2VN") size 17 color "#fffaf0" yalign .5
                    $ title = client.book_title
                    $ chapter_title = client.sections[client.active_section(inkscene_position)][1] if client.sections else ""
                    $ head = (title[:14] + "…" if len(title)>15 else title) + ("    ·    " + (chapter_title[:13] + "…" if len(chapter_title)>14 else chapter_title) if chapter_title else "")
                    if head:
                        fixed:
                            pos (640,top_y+24)
                            anchor (.5,.5)
                            xysize (min(556, 54+len(head)*18), 44)
                            text head substitute False properties inkscene_type(17,500) color "#fffaf0ed" outlines [(1,"#03121a88",0,1)] align (.5,.5) layout "nobreak"
                            if host and not full:
                                add inkscene_ui.TitleDrag(min(556,54+len(head)*18))
                else:
                    text config.name size 20 color "#fffaf0" pos (26,top_y+9) substitute False
                $ bar_w = (3 if client else 1)*44 + 14
                $ window_w = 154 if host and not full else 0
                $ actions_x = right_x - bar_w - window_w
                frame:
                    pos (actions_x,top_y)
                    xysize (bar_w,48)
                    padding (0,0)
                    background inkscene_ui.surface(actions_x,top_y,bar_w,48)
                    hbox:
                        align (.5,.5)
                        spacing 2
                        if client:
                            use ink_button("edit", "编辑作品", Function(client.command,"review"), "nav_edit")
                            fixed:
                                xysize (42,38)
                                use ink_button("picture", "画面生成", Show("inkscene_generation"), "nav_generation")
                                if inkscene_ui.status().get("failed",0):
                                    add inkscene_ui.pill("#ffae89") xysize (8,8) pos (30,5)
                                elif inkscene_ui.status().get("generating"):
                                    if inkscene_ui.motion():
                                        add inkscene_ui.pill("#a9e6d4") xysize (8,8) pos (30,5) at ink_pulse
                                    else:
                                        add inkscene_ui.pill("#a9e6d4") xysize (8,8) pos (30,5)
                                elif inkscene_ui.completed:
                                    add "ink_ui_check.svg" xysize (12,12) pos (29,2)
                        if host:
                            use ink_button("exitfull" if full else "full", "切换全屏 · F11", Function(client.command,"fullscreen"), "nav_full")
                        else:
                            use ink_button("full", "切换全屏", Preference("display","toggle"), "nav_full")
                if window_w:
                    frame:
                        pos (right_x-144,top_y)
                        xysize (144,48)
                        padding (0,0)
                        background inkscene_ui.surface(right_x-144,top_y,144,48)
                        hbox:
                            align (.5,.5)
                            spacing 3
                            use ink_button("min","最小化",Function(client.command,"minimize"),"nav_min")
                            use ink_button("restore" if inkscene_host.maximized(inkscene_host.parent) else "max","最大化或还原",Function(client.command,"maximize"),"nav_max")
                            use ink_button("close","关闭 2VN",Function(client.command,"close-window"),"nav_close")

                $ extra = (44 if client else 0)
                $ dock_w = 398 + extra
                $ dock_y = 646+my
                frame:
                    pos ((1280-dock_w)//2, dock_y)
                    xysize (dock_w,56)
                    padding (0,0)
                    background inkscene_ui.surface((1280-dock_w)//2,dock_y,dock_w,56)
                    hbox:
                        align (.5,.5)
                        spacing 5
                        if client:
                            use ink_button("back","回退",Function(client.seek,inkscene_position-1),"nav_back",can_use=inkscene_position>0)
                        else:
                            use ink_button("back","回退",Rollback(),"nav_back")
                        use ink_button("history","阅读历史",ShowMenu("history"),"nav_history")
                        if client:
                            use ink_button("list","章节目录",ShowMenu("history",directory=True),"nav_directory")
                        null width 2
                        add Solid("#f5f7ff3e") xysize (1,19) yalign .5
                        null width 2
                        use ink_button("pause" if _preferences.afm_enable else "play","暂停自动" if _preferences.afm_enable else "自动阅读",Preference("auto-forward","toggle"),"nav_auto",selected_state=_preferences.afm_enable)
                        use ink_button("skip","停止快进" if renpy.is_skipping() else "快进",Skip(),"nav_skip",selected_state=bool(renpy.is_skipping()),can_use=Skip().get_sensitive(),alt_fn=Skip(fast=True,confirm=True))
                        null width 2
                        add Solid("#f5f7ff3e") xysize (1,19) yalign .5
                        null width 2
                        use ink_button("save","存档",ShowMenu("save"),"nav_save")
                        use ink_button("type","阅读显示 · O",Show("inkscene_options"),"nav_options")
                        use ink_button("more","更多",Show("inkscene_more"),"nav_more")
                if hint:
                    frame:
                        xalign .5
                        ypos (top_y+56 if renpy.get_mouse_pos()[1] < 180 else dock_y-42)
                        background inkscene_ui.pill("#0b1624ee")
                        padding (15,7)
                        text hint size 16 color "#f8f4ea" substitute False

        if client:
            $ shot_frame = (client.cache.get(inkscene_position) or {}).get("shotFrame")
            if not inkscene_stage and shot_frame in ("reported","flashback","dream"):
                frame:
                    pos (right_x - 86, (top_y+60 if inkscene_ui.visible else top_y))
                    background inkscene_ui.pill("#0c1722ae")
                    padding (15,6)
                    text {"reported":"证词","flashback":"回忆","dream":"梦境"}[shot_frame] properties inkscene_type(17,500) color "#f7dfb8"
        if inkscene_stage:
            if inkscene_ui.visible or inkscene_ui.detail_hint:
                $ detail_y = top_y+56 if inkscene_ui.visible else top_y
                button:
                    pos (right_x-132,detail_y)
                    xysize (132,42)
                    padding (0,0)
                    background inkscene_ui.surface(right_x-132,detail_y,132,42)
                    action Show("inkscene_closeup_viewer")
                    tooltip "查看特写 · I"
                    hbox:
                        align (.5,.5)
                        spacing 8
                        add "ink_ui_zoom.svg" xysize (18,18) yalign .5
                        text "查看特写" size 17 color "#fffcf3"

screen inkscene_more():
    modal True
    zorder 142
    key "game_menu" action Hide("inkscene_more")
    key "K_ESCAPE" action Hide("inkscene_more")
    button:
        xysize (3840,2160)
        pos (-1280,-720)
        background None
        action Hide("inkscene_more")
    frame:
        pos (702,326)
        xysize (296,308)
        padding (18,18)
        background inkscene_ui.surface(702,326,296,308,True)
        at ink_reveal(inkscene_ui.motion())
        vbox:
            spacing 4
            if inkscene_ui.live() and inkscene_position < inkscene_live.highest:
                textbutton "返回最远处" id "nav_furthest" style "inkscene_control" xfill True action [Hide("inkscene_more"), Function(inkscene_live.seek,inkscene_live.highest)]
            textbutton "快速存档" style "inkscene_control" xfill True action [Hide("inkscene_more"),QuickSave()]
            textbutton "快速读档" style "inkscene_control" xfill True action [Hide("inkscene_more"),QuickLoad()]
            textbutton "读取存档" style "inkscene_control" xfill True action [Hide("inkscene_more"),ShowMenu("load")]
            textbutton "偏好设置" style "inkscene_control" xfill True action [Hide("inkscene_more"),ShowMenu("preferences")]
            textbutton ("取消固定工具栏   U" if inkscene_ui.pinned else "固定工具栏   U") style "inkscene_control" xfill True action [Hide("inkscene_more"),Function(inkscene_ui.toggle)]


# Exported stories keep the engine's recorded history. Live games override
# this screen with the paginated, seekable directory at the next init priority.
screen history():
    tag menu
    predict False
    key "game_menu" action Return()
    use ink_modal("阅读历史", 1040, 646, Return()):
        viewport:
            mousewheel True
            draggable True
            scrollbars "vertical"
            yinitial 1.0
            vbox:
                spacing 20
                if not _history_list:
                    text "还没有阅读记录" style "ink_note"
                for entry in _history_list:
                    vbox:
                        spacing 4
                        if entry.who:
                            text entry.who color "#b7e4d7" substitute False properties inkscene_type(19,600)
                        $ line = renpy.filter_text_tags(entry.what, allow=gui.history_allow_tags)
                        text line style "inkscene_body" substitute False xmaximum 922 slow False properties inkscene_type(22,400)

screen save():
    tag menu
    use ink_slots(True)

screen load():
    tag menu
    use ink_slots(False)

screen ink_slots(saving):
    default page_name_value = FilePageNameInputValue(pattern="第 {} 页", auto="自动存档", quick="快速存档")
    key "game_menu" action Return()
    key "save_page_prev" action FilePagePrevious()
    key "save_page_next" action FilePageNext()
    use ink_modal("保存进度" if saving else "读取进度", 1040, 678, Return()):
        fixed:
            order_reverse True
            button:
                style "ink_icon"
                xysize (430,38)
                key_events True
                action page_name_value.Toggle()
                input:
                    value page_name_value
                    size 19
                    color "#c7eadd"
                    xmaximum 410
                    yalign .5
                    length 18
            hbox:
                xalign 1.0
                spacing 10
                textbutton "存档" style "inkscene_control" selected saving action ShowMenu("save")
                textbutton "读档" style "inkscene_control" selected (not saving) action ShowMenu("load")
                if config.has_sync:
                    textbutton ("上传" if saving else "下载") style "inkscene_control" action (UploadSync() if saving else DownloadSync())
            grid 3 2:
                xalign .5
                ypos 51
                spacing 14
                for i in range(6):
                    $ slot = i + 1
                    button:
                        style "ink_icon"
                        xysize (314,214)
                        background inkscene_ui.pill("#e5f2ff0f")
                        hover_background inkscene_ui.pill("#c8eeff26")
                        action FileAction(slot)
                        key "save_delete" action FileDelete(slot)
                        fixed:
                            if FileLoadable(slot):
                                add FileScreenshot(slot) pos (12,9) xysize (290,163) fit "contain"
                                $ label = FileSaveName(slot)
                                if label:
                                    text label substitute False pos (20,136) xmaximum 268 size 16 outlines [(1,"#070f18",0,1)]
                            else:
                                add "ink_ui_save.svg" pos (142,76) xysize (30,30) alpha .28
                            text ("%02d" % slot) style "ink_note" color "#addfd2" pos (14,178)
                            text FileTime(slot, format="%Y.%m.%d    %H:%M", empty="空存档") style "ink_note" pos (56,178)
            hbox:
                xalign .5
                ypos 514
                spacing 7
                textbutton "上一页" style "inkscene_control" action FilePagePrevious()
                if config.has_autosave:
                    textbutton "自动" style "inkscene_control" action FilePage("auto")
                if config.has_quicksave:
                    textbutton "快速" style "inkscene_control" action FilePage("quick")
                for p in range(1,10):
                    textbutton str(p) style "inkscene_control" action FilePage(p)
                textbutton "下一页" style "inkscene_control" action FilePageNext()


style ink_slider is bar:
    ysize 10
    left_bar Solid("#b1dece")
    right_bar Solid("#ceddec33")
    thumb Solid("#f3fff9", xysize=(5,18))
    thumb_offset 2

screen preferences():
    tag menu
    key "game_menu" action Return()
    use ink_modal("偏好设置", 782, 626, Return()):
        vbox:
            spacing 21
            hbox:
                spacing 12
                textbutton "存档" style "inkscene_control" action ShowMenu("save")
                textbutton "读档" style "inkscene_control" action ShowMenu("load")
                if not main_menu:
                    textbutton "阅读历史" style "inkscene_control" action ShowMenu("history")
                if not inkscene_ui.live() and not main_menu:
                    textbutton "主菜单" style "inkscene_control" action MainMenu()
                textbutton "帮助" style "inkscene_control" action ShowMenu("help")
                if not inkscene_ui.embedded():
                    textbutton "退出" style "inkscene_control" action Quit(confirm=True)
            hbox:
                spacing 12
                text "显示" style "ink_note" xsize 118 yalign .5
                if inkscene_ui.embedded():
                    textbutton "切换全屏" style "inkscene_control" action Function(inkscene_live.command,"fullscreen")
                else:
                    textbutton "窗口" style "inkscene_control" action Preference("display","window")
                    textbutton "全屏" style "inkscene_control" action Preference("display","fullscreen")
                textbutton "阅读显示" style "inkscene_control" action Show("inkscene_options")
            hbox:
                spacing 12
                text "快进" style "ink_note" xsize 118 yalign .5
                textbutton "未读文字" style "inkscene_control" action Preference("skip","toggle")
                textbutton "选择后继续" style "inkscene_control" action Preference("after choices","toggle")
                textbutton "跳过转场" style "inkscene_control" action InvertSelected(Preference("transitions","toggle"))
            add Solid("#ffffff25") xysize (718,1)
            for caption, setting, enabled in [("文字速度","text speed",True),("自动翻页间隔","auto-forward time",True),("音乐","music volume",config.has_music),("音效","sound volume",config.has_sound),("语音","voice volume",config.has_voice)]:
                if enabled:
                    hbox:
                        spacing 12
                        text caption style "ink_note" xsize 118
                        bar value Preference(setting) style "ink_slider" xsize 550 yalign .5
            if config.has_music or config.has_voice or config.has_sound:
                textbutton "全部静音" style "inkscene_control" action Preference("all mute","toggle")
