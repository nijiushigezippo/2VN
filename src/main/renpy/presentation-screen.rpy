# 2VN shared presentation screen.
#
# This file is inserted by `applyPresentationScreen` in jobs.ts in place of the
# SDK's official `screen say(who, what)` definition. It intentionally keeps the
# native ids `window`, `what`, `who` and `namebox`, so Ren'Py history, skip,
# auto-forward, hide-interface and the existing quick/settings menus keep
# working unchanged. Only the presentation of a say statement changes.
#
# Contract:
#   screen say(who, what, inkscene_kind=None, inkscene_name=None, **kwargs)
#
# `inkscene_kind` is one of "narration", "chapter", "dialogue", "inner_monologue" or
# "unknown". Generated standalone Characters set it through `Character(...,
# show_inkscene_kind=...)`. A live caller may register
# `inkscene_presentation_hook(kind, name) -> (kind, name)` at init 0 (or later)
# to resolve current metadata dynamically; the default implementation below is
# called when no live integration is installed.

init -10 python:
    def inkscene_reading_text(what):
        return what

    def inkscene_presentation_hook(inkscene_kind, inkscene_name):
        return inkscene_kind, inkscene_name

default persistent.inkscene_mode = "smart"
default persistent.inkscene_motion = "soft"
default persistent.inkscene_size = 29
default persistent.inkscene_font = "serif"
default persistent.inkscene_shade = 0.85

default inkscene_stage = None
default inkscene_tools = False

