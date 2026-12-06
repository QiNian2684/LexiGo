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
  const finish = () => page.waitForFunction(() => !document.querySelector("#review-frame").hasAttribute("aria-busy") &&
    !document.querySelector("#swipe-content").getAnimations().length && !document.querySelector("#review-empty").getAnimations().length);
  const t=await ctx.newCDPSession(page);
  const touch = (type, x, y) => t.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchStart" || type === "touchMove" ? [{x, y}] : [],
  });
  const drag=async(dx,dy,opt={})=>{
    const surface = opt.surface ?? "#flashcard";
    const b = await page.locator(surface === "#flashcard" ? ".card-front" : surface).boundingBox();
    const x=opt.x??(b.x+b.width*.57),y=opt.y??(b.y+30);
    await touch("touchStart",x,y);
    for(let i=1;i<=7;i++) await touch("touchMove",x+dx*i/7,y+dy*i/7);
    const whileTouch=await page.evaluate(surface=>{
      const e=document.querySelector("#swipe-cue");
      const cue=e.getBoundingClientRect(), card=document.querySelector(surface).getBoundingClientRect();
      return {
        position:e.dataset.gesture, opacity:+getComputedStyle(e).opacity,
        centerX:cue.x+cue.width/2-(card.x+card.width/2),
        centerY:cue.y+cue.height/2-(card.y+card.height/2),
        left:cue.x-card.x, right:card.right-cue.right, top:cue.y-card.y, screenY:cue.y,
      };
    }, surface);
    await touch("touchEnd",x+dx,y+dy);return whileTouch;
  };
  await page.waitForFunction(()=>document.querySelector("#word").textContent.length>0);
  const original=await word();
  await drag(0, 27);
  assert.equal(await page.locator("#reveal").getAttribute("aria-expanded"), "false", "short downward drags should cancel");
  await clear();const down=await drag(0,103);await page.waitForFunction(()=>document.querySelector("#reveal").getAttribute("aria-expanded")==="true");
  assert.ok(down.position==="reveal" && Math.abs(down.centerX)<1 && Math.abs(down.centerY)<1 && down.opacity>0);assert.ok((await log()).some(x=>x[0]==="answer"));
  await page.waitForTimeout(300);
  await drag(-33, 0);
  await finish();
  assert.equal(await word(), original, "short horizontal drags should cancel");
  await clear();const left=await drag(-121,0);await page.waitForFunction(w=>document.querySelector("#word").textContent!==w,original);await finish();
  assert.ok(left.position==="forward" && left.right<20 && left.top<20 && left.opacity>0);assert.ok((await log()).filter(x=>x[0]==="swipe-content").length>=2);
  await clear();const right=await drag(119,0);await finish();assert.equal(await word(),original);
  assert.ok(right.position==="undo" && right.left<20 && right.top<20 && right.opacity>0);assert.ok((await log()).filter(x=>x[0]==="swipe-content").length>=2);
  await page.locator("#forgot").tap();
  await page.locator("#forgot").getByText("下一单词",{exact:true}).waitFor({state:"visible"});
  await clear();
  const inPlace=await drag(112,0);
  await page.locator("#forgot").getByText("没记住",{exact:true}).waitFor({state:"visible"});
  assert.equal(await word(),original);
  assert.ok(inPlace.position==="undo" && inPlace.left<20 && inPlace.top<20);
  assert.equal((await log()).filter(x=>x[0]==="swipe-content").length,1,"in-place undo should spring back without a flip");
  await finish();await page.waitForTimeout(400);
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
  await finish();
  assert.equal(await direct.getAttribute("data-pressed"), null);
  assert.equal(unexpectedVotes.length, 0, "leaving a shortcut or cancelling touch must not record an answer");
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
  await drag(-face.width + 48, 0, {x: face.x + face.width - 24});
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
  assert.equal(duringDelay.cue, 0, "the drag cue should clear when the finger is lifted");
  await finish();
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
  await page.locator("#details").evaluate(node => {
    const paragraph = document.createElement("p");
    paragraph.id = "long-test-answer";
    paragraph.textContent = "这是测试滚动与保存提示的一段长释义。".repeat(180);
    node.append(paragraph);
    document.querySelector(".shell").scrollTop = 600;
  });
  const toolbarBottom = await page.locator("#review-toolbar").evaluate(toolbar => toolbar.getBoundingClientRect().bottom);
  const scrolled = await drag(-120, 0, {x: 225, y: toolbarBottom + 35});
  assert.ok(scrolled.position === "forward" && scrolled.right < 20 && scrolled.screenY >= toolbarBottom && scrolled.opacity > 0);
  await page.getByText("测试：作答未保存", {exact: true}).waitFor();
  await finish();
  const error = await page.getByText("测试：作答未保存", {exact: true}).boundingBox();
  assert.ok(error.y >= 0 && error.y + error.height < 852, "a save error should be visible without scrolling to the top");
  await page.locator("#long-test-answer").evaluate(node => node.remove());
  await page.unroute("**/api/vote",rejectVote);

  const wordBeforeMotionFailure = await word();
  await page.locator("#swipe-content").evaluate(content => {
    const animate = content.animate;
    content.animate = function () {
      content.animate = animate;
      throw new DOMException("测试：动画不可用", "InvalidStateError");
    };
  });
  await direct.tap();
  await finish();
  assert.notEqual(await word(), wordBeforeMotionFailure, "the saved result must be shown even if the animation fails");
  assert.equal(await page.locator("#review-error").isVisible(), false);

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
  for (let remaining = 0; remaining < 8 && await direct.isVisible(); remaining++) {
    await direct.tap();
    await finish();
  }
  await page.locator("#review-empty").getByText("今天的任务已完成").waitFor();
  await page.emulateMedia({reducedMotion: "no-preference"});
  await clear();
  const completed = await drag(122, 0, {surface: "#review-empty", x: 78});
  assert.ok(completed.position === "undo" && completed.left < 20 && completed.top < 20 && completed.opacity > 0,
    "the completion panel should give the same undo cue as a word card");
  await page.locator("#flashcard").waitFor({state: "visible"});
  await finish();
  assert.ok((await log()).some(([target]) => target === "review-empty"), "undo should animate the visible completion panel");
  for (const fallback of [false, true]) {
    if (fallback) await page.evaluate(() => { document.startViewTransition = undefined; });
    await page.locator('nav button[data-view="stats"]').tap();
    await page.locator("#stats-view").waitFor({state: "visible"});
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
  assert.deepEqual(errors,[]);
  console.log("Android review motion PASS: gestures, touch cancellation, slow and failed saves, scroll, completion undo, reduced motion, and rapid navigation.");
 } finally {await browser.close();proc.kill();await new Promise(r=>proc.on("exit",r));lines.close();await rm(appDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
