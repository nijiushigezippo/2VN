// End-to-end test in a disposable book. Only the test profile gets a driver screen.
const fs = require("fs"), path = require("path"), assert = require("node:assert/strict"), { _electron } = require("@playwright/test");
const root = path.resolve(__dirname, '..');
fs.mkdirSync(path.join(root, '.task'), { recursive: true });
const dir = fs.mkdtempSync(path.join(root, '.task', 'backread-'));
const wait = ms => new Promise(r => setTimeout(r, ms));
function read(file) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return null;
    }
}
async function until(desc, check) {
    for (let k = 0; k < 180; k++) {
        const result = check();
        if (result) return result;
        await wait(150);
    }
    throw Error(desc);
}
const mod = path.join(dir, "fixtures.cjs");
require("esbuild").buildSync({ entryPoints: ["src/shared/project-utils.ts"], bundle: true, platform: "node", outfile: mod });
const book = require(mod).createProject("第一章 清晨\n窗台落了一片叶子。🍂[证词] {小记}\n门外传来脚步。\n第二章 夜晚\n街角亮起了灯。\n他抬头看星星。\n故事还在继续。\n" + Array.from({ length: 905 }, (_, i) => String(i).padStart(3, "0") + "晨光中，树梢上的雨滴闪闪发亮。".repeat(5)).join("\r\n"), "回看验证");
book.readingMode = "text";
const probe = `
init python in test_inspect:
    _constant = True
    seen = 0
    def poll():
        global seen
        s = renpy.store
        client = s.inkscene_live
        pos = s.inkscene_position
        if pos < 0 or pos >= len(client.units):
            return
        item = client.read_json("inspect-command.json") or {}
        menu = bool(renpy.get_screen("history"))
        client.write_json("inspect-report.json", dict(
            fullscreen=s.inkscene_ui.status().get("fullscreen",False),
            embedded_height=(s.inkscene_host.last[2] if getattr(s, "inkscene_host", None) and s.inkscene_host.enabled else None),
            pid=client.os.getpid(), pos=pos, prior=s.inkscene_previous()[0], high=client.highest,
            menu=menu, start=renpy.get_screen_variable("start", screen="history") if menu else None, seen=seen))
        if item.get("seq", 0) <= seen:
            return
        action = item["command"]
        if action.startswith("nav_") and not menu and not s.inkscene_ui.visible:
            s.inkscene_ui.wake()
            renpy.restart_interaction()
            return
        if action == "nav_furthest" and not renpy.get_screen("inkscene_more"):
            renpy.run(renpy.get_displayable("quick_menu","nav_more",base=True).action)
            return
        seen = item["seq"]
        if action.startswith("nav_"):
            widget = renpy.get_displayable("history" if renpy.get_screen("history") else "inkscene_more" if action=="nav_furthest" else "quick_menu", action, base=True)
            renpy.run(widget.action)
        elif action == "far":
            client.seek(510)
        elif action == "reading":
            renpy.screenshot(client.filename("reading.png"))
        elif action == "capture":
            renpy.screenshot(client.filename("menu.png"))
        else:
            renpy.queue_event(action)

init python:
    config.always_shown_screens.append("test_inspect_status")
screen test_inspect_status():
    zorder 200
    timer 0.15 repeat True action Function(test_inspect.poll, _update_screens=False)
`;
(async () => {
    console.log(dir);
    const launch = exe => _electron.launch({
        executablePath: exe ? path.resolve(exe) : require("electron"),
        args: exe ? [] : [root],
        cwd: root,
        env: { ...process.env, INKSCENE_TEST_USER_DATA: dir, APPDATA: dir, LOCALAPPDATA: dir }
    });
    const [, , exe, oldExe] = process.argv;
    let app = await launch(oldExe || exe);
    const original=app;
    let page = await app.firstWindow();
    let sid, game, pid, seq = 0;
    const start = async () => {
        const embedded = process.env.INKSCENE_TEST_EMBED === '1' && process.platform === 'win32' && (!oldExe || app !== original);
        const r = await page.evaluate(([p,host]) => {
            window.readerEvents=[];
            window.inkscene.onLiveReaderEvent(evt=>window.readerEvents.push(evt));
            return window.inkscene.liveReaderStart(p,false,host);
        }, [book,embedded]);
        assert.ok(r.ok, r.error);
        sid = r.data.sessionId;
        const runtime = path.join(dir, "runtime-reader"), last = await until("manifest", () => read(path.join(runtime, "last-reader.json")));
        game = path.join(runtime, last.projectKey, last.scriptVersion + "-" + last.source);
        const beat = await until("new heartbeat", () => { const b = read(path.join(game, "inkscene-reader-heartbeat.json")); return b?.sessionId && b.pid !== pid && b; });
        if (embedded) {
            assert.ok(r.data.embedded);
            await page.waitForFunction(id=>window.readerEvents.some(e=>e.sessionId===id && e.kind==='mounted'),sid,{timeout:12000});
            assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMinimized()),false);
        }
        pid = beat.pid;
        console.log("start", pid, beat.ordinal);
    };
    const stop = async () => {
        if (!sid) return;
        await page.evaluate(id => window.inkscene.liveReaderStop(id), sid);
        sid = null;
        await wait(500);
    };
    const report = () => read(path.join(game, 'inspect-report.json'));
    const state = () => until("new report", () => {
        const r = report();
        return r?.pid === pid && r.seen === seq && r;
    });
    const cmd = async command => {
        fs.writeFileSync(path.join(game, 'inspect-command.json'), JSON.stringify({ command, seq: ++seq }));
        await wait(680);
        const data = await state();
        console.log(command, data.pos, data.high, data.start);
        return data;
    };
    try {
        // Optionally create an old live-v6 workspace to exercise the adapter upgrade.
        await start();
        await stop();
        if (oldExe) {
            await app.close();
            await wait(1000);
            app = await launch(exe);
            page = await app.firstWindow();
        }
        fs.writeFileSync(path.join(game, "game", "inspect_test.rpy"), probe);
        await start();
        const first=await state();
        if (process.env.INKSCENE_TEST_EMBED === '1' && process.platform==='win32') {
            assert.equal(first.embedded_height,0);
            await page.evaluate(id=>window.inkscene.liveFullscreen(id),sid);
            await until('host fills screen',()=>report()?.fullscreen && report()?.embedded_height===0);
            await page.evaluate(id=>window.inkscene.liveFullscreen(id),sid);
            await until('host back in frame',()=>report()?.fullscreen===false && report()?.embedded_height===first.embedded_height);
            console.log('PASS native fullscreen geometry');
        }
        for (let i = 0; i < 4; i++)
            await cmd('dismiss');
        const before = report();
        assert.equal(before.pos, 4);
        await wait(900);
        await stop();
        fs.writeFileSync(path.join(game, 'inspect-command.json'), '{}');
        seq = 0;
        await start();
        const after = await state();
        assert.equal(after.pos, before.pos);
        assert.deepEqual(after.prior, ["第二章 夜晚"]);
        const back = await cmd("rollback");
        assert.equal(back.pos, 3);
        assert.equal(back.high, 4);
        assert.deepEqual(back.prior, []);
        const firstChapter = await cmd("nav_back");
        assert.equal(firstChapter.pos, 2);
        assert.ok(firstChapter.prior[0].includes("🍂[证词]"));
        assert.equal((await cmd("rollback")).pos, 1);
        assert.equal((await cmd("rollback")).pos, 0);
        assert.equal((await cmd("rollback")).pos, 0);
        assert.equal((await cmd("dismiss")).pos, 1);
        await wait(750);
        const beat = () => read(path.join(game, 'inkscene-reader-heartbeat.json'));
        assert.equal(beat().furthestOrdinal, 4);
        await stop();
        fs.writeFileSync(path.join(game, 'inspect-command.json'), '{}');
        seq = 0;
        await start();
        const reopened = await state();
        assert.equal(reopened.pos, 1);
        assert.equal(reopened.high, 4);
        await wait(1100);
        await cmd('reading');
        assert.equal((await cmd('nav_furthest')).pos, 4);
        assert.equal((await cmd('nav_history')).menu, true);
        assert.equal((await cmd('capture')).menu, true);
        assert.ok(fs.existsSync(path.join(game, 'menu.png')));
        assert.equal((await cmd('nav_row_0')).pos, 0);
        assert.equal((await cmd('nav_directory')).menu, true);
        assert.equal((await cmd('nav_row_1')).pos, 3);
        assert.equal((await cmd('far')).pos, 510);
        assert.equal((await cmd('nav_history')).start, 504);
        assert.equal((await cmd('nav_prev')).start, 492);
        assert.equal((await cmd('nav_next')).start, 504);
        assert.equal((await cmd('nav_row_505')).pos, 505);
        assert.equal((await cmd('nav_furthest')).pos, 510);
        const displayed=await page.evaluate(()=>window.readerEvents.flatMap(event=>event.progress?.displayed ?? []));
        const pages=read(path.join(game,'source_manifest.json')).units;
        for(const index of [0,3,4,505,510]) assert.ok(displayed.some(p=>p.sourceStart===pages[index].sourceStart &&
          p.sourceEnd===pages[index].sourceEnd),'visited page '+index);
        assert.equal(displayed.some(p=>p.sourceStart===pages[100].sourceStart),false,'unvisited chapter gap');
        console.log('PASS visited page reporting and skipped chapter gap');
        assert.equal(fs.existsSync(path.join(game, 'traceback.txt')), false);
        console.log('PASS');
    }
    finally {
        await stop();
        await app.close();
    }
})().catch(err => { console.error(err); process.exitCode = 1; });
