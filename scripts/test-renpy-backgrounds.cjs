const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { crc32, deflateSync } = require('node:zlib');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const runFile = promisify(execFile);
const source = [
  '2007年1月19日，下雪了。',
  '她走进林宅书房，窗边有一张宽大的木桌。',
  '张三轻声说：“请等一下。”他抬起手。“好。”李四答道。张三说：“往前。”李四说：“慢点。”张三说：“左转。”李四说：“等等。”张三说：“就在这儿。”李四说：“看到了。”张三说：“走吧。”李四说：“到了。”',
  '她离开书房，走进陌生的石桥地下室。',
  '一只雪人立在地下室中央。',
  '她停下脚步。',
  '灯熄灭了。四周漆黑一片，什么也看不见。',
  '她屏住呼吸。',
  '灯重新亮了。她站在原地。',
  '她等到脚步声过去。',
  '雪停了。',
  '远处忽然传来钟声。' + '长街上空无一人。'.repeat(10),
  '在宿舍里，张三悲痛欲绝的说：我们分手吧。',
  '尾声。'
].join('\n\n');

function swatch(rgb, actor) {
  const chunk = (name, data) => {
    const bytes = Buffer.concat([Buffer.from(name), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE(crc32(bytes));
    return Buffer.concat([length, bytes, checksum]);
  };
  // Same shoulder width but different aspect ratios and asymmetric transparent margins.
  const header = Buffer.from('00000001000000010806000000', 'hex');
  let pixels = Buffer.from([0, ...rgb, 255]);
  if (actor) {
    const height = actor === 'actor-0' ? 240 : 103;
    const stride = 160 * 4 + 1;
    header.writeUInt32BE(160);
    header.writeUInt32BE(height + 70, 4);
    pixels = Buffer.alloc(stride * (height + 70));
    for (let y = 0; y < height; y++) {
      for (let x = -40; x < 40; x++) {
        const head = (x / 17) ** 2 + ((y - 22) / 22) ** 2 <= 1;
        const neck = Math.abs(x) < 10 && y >= 38;
        if (head || neck || y > 45 + (x / 12) ** 2) pixels.set([...rgb, 255], (y + 13) * stride + 1 + (x + 58) * 4);
      }
    }
  }
  return 'data:image/png;base64,' + Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))
  ]).toString('base64');
}

function fixture(api) {
  const project = api.createProject(source, '背景连续性实机测试');
  project.visualStyle.status = 'approved';
  const image = (id, rgb) => ({ dataUrl: swatch(rgb, id.startsWith('actor-') ? id : null), meta: {
    id, kind: 'base', status: 'approved', styleVersion: 0, designVersion: 0, promptVersion: 0,
    baseId: null, referenceId: null, approvalMode: 'manual'
  } });
  project.scenes = [{ id: 'scene-0', type: 'background', location: '林宅书房',
    paragraphStartIdx: 1, paragraphEndIdx: 2, promptStatus: 'approved',
    evidenceRefs: [{ paragraphId: 'p-1', quote: '林宅书房，窗边有一张宽大的木桌。' }],
    image: image('study-approved', [52, 75, 58])
  }, { id: 'scene-1', type: 'background', location: '石桥地下室',
    paragraphStartIdx: 3, paragraphEndIdx: 9, promptStatus: 'approved',
    transitionEvidence: { paragraphId: 'p-3', quote: '走进陌生的石桥地下室。' },
    evidenceRefs: [{ paragraphId: 'p-3', quote: '走进陌生的石桥地下室。' },
      { paragraphId: 'p-4', quote: '一只雪人立在地下室中央。' }],
    image: image('basement-approved', [82, 57, 61])
  }];
  project.scenes.push({ id:'scene-2', type:'illustration', closeup:true, cgPresentation:'closeup',
    closeupBeat:{kind:'surveillance',origin:'director',score:90,reviewed:true}, narrativeFrame:'current',
    paragraphStartIdx:5,paragraphEndIdx:6,promptStatus:'approved',prompt:'近景，脚步停止。',
    evidenceRefs:[{paragraphId:'p-5',quote:'她停下脚步。'}], image:image('detail-test',[45,80,105]) });
  project.analysisHistory = [{ timestamp: '2026-11-19T01:00:00.000Z', chunkStartIdx: 2, chunkEndIdx: 3,
    success: true, errorMessage: null, sceneDisposition: 'unknown' }];
  project.characters = [{ id: 'char-zhang', name: '张三' }, { id: 'char-li', name: '李四' }];
  project.characters.forEach((actor, i) => {
    actor.visualDesign = { status: 'approved', version: 0 };
    actor.basePortrait = image('actor-' + i, i ? [84, 108, 133] : [142, 86, 84]);
  });
  const validated = api.validateProject(project);
  const paragraph = validated.novel.paragraphs[2];
  // Explicitly annotate the ten turns so speaker inference cannot mask a staging regression.
  let turn = 0;
  const segments = Array.from(paragraph.text.matchAll(/“[^”]+”|[^“]+/gu), match => {
    const actor = match[0].startsWith('“') ? validated.characters[turn++ % 2] : null;
    return { start: match.index, end: match.index + match[0].length, type: actor ? 'dialogue' : 'narration',
      speakerId: actor?.id ?? null, speakerName: actor?.name ?? null, emotion: null, action: null };
  });
  assert.equal(turn, 10);
  project.dialogueLines = [{ paragraphId: paragraph.id, speakerId: null, speakerName: null, emotion: null, segments }];
  const mixed = validated.novel.paragraphs[12];
  const cut = mixed.text.indexOf('我们');
  const voice = validated.characters[0];
  project.dialogueLines.push({paragraphId:mixed.id,speakerId:null,speakerName:null,isNarration:true,emotion:null,segments:[
    {type:'narration',start:0,end:cut,speakerId:null,speakerName:null,emotion:null},
    {type:'dialogue',start:cut,end:mixed.text.length,speakerId:voice.id,speakerName:voice.name,emotion:null}
  ]});
  return api.validateProject(project);
}

