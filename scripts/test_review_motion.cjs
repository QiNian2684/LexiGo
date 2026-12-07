// Exercise LexiGo's Android layout with Chromium touch input and real SQLite data.
// From the repository directory: CHROMIUM=/path/to/chromium node scripts/test_review_motion.cjs /path/to/lexigo
const assert=require("node:assert/strict");
const {spawn}=require("node:child_process"),{mkdtemp,readFile,rm}=require("node:fs/promises"),{tmpdir}=require("node:os"),{join}=require("node:path"),{createInterface}=require("node:readline");
const {chromium}=require("playwright");
(async()=>{
 const appDir=await mkdtemp(join(tmpdir(),"lexigo-motion-"));
 const proc=spawn(process.argv[2],["--serve"],{env:{...process.env,WORDREVIEW_DATA:appDir}});
 const lines=createInterface({input:proc.stdout});
 const url=await new Promise((r,j)=>{lines.once("line",r);proc.once("error",j);proc.once("exit",j)});
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM});
 try{
  const ctx=await browser.newContext({viewport:{width:393,height:852},isMobile:true,hasTouch:true,reducedMotion:"no-preference",deviceScaleFactor:2.5});
  const page=await ctx.newPage();page.setDefaultTimeout(4500);
  const base=new URL("/",url).href;
  const css=await readFile("assets/android.css","utf8");
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/android.css",r=>r.fulfill({body:css,contentType:"text/css"}));
  await page.route(base,async r=>{const response=await r.fetch();const body=(await response.text()).replace("</head>",'<link rel="stylesheet" href="/android.css"></head>').replace("<body ",'<body class="platform-android" ');await r.fulfill({response,body})});
  await page.addInitScript(()=>{
    window.motionLog=[];
    const old=Element.prototype.animate;
    Element.prototype.animate=function(frames,opts){window.motionLog.push({id:this.id||this.className?.baseVal||this.className,t:performance.now(),frames,opts});return old.call(this,frames,opts)};
  });
  await page.goto(url); await page.goto(base);
  if(await page.locator("#guide-confirm").isVisible())await page.locator("#guide-confirm").click();
  const post=async (path,data)=>{const r=await ctx.request.post(new URL(path,url).href,{headers:{Origin:new URL(url).origin},data});assert.equal(r.status(),200,await r.text());return await r.json()};
  await post("/api/settings",{goal:6,dailyGoal:3,limit:8,online:false,rollover:"00:00"});
  const p={format:"words",text:"crucial, subtle, terrain, harbor, anchor, vivid, radiant, shelter"};
  const preview=await post("/api/import-preview",p);await post("/api/import",{...p,token:preview.token});
  await page.reload();
  await page.locator("#start-review").click();
  const word=()=>page.locator("#word").innerText();
  const clear=()=>page.evaluate(()=>{motionLog.length=0;});
  const log=()=>page.evaluate(()=>motionLog.map(x=>[x.id,x.opts.duration,x.frames[0]?.transform||x.frames[0]?.height,x.frames.at(-1)?.transform||x.frames.at(-1)?.height]));
  const checkCueFade = async (companion, direction = 0) => {
    const [cue, motion] = await page.evaluate(({companion, direction}) => [
      motionLog.find(entry => entry.id === "swipe-cue"),
      motionLog.find(entry => entry.id === companion && (!direction || entry.frames.at(-1).opacity === 0)),
    ], {companion, direction});
    assert.ok(cue && motion, "the release cue should animate with " + companion);
    assert.ok(+cue.frames[0].opacity > 0 && cue.frames.at(-1).opacity === 0, "fade from the visible cue");
    assert.equal(cue.opts.duration, motion.opts.duration);
    assert.ok(Math.abs(cue.t - motion.t) < 50, "animations should be prepared in the same frame");
    if (direction < 0) assert.equal(cue.frames.at(-1).transform, motion.frames.at(-1).transform,
      "the forward cue should leave at the same position as the outgoing card");
    if (direction > 0) assert.equal(cue.frames.at(-1).transform, "translateX(16px)");
  };
  const finish = () => page.waitForFunction(() => !document.querySelector("#review-frame").hasAttribute("aria-busy") &&
    ["swipe-content", "review-empty", "swipe-cue", "review-toolbar", "vote-dock"].every(id =>
      !document.getElementById(id).getAnimations().length));
  const t=await ctx.newCDPSession(page);
  const touch = (type, x, y) => t.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchStart" || type === "touchMove" ? [{x, y}] : [],
  });
  const pinch = async (x, y) => {
    const initialScale = await page.evaluate(() => window.visualViewport.scale);
    const points = distance => [{x: x - distance, y, id: 1}, {x: x + distance, y, id: 2}];
    for (const [start, end] of [[35, 99], [99, 35]]) {
      await t.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: points(start)});
      for (let step = 1; step <= 8; step++) {
        await t.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: points(start + (end - start) * step / 8)});
      }
      await touch("touchEnd");
      const scale = await page.evaluate(() => new Promise(resolve => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(window.visualViewport.scale)));
      }));
      assert.equal(scale, initialScale, "two-finger gestures should leave the page scale fixed");
    }
  };
  const drag=async(dx,dy,opt={})=>{
    const surface = opt.surface ?? "#flashcard";
    const b = await page.locator(surface === "#flashcard" ? ".card-front" : surface).boundingBox();
    const x=opt.x??(b.x+b.width*.57),y=opt.y??(b.y+30);
    await touch("touchStart",x,y);
    for(let i=1;i<=7;i++) await touch("touchMove",x+dx*i/7,y+dy*i/7);
    const whileTouch=await page.evaluate(surface=>{
      const e=document.querySelector("#swipe-cue");
      const cue=e.getBoundingClientRect(), card=document.querySelector(surface).getBoundingClientRect();
      const content=document.querySelector("#swipe-content").getBoundingClientRect();
      const star=document.querySelector("#favorite-toggle").getBoundingClientRect();
      return {
        position:e.dataset.gesture, opacity:+getComputedStyle(e).opacity,
        centerX:cue.x+cue.width/2-(card.x+card.width/2),
        below:cue.top-card.bottom,
        left:cue.x-card.x, right:card.right-cue.right, top:cue.y-card.y, screenY:cue.y,
        movingRight:content.right-cue.right, starGap:star.left-cue.right,
      };
    }, surface);
    await touch("touchEnd",x+dx,y+dy);return whileTouch;
  };
  await page.waitForFunction(()=>document.querySelector("#word").textContent.length>0);
  const original=await word();
  const favorite = page.locator("#favorite-toggle");
  const favoriteBox = await favorite.boundingBox();
  const starX = favoriteBox.x + favoriteBox.width / 2;
  const starY = favoriteBox.y + favoriteBox.height / 2;
  const starRequests = [];
  const recordStar = request => { if (request.url().includes("/api/favorite/")) starRequests.push(request); };
  page.on("request", recordStar);
  await touch("touchStart", starX, starY);
  await touch("touchMove", starX - 70, starY);
  await touch("touchEnd");
  assert.equal(await favorite.getAttribute("aria-pressed"), "false");
  assert.equal(await favorite.getAttribute("data-pressed"), null);
  assert.equal(starRequests.length, 0, "sliding off the star should cancel the press");
  page.off("request", recordStar);
  const collapsed = await page.locator("#flashcard").boundingBox();
  await pinch(collapsed.x + collapsed.width / 2, collapsed.y + collapsed.height / 2);
  assert.equal(await word(), original);
  assert.equal(await page.locator("#reveal").getAttribute("aria-expanded"), "false", "pinching should not reveal the answer");
  await drag(0, 27);
  assert.equal(await page.locator("#reveal").getAttribute("aria-expanded"), "false", "short downward drags should cancel");
  await finish();
  let releaseDetails;
  const detailsGate = new Promise(resolve => { releaseDetails = resolve; });
  const delayDetails = async route => { await detailsGate; await route.continue(); };
  await page.route("**/api/card/*", delayDetails);
  await clear();
  const detailsPending = page.waitForRequest("**/api/card/*");
  const down = await drag(0, 103);
  await detailsPending;
  assert.ok(down.position === "reveal" && Math.abs(down.centerX) < 1 && down.below >= 4 && down.below <= 16 && down.opacity > 0,
    "the reveal cue should be centered below the card with a small gap");
  assert.equal(await page.locator("#swipe-cue").evaluate(node => getComputedStyle(node).opacity), "1",
    "keep the reveal cue during a pending read");
  releaseDetails();
  await page.waitForFunction(() => document.querySelector("#reveal").getAttribute("aria-expanded") === "true");
  await page.unroute("**/api/card/*", delayDetails);
  await finish();
  await checkCueFade("answer");
  const opening = await log();
  const dockOpening = opening.find(([id]) => id === "vote-dock");
  assert.equal(dockOpening[2], "0px");
  assert.ok(parseFloat(dockOpening[3]) > 40, "the vote dock should make room gradually while opening");
  await clear();
  await page.locator("#reveal").tap();
  await finish();
  const dockClosing = (await log()).find(([id]) => id === "vote-dock");
  assert.equal(dockClosing[3], "0px");
  assert.ok(parseFloat(dockClosing[2]) > 40, "the vote dock should return its space gradually while closing");
  await page.locator("#answer .answer").evaluate(content => {
    content.animate = function () {
      delete content.animate;
      throw new DOMException("测试：释义动画不可用", "InvalidStateError");
    };
  });
  await page.locator("#reveal").tap();
  await finish();
  assert.equal(await page.locator("#answer").getAttribute("aria-hidden"), "false");
  assert.equal(await page.locator("#answer").evaluate(panel => panel.style.height), "",
    "a partial answer animation failure should release the locked height");
  assert.equal(await page.locator("#review-error").isVisible(), false);
  await clear();
  await drag(-33, 0);
  await finish();
  assert.equal(await word(), original, "short horizontal drags should cancel");
  await checkCueFade("swipe-content");
  await clear();const left=await drag(-121,0);await page.waitForFunction(w=>document.querySelector("#word").textContent!==w,original);await finish();
  assert.ok(left.position==="forward" && left.starGap>=0 && left.movingRight<72 && left.top<20 && left.opacity>0);
  assert.ok((await log()).filter(x=>x[0]==="swipe-content").length>=2);
  await checkCueFade("swipe-content", -1);
  assert.ok(!(await log()).some(([id]) => id === "review-toolbar" || id === "card-direct-actions"),
    "two words with shortcuts should keep the same rear sheet in place");
  await clear();const right=await drag(119,0);await finish();assert.equal(await word(),original);
  assert.ok(right.position==="undo" && right.left<20 && right.top<20 && right.opacity>0);assert.ok((await log()).filter(x=>x[0]==="swipe-content").length>=2);
  await checkCueFade("swipe-content", 1);
  await page.locator("#forgot").tap();
  await page.locator("#forgot").getByText("下一单词",{exact:true}).waitFor({state:"visible"});
  await clear();
  const inPlace=await drag(112,0);
  await page.locator("#forgot").getByText("没记住",{exact:true}).waitFor({state:"visible"});
  assert.equal(await word(),original);
  assert.ok(inPlace.position==="undo" && inPlace.left<20 && inPlace.top<20);
  assert.equal((await log()).filter(x=>x[0]==="swipe-content").length,1,"in-place undo should spring back without a flip");
  await finish();
  await checkCueFade("swipe-content");
  await page.waitForTimeout(400);
  await page.locator("#forgot").tap();
  await page.locator("#forgot").getByText("下一单词",{exact:true}).waitFor({state:"visible"});
  await clear();await page.locator("#forgot").tap();
  await page.waitForFunction(w=>document.querySelector("#word").textContent!==w,original);
  await finish();assert.ok((await log()).filter(x=>x[0]==="swipe-content").length>=2);
  const direct = page.locator("#pass-today");
  const idleColor = await direct.evaluate(button => getComputedStyle(button).backgroundColor);
  const directBox = await direct.boundingBox();
  const directY = directBox.y + directBox.height / 2;
  const directX = directBox.x + directBox.width - 4;
  const unexpectedVotes = [];
  const countVote = request => { if (request.url().endsWith("/api/vote")) unexpectedVotes.push(request); };
  page.on("request", countVote);
  await touch("touchStart", directX, directY);
  await touch("touchMove", directX + 23, directY);
  await touch("touchEnd");
  await touch("touchStart", directX, directY);
  await touch("touchCancel");
  const firstFinger = {x: directBox.x + directBox.width / 2, y: directY, id: 1};
  const secondFinger = {x: firstFinger.x + 60, y: directY, id: 2};
  await t.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [firstFinger]});
  await t.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [firstFinger, secondFinger]});
  await t.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [firstFinger, {...secondFinger, x: secondFinger.x + 45}]});
  await touch("touchEnd");
  await finish();
  assert.equal(await direct.getAttribute("data-pressed"), null);
  assert.equal(unexpectedVotes.length, 0, "leaving a shortcut, cancelling touch or adding a finger must not record an answer");
  await page.waitForFunction(color => getComputedStyle(document.querySelector("#pass-today")).backgroundColor === color, idleColor);
  page.off("request", countVote);
  for(const [id,field] of [["#pass-today","passToday"],["#master-word","masterWord"]]){
    await clear();
    const box=await page.locator(id).boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
    const vote=page.waitForRequest(r=>r.url().endsWith("/api/vote"));
    const style=()=>page.locator(id).evaluate(e=>({active:e.matches(":active"),transform:getComputedStyle(e).transform,background:getComputedStyle(e).backgroundColor}));
    const before=await style();
    await touch("touchStart",x,y);await page.waitForTimeout(80);const downStyle=await style();await touch("touchEnd",x,y);
    assert.notEqual(downStyle.background,before.background,"touch must show feedback before finger-up");
    assert.notEqual(downStyle.transform,before.transform,"touch press should slightly compress the action");
    assert.equal((await vote).postDataJSON()[field],true);
    await finish();assert.ok((await log()).filter(x=>x[0]==="swipe-content").length>=2);
  }
  await page.locator("#reveal").tap();
  await page.waitForFunction(()=>document.querySelector("#reveal").getAttribute("aria-expanded")==="true");
  await page.waitForTimeout(290);
  const delayVote=async r=>{await new Promise(resolve=>setTimeout(resolve,700));return r.continue()};
  await page.route("**/api/vote",delayVote);
  await clear();
  const beforeSlowVote = await word();
  const pending=page.waitForRequest(r=>r.url().endsWith("/api/vote"));
  const face = await page.locator(".card-front").boundingBox();
  await drag(-face.width + 48, 0, {x: face.x + face.width - 24, y: face.y + 86});
  await pending;
  await page.waitForTimeout(320);
  const duringDelay = await page.evaluate(() => {
    const content = document.querySelector("#swipe-content");
    const {transform, opacity} = getComputedStyle(content);
    return {
      opacity: +opacity, displacement: Math.abs(new DOMMatrixReadOnly(transform).m41), width: content.clientWidth,
      flipping: document.querySelector("#review-frame").hasAttribute("data-flipping"),
      word: document.querySelector("#word").textContent, locked: content.inert,
      cue: +getComputedStyle(document.querySelector("#swipe-cue")).opacity,
    };
  });
  assert.equal(duringDelay.opacity,1,"a pending write must not animate the old card away");
  assert.equal(duringDelay.flipping,false);
  assert.equal(duringDelay.word, beforeSlowVote);
  assert.ok(duringDelay.displacement <= duringDelay.width / 4, "a long swipe must keep the word readable while saving");
  assert.equal(duringDelay.locked, true, "notes cannot be changed while the old card is waiting to leave");
  assert.equal(duringDelay.cue, 1, "keep the cue until the card starts leaving");
  await finish();
  await checkCueFade("swipe-content", -1);
  await page.unroute("**/api/vote",delayVote);

  const rejectVote=r=>r.fulfill({status:503,json:{error:"测试：作答未保存"}});
  await page.route("**/api/vote",rejectVote);
  await page.locator("#reveal").tap();
  await page.waitForFunction(()=>document.querySelector("#reveal").getAttribute("aria-expanded")==="true");
  await page.waitForTimeout(290);
  const beforeFailure=await word();
  await clear();
  await drag(-120,0);
  await page.getByText("测试：作答未保存",{exact:true}).waitFor();
  await finish();
  assert.equal(await word(),beforeFailure);
  assert.equal(await page.locator("#swipe-content").evaluate(e=>getComputedStyle(e).opacity),"1");
  assert.equal((await log()).filter(x=>x[0]==="swipe-content").length,1,"on write failure only slide back into place");
  await checkCueFade("swipe-content");
  await page.locator("#details").evaluate(node => {
    const paragraph = document.createElement("p");
    paragraph.id = "long-test-answer";
    paragraph.textContent = "这是测试滚动与保存提示的一段长释义。".repeat(180);
    node.append(paragraph);
    document.querySelector(".shell").scrollTop = 600;
  });
  const toolbarBottom = await page.locator("#review-toolbar").evaluate(toolbar => toolbar.getBoundingClientRect().bottom);
  const alertBottom = await page.locator("#review-error").evaluate(alert => alert.getBoundingClientRect().bottom);
  assert.ok(toolbarBottom < 0 && alertBottom > 0);
  const scrolled = await drag(-120, 0, {x: 225, y: alertBottom + 35});
  assert.ok(scrolled.position === "forward" && scrolled.starGap >= 0 && scrolled.movingRight < 72 &&
    scrolled.screenY >= alertBottom && scrolled.opacity > 0);
  await page.getByText("测试：作答未保存", {exact: true}).waitFor();
  await finish();
  const error = await page.getByText("测试：作答未保存", {exact: true}).boundingBox();
  assert.ok(error.y >= 0 && error.y + error.height < 852, "a save error should be visible without scrolling to the top");
  await page.locator("#long-test-answer").evaluate(node => node.remove());
  await page.unroute("**/api/vote",rejectVote);

  for (const phase of ["exit", "entry"]) {
    const before = await word();
    await page.locator("#swipe-content").evaluate((content, phase) => {
      const animate = content.animate;
      content.animate = function (frames, options) {
        if (frames.at(-1).opacity === (phase === "exit" ? 0 : 1)) {
          delete content.animate;
          throw new DOMException("测试：切词动画不可用", "InvalidStateError");
        }
        return animate.call(content, frames, options);
      };
    }, phase);
    await direct.tap();
    await finish();
    assert.notEqual(await word(), before, "a saved result should appear even when the " + phase + " animation fails");
    assert.equal(await page.locator("#review-error").isVisible(), false);
    await page.evaluate(() => requestUndo());
    await finish();
    assert.equal(await word(), before);
  }

  await page.emulateMedia({reducedMotion:"reduce"});
  await clear();
  const reducedBox = await direct.boundingBox();
  const reducedX = reducedBox.x + reducedBox.width / 2;
  const reducedY = reducedBox.y + reducedBox.height / 2;
  const color = () => direct.evaluate(button => getComputedStyle(button).backgroundColor);
  const unpressedColor = await color();
  await touch("touchStart", reducedX, reducedY);
  assert.notEqual(await color(), unpressedColor, "reduced motion should retain the pressed color");
  assert.equal(await direct.evaluate(button => getComputedStyle(button).transform), "none");
  await touch("touchEnd");
  await page.waitForFunction(()=>!document.querySelector("#pass-today").disabled);

  assert.equal((await log()).filter(x=>x[0]==="swipe-content").length,0);
  const pressedCard = await (await ctx.request.get(new URL("/api/state", url).href)).json();
  const pressedBox = await direct.boundingBox();
  page.on("request", countVote);
  await touch("touchStart", pressedBox.x + pressedBox.width / 2, pressedBox.y + pressedBox.height / 2);
  await post("/api/vote", {
    key: pressedCard.current.key, date: pressedCard.date, reviews: pressedCard.current.reviews,
    order: pressedCard.current.order, remembered: true, passToday: true,
  });
  await page.evaluate(() => refreshState());
  assert.notEqual(await word(), pressedCard.current.word);
  await touch("touchEnd");
  await finish();
  assert.equal(unexpectedVotes.length, 0, "a press that began on the prior card should not answer the replacement card");
  page.off("request", countVote);
  await page.emulateMedia({reducedMotion: "no-preference"});
  for (let remaining = 0; remaining < 8 && await direct.isVisible(); remaining++) {
    await clear();
    await direct.tap();
    await finish();
  }
  await page.locator("#review-empty").getByText("今天的任务已完成").waitFor();
  const leaving = await log();
  const toolbarOut = leaving.find(([id]) => id === "review-toolbar");
  assert.ok(parseFloat(toolbarOut[2]) >= 44);
  assert.equal(toolbarOut[3], "0px", "the slot should collapse as the old sheet leaves");
  assert.equal(leaving.find(([id]) => id === "card-direct-actions")[3], "translateX(-40px)");
  const topOnlyCard = await page.locator("#review-frame").evaluate(frame => frame.getBoundingClientRect().top);
  await clear();
  const completed = await drag(122, 0, {surface: "#review-empty", x: 78});
  assert.ok(completed.position === "undo" && completed.left < 20 && completed.top < 20 && completed.opacity > 0,
    "the completion panel should give the same undo cue as a word card");
  await page.locator("#flashcard").waitFor({state: "visible"});
  await finish();
  assert.ok((await log()).some(([target]) => target === "review-empty"), "undo should animate the visible completion panel");
  await checkCueFade("review-empty", 1);
  const restored = await log();
  const toolbarIn = restored.find(([id]) => id === "review-toolbar");
  const fullToolbarHeight = parseFloat(toolbarIn[3]);
  assert.equal(toolbarIn[2], "0px");
  assert.ok(fullToolbarHeight >= 44);
  assert.equal(restored.find(([id]) => id === "card-direct-actions")[2], "translateX(-24px)");
  assert.ok(Math.abs(await page.locator("#review-frame").evaluate(frame => frame.getBoundingClientRect().top) -
    topOnlyCard - fullToolbarHeight) < 1, "the new card should make room for the restored sheet");
  for (const fallback of [false, true]) {
    if (fallback) await page.evaluate(() => { document.startViewTransition = undefined; });
    await page.locator('nav button[data-view="stats"]').tap();
    await page.locator("#stats-view").waitFor({state: "visible"});
    if (!fallback) await pinch(195, 145);
    await page.evaluate(() => {
      for (const destination of ["library", "settings", "add", "review"]) {
        document.querySelector(`nav button[data-view="${destination}"]`).click();
      }
    });
    await page.waitForFunction(() => document.body.dataset.view === "review" && !pendingNavigation &&
      !document.querySelector(".shell").classList.contains("page-capture"));
    assert.equal(await page.locator('nav button[aria-current="page"]').count(), 1);
    assert.equal(await direct.isEnabled(), true, "rapid page switches should return to a usable review card");
  }
  await page.locator('nav button[data-view="settings"]').tap();
  const timeSettings = page.locator(".time-settings");
  const summary = timeSettings.locator("summary");
  const title = await summary.locator("h2").boundingBox();
  await touch("touchStart", title.x + title.width / 2, title.y + title.height / 2);
  await page.waitForTimeout(680);
  const held = await summary.evaluate(node => ({
    highlight: getComputedStyle(node).webkitTapHighlightColor,
    selectable: getComputedStyle(node).userSelect,
    selection: getSelection().toString(),
  }));
  await touch("touchCancel");
  assert.deepEqual(held, {highlight: "rgba(0, 0, 0, 0)", selectable: "none", selection: ""});
  await summary.tap();
  assert.equal(await timeSettings.getAttribute("open"), "");
  await summary.tap();
  assert.equal(await timeSettings.getAttribute("open"), null);
  assert.deepEqual(errors,[]);
  console.log("Android review motion PASS: gesture cue handoffs, sheet transitions, vote dock, pinch, touch cancellation, slow and failed saves, scroll, completion undo, reduced motion, rapid navigation, and settings long press.");
 } finally {await browser.close();proc.kill();await new Promise(r=>proc.on("exit",r));lines.close();await rm(appDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
