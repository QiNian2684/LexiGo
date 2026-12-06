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
  const finish=()=>page.waitForFunction(()=>!document.querySelector("#review-frame").hasAttribute("aria-busy")&&!document.querySelector("#swipe-content").getAnimations().length);
  const t=await ctx.newCDPSession(page);
  const touch=(type,x,y)=>t.send("Input.dispatchTouchEvent",{type,touchPoints:type==="touchEnd"?[]:[{x,y}]});
  const drag=async(dx,dy,opt={})=>{
    const b=await page.locator(".card-front").boundingBox();
    const x=opt.x??(b.x+b.width*.57),y=opt.y??(b.y+30);
    await touch("touchStart",x,y);
    for(let i=1;i<=7;i++) await touch("touchMove",x+dx*i/7,y+dy*i/7);
    const whileTouch=await page.evaluate(()=>{
      const e=document.querySelector("#swipe-cue");
      const cue=e.getBoundingClientRect(), card=document.querySelector("#flashcard").getBoundingClientRect();
      return {
        position:e.dataset.gesture, opacity:+getComputedStyle(e).opacity,
        centerX:cue.x+cue.width/2-(card.x+card.width/2),
        centerY:cue.y+cue.height/2-(card.y+card.height/2),
        left:cue.x-card.x, right:card.right-cue.right, top:cue.y-card.y
      };
    });
    await touch("touchEnd",x+dx,y+dy);return whileTouch;
  };
  await page.waitForFunction(()=>document.querySelector("#word").textContent.length>0);
  const original=await word();
  await clear();const down=await drag(0,103);await page.waitForFunction(()=>document.querySelector("#reveal").getAttribute("aria-expanded")==="true");
  assert.ok(down.position==="reveal" && Math.abs(down.centerX)<1 && Math.abs(down.centerY)<1 && down.opacity>0);assert.ok((await log()).some(x=>x[0]==="answer"));
  await page.waitForTimeout(300);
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
  const pending=page.waitForRequest(r=>r.url().endsWith("/api/vote"));
  await drag(-120,0);await pending;
  await page.waitForTimeout(320);
  const duringDelay=await page.evaluate(()=>({
    opacity:+getComputedStyle(document.querySelector("#swipe-content")).opacity,
    flipping:document.querySelector("#review-frame").hasAttribute("data-flipping"),
    word:document.querySelector("#word").textContent
  }));
  assert.equal(duringDelay.opacity,1,"a pending write must not animate the old card away");
  assert.equal(duringDelay.flipping,false);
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
  await page.unroute("**/api/vote",rejectVote);

  await page.emulateMedia({reducedMotion:"reduce"});
  await clear();
  await page.locator("#pass-today").tap();
  await page.waitForFunction(()=>!document.querySelector("#pass-today").disabled);

  assert.equal((await log()).filter(x=>x[0]==="swipe-content").length,0);
  assert.deepEqual(errors,[]);
  console.log("Android review motion PASS: reveal, left and right swipes, next, touch feedback, slow and failed saves, reduced motion.");
 } finally {await browser.close();proc.kill();await new Promise(r=>proc.on("exit",r));lines.close();await rm(appDir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