const standaloneChecks = `testcase standalone_backgrounds:
    # The SDK click driver waits for layer transitions before dispatching input.
    $ persistent.inkscene_motion = "off"
    run Start()
    assert "2007年1月19日，下雪了。" timeout 10.0
    assert eval (inkscene_background_pending and inkscene_weather_active is None)
    $ renpy.screenshot(renpy.config.basedir + "/01-snow.png")
    pause 0.5
    click pos (754, 674)
    assert screen "inkscene_options"
    pause 0.3
    $ renpy.screenshot(renpy.config.basedir + "/01-options.png")
    assert eval (persistent.inkscene_font == "serif" and inkscene_serif())
    assert eval ("weight" in renpy.text.font.variable_font_info("NotoSerifSC-VF.ttf").axis)
    click "黑体" raw
    assert eval (not inkscene_serif())
    click "宋体" raw
    click "全文沉浸" raw
    click "大" raw
    click "完成" raw
    assert eval (inkscene_serif() and renpy.get_widget("say", "what").style.axis == {"weight": 500})
    run SetField(persistent, "inkscene_motion", "soft")
    assert eval (persistent.inkscene_size == 33 and persistent.inkscene_mode == "nvl")
    run FileSave("snow", confirm=False, slot=True)
    advance until "窗边有一张宽大的木桌。" timeout 12.0
    assert eval (inkscene_background_pending and inkscene_weather_active == "snow")
    pause 0.45
    $ renpy.screenshot(renpy.config.basedir + "/01-flow.png")
    run Show("inkscene_options")
    run SetField(persistent, "inkscene_mode", "smart")
    run SetField(persistent, "inkscene_size", 29)
    run Hide("inkscene_options")
    advance until "请等一下。" timeout 12.0
    assert eval not inkscene_background_pending
    assert eval (renpy.get_widget("say", "who") is not None and "张三" in renpy.get_widget("say", "who").text)
    assert eval (renpy.get_widget("say", "who").style.axis == {"weight": 600})
    pause 0.5
    assert eval (abs(renpy.get_image_bounds(next(iter(renpy.get_showing_tags(layer="inkscene_characters"))), layer="inkscene_characters")[0] + 300 - 333) <= 2)
    $ renpy.screenshot(renpy.config.basedir + "/02-continuous.png")
    advance until "好。" timeout 12.0
    assert eval (renpy.get_widget("say", "who") is not None and "李四" in renpy.get_widget("say", "who").text)
    assert eval (len(renpy.get_showing_tags(layer="inkscene_characters")) == 2)
    pause 0.5
    $ renpy.screenshot(renpy.config.basedir + "/02-pair.png")
    advance until "走吧。" timeout 12.0
    advance until "到了。" timeout 12.0
    advance until "走进陌生的石桥地下室。" timeout 12.0
    assert eval not inkscene_background_pending
    $ renpy.screenshot(renpy.config.basedir + "/03-new-location.png")
    advance until "一只雪人立在地下室中央。" timeout 12.0
    assert eval not inkscene_background_pending
    advance until "她停下脚步。" timeout 12.0
    assert eval not inkscene_background_pending
    $ renpy.screenshot(renpy.config.basedir + "/04-reveal.png")
    run Rollback(force=True)
    assert "一只雪人立在地下室中央。" timeout 12.0
    assert eval not inkscene_background_pending
    run FileLoad("snow", confirm=False, slot=True)
    assert "2007年1月19日，下雪了。" timeout 12.0
    assert eval (inkscene_background_pending and inkscene_weather_active is None)
    $ renpy.screenshot(renpy.config.basedir + "/05-load.png")
    run SetField(persistent, "inkscene_size", 33)
    run SetField(persistent, "inkscene_motion", "off")
    advance until "远处忽然传来钟声" timeout 12.0
    pause 0.3
    $ renpy.screenshot(renpy.config.basedir + "/07-long.png")
    run SetField(persistent, "inkscene_mode", "adv")
    pause 0.3
    $ renpy.screenshot(renpy.config.basedir + "/08-adv.png")
    assert eval (isinstance(renpy.get_screen_variable("top", screen="say"), int))
    assert eval (renpy.get_screen_variable("depth", screen="say") + renpy.get_screen_variable("top", screen="say") <= 636)
    run SetVariable("inkscene_stage", ("inkscene_nvl.png", "right"))
    pause 0.4
    $ renpy.screenshot(renpy.config.basedir + "/09-column.png")
    assert eval (renpy.get_screen_variable("depth", screen="say") + renpy.get_screen_variable("top", screen="say") <= 636)
    run SetField(persistent, "inkscene_font", "sans")
    assert eval (renpy.get_widget("say", "what").style.axis is None)
    pause 0.4
    $ renpy.screenshot(renpy.config.basedir + "/10-sans.png")
    run SetVariable("inkscene_stage", None)
    run SetField(persistent, "inkscene_font", "serif")
    run Jump("qa_typography")
    assert "第六章" timeout 5.0
    assert eval (renpy.get_widget("say", "what").style.axis == {"weight": 700})
    pause 0.3
    $ renpy.screenshot(renpy.config.basedir + "/11-chapter.png")
    advance until "雨声" timeout 5.0
    assert eval (renpy.get_widget("say", "what").style.axis == {"weight": 400})
    pause 0.3
    $ renpy.screenshot(renpy.config.basedir + "/12-thought.png")
    run ShowMenu("history")
    assert screen "history"
    pause 1.0
    $ renpy.screenshot(renpy.config.basedir + "/13-history.png")
    click pos (1109,80)
    assert "雨声" timeout 5.0
    run ShowMenu("save")
    assert screen "save"
    pause 0.5
    $ renpy.screenshot(renpy.config.basedir + "/14-save.png")
    click "读档" raw
    assert screen "load"
    click pos (1109,63)
    assert "雨声" timeout 5.0
    run ShowMenu("preferences")
    assert screen "preferences"
    pause 0.5
    $ renpy.screenshot(renpy.config.basedir + "/15-prefs.png")
    click pos (981,90)
    assert "雨声" timeout 5.0
    run Function(inkscene_ui.wake)
    pause 3.0
    assert eval (not inkscene_ui.visible)
    run Function(inkscene_ui.toggle)
    assert eval (inkscene_ui.pinned and inkscene_ui.visible)
    run Function(inkscene_ui.toggle)
    assert eval (not inkscene_ui.pinned)
    exit

label qa_typography:
    inkscene_narrator "第六章　雾中的灯塔" (show_inkscene_kind="chapter")
    inkscene_thought "雨声似乎停了。✔　✘　낮　繁體與简体。"
    return
`;

