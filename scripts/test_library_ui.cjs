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
      await page.route(new URL("/", url).href, async route => {
        const response = await route.fetch();
        const body = (await response.text())
          .replace("</head>", '<link rel="stylesheet" href="/android.css"></head>')
          .replace("<body ", '<body class="platform-android" ');
        await route.fulfill({response, body});
      });
    }
    await page.goto(url);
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
    assert.deepEqual(failures, []);
    console.log(`Library UI PASS (${viewport.width}px): empty library, stale responses and actions, filters, focus, and retry.`);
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
