# Live projects only. The template uses init offset -1. These screens replace
# its session-only controls without changing any book labels or save identities.
init python in inkscene_live:
    source_bytes = b""
    sections = []
    book_title = ""
    title_pages = set()
    batch_size = 12

    def prepare_navigation(manifest):
        global source_bytes, sections, title_pages, book_title
        book_title = manifest.get("title") or ""
        # Match JS offsets including surrogate pairs, BOM, and CRLF. Decode
        # individual rows on demand, never render a whole book in a viewport.
        try:
            with open(filename("source.txt"), "rb") as stream:
                source_bytes = stream.read().decode("utf-8").encode("utf-16-le")
        except (OSError, UnicodeError):
            source_bytes = b""
        titles = {row["id"]: row["title"] for row in manifest.get("chapters", [])}
        sections = []
        title_pages = set()
        chapter = None
        for i, unit in enumerate(units):
            if unit["chapterId"] != chapter:
                chapter = unit["chapterId"]
                sections.append((i, titles.get(chapter) or "正文"))
                # A synthetic chapter label must not turn its first paragraph into a heading.
                raw = source_bytes[unit["sourceStart"] * 2:unit["sourceEnd"] * 2]
                if raw and raw.decode("utf-16-le", "replace").strip() == (titles.get(chapter) or "").strip():
                    title_pages.add(i)
        if len(sections) <= 1 and len(units) > 1:
            sections = [(0, "开头")]
            for percent in range(5, 101, 5):
                i = (len(units) - 1) * percent // 100
                if i > sections[-1][0]:
                    sections.append((i, "全文 %d%%" % percent))

    def safe_text(value):
        return value.replace("{", "{{")

    def excerpt(i):
        displayed = (cache.get(i) or {}).get("displayText")
        if displayed is not None:
            return safe_text(displayed.strip())
        unit = units[i]
        raw = source_bytes[unit["sourceStart"] * 2:unit["sourceEnd"] * 2]
        return safe_text(raw.decode("utf-16-le", "replace").strip())

    def previous_text():
        pos = renpy.store.inkscene_position
        if not source_bytes or not 0 <= pos < len(units):
            return [], False
        # A jumped-to say has no useful native history. Follow source order
        # and stop at chapter, dialogue and inner monologue boundaries.
        count = (cache.get(pos) or {}).get("priorNarration")
        if count is None:
            count = 0
            for i in range(pos - 1, max(-1, pos - 3), -1):
                if units[i]["chapterId"] != units[pos]["chapterId"]:
                    break
                entry = cache.get(i) or {}
                if entry.get("mixed") or entry.get("segmentKind", "narration") != "narration":
                    if not count:
                        count = -1
                    break
                count += 1
        return [excerpt(pos - step - 1) for step in range(min(count, pos))], count < 0

    def seek(target):
        global next_kind
        if not 0 <= target < len(units):
            return
        label = "inkscene_live_u%08d" % target
        if units[target]["label"] != label or not renpy.has_label(label):
            return
        next_kind = "rollback" if target < current[0] else "load"
        renpy.store._skipping = None
        if renpy.context()._menu:
            renpy.jump_out_of_context(label)
        renpy.block_rollback()
        renpy.jump(label)

    def show_page(anchor, sections_tab=None):
        if sections_tab is not None:
            renpy.set_screen_variable("show_sections", sections_tab, screen="history")
        renpy.set_screen_variable("anchor", anchor, screen="history")
        renpy.get_screen_variable("scroll", screen="history").change(0)
        renpy.restart_interaction()

    def active_section(pos):
        import bisect
        return max(0, bisect.bisect_left(sections, (pos + 1,)) - 1)

init 10 python:
    def inkscene_previous():
        return inkscene_live.previous_text()

init offset = 35
screen history(directory=False):
    tag menu
    predict False
    default show_sections = directory
    default anchor = None
    default scroll = ui.adjustment()
    $ section_idx = inkscene_live.active_section(inkscene_position)
    $ count = len(inkscene_live.sections) if show_sections else inkscene_live.highest + 1
    $ size = inkscene_live.batch_size
    $ focus_idx = section_idx if show_sections else inkscene_position
    $ start = max(0, min(count - 1, focus_idx if anchor is None else anchor)) // size * size
    $ stop = min(start + size, count)
    $ last = inkscene_live.highest
    key "game_menu" action Return()
    key "K_ESCAPE" action Return()
    use ink_modal("书中足迹", 1080, 680, Return()):
        vbox:
            spacing 10
            hbox:
                spacing 12
                textbutton "阅读历史" style "inkscene_control" selected (not show_sections) action Function(inkscene_live.show_page, None, False)
                textbutton "章节目录" style "inkscene_control" selected show_sections action Function(inkscene_live.show_page, None, True)
                if inkscene_position < last:
                    textbutton "返回最远处" style "inkscene_control" action Function(inkscene_live.seek, last)
            text ("当前位置  %d / %d    ·    最远读到  %d    ·    选择条目即可跳转" % (inkscene_position + 1, len(inkscene_live.units), last + 1)) size 18 color "#a6b5af"
            add Solid("#3a4643") xysize (1008, 1)
            viewport:
                ysize 382
                mousewheel True
                draggable True
                scrollbars "vertical"
                yadjustment scroll
                yinitial ((focus_idx - start) / float(max(1, stop - start - 1)) if anchor is None else 0.0)
                vbox:
                    spacing 6
                    for i in range(start, stop):
                        $ target, caption = inkscene_live.sections[i] if show_sections else (i, None)
                        $ active = (i == section_idx) if show_sections else (target == inkscene_position)
                        $ jump_here = Function(inkscene_live.seek, target)
                        button:
                            id ("nav_row_%d" % i)
                            xsize 970
                            padding (14, 12)
                            xfill True
                            background inkscene_ui.pill("#a6e4d629" if active else "#e0edff08")
                            hover_background inkscene_ui.pill("#d6f3ff22")
                            action (jump_here if target <= last else Confirm("跳到尚未读到的位置？自动处理已开启时可能触发后文分析和作画。", jump_here))
                            hbox:
                                spacing 16
                                text (str(target + 1)) size 18 xminimum 56 color "#b6dbca" yalign 0.5
                                text (inkscene_live.safe_text(caption) if show_sections else inkscene_live.excerpt(target)) style "inkscene_body" properties inkscene_type(22, 700 if show_sections else 400) xmaximum 740 substitute False slow False
                                if active or (show_sections and target > last):
                                    text ("当前" if active else "未读") size 17 color "#bddcca" yalign 0.5
            hbox:
                spacing 14
                textbutton "首页" style "inkscene_control" sensitive (start > 0) action Function(inkscene_live.show_page, 0)
                textbutton "上一页" id "nav_prev" style "inkscene_control" sensitive (start > 0) action Function(inkscene_live.show_page, start - size)
                text ("%d / %d 页" % (start // size + 1, max(1, (count + size - 1) // size))) size 18 color "#becac6" yalign 0.5
                textbutton "下一页" id "nav_next" style "inkscene_control" sensitive (stop < count) action Function(inkscene_live.show_page, stop)
                textbutton "末页" style "inkscene_control" sensitive (stop < count) action Function(inkscene_live.show_page, count - 1)
