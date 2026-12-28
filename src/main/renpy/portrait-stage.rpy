# Shared virtual canvas: the mask is relative to visible pixels, never PNG margins.
init -5 python:
    import functools

    @functools.lru_cache(maxsize=32)
    def inkscene_portrait_layout(filename):
        image = renpy.display.im.Image(filename)
        surface = renpy.display.im.load_surface(image)
        try:
            bounds = tuple(surface.get_bounding_rect(12))
        except TypeError:
            bounds = tuple(surface.get_bounding_rect())
        x, y, w, h = bounds
        if not w or not h:
            return Null(width=600, height=720)
        # Keep headroom and give narrow full-length artwork an upper-body framing.
        scale = min(486.0 / w, max(534.0 / h, min(370.0 / w, 1140.0 / h)))
        width = max(1, round(w * scale))
        height = max(1, round(h * scale))
        shown = min(height, 534)
        bottom = 612
        top = bottom - shown
        fade = max(1, round(shown * 0.36))
        actor = Transform(Crop(bounds, image), xysize=(width, height))
        if height > shown:
            actor = Crop((0, 0, width, shown), actor)
        mask = Composite((width, shown),
            (0, 0), Solid("#fff", xysize=(width, shown - fade)),
            (0, shown - fade), Transform("inkscene_feather.png", xysize=(width, fade)))
        shadow = min(600, round(width * 1.25))
        return Composite((600, 720),
            ((600 - shadow) // 2, bottom - fade // 2 - 117),
            Transform("inkscene_shadow.png", xysize=(shadow, 234)),
            ((600 - width) // 2, top), AlphaMask(actor, mask))

    def inkscene_portrait_frame(st, at, filename):
        return inkscene_portrait_layout(filename), None