const liveChecks = `testcase live_backgrounds:
    run Start()
    assert "2007年1月19日，下雪了。" timeout 10.0
    assert eval (inkscene_live_atmosphere == "neutral" and inkscene_live_backdrop is None) timeout 12.0
    $ renpy.screenshot(renpy.config.basedir + "/01-snow.png")
    run FileSave("snow", confirm=False, slot=True)
    advance until "窗边有一张宽大的木桌。" timeout 12.0
    assert eval (inkscene_live_atmosphere == "snow" and inkscene_live_backdrop is None) timeout 12.0
    advance until "请等一下。" timeout 12.0
    assert eval (inkscene_live_backdrop is not None and inkscene_live_atmosphere is None) timeout 12.0
    run Show("inkscene_generation")
    assert screen "inkscene_generation"
    pause .35
    $ renpy.screenshot(renpy.config.basedir + "/generation.png")
    run renpy.get_displayable("inkscene_generation", "ink_dismiss", base=True).action
    assert eval (not renpy.get_screen("inkscene_generation")) timeout 5.0
    $ study = inkscene_live_backdrop[1]
    assert eval (inkscene_live_backdrop and inkscene_live_backdrop[1] == study) timeout 12.0
    assert eval (inkscene_live.text_role() == ("张三", "dialogue")) timeout 12.0
    pause 0.5
    assert eval (abs(renpy.get_image_bounds("inkscene_portrait_0", layer="inkscene_live_characters")[0] + 300 - 333) <= 2)
    $ renpy.screenshot(renpy.config.basedir + "/02-continuous.png")
    advance until "好。" timeout 12.0
    assert eval (inkscene_live.text_role() == ("李四", "dialogue")) timeout 12.0
    assert eval (len(inkscene_live_cast) == 2) timeout 5.0
    pause 0.5
    $ renpy.screenshot(renpy.config.basedir + "/02-pair.png")
    $ original_slots = tuple(actor[0] for actor in inkscene_live_cast)
    advance until "走吧。" timeout 12.0
    assert eval (inkscene_live.text_role() == ("张三", "dialogue")) timeout 8.0
    assert eval (inkscene_live.applied_unit == (inkscene_position, True)) timeout 5.0
    assert eval (tuple(actor[0] for actor in inkscene_live_cast) == original_slots and [a[0] for a in inkscene_live_cast if a[2]] == ["char-zhang"])
    advance until "到了。" timeout 12.0
    assert eval (inkscene_live.text_role() == ("李四", "dialogue")) timeout 8.0
    assert eval (inkscene_live.applied_unit == (inkscene_position, True)) timeout 5.0
    assert eval (tuple(actor[0] for actor in inkscene_live_cast) == original_slots and [a[0] for a in inkscene_live_cast if a[2]] == ["char-li"])
    advance until "走进陌生的石桥地下室。" timeout 12.0
    assert eval (inkscene_live_backdrop and inkscene_live_backdrop[1] == study) timeout 12.0
    $ renpy.screenshot(renpy.config.basedir + "/03-new-location.png")
    advance until "一只雪人立在地下室中央。" timeout 12.0
    assert eval (inkscene_live_backdrop is None) timeout 12.0
    advance until "她停下脚步。" timeout 12.0
    assert eval (inkscene_live_backdrop is None) timeout 12.0
    assert eval (inkscene_live_cg is not None) timeout 10.0
    assert "查看特写" timeout 5.0
    assert eval (inkscene_stage and inkscene_stage[1] == "left")
    pause 0.7
    assert eval (isinstance(renpy.get_screen_variable("top", screen="say"), int))
    $ renpy.screenshot(renpy.config.basedir + "/cine.png")
    $ detail_position = inkscene_position
    run Show("inkscene_closeup_viewer")
    assert "返回阅读" timeout 5.0
    run Hide("inkscene_closeup_viewer")
    assert eval (inkscene_position == detail_position)
    $ before_publish = inkscene_position
    $ inkscene_live.write_json("test-publish.json", {"publish": True})
    assert eval (inkscene_live_backdrop and inkscene_live_backdrop[1] != study) timeout 15.0
    assert eval (inkscene_position == before_publish)
    assert eval (inkscene_stage and inkscene_stage[1] == "right") timeout 8.0
    $ renpy.screenshot(renpy.config.basedir + "/04-dynamic-reveal.png")
    run Rollback(force=True)
    assert "一只雪人立在地下室中央。" timeout 12.0
    assert eval (inkscene_live_backdrop and inkscene_live_backdrop[1] == study) timeout 12.0
    run FileLoad("snow", confirm=False, slot=True)
    assert "2007年1月19日，下雪了。" timeout 12.0
    assert eval (inkscene_live_atmosphere == "neutral" and inkscene_live_backdrop is None) timeout 12.0
    skip until eval (inkscene_position > 0) timeout 12.0
    run Preference("auto-forward time", 1)
    run Preference("auto-forward", "enable")
    assert "一只雪人立在地下室中央。" timeout 20.0
    run Preference("auto-forward", "disable")
    advance until "她屏住呼吸。" timeout 12.0
    assert eval (inkscene_stage is None)
    assert eval (inkscene_live_atmosphere == "darkness" and inkscene_live_backdrop is None) timeout 12.0
    $ renpy.screenshot(renpy.config.basedir + "/06-darkness.png")
    advance until "我们分手吧。" timeout 15.0
    assert eval (inkscene_live.text_role() == ("张三", "mixed")) timeout 10.0
    assert eval (inkscene_live_portrait and inkscene_live_cast[0][0] == "char-zhang") timeout 10.0
    pause 0.6
    $ renpy.screenshot(renpy.config.basedir + "/09-mixed.png")
    assert eval (renpy.get_widget("say", "what").style.font == "inkscene_serif")
    run ShowMenu("history")
    assert screen "history"
    pause 0.6
    $ renpy.screenshot(renpy.config.basedir + "/history.png")
    click "章节目录" raw
    pause 0.4
    $ renpy.screenshot(renpy.config.basedir + "/directory.png")
    click pos (1128, 61)
    assert "我们分手吧。" timeout 5.0
    exit
`;

