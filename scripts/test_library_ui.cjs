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
    const choose = async (control, option) => {
      await css("#" + control + "-control").click();
      await page.getByRole("option", {name: option, exact: true}).click();
    };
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
    await post("/api/settings", {goal: 4, dailyGoal: 3, limit: 2, showIPA: true, online: false, rollover: "00:00"});
    const payload = {text: "crucial, subtle", format: "words"};
    const preview = await post("/api/import-preview", payload);
    await post("/api/import", {...payload, token: preview.token});
    await css('nav button[data-view="library"]').click();
    await visible("共 2 个");
    const backToTop = css("#library-top");
    assert.equal(await backToTop.isVisible(), false, "a short list does not need a floating button");
    await choose("filter", "已收藏");
    await visible("还没有收藏的单词");
    await css("#library-empty-action").click();
    await visible("共 2 个");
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
    await choose("selection-scope", "全选结果");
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
    assert.equal(await css("#selection-scope-control").isEnabled(), false);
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
    await visible("共 2 个");
    assert.ok(await css("#search").evaluate(node => node === document.activeElement));

    await css("#filter-control").click();
    await page.getByRole("option", {name:"回收站", exact:true}).click();
    await visible("回收站是空的");
    await css("#library-empty-action").click();
    await visible("共 2 个");
    assert.match(await css("#filter-control").innerText(), /全部单词/);

    await page.route("**/api/cards?*", route => new URL(route.request().url()).searchParams.get("query") === "subtle"
      ? route.fulfill({status: 503, contentType: "application/json", body: '{"error":"Test error"}'})
      : route.fallback());
    await css("#search").fill("subtle");
    await visible("无法加载词库");
    assert.equal(await css("#export-list").isEnabled(), false);
    await page.unroute("**/api/cards?*");
    await css("#library-empty-action").click();
    await visible("共 1 个");
    assert.equal(await css("#search").inputValue(), "subtle");
    assert.equal(await css("#word-list").getAttribute("aria-busy"), "false");

    const batchWords = Array.from({length: 124}, (_, index) =>
      "sample " + String.fromCharCode(97 + Math.floor(index / 26), 97 + index % 26));
    const batchPayload = {text: batchWords.join("\n"), format: "words"};
    const batchPreview = await post("/api/import-preview", batchPayload);
    await post("/api/import", {...batchPayload, token: batchPreview.token});
    await css("#search").fill("sample ");
    await visible("共 124 个");
    await choose("sort", "英文 Z–A");
    await css(`[data-word-key="${batchWords.at(-1)}"]`).waitFor({state:"visible"});
    assert.equal(await css("#word-list .word-row").count(), 48);
    assert.equal(await css("#prev-page, #next-page").count(), 0);
    await choose("selection-scope", "选前 N 个");
    await css("#first-selection-count").fill("50");
    await css("#first-selection-submit").click();
    await visible("已选 50 个");
    for (const rendered of [96, 124]) {
      await css(".shell").evaluate(shell => shell.scrollTo({top: shell.scrollHeight}));
      await page.waitForFunction(rendered => document.querySelector("#word-list").childElementCount === rendered, rendered);
    }
    assert.deepEqual(await css("#word-list .word-row").evaluateAll(rows => rows.map(row => row.dataset.wordKey)),
      [...batchWords].reverse(), "scrolling should reveal the entire ordered result without duplicates");
    assert.equal(await css("#word-list input:checked").count(), 50);
    await choose("selection-scope", "反选");
    await visible("已选 74 个");
    assert.equal(await css("#word-list input:checked").count(), 74);
    await choose("batch-action", "重新学习");
    assert.equal(await css("#action-title").innerText(), "重新学习 · 74 个单词");
    assert.equal(await css("#action-words-list").textContent(), batchWords.slice(0, 74).reverse().join("、"));
    assert.equal(await css("#reset-plan").isChecked(), true);
    assert.equal(await css("#reset-plan-count").textContent(), "连对 3 次");
    await css("#reset-once").check();
    let writes = 0, failWrite = true, committed = false;
    const routeBatch = async route => {
      writes++;
      assert.deepEqual(route.request().postDataJSON(), {keys: batchWords.slice(0, 74).reverse(), firstDay: "once"});
      if (failWrite) return route.fulfill({status: 503, json: {error: "测试：批量写入失败"}});
      const response = await route.fetch();
      committed = response.ok();
      return route.fulfill({response});
    };
    let releaseList, reportList;
    const refreshing = new Promise(resolve => { reportList = resolve; });
    const holdList = new Promise(resolve => { releaseList = resolve; });
    const routeList = async route => {
      if (!committed) return route.continue();
      reportList();
      await holdList;
      return route.fulfill({status: 503, json: {error: "测试：词库刷新失败"}});
    };
    let releaseState;
    const holdState = new Promise(resolve => { releaseState = resolve; });
    const routeState = async route => {
      if (!committed) return route.continue();
      await holdState;
      return route.fulfill({status: 503, json: {error: "测试：重学后的复习状态未刷新"}});
    };
    await page.route("**/api/batch/reset", routeBatch);
    await page.route("**/api/cards?*", routeList);
    await page.route("**/api/state", routeState);
    try {
      await css("#action-confirm").click();
      await page.getByText("测试：批量写入失败", {exact: true}).waitFor();
      assert.equal(await css("#action-dialog").isVisible(), true);
      assert.equal(await css("#reset-once").isChecked(), true);
      assert.equal(await css("#selection-count").innerText(), "已选 74 个");
      assert.equal(committed, false);
      failWrite = false;
      await css("#action-confirm").click();
      await refreshing;
      await css("#action-dialog").waitFor({state:"hidden"});
      await visible("已处理 74 个单词：重新学习。");
      assert.equal(await css("#word-list").evaluate(list => list.inert), true);
      assert.equal(await css("#toggle-selection").isEnabled(), false);
      assert.equal(await css("#word-list input[type=checkbox]:visible").count(), 0);
      releaseList();
      await visible("无法加载词库");
      await visible("已处理 74 个单词：重新学习。词库暂未刷新，请重试加载，无需再次操作。");
      assert.equal(await css("#word-list .word-row").count(), 0);
      assert.equal(writes, 2);
      const history = await context.request.get(new URL("/api/history/" + batchWords[0], url).href);
      assert.equal((await history.json()).filter(x => x.kind === "reset").length, 1);
    } finally {
      releaseList();
      await page.unroute("**/api/batch/reset", routeBatch);
      await page.unroute("**/api/cards?*", routeList);
    }
    try {
      await css("#library-empty-action").click();
      await visible("共 124 个");
      await visible("已处理 74 个单词：重新学习。");
      await css("#toggle-selection").click();
      await css("#word-list input[type=checkbox]").first().check();
      await choose("batch-action", "重新学习");
      assert.equal(await css("#reset-once").isChecked(), true,
        "the most recent saved choice should be selected before the review refresh finishes");
      await css("#action-dialog [data-close]").click();
      await css("#toggle-selection").click();
    } finally {
      releaseState();
      await page.unroute("**/api/state", routeState);
    }
    for (const rendered of [96, 124]) {
      await css(".shell").evaluate(shell => shell.scrollTo({top: shell.scrollHeight}));
      await page.waitForFunction(rendered => document.querySelector("#word-list").childElementCount === rendered, rendered);
    }
    const offset = await css(".shell").evaluate(shell => shell.scrollTop);
    await backToTop.waitFor({state: "visible"});
    const topButtonBox = await backToTop.boundingBox();
    assert.ok(topButtonBox.x > viewport.width * .7 && topButtonBox.y > viewport.height * .65);
    if (android) {
      const nav = await css(".sidebar").boundingBox();
      assert.ok(topButtonBox.y + topButtonBox.height < nav.y, "the floating button must stay above Android navigation");
      await backToTop.tap();
    } else {
      await page.emulateMedia({reducedMotion: "no-preference"});
      await backToTop.press("Enter");
    }
    await page.waitForFunction(() => document.querySelector(".shell").scrollTop === 0);
    await backToTop.waitFor({state: "hidden"});
    assert.equal(await page.evaluate(() => document.activeElement.id), "library-title");
    await visible("共 124 个");
    await css(".shell").evaluate((shell, offset) => shell.scrollTo({top: offset, behavior: "instant"}), offset);
    const pageShift = !android && page.waitForFunction(() => document.body.dataset.view === "settings" &&
      document.documentElement.style.getPropertyValue("--page-shift") === "16px");
    await css('nav button[data-view="settings"]').click();
    await css("#daily-goal").waitFor({state:"visible"});
    if (!android) {
      await pageShift;
      await page.waitForFunction(() => !document.querySelector(".shell").classList.contains("page-capture"));
      await page.emulateMedia({reducedMotion: "reduce"});
    }
    assert.equal(await backToTop.isVisible(), false);
    assert.equal(await css("#first-review-mode").count(), 0);
    const saved = page.waitForResponse(response => response.url().endsWith("/api/settings") && response.status() === 200);
    await css("#daily-goal").fill("4");
    await css("#daily-goal").press("Enter");
    const {settings} = await (await saved).json();
    assert.equal(settings.dailyGoal, 4);
    assert.equal(settings.relearnDefaultOnce, true, "the daily plan should not change the next reset dialog");
    await css("#settings-learning-tab").press("ArrowRight");
    assert.equal(await css("#settings-display-tab").getAttribute("aria-selected"), "true");
    assert.equal(await css("#show-ipa").isVisible(), true);
    assert.equal(await css("#shortcut-settings").isVisible(), !android);
    await page.getByText("词典与联网", {exact:true}).click();
    assert.equal(await css("#online").isVisible(), true);
    await css("#settings-data-tab").click();
    assert.equal(await css("#transfer-export").isVisible(), true);
    assert.equal(await css("#daily-goal").isVisible(), false);
    await css('nav button[data-view="library"]').click();
    await visible("共 124 个");
    assert.equal(await css("#word-list .word-row").count(), 124);
    assert.ok(Math.abs(await css(".shell").evaluate(shell => shell.scrollTop) - offset) < 2, "settings should restore the word list position");
    await css('nav button[data-view="settings"]').click();
    await css("#settings-learning-tab").click();
    assert.equal(await css("#daily-goal").inputValue(), "4");
    await css('nav button[data-view="review"]').click();
    assert.equal(await css("#card-direct-actions").isVisible(), false, "no actions before studying");
    await css("#start-review").click();
    const favorite = css("#favorite-toggle");
    await favorite.waitFor({state: "visible"});
    const starredWord = await css("#word").innerText();
    const activateStar = () => android ? favorite.tap() : favorite.press("Enter");
    const favoriteFill = () => favorite.locator(".icon").evaluate(icon => getComputedStyle(icon).fill);
    assert.equal(await favorite.getAttribute("aria-pressed"), "false");
    assert.equal(await favoriteFill(), "none");
    let finishFavorite;
    const heldFavorite = new Promise(resolve => { finishFavorite = resolve; });
    const holdFavorite = async route => { await heldFavorite; await route.continue(); };
    const favoriteRoute = "**/api/favorite/*";
    await page.route(favoriteRoute, holdFavorite);
    try {
      const writing = page.waitForRequest(favoriteRoute);
      await activateStar();
      assert.deepEqual((await writing).postDataJSON(), {favorite: true});
      assert.equal(await favorite.getAttribute("aria-pressed"), "true");
      assert.notEqual(await favoriteFill(), "none");
      await css('nav button[data-view="library"]').click();
      assert.equal(await css("#review-view").isVisible(), true, "leaving for the library should wait for the saved star");
    } finally {
      finishFavorite();
      await page.unroute(favoriteRoute, holdFavorite);
    }
    await visible("共 124 个");
    await choose("filter", "已收藏");
    await visible("共 1 个");
    assert.equal(await css("#word-list h3 > span").first().innerText(), starredWord);
    await choose("filter", "全部单词");
    await visible("共 124 个");
    await css('nav button[data-view="review"]').click();
    await page.waitForFunction(() => document.body.dataset.view === "review" && !pendingNavigation);
    assert.equal(await favorite.getAttribute("aria-pressed"), "true");
    const rejectFavorite = route => route.fulfill({status: 503, json: {error: "收藏保存失败"}});
    await page.route(favoriteRoute, rejectFavorite);
    await activateStar();
    await css("#review-error").getByText("收藏保存失败").waitFor({state: "visible"});
    await page.unroute(favoriteRoute, rejectFavorite);
    assert.equal(await favorite.getAttribute("aria-pressed"), "true", "a failed write should restore the saved star");
    if (android) await favorite.tap();
    else {
      await favorite.click();
      assert.equal(await page.evaluate(() => document.activeElement.id), "review-view",
        "clicking the star should return focus to Windows review shortcuts");
    }
    await page.waitForFunction(() => document.querySelector("#favorite-toggle").getAttribute("aria-pressed") === "false" &&
      !document.querySelector("#favorite-toggle").hasAttribute("aria-disabled"));
    assert.equal(await favoriteFill(), "none");
    const bar = css("#card-direct-actions");
    const bounds = id => css(id).evaluate(node => {
      const {x, y, width, height} = node.getBoundingClientRect();
      return {x, y, width, height};
    });
    const aligned = async () => {
      const card = await bounds("#review-frame");
      const actions = await bounds("#card-direct-actions");
      assert.ok(Math.abs(card.x - actions.x) < 1 && Math.abs(card.width - actions.width) < 1,
        "the bar should match the card's horizontal edges");
      assert.ok(Math.abs(actions.y + actions.height - card.y) < 1,
        "the back sheet should meet the front card with no page-colored gap");
      return actions;
    };
    await bar.waitFor({state: "visible"});
    const split = await aligned();
    const paperShades = () => bar.evaluate(node => {
      const ctx = document.createElement("canvas").getContext("2d");
      const luminance = color => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data].slice(0,3).reduce((a,b) => a + b, 0);
      };
      return [document.body, node, document.querySelector("#review-frame")]
        .map(e => luminance(getComputedStyle(e).backgroundColor));
    });
    const shades = await paperShades();
    assert.ok(shades[0] < shades[1] && shades[1] < shades[2], "rear paper shade should sit between page and front card");
    assert.ok(shades[1] - shades[0] > .65 * (shades[2] - shades[0]), "rear paper should be close in shade to the front card");
    const dayPart = await bounds("#pass-today");
    const masteryPart = await bounds("#master-word");
    assert.ok(Math.abs(dayPart.width - masteryPart.width) < 1 && dayPart.x + dayPart.width < masteryPart.x);
    assert.ok(dayPart.height >= 44 && masteryPart.height >= 44, "both actions should be easy to tap");
    if (!android) await page.setViewportSize({width: 710, height: 555});
    const originalAppearance = await page.evaluate(() => {
      const root = document.documentElement;
      const original = {theme: root.dataset.theme, fontSize: root.style.fontSize};
      root.dataset.theme = "dark";
      root.style.fontSize = "21px";
      return original;
    });
    const large = await aligned();
    const darkShades = await paperShades();
    assert.ok(darkShades[0] < darkShades[1] && darkShades[1] < darkShades[2], "the rear paper should stay distinct in dark mode");
    const largeDay = await bounds("#pass-today");
    const largeMastery = await bounds("#master-word");
    assert.ok(largeDay.x >= large.x && largeMastery.x + largeMastery.width <= large.x + large.width + 1);
    assert.ok(Math.abs(largeDay.width - largeMastery.width) < 1, "the actions should stay evenly divided at larger font sizes");
    await page.evaluate(({theme, fontSize}) => {
      const root = document.documentElement;
      if (theme === undefined) delete root.dataset.theme;
      else root.dataset.theme = theme;
      root.style.fontSize = fontSize;
    }, originalAppearance);
    if (!android) await page.setViewportSize(viewport);
    if (process.env.REVIEW_LAYOUT_SHOTS) {
      await page.screenshot({path: process.env.REVIEW_LAYOUT_SHOTS + "/review-" + viewport.width + "-two.png"});
    }
    const submitReview = async (id, key) => {
      const result = page.waitForResponse(response => response.url().endsWith("/api/vote") && response.status() === 200);
      if (key) {
        await css("#review-view").focus();
        await page.keyboard.press(key);
      } else await css(id).click();
      const response = await result;
      return {request: response.request().postDataJSON(), result: await response.json()};
    };
    await css("#reveal").click();
    await submitReview("#forgot");
    await css("#master-word").waitFor({state: "hidden"});
    await css(".shell").evaluate(shell => shell.scrollTo({top: 0, behavior: "instant"}));
    const whole = await aligned();
    assert.ok(Math.abs((await bounds("#pass-today")).width - whole.width) <= 2,
      "the only available action should fill the bar");
    assert.ok(Math.abs(split.height - whole.height) < 1, "going from two shortcuts to one should not shift the card");
    if (process.env.REVIEW_LAYOUT_SHOTS) {
      await page.screenshot({path: process.env.REVIEW_LAYOUT_SHOTS + "/review-" + viewport.width + "-one.png"});
    }
    await page.evaluate(() => requestUndo());
    await css("#master-word").waitFor({state: "visible"});
    const mastered = await submitReview("#master-word");
    assert.equal(mastered.request.masterWord, true);
    assert.equal(mastered.result.graduated, true);
    await css("#reveal").click();
    await page.waitForFunction(() => document.querySelector("#answer").getAttribute("aria-hidden") === "false");
    await css("#card-direct-actions").waitFor({state: "visible"});
    assert.equal(await css("#pass-today").isEnabled(), true, "the quick action still works with the answer open");
    if (android) {
      await css("#details .detail-group").first().waitFor({state: "visible"});
      await css("#details").evaluate(node => {
        const long = document.createElement("p");
        long.id = "test-long-definition";
        long.textContent = "这是用于验证长释义滚动交互的测试文字。".repeat(150);
        node.append(long);
      });
      await css(".shell").evaluate(shell => shell.scrollTo({top: 0, behavior: "instant"}));
      const beforeScroll = await bounds("#card-direct-actions");
      await css(".shell").evaluate(shell => shell.scrollTo({top: shell.scrollHeight, behavior: "instant"}));
      const scrolled = await css(".shell").evaluate(shell => shell.scrollTop);
      assert.ok(scrolled > 0, "the answer should extend beyond the mobile viewport");
      const afterScroll = await bounds("#card-direct-actions");
      assert.ok(afterScroll.y + afterScroll.height < 0 && Math.abs(beforeScroll.y - afterScroll.y - scrolled) < 1,
        "quick actions should scroll out of view with the card");
      await css("#test-long-definition").evaluate(node => node.remove());
    }
    const correct = await submitReview("#pass", android ? undefined : "2");
    assert.equal(correct.request.masterWord, false);
    assert.equal(correct.result.graduated, false);
    if (!android) {
      await page.emulateMedia({reducedMotion: "no-preference"});
      await css("#swipe-content").evaluate(card => {
        window.cardMotion = [];
        const animate = card.animate;
        card.animate = function (frames, options) {
          window.cardMotion.push(frames);
          return animate.call(this, frames, options);
        };
      });
    }
    const today = await submitReview("#pass-today");
    assert.equal(today.request.passToday, true);
    assert.equal(today.result.dayPassed, true);
    assert.equal(today.result.graduated, false);
    if (!android) {
      await page.waitForFunction(() => !document.querySelector("#review-frame").hasAttribute("aria-busy"));
      const frames = await page.evaluate(() => window.cardMotion);
      assert.equal(frames.length, 2, "Windows should animate both halves of a card switch");
      assert.match(frames[0].at(-1).transform, /^translateX\(-/);
      assert.equal(frames[1][0].transform, "translateX(24px)");
      await page.emulateMedia({reducedMotion: "reduce"});
    }
    await css('nav button[data-view="add"]').click();
    // A failed write keeps the CSV and confirmation available. A committed
    // write closes the dialog even if either independent refresh fails.
    const makeCSV = word => "word,pos,meaning,examples,exampleTranslation,etymology,note\n" +
      `${word},n.,测试资料,An example.,例句,构词,记忆提示`;
    await input.fill(makeCSV("harbor"));
    let releasePreview;
    const holdPreview = new Promise(resolve => { releasePreview = resolve; });
    const delayedPreview = async route => {
      const response = await route.fetch();
      await holdPreview;
      return route.fulfill({response});
    };
    await page.route("**/api/import-preview", delayedPreview);
    try {
      const requested = page.waitForRequest("**/api/import-preview");
      await importButton.click();
      await requested;
      await css('nav button[data-view="stats"]').click();
      await css("#stats-view").waitFor();
      releasePreview();
      await page.waitForFunction(() => !importPreviewPending);
      assert.equal(await css("#action-dialog").isVisible(), false, "a late preview must not open over another page");
      await css('nav button[data-view="add"]').click();
      assert.equal(await input.inputValue(), makeCSV("harbor"), "leaving during preview should preserve the draft");
    } finally {
      releasePreview();
      await page.unroute("**/api/import-preview", delayedPreview);
    }
    for (const [failure, word] of [["import-status", "terrain"], ["state", "harbor"], ["import", "anchor"]]) {
      const endpoint = "**/api/" + failure;
      let injectFailure = true;
      let committed = 0;
      let requests = 0;
      const importRoute = async route => {
        requests++;
        if (failure === "import" && injectFailure) {
          await route.fulfill({status: 503, json: {error: "测试：写入失败"}});
          return;
        }
        const response = await route.fetch();
        if (response.ok()) committed++;
        await route.fulfill({response});
      };
      const refreshRoute = route => injectFailure && committed
        ? route.fulfill({status: 503, json: {error: "测试：刷新失败"}}) : route.continue();
      await page.route("**/api/import", importRoute);
      if (failure !== "import") await page.route(endpoint, refreshRoute);
      try {
        const csv = makeCSV(word);
        await input.fill(csv);
        await importButton.click();
        await css("#action-confirm").click();
        if (failure === "import") {
          await page.getByText("测试：写入失败", {exact: true}).waitFor();
          assert.equal(await css("#action-dialog").isVisible(), true);
          assert.equal(await input.inputValue(), csv);
          assert.equal(committed, 0);
          injectFailure = false;
          await css("#action-confirm").click();
        }
        await css("#action-dialog").waitFor({state: "hidden"});
        assert.equal(await input.inputValue(), "");
        const status = failure === "import" ? "已导入 1 个单词。" :
          "已导入 1 个单词。部分信息暂未刷新，可切换页面查看，无需重新导入。";
        await page.getByText(status, {exact: true}).waitFor();
        assert.equal(requests, failure === "import" ? 2 : 1);
        assert.equal(committed, 1);
        const history = await context.request.get(new URL("/api/history/" + word, url).href);
        assert.equal(history.status(), 200);
        assert.deepEqual((await history.json()).map(entry => entry.kind), ["add"]);
      } finally {
        await page.unroute("**/api/import", importRoute);
        if (failure !== "import") await page.unroute(endpoint, refreshRoute);
      }
    }
    await css('nav button[data-view="library"]').click();
    await css("#search").fill("terrain");
    await visible("共 1 个");
    await css("#toggle-selection").click();
    await choose("selection-scope", "全选结果");
    await choose("batch-action", "移入回收站");
    const noReviewRefresh = route => route.fulfill({status: 503, json: {error: "测试：复习刷新失败"}});
    await page.route("**/api/state", noReviewRefresh);
    try {
      await css("#action-confirm").click();
      await css("#action-dialog").waitFor({state: "hidden"});
      await visible("已处理 1 个单词：移入回收站。复习状态暂未刷新，无需再次操作。");
      await visible("没有匹配的单词");
    } finally {
      await page.unroute("**/api/state", noReviewRefresh);
    }
    await choose("filter", "回收站");
    await visible("共 1 个");
    await css("#toggle-selection").click();
    await choose("selection-scope", "全选结果");
    await choose("batch-action", "从回收站恢复");
    await css("#action-confirm").click();
    await css("#action-dialog").waitFor({state: "hidden"});
    await visible("已处理 1 个单词：恢复词条。");
    const trashHistory = await context.request.get(new URL("/api/history/terrain", url).href);
    assert.deepEqual((await trashHistory.json()).map(x => x.kind).sort(), ["add", "remove", "restore"]);
    for (const [exportPath, fileId, extension, writePath, extraWord] of [
      ["/api/transfer/export", "#transfer-file", ".lexi", "/api/transfer/commit", "wayfarer"],
      ["/api/backup", "#restore-file", ".json", "/api/restore", "forthcoming"],
    ]) {
      const backup = await context.request.get(new URL(exportPath, url).href);
      assert.equal(backup.status(), 200);
      const snapshot = await backup.body();
      const extra = {format: "words", text: extraWord};
      const draft = await post("/api/import-preview", extra);
      await post("/api/import", {...extra, token: draft.token});
      await css('nav button[data-view="settings"]').click();
      let releaseSettings, oldSettings;
      let settingsAttempts = 0;
      if (fileId === "#restore-file") {
        const holdSettings = new Promise(resolve => { releaseSettings = resolve; });
        oldSettings = async route => {
          settingsAttempts++;
          await holdSettings;
          return route.fulfill({status: 503, json: {error: "测试：原设置保存失败"}});
        };
        await page.route("**/api/settings", oldSettings);
        await css("#settings-learning-tab").click();
        const requested = page.waitForRequest("**/api/settings");
        await css("#daily-goal").fill("9");
        await css("#daily-goal").press("Enter");
        await requested;
      }
      await css("#settings-data-tab").click();
      if (fileId === "#transfer-file") {
        let releaseFile;
        const holdFile = new Promise(resolve => { releaseFile = resolve; });
        const delayFile = async route => {
          const response = await route.fetch();
          await holdFile;
          return route.fulfill({response});
        };
        await page.route("**/api/transfer/preview", delayFile);
        try {
          const requested = page.waitForRequest("**/api/transfer/preview");
          await css(fileId).setInputFiles({name: "snapshot.lexi", mimeType: "application/json", buffer: snapshot});
          await requested;
          await css("#settings-learning-tab").click();
          releaseFile();
          await page.waitForFunction(() => !document.querySelector("#transfer-import").disabled);
          assert.equal(await css("#action-dialog").isVisible(), false, "an abandoned file preview should not reopen on a different tab");
          await css("#settings-data-tab").click();
        } finally {
          releaseFile();
          await page.unroute("**/api/transfer/preview", delayFile);
        }
      }
      await css(fileId).setInputFiles({
        name: "snapshot" + extension, mimeType: "application/json", buffer: snapshot,
      });
      await css("#action-dialog").waitFor({state: "visible"});

      let attempts = 0, writes = 0, failWrite = true, failReload = true;
      const doWrite = async route => {
        attempts++;
        if (failWrite) return route.fulfill({status: 503, json: {error: "测试：恢复写入失败"}});
        const response = await route.fetch();
        if (response.ok()) writes++;
        await route.fulfill({response});
      };
      const reload = route => writes && failReload
        ? route.fulfill({status: 503, json: {error: "测试：恢复后刷新失败"}}) : route.continue();
      await page.route("**" + writePath, doWrite);
      await page.route("**/api/state", reload);
      try {
        await css("#action-confirm").click();
        if (oldSettings) {
          assert.equal(attempts, 0, "restore should wait for an already submitted settings write");
          releaseSettings();
        }
        await page.getByText("测试：恢复写入失败", {exact: true}).waitFor();
        assert.equal(await css("#action-dialog").isVisible(), true);
        assert.equal(await css("#restore-result").isVisible(), false);
        assert.equal(writes, 0);
        failWrite = false;
        await css("#action-confirm").click();
        await css("#action-dialog").waitFor({state: "hidden"});
        await page.getByText("学习数据已保存，但页面暂未能载入。请重试加载，无需再次导入或恢复。", {exact:true}).waitFor();
        assert.equal(await css("#settings-view").evaluate(view => view.inert), true);
        assert.equal(await css("nav").evaluate(nav => nav.inert), true);
        assert.equal(writes, 1);
        failReload = false;
        await css("#retry-restored-view").click();
        await page.getByText("学习数据已保存，已载入新的学习进度。", {exact:true}).waitFor();
        assert.equal(await css("#review-view").isVisible(), true);
        assert.equal(await css("nav").evaluate(nav => nav.inert), false);
        assert.equal(attempts, 2, "reload must not resubmit a restore");
        if (oldSettings) assert.equal(settingsAttempts, 1, "restore should not resubmit abandoned settings");
        const extraCard = await context.request.get(new URL("/api/card/" + extraWord, url).href);
        assert.equal(extraCard.status(), 404, "the extra word was absent from the restored snapshot");
        const known = await context.request.get(new URL("/api/history/terrain", url).href);
        assert.deepEqual((await known.json()).map(x => x.kind).sort(), ["add", "remove", "restore"]);
      } finally {
        if (oldSettings) {
          releaseSettings();
          await page.unroute("**/api/settings", oldSettings);
        }
        await page.unroute("**" + writePath, doWrite);
        await page.unroute("**/api/state", reload);
      }
    }
    assert.deepEqual(failures, []);
    console.log(`Library UI PASS (${viewport.width}px): favorites, back to top, continuous scrolling, selection, per-batch relearning, study settings, mastery actions, import, and restore recovery.`);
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
