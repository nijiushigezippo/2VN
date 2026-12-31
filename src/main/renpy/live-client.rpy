default inkscene_live_backdrop = None
default inkscene_live_atmosphere = None
default inkscene_live_weather = None
default inkscene_live_portrait = None
default inkscene_live_cast = ()
default inkscene_live_sides = ()
default inkscene_live_cg = None
default inkscene_live_text_role = None
default inkscene_live_location = None
default inkscene_live_cg_range = None

transform inkscene_live_weather_drift:
    yoffset -4
    linear 7.0 yoffset 4
    linear 7.0 yoffset -4
    repeat

transform inkscene_live_position(slot_x, trio=False):
    zoom (0.81 if trio else 1.0)
    xpos slot_x
    xanchor 0.5
    yalign 1.0

init python in inkscene_live:
    _constant = True
    import base64
    import builtins
    import json
    import os
    import re
    import threading
    import time
    import urllib.request

    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    origin_pattern = re.compile(r"http://127\.0\.0\.1:[1-9]\d{0,4}\Z")
    file_pattern = re.compile(r"inkscene-live-assets/[a-f0-9]{64}\.(?:png|jpeg|webp)\Z")
    units = []
    identity = (None, None)
    current = (-1, "resume")
    highest = -1
    completed = False
    load_anchor = None
    # The host initially paints off-screen. Do not overwrite the previous
    # checkpoint if embedding fails before the first visible frame.
    bookmark_ready = not bool(os.environ.get("INKSCENE_HOST"))
    checkpoint_lock = threading.Lock()
    next_kind = None
    pending = []
    # Keep actual interactions between bridge polls. A jump never implies that
    # all intermediate pages have been displayed.
    pending_pages = []
    latest = (None, None, False)
    cache = {}
    diagnostic_visible = False
    diagnostic_state = (None, None)
    applied_unit = None
    applied_visual_revision = None
    applied_portrait_state = None
    applied_background_state = None
    session_id = None
    started = False
    close_requested = False
    done = threading.Event()
    verified_files = {}
    atmospheres = ("neutral", "snow", "rain", "night", "fog", "darkness")
    layers = {
        "background": "inkscene_live_background",
        "portrait": "inkscene_live_characters",
        "cg": "inkscene_live_cg"
    }

    def filename(name):
        return os.path.join(renpy.config.basedir, name)

    def read_json(name, limit=8192):
        try:
            with open(filename(name), "rb") as stream:
                raw = stream.read(limit + 1)
            return json.loads(raw.decode("utf-8")) if len(raw) <= limit else None
        except (OSError, ValueError):
            return None

    def write_json(name, data):
        temporary = filename(name + ".reader-%d.tmp" % os.getpid())
        try:
            with open(temporary, "w", encoding="utf-8") as stream:
                json.dump(data, stream)
            os.replace(temporary, filename(name))
        except OSError:
            pass

    def bridge_request(config, endpoint, body=None, limit=32768):
        headers = {
            "Authorization": "Bearer " + config["token"],
            "X-InkScene-Session": config["sessionId"],
            "X-InkScene-Project": base64.urlsafe_b64encode(config["projectId"].encode()).decode().rstrip("="),
            "X-InkScene-Source": config["sourceFingerprint"],
        }
        raw = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            raw = json.dumps(body).encode("utf-8")
        request = urllib.request.Request(config["origin"] + "/v1/" + endpoint, data=raw, headers=headers)
        with opener.open(request, timeout=4.0 if endpoint == "assets" else 1.2) as response:
            raw = response.read(limit + 1)
        if len(raw) > limit:
            raise ValueError("Response too large")
        return json.loads(raw.decode("utf-8"))

    def save_position(final=False):
        # A fast exit may occur between bridge polls. Never replace a newer
        # final checkpoint with an old poll or a lower high-water mark.
        with checkpoint_lock:
            ordinal = current[0]
            if not bookmark_ready or not 0 <= ordinal < len(units) or (done.is_set() and not final):
                return
            data = {
                "pid": os.getpid(), "ordinal": ordinal, "furthestOrdinal": max(highest, ordinal),
                "timestamp": int(time.time() * 1000), "sessionId": session_id,
                "sourceFingerprint": identity[1],
            }
            data["completed"] = completed
            data["pages"] = pending_pages[-96:]
            write_json("inkscene-reader-checkpoint.json", data)

    def poll():
        global latest, session_id, cache, diagnostic_state
        last = -1
        last_checkpoint = None
        furthest = highest
        last_highest = -1
        sequence = 0
        command_sequence = 0
        pending_command = None
        while not done.is_set():
            ordinal, kind = current
            announced_revision = None
            if 0 <= ordinal < len(units):
                furthest = max(furthest, highest, ordinal)
                checkpoint = {
                    "pid": os.getpid(), "ordinal": ordinal, "furthestOrdinal": furthest,
                    "timestamp": int(time.time() * 1000), "sessionId": session_id,
                    "sourceFingerprint": identity[1],
                }
                write_json("inkscene-reader-heartbeat.json", checkpoint)
                if bookmark_ready and (ordinal, furthest) != last_checkpoint:
                    save_position()
                    last_checkpoint = (ordinal, furthest)
            try:
                config = read_json("inkscene-live-session.json")
                if not isinstance(config, builtins.dict) or config.get("protocol") != 1 or (
                    config.get("projectId"), config.get("sourceFingerprint")) != identity:
                    raise ValueError("Invalid session")
                if not origin_pattern.fullmatch(config["origin"]) or not re.fullmatch("[a-f0-9]{64}", config["token"]):
                    raise ValueError("Invalid bridge location")
                if config["sessionId"] != session_id:
                    session = bridge_request(config, "session")
                    if session.get("sessionId") != config["sessionId"]:
                        raise ValueError("Session changed")
                    session_id = config["sessionId"]
                    cache = {}
                    diagnostic_state = (None, None)
                    last = -1
                    command_sequence = 1
                    sequence = 0
                    bridge_request(config, "reader-event", {"kind": "start", "sequence": command_sequence})
                pages = pending_pages[:96]
                if ordinal >= 0 and (pages or ordinal != last or furthest != last_highest):
                    sequence += 1
                    unit = units[ordinal]
                    result = bridge_request(config, "progress", {
                        "sequence": sequence, "ordinal": ordinal, "furthestOrdinal": furthest, "kind": "resume" if last < 0 and kind != "load" else kind,
                        "chapterId": unit["chapterId"], "paragraphId": unit["paragraphId"],
                        "segmentIndex": unit["segmentIndex"], "pages": pages,
                    })
                    del pending_pages[:len(pages)]
                    furthest = max(furthest, result.get("furthestOrdinal", -1))
                    last = ordinal
                    last_highest = furthest
                if pending_command is None and pending:
                    pending_command = pending.pop(0)
                force_refresh = pending_command == "refresh"
                if pending_command:
                    command_sequence += 1
                    bridge_request(config, "reader-event", {"kind": pending_command, "sequence": command_sequence})
                    pending_command = None
                status = bridge_request(config, "status")
                announced_revision = status.get("revision")
                # Reuse only an exact position/revision pair. A prefetched unit still needs
                # a full request on entry to seed the following pages.
                assets = latest[0]
                if ordinal < 0:
                    assets = None
                elif (force_refresh or not latest[2] or not assets or "segmentKind" not in assets
                        or assets.get("unit") != ordinal or assets.get("revision") != announced_revision
                        or ordinal not in cache or announced_revision is None):
                    assets = bridge_request(config, "assets")
                if assets is latest[0] and assets and "segmentKind" in assets:
                    pass
                elif assets and assets.get("unit") == ordinal and "segmentKind" in assets:
                    previous = next(iter(cache.values()), None)
                    updated = cache.copy() if previous and previous.get("revision") == assets["revision"] else {}
                    for item in [assets] + assets.get("lookbehind", []) + assets.get("lookahead", [assets.get("next")]):
                        # A superseded response has no segment data or usable assets.
                        if item and "segmentKind" in item:
                            updated.pop(item["unit"], None)
                            updated[item["unit"]] = item
                    # Keep cached lookups bounded; saved displayables keep their files.
                    while len(updated) > 64:
                        updated.pop(next(iter(updated)), None)
                    cache = updated
                elif assets and "revision" in assets:
                    announced_revision = assets["revision"]
                    discard_stale_frames(ordinal, announced_revision)
                change = (latest[1], latest[2]) != (status, True)
                latest = (assets, status, True)
                if pending_visual_update(ordinal, cache.get(ordinal)):
                    renpy.invoke_in_main_thread(apply_current_visual_update, ordinal)
                elif change:
                    renpy.invoke_in_main_thread(renpy.restart_interaction)
                if status.get("exit"):
                    renpy.invoke_in_main_thread(renpy.quit)
                    break
                if diagnostic_visible and assets and "segmentKind" in assets:
                    key = (ordinal, assets["revision"])
                    if diagnostic_state[0] != key:
                        try:
                            detail = bridge_request(config, "assets/diagnostic", limit=131072)
                            if (detail.get("unit"), detail.get("revision")) == key:
                                diagnostic_state = (key, detail.get("shotDiagnostic"))
                                renpy.invoke_in_main_thread(renpy.restart_interaction)
                        except (OSError, ValueError, TypeError, KeyError):
                            pass
                if config.get("watchAssets") and isinstance(announced_revision, int):
                    if current[0] == ordinal and not pending:
                        bridge_request(config, "changes/%d" % announced_revision)
                    continue
            except (OSError, ValueError, TypeError, KeyError):
                discard_stale_frames(ordinal, announced_revision)
                if latest[2]:
                    renpy.invoke_in_main_thread(renpy.restart_interaction)
                latest = (latest[0], latest[1], False)
            done.wait(0.6)

    def discard_stale_frames(ordinal, revision):
        global cache
        if not isinstance(revision, int):
            return
        if any(item.get("revision", -1) < revision for item in cache.values()):
            cache = {key: item for key, item in cache.items() if item.get("revision", -1) >= revision}
        if ordinal >= 0 and ordinal not in cache:
            renpy.invoke_in_main_thread(withdraw_stale_frame, ordinal, revision)

    def withdraw_stale_frame(ordinal, revision):
        if (current[0] == ordinal and ordinal not in cache and applied_unit and applied_unit[0] == ordinal
                and applied_visual_revision is not None and applied_visual_revision < revision
                and not renpy.store.main_menu and not renpy.context()._menu):
            apply_assets()
            renpy.restart_interaction()

    def request_diagnostic(visible):
        global diagnostic_visible
        diagnostic_visible = visible

    def current_diagnostic(ordinal):
        assets = cache.get(ordinal)
        if assets and diagnostic_state[0] == (ordinal, assets["revision"]):
            return diagnostic_state[1]
        return None

    def safe_path(name):
        if not isinstance(name, str) or not file_pattern.fullmatch(name):
            return None
        directory = os.path.join(renpy.config.gamedir, "inkscene-live-assets")
        target = os.path.join(renpy.config.gamedir, *name.split("/"))
        normalized = lambda path: os.path.normcase(os.path.abspath(path))
        if normalized(os.path.realpath(target)) != normalized(target) or normalized(os.path.realpath(directory)) != normalized(directory):
            return None
        return target if os.path.isfile(target) else None

    def open_cache(name):
        target = safe_path(name)
        return open(target, "rb") if target else None

    def show_asset(resource, slot, camera=None, beat=None):
        target = safe_path(resource.get("file")) if resource else None
        if not target:
            return None
        image = renpy.display.im.Image(resource["file"])
        try:
            stat = os.stat(target)
            signature = (stat.st_mtime_ns, stat.st_size)
            if verified_files.get(target) != signature:
                # Decode before replacing a visible version. An asynchronously loaded
                # corrupt file must not evict a still-approved background.
                renpy.display.im.load_surface(image)
                if len(verified_files) >= 256:
                    verified_files.pop(next(iter(verified_files)), None)
                verified_files[target] = signature
        except Exception as error:
            renpy.log("2VN: rejected {} image ({})".format(slot, type(error).__name__))
            return None
        width, height = renpy.config.screen_width, renpy.config.screen_height
        if slot == "background":
            return renpy.store.Transform(image, xysize=(width, height), fit="cover")
        if slot == "cg":
            return renpy.store.inkscene_cinematic_image(resource["file"], camera, beat)
        return renpy.store.inkscene_portrait_layout(resource["file"])

    def motion():
        if renpy.is_skipping() or renpy.in_rollback() or current[1] in ("load", "rollback"):
            return 0.0
        return {"off": 0.0, "full": 1.25}.get(renpy.store.persistent.inkscene_motion, 1.0)

    def mix(slot, seconds):
        duration = motion() * seconds
        if duration:
            renpy.transition(renpy.store.Dissolve(duration), layer=layers[slot])

    def show_atmosphere(kind):
        store = renpy.store
        if kind not in atmospheres:
            kind = "neutral"
        if store.inkscene_live_atmosphere != kind or not renpy.showing("inkscene_background", layer=layers["background"]):
            name = "inkscene_atmosphere_%s.png" % kind
            tint = {"matrixcolor": renpy.store.BrightnessMatrix(0.13)} if kind == "neutral" else {}
            image = renpy.store.Transform(renpy.display.im.Image(name),
                xysize=(renpy.config.screen_width, renpy.config.screen_height), fit="cover", **tint)
            renpy.show("inkscene_background", what=image, layer=layers["background"])
            mix("background", 0.4)
        store.inkscene_live_atmosphere = kind
        store.inkscene_live_backdrop = None

    def apply_weather(kind):
        store = renpy.store
        if kind not in ("snow", "rain"):
            kind = None
        if store.inkscene_live_weather == kind:
            return
        layer = "inkscene_live_effects"
        if kind:
            image = renpy.store.Transform(renpy.display.im.Image("inkscene_weather_%s.png" % kind),
                xysize=(renpy.config.screen_width, renpy.config.screen_height), fit="cover")
            renpy.show("inkscene_weather", what=image, at_list=[store.inkscene_live_weather_drift], layer=layer)
        else:
            renpy.hide("inkscene_weather", layer=layer)
        store.inkscene_live_weather = kind

    def background_state(assets):
        if not assets:
            return None
        scope = assets.get("backgroundScope") or {}
        resource = assets.get("background")
        presentation = assets.get("backgroundPresentation") or {}
        cg = assets.get("cg") or {}
        return (assets["unit"], scope.get("key"), scope.get("startIdx"), scope.get("endIdx"),
            resource["file"] if resource else None, presentation.get("kind"),
            presentation.get("atmosphere"), presentation.get("weatherOverlay"), presentation.get("diagnostic"),
            assets.get("shotFrame"), cg.get("file"), assets.get("cgPresentation"), assets.get("cgKind"), assets.get("cgCamera"), assets.get("priorNarration"), assets.get("displayText"))

    def apply_background(assets):
        store = renpy.store
        assets = assets or {}
        scope = assets.get("backgroundScope") or {}
        resource = assets.get("background")
        presentation = assets.get("backgroundPresentation") or {}
        backdrop = store.inkscene_live_backdrop
        key = scope.get("key") if scope else None
        atmosphere = presentation.get("atmosphere", "neutral")
        if resource and key and presentation.get("kind") != "intentional_blank":
            file = resource["file"]
            already_visible = backdrop and backdrop[1] == file and renpy.showing("inkscene_background", layer=layers["background"])
            image = None if already_visible else show_asset(resource, "background")
            if already_visible or image is not None:
                if image is not None:
                    renpy.show("inkscene_background", what=image, layer=layers["background"])
                    mix("background", 0.4)
                store.inkscene_live_backdrop = (key, file, scope["startIdx"], scope["endIdx"])
                store.inkscene_live_atmosphere = None
                apply_weather(presentation.get("weatherOverlay"))
                return
        show_atmosphere(atmosphere)
        apply_weather(atmosphere if atmosphere in ("snow", "rain") else None)

    def effective_location(assets):
        if (assets.get("backgroundPresentation") or {}).get("kind") == "intentional_blank":
            return "intentional_blank"
        return (assets.get("backgroundScope") or {}).get("key")

    def apply_foreground(slot, resource, mode=None, beat=None, camera=None):
        store = renpy.store
        state_attr = "inkscene_live_" + slot
        previous = getattr(store, state_attr)
        camera = camera or {}
        key = (resource["file"], mode, beat, camera) if resource else None
        if previous == key:
            return
        image = show_asset(resource, slot, camera, beat)
        mix(slot, store.inkscene_cine_time(beat) if image is not None else .22)
        store.inkscene_stage = (resource["file"], store.inkscene_side(camera)) if image is not None else None
        store.inkscene_tools = False
        renpy.hide("inkscene_cg_shade", layer=layers[slot])
        tag = "inkscene_" + slot
        if image is None:
            renpy.hide(tag, layer=layers[slot])
            setattr(store, state_attr, None)
        else:
            renpy.show(tag, what=image, layer=layers[slot])
            setattr(store, state_attr, key)

    def apply_cast(assets):
        # Keep a rollback-aware tuple of exactly the actors shown at this reading unit.
        store = renpy.store
        active = current_speaker_portrait(assets)
        resources = (assets or {}).get("cast")
        if resources is None:
            resources = [active] if active else []
        speaker_id = (assets or {}).get("speakerId") or (active or {}).get("ownerId")
        previous = store.inkscene_live_cast
        # A rolling lookback can return the same speakers in reverse order.
        # Keep existing slots and use the incoming order only for new arrivals.
        incoming = {r["ownerId"]: r for r in resources[:3]}
        slots = [incoming.pop(actor[0], None) for actor in previous[:len(incoming)]]
        arrivals = iter(incoming.values())
        resources = [actor or next(arrivals) for actor in slots] + list(arrivals)
        desired = tuple((r["ownerId"], r["file"], r["ownerId"] == speaker_id) for r in resources[:3])
        if previous == desired:
            return
        layer = layers["portrait"]
        prior = dict(zip((a[0] for a in previous), store.inkscene_live_sides))
        available = [0.19, 0.81, 0.5] if len(desired) == 3 else [0.26, 0.74]
        sides = [None] * len(desired)
        for i, actor in enumerate(desired):
            side = prior.get(actor[0])
            if side is not None and side != 0.5:
                slot = min(available, key=lambda x: abs(x - side))
                sides[i] = slot
                available.remove(slot)
        for i, side in enumerate(sides):
            if side is None:
                sides[i] = available.pop(0)
        store.inkscene_live_sides = tuple(sides)
        store.inkscene_live_portrait = None
        mix("portrait", 0.24)
        for i in range(max(len(previous), len(desired))):
            tag = "inkscene_portrait_" + str(i)
            if i >= len(desired):
                renpy.hide(tag, layer=layer)
                continue
            _, file, speaking = desired[i]
            image = show_asset(resources[i], "portrait")
            if not image:
                renpy.hide(tag, layer=layer)
                continue
            x = sides[i]
            if speaking:
                store.inkscene_live_portrait = (file, None)
            else:
                image = store.Transform(image, matrixcolor=store.BrightnessMatrix(-0.20))
            renpy.show(tag, what=image, at_list=[store.inkscene_live_position(x, len(desired) == 3)], layer=layer, zorder=2 if speaking else 1)
        store.inkscene_live_cast = desired

    def text_role():
        ordinal = getattr(renpy.store, "inkscene_position", -1)
        assets = cache.get(ordinal)
        applied = renpy.store.inkscene_live_text_role
        if applied and applied[0] == ordinal and applied_unit == (ordinal, True):
            return (applied[1], applied[2])
        return (assets.get("speaker"), "mixed" if assets.get("mixed") else assets.get("segmentKind", "narration")) if assets else (None, "narration")

    def portrait_state(assets):
        if not assets:
            return None
        portrait = current_speaker_portrait(assets)
        return (assets["unit"], assets.get("speaker"), "mixed" if assets.get("mixed") else assets["segmentKind"], portrait["file"] if portrait else None, tuple((r["ownerId"], r["file"]) for r in assets.get("cast") or []))

    def current_speaker_portrait(assets):
        if assets and (assets.get("segmentKind") == "dialogue" or assets.get("mixed")) and assets.get("speaker"):
            return assets.get("portrait")
        return None

    def apply_cg(assets):
        store = renpy.store
        assets = assets or {}
        apply_foreground("cg", assets.get("cg"), assets.get("cgPresentation") or "full", assets.get("cgKind"), assets.get("cgCamera"))
        scope = assets.get("cgScope")
        store.inkscene_live_cg_range = (scope["startIdx"], scope["endIdx"]) if scope and assets.get("cg") else None

    def needs_scene_withdrawal(assets):
        return assets.get("sceneAssetReviewRequired") and applied_visual_revision != assets.get("revision")

    def pending_visual_update(ordinal, assets):
        return assets is not None and applied_unit is not None and applied_unit[0] == ordinal and (
            applied_unit == (ordinal, False) or needs_scene_withdrawal(assets) or
            portrait_state(assets) != applied_portrait_state or background_state(assets) != applied_background_state)

    def apply_assets(hold_on_forward_gap=False):
        global applied_unit, applied_visual_revision, applied_portrait_state, applied_background_state
        ordinal = renpy.store.inkscene_position
        if not 0 <= ordinal < len(units):
            return
        assets = cache.get(ordinal)
        # Keep the current scenery while a forward skip outruns the bridge cache.
        # A rewind, load, or withdrawn revision still resolves the target itself.
        holding = (hold_on_forward_gap and not assets and applied_unit and ordinal > applied_unit[0]
            and renpy.store.inkscene_live_backdrop
            and renpy.store.inkscene_live_backdrop[2] <= units[ordinal]["paragraphIndex"] < renpy.store.inkscene_live_backdrop[3]
            and renpy.showing("inkscene_background", layer=layers["background"]))
        applied_unit = (ordinal, bool(assets))
        if not holding:
            applied_visual_revision = assets.get("revision") if assets else None
        applied_portrait_state = portrait_state(assets)
        applied_background_state = background_state(assets)
        paragraph_index = units[ordinal]["paragraphIndex"]
        if not holding:
            apply_background(assets)
        apply_cg(assets)
        if not holding:
            apply_cast(assets)
        if assets:
            location = effective_location(assets)
            role = "mixed" if assets.get("mixed") else assets.get("segmentKind", "narration")
            if assets.get("segmentFallback"):
                renpy.log("2VN: invalid presentation annotation at paragraph %d; using source narration" % paragraph_index)
            renpy.store.inkscene_live_location = location
            renpy.store.inkscene_live_text_role = (ordinal, assets.get("speaker"), role)
        else:
            renpy.store.inkscene_live_text_role = (ordinal, None, "narration")

    def ensure_bridge():
        global started, units, identity, highest, completed
        if not started:
            manifest = read_json("source_manifest.json", 128 * 1024 * 1024) or {}
            units = manifest.get("units", [])
            identity = (manifest.get("projectId"), manifest.get("sourceSha256"))
            prepare_navigation(manifest)
            config = read_json("inkscene-live-session.json") or {}
            saved = config.get("furthestOrdinal", -1)
            if (config.get("projectId"), config.get("sourceSha256")) == identity and isinstance(saved, int) and 0 <= saved < len(units):
                highest = saved
                completed = config.get('completed') is True
            started = True
            threading.Thread(target=poll, name="2VN Bridge", daemon=True).start()

    def requested_slot():
        slot = (read_json("inkscene-live-session.json") or {}).get("loadSlot")
        if isinstance(slot, str) and re.fullmatch(r"(?:auto|quick|[1-9][0-9]*)-[1-9][0-9]*", slot):
            return slot

    def wait_for_host():
        host = renpy.store.inkscene_host
        if not host.enabled or host.visible:
            return True
        if host.start_frame is None:
            host.start_frame = renpy.display.interface.frame_time

    def slot_metadata(data):
        ordinal = current[0]
        if 0 <= ordinal < len(units):
            u = units[ordinal]
            data["inkscene"] = {"start":u["sourceStart"], "end":u["sourceEnd"], "paragraph":u["paragraphIndex"]}
            percent = min(99, u["sourceStart"] * 100 // max(1, len(source_bytes) // 2))
            data["_save_name"] = "第 %d 段 · %d%%" % (1 + u["paragraphIndex"], percent)

    def on_interact():
        global current, next_kind, highest, completed, load_anchor
        ordinal = getattr(renpy.store, "inkscene_position", -1)
        if ordinal < 0 or renpy.store.main_menu or renpy.context()._menu:
            return
        ensure_bridge()
        load_anchor = None
        completed = ordinal == len(units) - 1 or (completed and next_kind != "load")
        highest = max(highest, ordinal)
        kind = next_kind or ("resume" if current[0] < 0 else "rollback" if ordinal < current[0] else "advance")
        if ordinal != current[0] or next_kind:
            next_kind = None
            current = (ordinal, kind)
            pending_pages.append(ordinal)
            apply_assets(hold_on_forward_gap=kind == "advance")
        else:
            apply_current_visual_update(ordinal, redraw=False)

    def apply_current_visual_update(ordinal, redraw=True):
        global applied_visual_revision, applied_portrait_state, applied_background_state
        store = renpy.store
        if (current[0] != ordinal or getattr(store, "inkscene_position", -1) != ordinal or
                store.main_menu or renpy.context()._menu):
            return
        snapshot = cache.get(ordinal)
        if snapshot and store.inkscene_host.enabled and store.inkscene_host.start_frame is None:
            store.inkscene_host.start_frame = renpy.display.interface.frame_time
            renpy.restart_interaction()
        if not pending_visual_update(ordinal, snapshot):
            return
        location = effective_location(snapshot)
        if (applied_unit == (ordinal, False) or needs_scene_withdrawal(snapshot) or
                (location != store.inkscene_live_location and
                    "intentional_blank" in (location, store.inkscene_live_location))):
            apply_assets()
        else:
            if background_state(snapshot) != applied_background_state:
                applied_background_state = background_state(snapshot)
                apply_background(snapshot)
                apply_cg(snapshot)
            applied_portrait_state = portrait_state(snapshot)
            applied_visual_revision = snapshot.get("revision")
            _, speaker, role, _, _ = applied_portrait_state
            apply_cast(snapshot)
            store.inkscene_live_location = location
            store.inkscene_live_text_role = (ordinal, speaker, role)
        if redraw:
            renpy.restart_interaction()

    def load_requested():
        global load_anchor
        slot = requested_slot()
        if not slot or not renpy.can_load(slot):
            return
        info = (renpy.slot_json(slot) or {}).get("inkscene")
        if isinstance(info, builtins.dict):
            load_anchor = next((i for i, u in enumerate(units) if u["sourceStart"] == info.get("start")
                                and u["sourceEnd"] == info.get("end")), None)
        else:
            # Original live-v6 slots predate both the JSON metadata and the soft
            # boundary. Only the engine may open their signed store, on selection.
            data = renpy.get_save_data(slot)
            if not data:
                return
            pos = data.get("inkscene_position")
            if type(pos) is int and 0 <= pos < len(units):
                load_anchor = pos
        renpy.load(slot)

    def bookmark_boundary(label, abnormal):
        if label == "start":
            # The dynamic entry jump must not share a rollback record with the
            # first say. A soft boundary does not add a back-button step.
            renpy.checkpoint(hard=False)
            if next_kind == "load" and load_anchor is not None:
                renpy.jump(units[load_anchor]["label"])

    def before_slot_load():
        # Ren'Py normally replays statements since the last checkpoint. On the
        # first page that can re-run label start with today's bookmark instead
        # of the saved ordinal. Resume at the saved say statement for this load.
        renpy.session["_greedy_rollback"] = False

    def loaded():
        global next_kind
        next_kind = "load"

    def command(kind):
        global bookmark_ready
        if kind == "mounted":
            bookmark_ready = True
        pending.append(kind)

    def refresh():
        command("refresh")
        apply_assets()
        renpy.restart_interaction()

    def leave():
        global close_requested
        if close_requested:
            return
        close_requested = True
        command("return")
        renpy.timeout(0.5)
        renpy.restart_interaction()

    def finish():
        done.set()
        save_position(final=True)

    def status_label():
        assets, status, online = latest
        if not online:
            return "2VN 已断开 · 可继续阅读"
        if status["plan"] == "paused":
            return "画面生成已暂停"
        if status["plan"] == "draft" and status["task"] in ("", "空闲"):
            return "等待 2VN 审核"
        if status["task"] and status["task"] != "空闲":
            return status["task"]
        return "已生成 %s · 失败 %s" % (status["succeeded"], status["failed"])

    def display_status(assets, slot, shown, label):
        resource = assets.get(slot)
        if not resource:
            return assets.get(slot + "Diagnostic")
        if shown and shown[0] == resource.get("file") and (slot == "portrait" or renpy.showing("inkscene_" + slot, layer=layers[slot])):
            return label + "已显示"
        return label + "已同步，尚未显示"

init python:
    def inkscene_reading_text(what):
        value = (inkscene_live.cache.get(inkscene_position) or {}).get("displayText")
        if value is None:
            return what
        return value.replace("{", "{{").replace("[", "[[").replace("〖", "〖〖")

    def inkscene_presentation_hook(kind, name):
        speaker, role = inkscene_live.text_role()
        if role == "dialogue":
            return (role, speaker) if speaker else ("unknown", "未知说话人")
        if role == "mixed":
            return ("mixed", "对白 · " + speaker) if speaker else ("narration", None)
        if role == "inner_monologue":
            return (role, speaker or "内心")
        if inkscene_position in inkscene_live.title_pages:
            return ("chapter", None)
        return (kind or "narration", name)

    for layer in ("inkscene_live_background", "inkscene_live_effects", "inkscene_live_characters", "inkscene_live_cg"):
        config.layers.insert(config.layers.index("screens"), layer)
    config.start_interact_callbacks.append(inkscene_live.on_interact)
    config.label_callbacks.append(inkscene_live.bookmark_boundary)
    config.before_load_callbacks.append(inkscene_live.before_slot_load)
    config.after_load_callbacks.append(inkscene_live.loaded)
    config.save_json_callbacks.append(inkscene_live.slot_metadata)
    config.quit_callbacks.append(inkscene_live.finish)
    config.file_open_callback = inkscene_live.open_cache
    config.loadable_callback = lambda name: inkscene_live.safe_path(name) is not None
    config.overlay_screens.append("inkscene_live_status")

screen inkscene_live_status():
    zorder 50
    if inkscene_host.enabled:
        key "K_F11" action Function(inkscene_live.command, "fullscreen")
        if not renpy.context()._menu:
            key "K_ESCAPE" action If((inkscene_live.latest[1] or {}).get("fullscreen"), Function(inkscene_live.command, "fullscreen"), Function(inkscene_live.leave))
    if not main_menu and inkscene_position >= 0 and not renpy.context()._menu:
        key "rollback" action Function(inkscene_live.seek, inkscene_position - 1)
        if inkscene_live.close_requested:
            timer 0.7 action Quit(confirm=False)

screen inkscene_generation():
    modal True
    zorder 151
    default shot_expanded = False
    $ dismiss_panel = Hide("inkscene_generation")
    key "game_menu" action dismiss_panel
    key "K_ESCAPE" action dismiss_panel
    on "hide" action Function(inkscene_live.request_diagnostic, False, _update_screens=False)
    $ assets = inkscene_live.cache.get(inkscene_position) or {}
    $ background = assets.get("backgroundPresentation") or {}
    use ink_modal("画面生成", 620, 540, dismiss_panel):
        vbox:
            spacing 15
            viewport:
                xysize (556,276)
                mousewheel True
                draggable True
                scrollbars "vertical"
                vbox:
                    spacing 12
                    xsize 522
                    text inkscene_live.status_label() properties inkscene_type(23, 600) color "#b9eedc" substitute False
                    if not assets:
                        text "正在同步当前画面" style "ink_note"
                    for message in [background.get("label"), background.get("diagnostic"), inkscene_live.display_status(assets, "portrait", inkscene_live_portrait, "立绘"), inkscene_live.display_status(assets,"cg",inkscene_live_cg,"特写")]:
                        if message:
                            text message style "ink_note" substitute False
                    if config.developer:
                        textbutton "镜头诊断" style "inkscene_control" action [Function(inkscene_live.request_diagnostic, not shot_expanded), ToggleScreenVariable("shot_expanded")]
                        $ diagnostic = inkscene_live.current_diagnostic(inkscene_position)
                        if shot_expanded and diagnostic:
                            text repr(diagnostic) style "ink_note" size 15 substitute False
            add Solid("#ffffff20") xysize (556,1)
            hbox:
                spacing 12
                textbutton "刷新画面" style "inkscene_control" action Function(inkscene_live.refresh)
                textbutton "暂停生成" style "inkscene_control" action Function(inkscene_live.command, "pause")
                textbutton "继续生成" style "inkscene_control" action Function(inkscene_live.command, "continue")
            hbox:
                spacing 12
                textbutton "审核提案" style "inkscene_control" action [Hide("inkscene_generation"),Function(inkscene_live.command, "review")]
                textbutton "返回 2VN" style "inkscene_control" action [Hide("inkscene_generation"),Function(inkscene_live.leave)]

# Load before entering label start, so no placeholder page is recorded as read.
# Keep the native trust prompt visible and let Ren'Py handle signatures and rollback.
label splashscreen:
    if inkscene_live.requested_slot():
        $ inkscene_live.ensure_bridge()
        call screen inkscene_slot_start
        $ inkscene_live.load_requested()
        call screen inkscene_slot_start(failed=True)
        $ renpy.quit()
    return

screen inkscene_slot_start(failed=False):
    add Solid("#0b191b")
    vbox:
        align (0.5, 0.5)
        spacing 28
        if failed:
            text "未能读取此存档，原进度已保留。" color "#eaf6f4"
            textbutton "返回作品库" xalign .5 action Return()
        else:
            text "正在读取存档…" color "#eaf6f4"
            timer .1 repeat True action Function(inkscene_live.wait_for_host)