async function main() {
  const base = path.join(root, '.task', 'visual-shot-v027');
  const recoveryFile = process.argv[2];
  await fs.mkdir(base, { recursive: true });
  const work = await fs.mkdtemp(path.join(base, 'native-'));
  console.log('Native artifacts:', work);
  const bundled = path.join(work, 'harness.cjs');
  esbuild.buildSync({
    stdin: { resolveDir: root, contents: `
      export { createProject, validateProject } from './src/shared/project-utils';
      export { buildParagraphAnchorCandidates, compileDialogueAnchors } from './src/shared/dialogue-anchors';
      export { createRenpyStory } from './src/main/renpy/story';
      export { createLiveStory, LIVE_SCRIPT_VERSION } from './src/main/renpy/live-story';
      export { renderRenpyFiles } from './src/main/renpy/script';
      export { LiveBridge } from './src/main/renpy/live-bridge';
      export { LiveAssetCache } from './src/main/renpy/live-assets';
      export { applyAssetVisualFactsReview, resolveBackgroundPresentation } from './src/shared/background-presentation';
      export { resolveVisualPresentation } from './src/shared/visual-shot-resolver';
      export { writeFiles, configureTemplate } from './src/main/renpy/jobs';
      export { detectRenpySdk, generateRenpyTemplate, generateRenpyGuiImages, lintRenpyProject } from './src/main/renpy/sdk';
      export { atmosphereFiles } from './src/atmosphere/media';
      export { default as liveClient } from './src/main/renpy/live-client.rpy?raw';
      export { default as hostAdapter } from './src/main/renpy/live-host.rpy?raw';
      export { default as navigation } from './src/main/renpy/live-navigation.rpy?raw';
    ` }, bundle: true, platform: 'node', format: 'cjs', outfile: bundled,
    loader: { '.rpy': 'text', '.png': 'dataurl' }
  });
  const api = require(bundled);
  const sdk = await api.detectRenpySdk(path.join(root, '.runtime', 'renpy-sdk'));
  assert.match(sdk.version, /8\.6\.1/);
  const profile = path.join(work, 'profile');
  await fs.mkdir(profile);
  const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile, RENPY_LOG_TO_STDOUT: '1' };
  const original = recoveryFile ? api.validateProject(JSON.parse(await fs.readFile(recoveryFile, 'utf8'))) : null;
  const observed = original?.scenes.find(scene => scene.evidenceRefs.some(ref =>
    ref.paragraphId === 'p-2' && ref.quote.includes('宿舍楼下') && ref.quote.includes('雪人')) && scene.image?.meta?.status === 'approved');
  if (original) assert.ok(observed, 'Expected the reviewed production dormitory PNG.');
  // QA-only copy. The operator visually checked this whole PNG against these two refs.
  const project = original ? api.applyAssetVisualFactsReview(original, observed.id, observed.image.meta.id,
    observed.evidenceRefs.filter(ref => ref.paragraphId === 'p-1' || ref.paragraphId === 'p-2')
      .map(ref => ({ description: ref.paragraphId === 'p-1' ? '积雪和飘雪' : '宿舍楼外与普通雪人',
        evidenceParagraphIds: [ref.paragraphId], evidenceRefs: [ref] }))) : fixture(api);

  function realChecks(nativeLive) {
    const utterances = nativeLive
      ? live.units.map(unit => project.novel.fullText.slice(unit.sourceStart, unit.sourceEnd))
      : story.events.filter(event => 'text' in event).map(event => event.text);
    const from = utterances.findIndex(text => text.includes('梦游的习惯'));
    const target = utterances.findIndex(text => text.includes('警方经过勘察发现'));
    assert.ok(target >= 0 && from > target + 1);
    const restored = nativeLive ? 'inkscene_live_backdrop is not None' : 'not inkscene_background_pending';
    return `testcase production_shot_timeline:
    run Start()
    advance until "警方经过勘察发现" timeout 14.0
    assert eval ${restored} timeout 12.0
    $ renpy.screenshot(renpy.config.basedir + "/p-4-scene.png")
    run FileSave("p4", confirm=False, slot=True)
    advance until "一个女生反映" timeout 14.0
    assert eval ${nativeLive ? '(inkscene_live_backdrop is None and inkscene_live_atmosphere == "neutral")' : '(inkscene_background_pending and inkscene_weather_active is None)'} timeout 12.0
    $ renpy.screenshot(renpy.config.basedir + "/p-6-testimony.png")
    advance until "梦游的习惯" timeout 14.0
    assert eval ${nativeLive ? '((inkscene_live.cache.get(inkscene_position) or {}).get("shotFrame") == "reported")' : '(inkscene_visual_frame == "reported")'} timeout 12.0
    run Rollback(force=True)
    assert eval ${nativeLive ? 'inkscene_live_backdrop is None' : 'inkscene_background_pending'} timeout 12.0
${'    run Rollback(force=True)\n'.repeat(from - target - 1)}    assert "警方经过勘察发现" timeout 12.0
    assert eval ${restored} timeout 12.0
    $ renpy.screenshot(renpy.config.basedir + "/p-4-rollback.png")
    advance until "一个女生反映" timeout 14.0
    run FileLoad("p4", confirm=False, slot=True)
    assert "警方经过勘察发现" timeout 12.0
    assert eval ${restored} timeout 12.0
    exit
`;
  }

  async function prepare(name, story, files, checks, mode) {
    const destination = path.join(work, name);
    await fs.mkdir(destination);
    const logs = path.join(destination, 'qa');
    await fs.mkdir(logs);
    const verify = result => assert.ok(result.ok, `${result.detail} (${result.logPath})`);
    verify(await api.generateRenpyTemplate(sdk, destination, logs, { env }));
    await api.configureTemplate(destination, sdk, story, mode, path.join(root, 'resources', 'renpy-fonts'));
    await api.writeFiles(destination, files);
    await fs.writeFile(path.join(destination, 'game', 'qa_backgrounds.rpy'), checks);
    verify(await api.generateRenpyGuiImages(sdk, destination, logs, { env }));
    const lint = await api.lintRenpyProject(sdk, destination, logs, { env });
    verify(lint);
    console.log(`${name} lint: ${lint.logPath}`);
    assert.equal(await fs.readFile(path.join(destination, 'source.txt'), 'utf8'), project.novel.fullText);
    return destination;
  }

  async function test(directory) {
    let report;
    try {
      report = await runFile(sdk.executable, ['-B', sdk.script, directory, 'test'], { cwd: directory, env, timeout: 65000 });
    } catch (error) {
      report = error;
    }
    await fs.writeFile(path.join(directory, 'native-test.log'), `${report.stdout ?? ''}\n${report.stderr ?? ''}`);
    if (report.code || report.killed) throw new Error(`Ren'Py test failed. See ${directory}/native-test.log`);
    assert.match(report.stdout, /1 passed/);
    console.log(`${path.basename(directory)} native test passed`);
  }

  const story = api.createRenpyStory(project, 'visual');
  const live = api.createLiveStory(project);
  if (!original) {
    const changes = story.events.filter(e => e.type === 'scene_change');
    assert.equal(changes.find(e => e.paragraphId === 'p-5').placeholder, false);
    assert.ok(!changes.some(e => e.paragraphId === 'p-4'), 'hold previous image until full evidence is visible');
  }
  if (original) {
    const { createHash } = require('node:crypto');
    const expected = createHash('sha256').update(Buffer.from(observed.image.dataUrl.split(',')[1], 'base64')).digest('hex');
    const actualSourceUnits = api.createLiveStory(original).units;
    assert.deepEqual(live.units, actualSourceUnits);
    const units = live.units.filter(unit => unit.paragraphIndex >= 2 && unit.paragraphIndex <= 9);
    const timeline = [...units, units.find(unit => unit.paragraphId === 'p-4')].map((unit, index) => {
      const old = api.resolveBackgroundPresentation(original, unit.paragraphIndex, unit.sourceStart);
      const next = api.resolveVisualPresentation(project, unit.paragraphIndex, unit.sourceStart);
      const exported = story.events.filter(item => item.type === 'scene_change' && item.sourceStart <= unit.sourceStart).at(-1);
      const exportAsset = story.assets.find(asset => asset.id === exported.assetId);
      const actual = next.background.candidates[0]?.asset.meta?.id ?? next.background.atmosphere;
      const assetHash = next.background.candidates[0] ? createHash('sha256').update(Buffer.from(
        next.background.candidates[0].asset.dataUrl.split(',')[1], 'base64')).digest('hex') : null;
      if (assetHash) assert.equal(assetHash, exportAsset.sha256);
      else assert.equal(exported.atmosphere, actual);
      if (unit.paragraphIndex >= 6) assert.equal(actual, 'neutral');
      if (unit.paragraphIndex === 4) assert.equal(assetHash, expected);
      return { type: index === units.length ? 'rewind' : 'advance', ordinal: unit.ordinal,
        paragraph: unit.paragraphId, start: unit.sourceStart, end: unit.sourceEnd,
        physicalScene: next.trace.physicalScene, shot: next.trace,
        before: old.candidates[0]?.asset.meta?.id ?? old.atmosphere, after: actual,
        exported: exported.atmosphere ?? exportAsset.sha256 };
    });
    await fs.writeFile(path.join(work, 'background-decisions.jsonl'), timeline.map(item => JSON.stringify(item)).join('\n') + '\n');
  }
  const standalone = await prepare('standalone', story, api.renderRenpyFiles(story), original ? realChecks(false) : standaloneChecks, 'visual');
  await test(standalone);

  const files = new Map(live.files).set('game/inkscene_live_client.rpy', api.liveClient + '\n' + api.navigation + '\n' + api.hostAdapter);
  for (const [name, data] of Object.entries(api.atmosphereFiles)) {
    files.set(`game/${name}`, Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'));
  }
  const liveDir = await prepare('live', live.story, files, original ? realChecks(true) : liveChecks, api.LIVE_SCRIPT_VERSION);
  const assetCache = new api.LiveAssetCache(liveDir, () => ({ width: 1, height: 1 }), live.units);
  let published = !!original;
  const delayed = { ...project, scenes: project.scenes.map(scene => scene.id === 'scene-1' ? { ...scene, image: null } : scene) };
  // Same image and page, changed only its camera after the bridge publishes.
  const reframed = original ? project : { ...project, scenes: project.scenes.map(scene => scene.id !== 'scene-2' ? scene :
    { ...scene, image:{ ...scene.image, camera:{focusX:.25,focusY:.5,fit:'cover',zoom:1.3,text:'auto'} } }) };
  const bridge = new api.LiveBridge({
    projectId: project.id, sourceFingerprint: live.story.sourceSha256, mode: 'visual', units: live.units,
    initialOrdinal: 0, initialFurthestOrdinal: 0, onProgress() {}, onCommand() {}, shouldExit: () => false,
    getRevision: () => fsSync.existsSync(path.join(liveDir, "test-publish.json")) ? 1 : 0,
    getStatus: () => ({ plan: 'approved', task: published ? '' : '等待测试图', succeeded: published ? 2 : 1,
      failed: 0, textAvailable: false, imagesAvailable: true }),
    getAssets: unit => {
      published ||= fsSync.existsSync(path.join(liveDir, 'test-publish.json'));
      return assetCache.forUnit(published ? reframed : delayed, unit, published ? 1 : 0);
    }
  });
  try {
    const session = await bridge.listen();
    await fs.writeFile(path.join(liveDir, 'inkscene-live-session.json'), JSON.stringify({ ...session, scriptVersion: api.LIVE_SCRIPT_VERSION }));
    await test(liveDir);
    assert.ok(published);
  } finally { bridge.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
