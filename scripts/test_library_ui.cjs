// Usage: node scripts/test_library_ui.cjs /path/to/lexigo
// Requires Playwright Chromium; CHROMIUM may name a system executable.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { createInterface } = require("node:readline");
const { chromium } = require("playwright");

async function run(browser, viewport, android) {
  const data = await mkdtemp(join(tmpdir(), "lexigo-library-"));
  const app = spawn(resolve(process.argv[2]), ["--serve"], {
    env: { ...process.env, WORDREVIEW_DATA: data }, stdio: ["ignore", "pipe", "inherit"],
  });
  const gone = new Promise((resolve, reject) => {
    app.once("exit", resolve);
    app.once("error", reject);
  });
  const lines = createInterface({input: app.stdout});
  let context;
  try {
    const url = await Promise.race([
      new Promise(resolve => lines.once("line", resolve)),
      gone.then(code => { throw new Error("App exited at startup: " + code); }),
    ]);
    context = await browser.newContext({viewport, reducedMotion: "reduce", isMobile: android, hasTouch: android});
    const page = await context.newPage();
    page.setDefaultTimeout(7000);
    const failures = [];
    page.on("pageerror", error => failures.push(error.message));
    const css = selector => page.locator(selector);
    const visible = text => css("#library-view").getByText(text, {exact: true}).waitFor({state: "visible"});
    if (android) {
      const cssText = await readFile(join(__dirname, "../assets/android.css"), "utf8");
      await page.route("**/android.css", route => route.fulfill({contentType: "text/css", body: cssText}));
    }
    await page.route(new URL("/", url).href, async route => {
      const response = await route.fetch();
      const html = await response.text();
      const body = android ? html
        .replace("</head>", '<link rel="stylesheet" href="/android.css"></head>')
        .replace("<body ", '<body class="platform-android" ')
        : html.replace("<html ", `<html data-review-shortcuts="windows" data-review-keys='{"reveal":"Enter","forgot":"1","remember":"2","next":"Enter","undo":"Ctrl+Z"}' `);
      await route.fulfill({response, body});
    });
    await page.goto(url);
    // Open the page directly after the startup redirect has set the session cookie.
    await page.goto(new URL("/", url).href);
    assert.equal(await page.evaluate(() => document.body.classList.contains("platform-android")), android);
    if (!android) assert.equal(await css("html").getAttribute("data-review-shortcuts"), "windows");
    if (await css("#guide-confirm").isVisible()) await css("#guide-confirm").click();
    await css('nav button[data-view="library"]').click();
    await visible("词库还是空的");
    assert.equal(await css("#export-list").isEnabled(), false);
    await css("#library-empty-action").click();
    await css("#add-view").waitFor({state:"visible"});
    // Hold file reads so preview cannot submit the older input while a new file loads.
    const input = css("#add-input");
    const importButton = css("#add-submit");
    const file = css("#word-file");
    await input.fill("crucial");
    await page.evaluate(() => {
      const original = File.prototype.arrayBuffer;
      window.finishWordFile = {};
      File.prototype.arrayBuffer = function () {
        return new Promise((resolve, reject) => {
          window.finishWordFile[this.name] = () => original.call(this).then(resolve, reject);
        });
      };
    });
    const pick = (name, buffer) => file.setInputFiles({name, mimeType: "text/plain", buffer});
    const finish = name => page.evaluate(name => window.finishWordFile[name](), name);
    await pick("first.txt", Buffer.from("subtle"));
    await page.waitForFunction(() => typeof window.finishWordFile["first.txt"] === "function");
    assert.equal(await input.inputValue(), "crucial");
    assert.equal(await importButton.isEnabled(), false, "preview must be disabled while a replacement file reads");
    await pick("second.txt", Buffer.from("abundance"));
    await finish("first.txt");
    assert.equal(await input.inputValue(), "crucial");
    assert.equal(await importButton.isEnabled(), false, "stale read must not unlock newer read");
    await finish("second.txt");
    await page.waitForFunction(() => document.querySelector("#add-input").value === "abundance");
    assert.equal(await importButton.isEnabled(), true);
    await pick("invalid.txt", Buffer.from([0xff]));
    await finish("invalid.txt");
    await page.waitForFunction(() => document.querySelector("#import-status").textContent.includes("输入框内容未更改"));
    assert.equal(await input.inputValue(), "abundance");
    assert.equal(await importButton.isEnabled(), true);
    await pick("late.txt", Buffer.from("ignore"));
    await input.fill("manual");
    await finish("late.txt");
    assert.equal(await input.inputValue(), "manual");
    assert.equal(await importButton.isEnabled(), true);
    const post = async (path, body) => {
      const response = await context.request.post(new URL(path, url).href, {
        headers: {Origin: new URL(url).origin}, data: body,
      });
      assert.equal(response.status(), 200, await response.text());
      return response.json();
    };
    await post("/api/settings", {goal: 1, dailyGoal: 1, limit: 2, showIPA: true, online: false, rollover: "00:00"});
    const payload = {text: "crucial, subtle", format: "words"};
    const preview = await post("/api/import-preview", payload);
    await post("/api/import", {...payload, token: preview.token});
    await css('nav button[data-view="library"]').click();
    await visible("共 2 个 · 第 1 / 1 页");
    assert.equal(await css("#word-list input[type=checkbox]:visible").count(), 0);
    if (android) {
      const card = css(".word-main").first();
      await card.scrollIntoViewIfNeeded();
      const {x, y, width, height} = await card.boundingBox();
      const touch = await context.newCDPSession(page);
      await touch.send("Input.dispatchTouchEvent", {type:"touchStart", touchPoints:[{x:x + width / 2, y:y + height / 2}]});
      await visible("已选 1 个");
      await touch.send("Input.dispatchTouchEvent", {type:"touchEnd", touchPoints:[]});
      assert.equal(await css("#word-list input:checked").count(), 1);
      assert.equal(await page.evaluate(() => window.wordReviewBack()), true);
      assert.equal(await css("#library-view").isVisible(), true, "back should leave multi-select inside the library");
      assert.equal(await css("#word-list input[type=checkbox]:visible").count(), 0);
    }
    await css("#toggle-selection").click();
    await css("#select-all").click();
    await visible("已选 2 个");

    // Force an older successful request to finish after the newer search.
    let observed, release;
    const started = new Promise(resolve => { observed = resolve; });
    const held = new Promise(resolve => { release = resolve; });
    let finished;
    const late = new Promise(resolve => { finished = resolve; });
    await page.route("**/api/cards?*", async route => {
      if (new URL(route.request().url()).searchParams.get("query") === "crucial") {
        observed();
        await held;
        await route.continue();
        finished();
      } else await route.continue();
    });
    await css("#search").fill("crucial");
    assert.equal(await css("#select-all").isEnabled(), false);
    assert.equal(await css("#export-list").isEnabled(), false);
    assert.equal(await css("#word-list").getAttribute("aria-busy"), "true");
    try {
      await started;
      await css("#search").fill("zzzzz");
      await visible("没有匹配的单词");
      assert.equal(await css("#selection-count").innerText(), "");
    } finally { release(); }
    await late;
    await visible("没有匹配的单词");
    await css("#library-empty-action").click();
    await visible("共 2 个 · 第 1 / 1 页");
    assert.ok(await css("#search").evaluate(node => node === document.activeElement));

    await css("#filter-control").click();
    await page.getByRole("option", {name:"回收站", exact:true}).click();
    await visible("回收站是空的");
    await css("#library-empty-action").click();
    await visible("共 2 个 · 第 1 / 1 页");
    assert.match(await css("#filter-control").innerText(), /全部单词/);

    await page.route("**/api/cards?*", route => new URL(route.request().url()).searchParams.get("query") === "subtle"
      ? route.fulfill({status: 503, contentType: "application/json", body: '{"error":"Test error"}'})
      : route.fallback());
    await css("#search").fill("subtle");
    await visible("无法加载词库");
    assert.equal(await css("#export-list").isEnabled(), false);
    await page.unroute("**/api/cards?*");
    await css("#library-empty-action").click();
    await visible("共 1 个 · 第 1 / 1 页");
    assert.equal(await css("#search").inputValue(), "subtle");
    assert.equal(await css("#word-list").getAttribute("aria-busy"), "false");

    const batchWords = Array.from({length: 60}, (_, index) =>
      "sample " + String.fromCharCode(97 + Math.floor(index / 26), 97 + index % 26));
    const batchPayload = {text: batchWords.join("\n"), format: "words"};
    const batchPreview = await post("/api/import-preview", batchPayload);
    await post("/api/import", {...batchPayload, token: batchPreview.token});
    await css("#search").fill("sample ");
    await visible("共 60 个 · 第 1 / 3 页");
    await css("#sort-control").click();
    await page.getByRole("option", {name:"英文 Z–A", exact:true}).click();
    await css('[data-word-key="sample ch"]').waitFor({state:"visible"});
    await css("#select-first").click();
    await css("#first-selection-count").fill("50");
    await css("#first-selection-submit").click();
    await visible("已选 50 个");
    await css("#next-page").click();
    await visible("共 60 个 · 第 2 / 3 页");
    await css("#next-page").click();
    await visible("共 60 个 · 第 3 / 3 页");
    await css('[data-word-key="sample aa"]').waitFor({state:"visible"});
    assert.equal(await css("#word-list input:checked").count(), 2, "the first 50 must span all three pages");
    await css("#invert-selection").click();
    await visible("已选 10 个");
    assert.equal(await css("#word-list input:checked").count(), 10);
    await css("#batch-action-control").click();
    await page.getByRole("option", {name:"重新学习", exact:true}).click();
    assert.equal(await css("#action-title").innerText(), "重新学习 · 10 个单词");
    assert.equal(await css("#action-words-list").textContent(), batchWords.slice(0, 10).reverse().join("、"));
    const submitted = page.waitForRequest(request => request.url().endsWith("/api/batch/reset"));
    await css("#action-confirm").click();
    assert.deepEqual((await submitted).postDataJSON().keys, batchWords.slice(0, 10).reverse());
    await css("#action-dialog").waitFor({state:"hidden"});
    assert.equal(await css("#word-list input[type=checkbox]:visible").count(), 0);
    await css('nav button[data-view="settings"]').click();
    assert.equal(await css("#relearn-once").isChecked(), false);
    const saved = page.waitForResponse(response => response.url().endsWith("/api/settings") && response.status() === 200);
    await css("#relearn-once").check();
    assert.equal((await (await saved).json()).settings.relearnOnce, true);
    assert.deepEqual(failures, []);
    console.log(`Library UI PASS (${viewport.width}px): empty and stale searches, sorting, multi-select, cross-page actions and relearn setting.`);
  } finally {
    await context?.close();
    app.kill();
    await gone;
    lines.close();
    await rm(data, {recursive: true, force: true});
  }
}

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  try {
    await run(browser, {width: 1180, height: 830}, false);
    await run(browser, {width: 360, height: 800}, true);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
