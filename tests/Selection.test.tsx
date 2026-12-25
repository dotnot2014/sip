/**
 * [INPUT]: Selection.tsx 的原生窗口。
 * [OUTPUT]: 验证工具位置、记忆色一键划线 Split Button、色板持久化与非法值回退、右键划线、笔记、颜色、收藏、生词与出处。
 * [POS]: 独立验证三类选文共用的操作。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {open,test,expect} from "nsh/test";

const highlightColorKey="reading.selection.highlightColor";

test("选文工具可收进更多、隐藏和重置",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos"});
  await app.press("id:article");
  await app.waitFor("id:sample-quote");
  expect(app.shows("id:sample-lookup")).toBe(false);
  await app.press("id:sample-more");
  await app.waitFor("id:sample-lookup");
  await app.press("id:sample-settings");
  await app.press("id:tool-poster-bar");
  await app.press("id:tool-copy-off");
  await app.press("id:tools-done");
  await app.press("id:book");
  await app.waitFor("id:sample-poster");
  await app.press("id:sample-more");
  expect(app.shows("id:sample-copy")).toBe(false);
  await app.press("id:sample-settings");
  await app.press("id:tools-reset");
  await app.press("id:tools-done");
  await app.press("id:media");
  await app.waitFor("id:sample-copy");
  expect(app.shows("id:sample-poster")).toBe(false);
});

test("翻译后收藏生词和双语金句，保留文章、书页和校准后的节目时间",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos"});
  await app.press("id:article");
  await app.press("id:sample-translate");
  await app.waitFor("text:河流");
  await app.press("id:translation-vocab");
  await app.waitFor("text:已加入生词本");
  await app.press("id:translation-quote");
  await app.waitFor("text:river|河流|article:a|Listen to the river.");
  await app.waitFor("text:a|河边的清晨|声音散步|https://example.org/river");
  await app.waitFor("text:river|河流|14||");
  await app.waitFor("text:amber||金句|1");
  await app.press("id:article");
  await app.press("id:sample-quote");
  await app.press("id:book");
  await app.press("id:sample-quote");
  await app.waitFor("text:b|河流|河岸|sip://book/b?cfi=epubcfi(%2F6%2F4)&page=8");
  await app.waitFor("text:river||8|春日|");
  await app.waitFor("text:amber||金句|2");
  await app.press("id:library");
  await app.press("id:quote-source-b");
  await app.waitFor("text:epubcfi(/6/4)@8");
  await app.press("id:media");
  await app.press("id:sample-quote");
  await app.waitFor("text:p|沿河|散步|https://www.youtube.com/watch?v=v&t=20s");
  await app.waitFor("text:Listen to the river.|听听河流。|18|00:20|20");
  await app.press("id:library");
  await app.press("id:quote-source-p");
  await app.waitFor("text:p@21");
});

test("点开划线选色，在更多里写笔记",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos"});
  await app.press("id:article");
  await app.press("id:sample-color-picker");
  await app.press("id:sample-rose");
  await app.waitFor("text:rose|||1");
  await app.press("id:book");
  await app.press("id:sample-more");
  await app.press("id:sample-note");
  await app.type("id:sample-draft","清晨");
  await app.press("id:sample-save");
  await app.waitFor("text:amber|清晨||2");
});

test("划线 Split Button 默认暖黄一步落库，换色后持久记忆并在新会话与右键沿用",async()=>{
  let saved:Record<string,string>={};
  {
    using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
    // 1. 首次默认 amber：点击主「划线」按钮 1 步直接落库并关闭浮条，无需展开色板
    await app.press("id:article");
    await app.waitFor("id:sample-color");
    expect(app.shows("id:sample-rose")).toBe(false);
    await app.press("id:sample-color");
    await app.waitFor("text:amber|||1");
    expect(app.shows("id:sample-bar")).toBe(false);

    // 2. 点击右侧色板微标展开 5 色板，默认色带选中态；点击 rose 立刻保存并持久化
    await app.press("id:book");
    await app.press("id:sample-color-picker");
    await app.waitFor("id:sample-rose");
    expect(app.accessibility("id:sample-amber")?.selected).toBe(true);
    expect(app.accessibility("id:sample-rose")?.selected).toBe(false);
    await app.press("id:sample-rose");
    await app.waitFor("text:rose|||2");
    await app.waitUntil(()=>app.storage()[highlightColorKey]==="rose");
    expect(app.shows("id:sample-bar")).toBe(false);

    // 3. 再次选文直接点击主「划线」按钮，1 步直接落库记忆色 rose
    await app.press("id:media");
    await app.waitFor("id:sample-color");
    await app.press("id:sample-color");
    await app.waitFor("text:rose|||3");
    expect(app.shows("id:sample-bar")).toBe(false);

    // 4. selectionAction("color")（右键菜单）遵循当前记忆色 rose
    await app.press("id:context-color");
    await app.waitFor("text:rose|||4");
    saved=app.storage();
  }

  // 5. 模拟新会话重新加载 store，正确从持久化存储恢复 rose
  using reopened=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN",storage:saved});
  await reopened.press("id:article");
  await reopened.press("id:sample-color-picker");
  await reopened.waitFor("id:sample-rose");
  expect(reopened.accessibility("id:sample-rose")?.selected).toBe(true);
  expect(reopened.accessibility("id:sample-amber")?.selected).toBe(false);
  await reopened.press("id:sample-color");
  await reopened.waitFor("text:rose|||1");
});

test("持久化存储写入非法划线颜色时安全回退 amber",async()=>{
  using app=await open("./Selection.tsx",{
    platform:"macos",
    locale:"zh-CN",
    storage:{[highlightColorKey]:"invalid-neon-color"},
  });
  await app.press("id:article");
  await app.press("id:sample-color-picker");
  await app.waitFor("id:sample-amber");
  expect(app.accessibility("id:sample-amber")?.selected).toBe(true);
  await app.press("id:sample-color");
  await app.waitFor("text:amber|||1");
});

test("划线移入更多菜单后仍可展开色板选色并更新记忆色",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:article");
  await app.press("id:sample-more");
  await app.press("id:sample-settings");
  await app.press("id:tool-color-more");
  await app.press("id:tools-done");
  await app.press("id:book");
  expect(app.shows("id:sample-color-picker")).toBe(false);
  await app.press("id:sample-more");
  await app.waitFor("id:sample-color");
  await app.press("id:sample-color");
  await app.waitFor("id:sample-sky");
  await app.press("id:sample-sky");
  await app.waitFor("text:sky|||1");
  await app.waitUntil(()=>app.storage()[highlightColorKey]==="sky");
});

test("启动延迟读回期间直接划线等待磁盘记忆色就绪，不误用暂态暖黄",async()=>{
  using app=await open("./Selection.tsx",{
    platform:"macos",
    locale:"zh-CN",
    storage:{"fixture.delayHighlightRead":"1",[highlightColorKey]:"rose"},
  });
  await app.press("id:article");
  await app.waitFor("id:sample-color");
  await app.press("id:sample-color");
  await app.wait(80);
  expect(app.shows("text:attempts:0|hold:1")).toBe(true);
  await app.press("id:release-highlight-read");
  await app.waitFor("text:rose|||1");
  expect(app.shows("id:sample-bar")).toBe(false);
});

test("冷启动读回前显式选暖黄一定落盘覆盖旧色，且迟到读回不回盖",async()=>{
  using app=await open("./Selection.tsx",{
    platform:"macos",
    locale:"zh-CN",
    storage:{"fixture.delayHighlightRead":"1",[highlightColorKey]:"rose"},
  });
  await app.press("id:article");
  await app.press("id:sample-color-picker");
  await app.waitFor("id:sample-amber");
  await app.press("id:sample-amber");
  await app.waitFor("text:amber|||1");
  await app.waitUntil(()=>app.storage()[highlightColorKey]==="amber");
  await app.press("id:release-highlight-read");
  await app.wait(60);
  await app.press("id:book");
  await app.press("id:sample-color");
  await app.waitFor("text:amber|||2");
  expect(app.storage()[highlightColorKey]).toBe("amber");
});

test("划线颜色写入存储失败一次后，再次点选同色会重试落盘",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:fail-next-color-write");
  await app.press("id:article");
  await app.press("id:sample-color-picker");
  await app.press("id:sample-rose");
  await app.waitFor("text:rose|||1");
  await app.wait(60);
  expect(app.storage()[highlightColorKey]).toBe(undefined);
  await app.press("id:book");
  await app.press("id:sample-color-picker");
  await app.press("id:sample-rose");
  await app.waitFor("text:rose|||2");
  await app.waitUntil(()=>app.storage()[highlightColorKey]==="rose");
});

test("保存进行中禁用划线与更多菜单，防止重复提交或解除选区锁定，失败和成功后恢复",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:defer-save");
  await app.press("id:article");
  await app.waitFor("id:sample-color");
  await app.press("id:sample-color");
  await app.waitFor("text:attempts:1|hold:1");
  expect(app.accessibility("id:sample-color")?.disabled).toBe(true);
  expect(app.accessibility("id:sample-color-picker")?.disabled).toBe(true);
  expect(app.accessibility("id:sample-more")?.disabled).toBe(true);
  // 禁用态下按压主按钮、箭头、更多均被原生框架拦截，不触发重复提交也不解除 hold
  let blocked=0;
  for(const target of ["id:sample-color","id:sample-color-picker","id:sample-more"]){
    try{await app.press(target);}catch{blocked++;}
  }
  expect(blocked).toBe(3);
  await app.wait(60);
  expect(app.shows("text:attempts:1|hold:1")).toBe(true);
  expect(app.shows("id:sample-rose")).toBe(false);
  expect(app.shows("id:sample-settings")).toBe(false);

  // 保存失败后恢复可用并保留浮条供重试
  await app.press("id:reject-save");
  await app.waitFor("text:attempts:1|hold:0");
  expect(app.accessibility("id:sample-color")?.disabled).toBe(false);
  expect(app.shows("id:sample-bar")).toBe(true);

  // 展开色板选色保存中，同样禁用其余色块和更多按钮，完成后关闭浮条
  await app.press("id:sample-color-picker");
  await app.waitFor("id:sample-rose");
  await app.press("id:sample-rose");
  await app.waitFor("text:attempts:2|hold:1");
  expect(app.accessibility("id:sample-sky")?.disabled).toBe(true);
  expect(app.accessibility("id:sample-more")?.disabled).toBe(true);
  let blockedPalette=0;
  for(const target of ["id:sample-sky","id:sample-more"]){
    try{await app.press(target);}catch{blockedPalette++;}
  }
  expect(blockedPalette).toBe(2);
  await app.wait(60);
  expect(app.shows("text:attempts:2|hold:1")).toBe(true);
  await app.press("id:resolve-save");
  await app.waitFor("text:rose|||1");
  expect(app.shows("id:sample-bar")).toBe(false);
  expect(app.shows("text:attempts:2|hold:0")).toBe(true);
});

test("真实字幕组件在行内与浮层模式下划线成功后均收起选文工具条，同时保留行操作焦点",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:show-subtitle");
  await app.waitFor("id:subtitle-line-0");

  // 1. 行内 inline 模式：点击时间码聚焦并展开行内工具条，一步划线后工具条收起、行焦点保留
  await app.press("id:subtitle-line-0");
  await app.waitFor("id:subtitle-0-color");
  expect(app.shows("id:loop-0")).toBe(true);
  await app.press("id:subtitle-0-color");
  await app.waitFor("text:amber|||1");
  expect(app.shows("id:subtitle-0-bar")).toBe(false);
  expect(app.shows("id:loop-0")).toBe(true);

  // 保存划线后单击同一译文行一次即重开工具条（不取消行焦点）
  await app.press("id:subtitle-zh-0");
  await app.waitFor("id:subtitle-0-bar");
  expect(app.shows("id:loop-0")).toBe(true);

  // 2. 浮层 Overlay 模式：拖选已划字幕自动识别已有划线，换色直接改色而不重复 addHighlight，随后可一键取消划线并收起工具条
  await app.press("id:subtitle-select-overlay");
  await app.waitFor("id:subtitle-0-color-picker");
  expect(app.shows("id:subtitle-whole-0")).toBe(true);
  await app.press("id:subtitle-0-color-picker");
  await app.waitFor("id:subtitle-0-rose");
  await app.press("id:subtitle-0-rose");
  await app.waitFor("text:rose|||1");
  expect(app.shows("text:ops:add=1|color=1|note=0|del=0|count=1")).toBe(true);

  // 取消已划字幕后浮层与行内工具条均不残留、行焦点保留
  await app.press("id:subtitle-0-color");
  await app.waitFor("text:ops:add=1|color=1|note=0|del=1|count=0");
  expect(app.shows("id:subtitle-0-bar")).toBe(false);
  expect(app.shows("id:subtitle-whole-0")).toBe(false);
  expect(app.shows("id:loop-0")).toBe(true);
});

test("命中已有纯划线时切为取消划线与原地 5 色改色（不重复 addHighlight），无想法一键直删",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:seed-article-hl");
  await app.press("id:article");
  await app.waitFor("id:sample-color");
  expect(app.accessibility("id:sample-color")?.label).toBe("取消划线");

  // 打开 5 色板改色 -> 走 updateHighlightColor，不重复 addHighlight，并记住新默认色
  await app.press("id:sample-color-picker");
  await app.waitFor("id:sample-emerald");
  await app.press("id:sample-emerald");
  await app.waitFor("text:emerald|||1");
  expect(app.shows("text:ops:add=0|color=1|note=0|del=0|count=1")).toBe(true);
  await app.waitUntil(()=>app.storage()[highlightColorKey]==="emerald");

  // 无想法一键取消划线 -> 直接删除并关闭工具条
  await app.press("id:sample-color");
  await app.waitFor("text:ops:add=0|color=1|note=0|del=1|count=0");
  expect(app.shows("id:sample-bar")).toBe(false);
});

test("命中带想法划线时删除需原地二次确认，记笔记预填原想法并走更新",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:seed-article-thought");
  await app.press("id:article");
  await app.waitFor("id:sample-color");

  // 1. 记笔记预填原想法（剥离 [color:sky]）并走 updateHighlightNote，不重复 addHighlight，且保留原色 sky
  await app.press("id:sample-more");
  await app.waitFor("id:sample-note");
  await app.press("id:sample-note");
  await app.waitFor("id:sample-draft");
  expect(app.value("id:sample-draft")).toBe("原有想法");
  await app.type("id:sample-draft","补充内容");
  await app.press("id:sample-save");
  await app.waitFor("text:ops:add=0|color=0|note=1|del=0|count=1");
  expect(app.shows("text:noteBody:原有想法补充内容")).toBe(true);
  expect(app.shows("text:sky|原有想法补充内容||1")).toBe(true);
  expect(app.shows("id:sample-bar")).toBe(false);

  // 2. 重开后点取消划线 -> 展开二次确认条，点取消保留划线，再点确认才删除
  await app.press("id:article");
  await app.waitFor("id:sample-color");
  await app.press("id:sample-color");
  await app.waitFor("id:sample-delete-confirm");
  expect(app.shows("text:ops:add=0|color=0|note=1|del=0|count=1")).toBe(true);
  await app.press("id:sample-delete-cancel");
  expect(app.shows("id:sample-delete-confirm")).toBe(false);

  await app.press("id:sample-color");
  await app.waitFor("id:sample-delete-confirm");
  await app.press("id:sample-delete-confirm-btn");
  await app.waitFor("text:ops:add=0|color=0|note=1|del=1|count=0");
  expect(app.shows("id:sample-bar")).toBe(false);
});

test("取消划线写入挂起期间按钮禁用防重复提交",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:seed-article-hl");
  await app.press("id:defer-save");
  await app.press("id:article");
  await app.waitFor("id:sample-color");
  await app.press("id:sample-color");
  await app.waitFor("text:ops:add=0|color=0|note=0|del=1|count=1");
  expect(app.accessibility("id:sample-color")?.disabled).toBe(true);
  expect(app.accessibility("id:sample-color-picker")?.disabled).toBe(true);
  await app.press("id:resolve-save");
  await app.waitFor("text:ops:add=0|color=0|note=0|del=1|count=0");
  expect(app.shows("id:sample-bar")).toBe(false);
});

test("旧选文浮条卸载后的迟到回执不会解除新浮条的 hold 锁",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:defer-save");
  // 实例 A 获锁后在写入未完成前被卸载
  await app.press("id:article");
  await app.waitFor("id:sample-color");
  await app.press("id:sample-color");
  await app.waitFor("text:attempts:1|hold:1");
  await app.press("id:dismiss-selection");
  await app.waitFor("text:attempts:1|hold:0");

  // 实例 B 挂载并获锁
  await app.press("id:book");
  await app.waitFor("id:sample-color");
  await app.press("id:sample-color");
  await app.waitFor("text:attempts:2|hold:1");

  // A 的迟到 Promise 先完成，不能把 B 的 hold 清成 0，也不能关掉 B
  await app.press("id:resolve-save");
  await app.wait(60);
  expect(app.shows("id:sample-bar")).toBe(true);
  expect(app.shows("text:attempts:2|hold:1")).toBe(true);

  // B 的 Promise 完成后正常关闭并释放 hold
  await app.press("id:resolve-save");
  await app.waitFor("text:attempts:2|hold:0");
  expect(app.shows("id:sample-bar")).toBe(false);
});

test("翻译弹窗点卡片不关、点外部遮罩和关闭图标可关，支持复制与切引擎",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:article");
  await app.press("id:sample-translate");
  await app.waitFor("id:selection-translation");
  await app.waitFor("text:河流");
  await app.press("id:selection-translation",{position:{x:20,y:20}});
  expect(app.shows("id:selection-translation")).toBe(true);
  await app.press("id:translation-copy");
  await app.waitFor("text:已复制");
  expect(app.clipboard()).toBe("河流");
  await app.press("id:translation-engine-ai");
  await app.press("id:translation-target-en");
  await app.press("id:translation-backdrop",{position:{x:24,y:24}});
  await app.wait(250);
  expect(app.shows("id:selection-translation")).toBe(false);
  await app.press("id:article");
  await app.press("id:sample-translate");
  await app.waitFor("id:selection-translation");
  await app.press("id:translation-close");
  await app.wait(250);
  expect(app.shows("id:selection-translation")).toBe(false);
});

test("双语模糊样式下第二段独立 TextView 选中重复短语（局部 start=0）绝不误命中第一段划线",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:show-bilingual-blur");
  await app.waitFor("id:bilingual-blur-orig-1");
  await app.press("id:blur-select-p2");
  await app.waitFor("id:sample-color");
  expect(app.shows("text:blurMatch:none")).toBe(true);
  expect(app.accessibility("id:sample-color")?.label).toBe("划线");

  // 选中第一段同短语则精确命中第一段划线
  await app.press("id:blur-select-p1");
  await app.waitFor("text:blurMatch:hl-blur-p1");
});

test("知识本隐藏微信读书只读摘录的删除入口，保留本地划线删除入口",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:seed-weread-kv");
  await app.waitFor("text:微信读书只读摘录");
  expect(app.shows("id:kv-hl-del-hl-wr-kv-btn")).toBe(false);
  expect(app.shows("id:kv-hl-del-hl-local-kv-btn")).toBe(true);
});

test("重叠并发删除同一划线仅发一次 RPC 且 highlightCount 只扣减一次",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:test-concurrent-delete");
  await app.waitFor("text:ops:add=0|color=0|note=0|del=1|count=2");
  await app.press("id:resolve-save");
  await app.waitFor("text:ops:add=0|color=0|note=0|del=1|count=1");
  expect(app.shows("text:dupBookCount:1")).toBe(true);
});

test("选文管理态改色失败不会污染下次默认记忆色",async()=>{
  using app=await open("./Selection.tsx",{platform:"macos",locale:"zh-CN"});
  await app.press("id:seed-article-hl");
  await app.press("id:article");
  await app.waitFor("id:sample-color-picker");
  await app.press("id:fail-next-recolor");
  await app.press("id:sample-color-picker");
  await app.waitFor("id:sample-violet");
  await app.press("id:sample-violet");
  await app.waitFor("text:ops:add=0|color=1|note=0|del=0|count=1");
  expect(app.shows("text:memColor:amber")).toBe(true);
  expect(app.shows("text:amber|||1")).toBe(true);
});