init python:
    from functools import lru_cache as _inkscene_cache

    def inkscene_serif():
        return persistent.inkscene_font != "sans" and "inkscene_serif" in config.font_name_map

    def inkscene_type(size, weight, serif=None):
        if serif is None:
            serif = inkscene_serif()
        return dict(font="inkscene_serif" if serif else gui.text_font,
                    shaper="harfbuzz", axis={"weight": weight} if serif else None,
                    size=size, kerning=round(size * .03, 2) if serif else 0,
                    line_spacing=round(size * (.24 if serif else .30)))

    # Use the same line breaking as the say widget, including CJK punctuation,
    # explicit breaks and fallback glyphs. Don't remeasure every live refresh.
    @_inkscene_cache(maxsize=64)
    def inkscene_depth(value, width, size, weight, serif, scale, spacing, transform_name):
        probe = Text(value, style="inkscene_body", substitute=False, slow=False,
                     xmaximum=width, **inkscene_type(size, weight, serif))
        # Fractional coordinates are relative in Ren'Py. Always return pixels.
        return int(renpy.render(probe, width, 720, 0, 0).get_size()[1])

    def inkscene_measure(value, width, size, weight):
        return inkscene_depth(value, width, size, weight, inkscene_serif(), _preferences.font_size,
                              _preferences.font_line_spacing, _preferences.font_transform)

    def inkscene_cine_time(beat):
        return {"conceal": .42, "reveal": .16, "shock": .14, "climax": .23, "dream": .52, "memory": .46,
                "emotion": .42, "clue": .25, "surveillance": .18}.get(beat, .30)

    def inkscene_side(camera):
        side = camera.get("text", "bottom")
        if side != "auto":
            return side
        x, y = camera["focusX"], camera["focusY"]
        return "right" if x < .37 else "left" if x > .63 else "top" if y > .58 else "bottom"

    def inkscene_cinematic_image(path, camera, beat):
        # Crop the source before scaling, so a 5x detail never creates a 5x screen texture.
        iw, ih = renpy.image_size(path)
        ratio = iw * 9.0 / (ih * 16)
        fit = camera.get("fit", "auto")
        side = inkscene_side(camera)
        effect = {}
        if beat == "conceal":
            effect["matrixcolor"] = SaturationMatrix(.90) * BrightnessMatrix(-.035)
        elif beat == "surveillance":
            effect["matrixcolor"] = SaturationMatrix(.42)
        elif beat in ("memory", "dream"):
            effect["matrixcolor"] = SaturationMatrix(.86) * BrightnessMatrix(.025)
        if fit == "contain" or (fit == "auto" and not .85 <= ratio <= 1.18):
            scale = min(1280.0 / iw, 720.0 / ih)
            w, h = max(1, round(iw * scale)), max(1, round(ih * scale))
            photo = Transform(path, xysize=(w, h), **effect)
            pos = ((1280 - w)//2, (720 - h)//2)
        else:
            scale = max(1280.0 / iw, 720.0 / ih) * camera.get("zoom", 1)
            w, h = max(1, round(1280 / scale)), max(1, round(720 / scale))
            tx = .70 if side == "left" else .30 if side == "right" else .5
            ty = .33 if side == "bottom" else .67 if side == "top" else .5
            x = max(0, min(iw-w, round(camera.get("focusX", .5)*iw - tx*w)))
            y = max(0, min(ih-h, round(camera.get("focusY", .5)*ih - ty*h)))
            photo = Transform(Transform(path, crop=(x,y,w,h)), xysize=(1280,720), **effect)
            pos = (0,0)
        return Composite((1280,720), (0,0), Solid("#080e13", xsize=1280, ysize=720), pos, photo)

    def inkscene_previous():
        # Ren'Py appends a temporary 'current' entry before the say interaction.
        # Read its rollback-aware list without keeping another mutable history.
        result = []
        for entry in reversed(_history_list[-4:]):
            if entry.kind == "current":
                continue
            if entry.who:
                return result, not result
            result.append(entry.what)
            if len(result) == 2:
                break
        return result, False

    def inkscene_speed():
        if renpy.is_skipping() or renpy.in_rollback():
            return 0.0
        return {"off": 0.0, "full": 0.27}.get(persistent.inkscene_motion, 0.18)

transform inkscene_flow(duration, distance, opacity):
    alpha (opacity * 0.55 if duration else opacity)
    yoffset (distance if duration else 0)
    easeout duration alpha opacity yoffset 0

transform inkscene_breathe:
    alpha 0.45
    ease 1.15 alpha 1.0
    ease 1.15 alpha 0.45
    repeat

style inkscene_body:
    font gui.text_font
    color "#f7f4ec"
    outlines [(1, "#06101c60", 0, 0), (0, "#030a12aa", 0, 2)]
    language "eastasian"

style inkscene_control is button:
    background inkscene_ui.pill("#ebf4ff0e")
    hover_background inkscene_ui.pill("#ecf5ff26")
    selected_background inkscene_ui.pill("#c0e7d9")
    selected_hover_background inkscene_ui.pill("#d1f5e9")
    padding (15, 7)

style inkscene_control_text is button_text:
    font gui.text_font
    size 18
    color "#e5eceb"
    hover_color "#ffffff"
    selected_color "#162d2e"
    insensitive_color "#93a4a4"

screen inkscene_options():
    modal True
    zorder 130
    key "game_menu" action Hide("inkscene_options")
    key "K_ESCAPE" action Hide("inkscene_options")
    use ink_modal("阅读显示", 600, 492, Hide("inkscene_options")):
        vbox:
            spacing 18
            if "inkscene_serif" in config.font_name_map:
                hbox:
                    spacing 10
                    text "阅读字体" font gui.text_font size 20 color "#b6dbca" xsize 125 yalign 0.5
                    textbutton "宋体" style "inkscene_control":
                        text_font "inkscene_serif"
                        text_shaper "harfbuzz"
                        text_axis {"weight": 600}
                        action [SetField(persistent, "inkscene_font", "serif"), Function(renpy.save_persistent)]
                    textbutton "黑体" style "inkscene_control" yalign 0.5:
                        action [SetField(persistent, "inkscene_font", "sans"), Function(renpy.save_persistent)]
            for label_text, field, choices in [
                    ("文字布局", "inkscene_mode", [("智能切换", "smart"), ("底部对白", "adv"), ("全文沉浸", "nvl")]),
                    ("动态效果", "inkscene_motion", [("关闭", "off"), ("柔和", "soft"), ("完整", "full")]),
                    ("文字大小", "inkscene_size", [("小", 25), ("中", 29), ("大", 33)]),
                    ("背景深度", "inkscene_shade", [("浅", 0.68), ("适中", 0.85), ("深", 1.0)])]:
                hbox:
                    spacing 10
                    text label_text font gui.text_font size 20 color "#b6dbca" xsize 125 yalign 0.5
                    for caption, value in choices:
                        textbutton caption style "inkscene_control" action SetField(persistent, field, value)
            add Solid("#ffffff20") xysize (536,1)
            hbox:
                spacing 24
                text "移至上下边缘显示工具栏  ·  U 固定" style "ink_note" xminimum 412 yalign .5
                textbutton "完成" style "inkscene_control" action Hide("inkscene_options")

# Older cached template quick menus still refer to this include.
screen inkscene_cinema_edge():
    null

screen inkscene_closeup_viewer():
    modal True
    zorder 190
    $ mx, my = inkscene_ui.margins()
    add Solid("#05080b") pos (-mx,-my) xysize (1280+mx*2,720+my*2)
    if inkscene_stage:
        add inkscene_stage[0] xalign 0.5 yalign 0.5 xysize (1280,720) fit "contain"
    else:
        timer 0.01 action Hide("inkscene_closeup_viewer")
    key "game_menu" action Hide("inkscene_closeup_viewer")
    key "dismiss" action Hide("inkscene_closeup_viewer")
    key "K_ESCAPE" action Hide("inkscene_closeup_viewer")
    textbutton "返回阅读" style "inkscene_control" pos (1142+mx,18-my) padding (19,11) background inkscene_ui.surface(1142+mx,18-my,114,48) action Hide("inkscene_closeup_viewer")

screen say(who, what, inkscene_kind=None, inkscene_name=None, **kwargs):
    # Ren'Py compares the what widget with the immutable say text on every
    # interaction. The bridge may deliver a display alias after that interaction.
    $ displayed = inkscene_reading_text(what)
    $ role, speaker = inkscene_presentation_hook(inkscene_kind, inkscene_name if inkscene_name is not None else who)
    if speaker and len(speaker) > 34:
        $ speaker = speaker[:33] + "…"
    $ previous, after_dialogue = inkscene_previous()
    $ thought = role == "inner_monologue"
    $ chapter = role == "chapter"
    $ prose = role in (None, "narration", "chapter")
    $ flow = persistent.inkscene_mode == "nvl" or (persistent.inkscene_mode == "smart" and (chapter or thought or (prose and not (after_dialogue and len(displayed) <= 28))))
    $ duration = inkscene_speed()
    $ body_size = persistent.inkscene_size + (5 if chapter else 0)
    $ weight = 700 if chapter else 400 if thought else 500
    $ body_type = inkscene_type(body_size, weight)
    $ left = 218 if thought and flow else (160 if flow else 94)
    $ top = 360 if flow else (472 if body_size > 29 else 508)

    $ side = inkscene_stage[1] if inkscene_stage else None
    $ column = side in ("left", "right")
    $ measure = 466 if column else (1072 if side else 1280 - left * 2)
    $ depth = inkscene_measure(displayed, measure, body_size, weight)
    # Allow a wide caption for an oversized side column without splitting a save unit.
    if column and depth > 500:
        $ side, column, measure = "bottom", False, 1072
        $ depth = inkscene_measure(displayed, measure, body_size, weight)
    if side:
        $ left = (76 if side == "left" else 738) if column else 104
        $ top = max(132, 360 - depth // 2) if column else ((126 if speaker else 78) if side == "top" else 615 - depth)
    $ top = max(126 if speaker else 78, min(top, 636 - depth))

    window:
        id "window"
        prefer_screen_to_id True
        background None
        padding (0, 0)
        xysize (1280, 720)
        fixed:
            $ mx, my = inkscene_ui.margins()
            if side:
                add ("inkscene_cine_" + side + ".png") pos (-mx,-my) xysize (1280+mx*2,720+my*2) alpha persistent.inkscene_shade
            else:
                add ("inkscene_nvl.png" if flow else "inkscene_adv.png") pos (-mx,-my) xysize (1280+mx*2,720+my*2) alpha persistent.inkscene_shade
            if not side and not flow:
                add "inkscene_dialogue_veil.png" pos (-mx,-my) xysize (1280+mx*2,720+my*2) alpha persistent.inkscene_shade
            if not side and flow and prose and not chapter and previous and top > 140:
                fixed:
                    pos (left, 60)
                    xysize (1280 - left * 2, top - 95)
                    clipping True
                    vbox:
                        yalign 1.0
                        spacing 16
                        for i in reversed(range(len(previous))):
                            text previous[i] style "inkscene_body" properties inkscene_type(body_size - 2, 400) substitute False slow False xmaximum (1280 - left * 2) at inkscene_flow(duration, 46, 0.30 if i else 0.62)
            if speaker:
                $ speaker = speaker[:18] + "…" if column and len(speaker) > 19 else speaker
                frame:
                    id "namebox"
                    prefer_screen_to_id True
                    pos (left, top - 52)
                    padding (0, 0)
                    background None
                    hbox:
                        spacing 18
                        text speaker:
                            id "who"
                            prefer_screen_to_id True
                            properties inkscene_type(min(27, max(16, (340 if column else 750) // max(1, len(speaker)))), 600)
                            color ("#abc3d6" if thought else "#e5ce9d" if role == "unknown" else "#a4e8d6")
                            xmaximum (356 if column else 810)
                            outlines [(1, "#06101c60", 0, 0), (0, "#030a12aa", 0, 2)]
                        add Solid("#a5d7ca88") xysize (62, 1) yalign 0.55
            elif flow or side:
                add Solid("#a4dece") pos (left - 24, top + round(body_size * (.37 if inkscene_serif() else .23))) xysize (3, round(body_size * .88))
            fixed:
                pos (left, top)
                xysize (measure, 720 - top)
                at inkscene_flow(duration, 0 if side else 13 if flow else 4, 1.0)
                if displayed != what:
                    text displayed:
                        style "inkscene_body"
                        properties body_type
                        color ("#d6e4f2" if thought else "#f7f4ec")
                        xmaximum measure
                        slow False
                text what:
                    id "what"
                    at Transform(alpha=0.0 if displayed != what else 1.0)
                    prefer_screen_to_id True
                    style "inkscene_body"
                    properties body_type
                    color ("#d6e4f2" if thought else "#f7f4ec")
                    xmaximum measure
            if side:
                null
            elif duration:
                add "ink_ui_next.svg" pos (1186, 642) xysize (18,18) at inkscene_breathe
            else:
                add "ink_ui_next.svg" pos (1186, 642) xysize (18,18) alpha .65
    if side:
        key "K_i" action Show("inkscene_closeup_viewer")

screen inkscene_pending_background():
    default expanded = False
    if not main_menu and not inkscene_stage and (inkscene_background_pending or inkscene_visual_frame):
        vbox:
            xalign 0.98
            ypos (81 if inkscene_ui.visible else 18)
            if expanded and inkscene_background_label:
                frame:
                    text inkscene_background_label size 20 substitute False
            elif inkscene_visual_frame:
                text {"reported": "证词", "flashback": "回忆", "dream": "梦境"}[inkscene_visual_frame] size 20
            if inkscene_background_pending:
                textbutton "背景状态" style "inkscene_control" action ToggleScreenVariable("expanded")
                if expanded:
                    text "正在使用氛围背景" size 17 color "#b3c1cc" outlines [(1, "#1c232b", 0, 0)]
