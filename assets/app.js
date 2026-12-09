"use strict";

const el = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];
const mobile = document.body.classList.contains("platform-android");
const windowsReview = document.documentElement.dataset.reviewShortcuts === "windows";
const shell = document.querySelector(".shell");
const controls = window.WordReviewControls;
const wordList = el("word-list");
const libraryTail = el("library-tail");
const libraryTop = el("library-top");
const libraryBatchSize = 48;
const libraryObserver = globalThis.IntersectionObserver && new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting) && view === "library" && !librarySearchPending) appendLibraryRows();
}, {root: mobile || windowsReview ? shell : null, rootMargin: "0px 0px 400px"});
const wordPreview = el("word-preview");
const reviewToolbar = el("review-toolbar");
const reviewShortcuts = el("card-direct-actions");
const reviewFrame = el("review-frame");
const reviewStart = el("review-start");
const flashcard = el("flashcard");
const emptyPanel = el("review-empty");
const swipeContent = el("swipe-content");
const cardFront = swipeContent.querySelector(".card-front");
const favoriteToggle = el("favorite-toggle");
const swipeCue = el("swipe-cue");
const answerPanel = el("answer");
const answerContent = answerPanel.firstElementChild;
const revealButton = el("reveal");
const revealIcon = revealButton.querySelector(".icon");
const actionDialog = el("action-dialog");
const shortcutDialog = el("shortcut-dialog");
const voteDock = el("vote-dock");
const voteActions = el("vote-actions");
const barRaised = {transform: "translateY(0%)", opacity: 1};
const barLowered = {transform: "translateY(100%)", opacity: 0};
const navigation = document.querySelector(".nav");
const navigationButtons = [...navigation.querySelectorAll("button[data-view]")];
const navigationIndicator = navigation.querySelector(".nav-indicator");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const views = ["review", "add", "library", "stats", "settings"];
const settingsTabs = all("#settings-tabs [role='tab']");
const editFields = ["word", "meaning", "pos", "ipa", "ipaUK", "ipaUS", "examples",
  "exampleTranslation", "etymology", "collocations", "note", "personalNote"];
const dayFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "long", day: "numeric", weekday: "long",
});

let state, revealed, practice, editing, confirmation;
let view = "review";
let viewRequest = 0;
let stateRequest = 0;
let pendingNavigation;
let pageTransition;
let fallbackPageAnimation;
let answerAnimation;
let revealRequest = 0;
let voteBarAnimations;
let voteBarVisible = false;
let settingsFrom = "review";
let settingsOffset = 0;
let studying = false;
let busy = false;
let swiping = false;
let swipeReturn;
let swipeCueAnimation;
let editTimer, editJob;
let settingsDraft, settingsJob, settingsSaved;
let reviewKeys = windowsReview ? JSON.parse(document.documentElement.dataset.reviewKeys) : undefined;
let recordingShortcut;
let shortcutJob;
let savedNote = "";
let favoriteWrite;
let noteClock = 0;
let noteTimer, noteJob;
let wordFileRequest = 0;
let wordFileFormat = "";
let wordFileReading = false;
let importPreviewPending = false;
let imported = [];
let restoreWriting = false;
let restoringView = false;
let dataFileRequest = 0;
let nativeTransferIntent;
let importPending = false;
let listRequest = 0;
let libraryRows = [];
let libraryGoal;
let libraryLookupActive = false;
let searchTimer;
let librarySearchPending = false;
let libraryBatchResult;
let preview, previewStart, previewDismiss;
let librarySelecting = false;
const selected = new Map();

async function request(path, data, options = {}) {
  if (data !== undefined) Object.assign(options, {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data),
  });
  return fetch(path, options).catch(() => {
    throw new Error(mobile ? "无法连接到LexiGo。请退出并重新打开应用。" : "无法连接到LexiGo。请双击 LexiGo.exe 重新打开。");
  });
}

async function api(path, data, options) {
  const response = await request(path, data, options);
  const content = await response.json();
  if (!response.ok) {
    const error = new Error(content.error || "操作未成功，请重试。");
    error.status = response.status;
    throw error;
  }
  return content;
}

function message(id, text = "") {
  const target = el(id);
  target.textContent = text;
  target.hidden = !text;
}

function showError(error) {
  const reviewing = view === "review";
  message("review-error", reviewing ? error?.message : "");
  message("error", reviewing ? "" : error?.message);
}
function keyPath(key) { return encodeURIComponent(key); }

function button(label, activate, extra = "") {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "quiet " + extra;
  item.textContent = label;
  item.addEventListener("click", activate);
  return item;
}

function link(label, url) {
  const item = document.createElement("a");
  item.textContent = label;
  item.href = url;
  item.target = "_blank";
  item.rel = "noopener noreferrer";
  return item;
}

function sameCard(a, b) {
  return a?.key === b?.key && a?.order === b?.order && a?.reviews === b?.reviews;
}

function motionOptions(token, easing = "--motion-ease") {
  const style = getComputedStyle(document.documentElement);
  return {duration: parseFloat(style.getPropertyValue(token)), easing: style.getPropertyValue(easing).trim()};
}

function applyState(next, force = false) {
  const changed = !sameCard(state?.current, next.current) || state?.date !== next.date;
  const displayChanged = state?.settings.showIPA !== next.settings.showIPA;
  const onlineChanged = state?.settings.online !== next.settings.online;
  const retained = !force && (state?.waitingForNext || next.waitingForNext) && state?.date === next.date && revealed?.key === next.current?.key;
  state = next;
  if ((changed || force) && !practice && !retained) clearAnswer();
  renderReview();
  if ((displayChanged || onlineChanged) && revealed) renderDetails(revealed);
  if (onlineChanged && next.settings.online && revealed && answerExpanded()) refreshRevealedDetails().catch(showError);
  if (next.waitingForNext && studying && view === "review" && !practice && !busy && !answerExpanded() && !el("reveal").disabled) toggleReveal();
}

async function refreshState(intent = viewRequest, {recoverReview = false} = {}) {
  if (restoringView || (!recoverReview && (busy || swiping))) return;
  const request = ++stateRequest;
  const old = state;
  const current = () => request === stateRequest && intent === viewRequest && state === old &&
    (recoverReview || (!busy && !swiping));
  try {
    let next = await api("/api/state");
    if (!current()) return;
    const reviewing = view === "review" || (view === "settings" && settingsFrom === "review");
    if (old && (old.date !== next.date || !old.current && next.current) && studying && reviewing && !practice && !noteDirty()) {
      next = await api("/api/review/start", {});
    }
    if (current() && !noteDirty()) applyState(next);
  } catch (error) {
    if (current()) throw error;
  }
}

function hasReviewShortcuts(next) {
  return studying && !practice && !!next.current && !next.current.recall;
}

function renderFavorite(card = practice || (studying && state?.current)) {
  const marked = favoriteWrite && favoriteWrite.key === card?.key ? favoriteWrite.favorite : Boolean(card?.favorite);
  favoriteToggle.setAttribute("aria-pressed", String(marked));
  favoriteToggle.title = marked ? "取消收藏" : "收藏单词";
  if (favoriteWrite) favoriteToggle.setAttribute("aria-disabled", "true");
  else favoriteToggle.removeAttribute("aria-disabled");
}

function toggleFavorite() {
  const card = practice || (studying && state?.current);
  if (!card || view !== "review" || busy || swiping || pendingNavigation || favoriteWrite) return;
  const {key} = card;
  const favorite = !card.favorite;
  showError();
  const job = api("/api/favorite/" + keyPath(key), {favorite}, {keepalive: true}).then(result => {
    const saved = Boolean(result.favorite);
    if (state?.current?.key === key) state = {...state, current: {...state.current, favorite: saved}};
    if (practice?.key === key) practice = {...practice, favorite: saved};
  }, showError).finally(() => {
    favoriteWrite = undefined;
    renderFavorite();
  });
  favoriteWrite = {key, favorite, job};
  renderFavorite(card);
}

function renderReview() {
  if (!state) return;
  const next = state;
  const days = next.exam?.days;
  const title = el("review-title");
  title.classList.toggle("exam-countdown", !practice);
  title.textContent = practice ? "提前复习" : days === 0 ? "今天考试"
    : days < 0 ? "考试日期已过" : `距考试还有 ${days} 天`;
  el("date").textContent = dayFormat.format(new Date(next.date + "T12:00:00"));
  el("study-summary").hidden = !!practice || !next.taskTotal;
  const completion = `今日进度 ${next.taskDone} / ${next.taskTotal}`;
  if (el("day-completion").textContent !== completion) el("day-completion").textContent = completion;
  el("day-meter").max = Math.max(1, next.taskTotal);
  el("day-meter").value = next.taskDone;
  el("review-empty").removeAttribute("aria-busy");
  el("session-tools").hidden = mobile || !studying || !!practice;
  const waiting = !practice && next.waitingForNext;
  el("forgot-label").textContent = waiting ? "下一单词" : "没记住";
  renderReviewKeys();
  voteActions.classList.toggle("awaiting-next", !!waiting);
  updateReviewControls();
  reviewShortcuts.hidden = !hasReviewShortcuts(next);
  el("master-word").hidden = !next.current?.canMaster;
  const current = practice || (studying && next.current);
  renderFavorite(current);
  flashcard.hidden = !current;
  reviewStart.hidden = !!practice || !!studying || !next.current;
  emptyPanel.hidden = !!practice || !!next.current;
  const regularDue = next.planned - next.remembered;
  const recallDue = next.due - regularDue;
  el("start-summary").textContent = regularDue
    ? `还有 ${regularDue} 个词待记忆${recallDue ? " · " + recallDue + " 个易错词待回顾" : ""}`
    : recallDue ? `${recallDue} 个易错词待回顾` : "";
  syncVoteBar();
  if (current) {
    if (el("word").textContent !== current.word) el("word").textContent = current.word;
    el("word").classList.toggle("long-word", current.word.length > 18);
    el("streak").hidden = !!practice;
    const dailyProgress = `今日连对 ${current.dailyCount} / ${current.dailyTarget}`;
    const regularProgress = current.relearning
      ? `重学首日 · ${current.canMaster ? "首答对当天过关" : dailyProgress}`
      : dailyProgress;
    const recallProgress = current.recallRetesting
      ? `易错词回顾 · 今日连对 ${current.recallCount || 0} / 3`
      : "易错词回顾 · 答对即通过";
    el("streak").textContent = practice ? "" : (current.recallPending || current.recall)
      ? (current.recall ? recallProgress : `${recallProgress} · ${regularProgress}`)
      : regularProgress + " · " + masteryProgress(current.streak, next.settings.goal);
    updateVoice();
  }
  if (!next.current) {
    if (!next.total) empty("词库还是空的", "先添加一批单词，再开始复习。", "add");
    else if (next.total === next.mastered && !next.taskTotal) empty("词库里的单词都掌握了", "可以在词库提前查看，也可以选词重新学习。", "library");
    else empty("今天的任务已完成", "", "", true);
  }
}

function updateReviewControls() {
  const blocked = busy || swiping || !!pendingNavigation;
  const waiting = !practice && state?.waitingForNext;
  const concealed = !answerExpanded();
  swipeContent.inert = blocked;
  el("start-review").disabled = el("empty-action").disabled = blocked;
  el("undo").disabled = !state?.canUndo || blocked;
  // The mobile dock stays visually unchanged during a flip. Inert locks it
  // even when both cards have their answers open.
  if (!mobile || !swiping) {
    el("pass").disabled = blocked || concealed || !!waiting;
    el("forgot").disabled = blocked || concealed;
  }
  el("pass-today").disabled = blocked || !!waiting;
  el("master-word").disabled = blocked || !!waiting;
  syncRevealGesture();
}

function focusReview() {
  if (windowsReview && view === "review") el("review-view").focus({preventScroll: true});
}

function syncRevealGesture() {
  if (!mobile) return;
  shell.toggleAttribute("data-swipe-reveal", view === "review" &&
    !!(practice || studying && state?.current) && !answerExpanded() &&
    !busy && !swiping && !pendingNavigation && !revealButton.disabled);
}

function masteryProgress(days, goal, mastered = false) {
  if (mastered) return `累计完成 ${days} 天`;
  if (days >= goal) return `累计完成 ${days} 天 · 需一天首答记住`;
  return `累计完成 ${days} / ${goal} 天`;
}

function empty(title, text, action, complete = false) {
  el("review-empty").classList.toggle("is-day-complete", complete);
  el("empty-title").textContent = title;
  message("empty-text", text);
  el("empty-action").hidden = !action;
  if (action) {
    el("empty-action").textContent = {add: "添加单词", library: "打开词库"}[action];
    el("empty-action").onclick = () => changeView(action);
  }
}

function clearAnswer() {
  revealRequest++;
  if (!swiping) clearSwipeCue();
  revealButton.disabled = false;
  clearTimeout(noteTimer);
  revealed = undefined;
  savedNote = "";
  setAnswerExpanded(false, false);
  el("personal-note").value = "";
  el("note-status").textContent = "";
  el("details").replaceChildren();
  el("card-metadata").replaceChildren();
  fitNote();
  el("details").scrollTop = 0;
  el("card-metadata").parentElement.scrollTop = 0;
  el("personal-note").scrollTop = 0;
}

function group(title, value, fallback, kind = "") {
  const wrapper = document.createElement("div");
  wrapper.className = "detail-group";
  const heading = document.createElement("h3");
  heading.textContent = title;
  const text = document.createElement("p");
  text.className = value ? kind : "placeholder";
  if (value && kind === "example") text.lang = "en";
  text.textContent = value || fallback;
  wrapper.append(heading, text);
  return wrapper;
}

function ipa(text) { return "/" + text.replace(/^\/+|\/+$/g, "") + "/"; }

function cardDetailSections(card, showIPA) {
  const missing = card.lookup === "pending" && state?.settings.online
    ? "等待在线词典补充。" : "暂无资料，可手动编辑。";
  const sound = [];
  if (showIPA) {
    if (card.ipaUK) sound.push("英 " + ipa(card.ipaUK));
    if (card.ipaUS) sound.push("美 " + ipa(card.ipaUS));
    if (!sound.length && card.ipa) sound.push(ipa(card.ipa));
  }
  const meaning = group("中文释义", card.meaning, missing, "meaning");
  const association = memorySection(card);
  const exampleSource = card.exampleBy || "";
  const machine = card.exampleTranslation && (card.exampleTranslationBy === "mymemory" ||
    card.exampleTranslationBy !== "manual" &&
      /^(simple-mt$|tatoeba-mt\||wiktionary-data\||simple-wikipedia\|)/.test(exampleSource));
  const fields = [
    meaning,
    ...(association ? [association] : []),
    group("英文例句", card.examples, missing, "example"),
    group(machine ? "例句翻译（机译）" : "例句翻译", card.exampleTranslation,
      card.translationPending && state?.settings.online ? "等待联网补译。" : "暂无对应译文。", "translation"),
  ];
  const sources = document.createElement("div");
  sources.className = "sources";
  if (card.ecdict) sources.append(link("ECDICT", "https://github.com/skywind3000/ECDICT"));
  if (/^https:\/\/en\.wiktionary\.org\/wiki\/Special:PermanentLink\/\d+#English$/.test(card.wikiSource || "")) {
    sources.append(link("Wiktionary", card.wikiSource), link("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"));
  }
  if (["simple", "simple-mt", "simple-edited"].includes(card.exampleBy)) {
    sources.append(link("例句 · Simple Wiktionary", "https://simple.wiktionary.org/wiki/" + encodeURIComponent(card.key)),
      link("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"));
  }
  if (/^tatoeba(?:-mt|-online)?\|/.test(exampleSource)) {
    for (const entry of exampleSource.split("|").slice(1)) {
      const [id, ...author] = entry.split(":");
      if (/^\d+$/.test(id)) sources.append(link("例句 · " + author.join(":"), "https://tatoeba.org/en/sentences/show/" + id));
    }
    sources.append(link("CC BY 2.0 FR", "https://creativecommons.org/licenses/by/2.0/fr/"));
  }
  if (exampleSource.startsWith("wiktionary-data|")) {
    sources.append(link("例句 · Wiktionary",
      "https://en.wiktionary.org/wiki/" + encodeURIComponent(exampleSource.split("|")[1]) + "#English"),
      link("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"));
  }
  const article = exampleSource.match(/^(simple-wikipedia|wikipedia-(?:online|context))\|(\d+)$/);
  if (article) {
    const simplified = article[1] === "simple-wikipedia";
    sources.append(link(simplified ? "例句 · Simple Wikipedia" : "例句 · Wikipedia",
      (simplified ? "https://simple.wikipedia.org/" : "https://en.wikipedia.org/") + "?curid=" + article[2]),
      simplified ? link("CC BY-SA 3.0", "https://creativecommons.org/licenses/by-sa/3.0/") :
        link("CC BY-SA 4.0", "https://creativecommons.org/licenses/by-sa/4.0/"));
  }
  if (card.exampleTranslationBy === "mymemory") {
    sources.append(link("译文 · MyMemory", "https://mymemory.translated.net/"));
  }
  return {fields, sound, sources};
}

function memorySection(card) {
  const custom = card.etymology?.trim();
  const primary = custom || card.memoryHint?.trim() || card.moreMemory?.trim();
  const tip = card.note?.trim();
  if (!primary && !tip) return;
  const association = document.createElement("div");
  association.className = "detail-group memory-association";
  const heading = document.createElement("h3");
  heading.textContent = "记忆联想";
  association.append(heading);
  const seen = new Set();
  const isNew = text => {
    if (!text) return false;
    const key = text.normalize("NFKC").trim().replace(/\s+/g, " ");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  for (const text of [primary, tip]) {
    if (!isNew(text)) continue;
    const line = document.createElement("p");
    line.className = "construction";
    line.textContent = text;
    association.append(line);
  }
  if (!custom && isNew(card.moreMemory?.trim())) association.append(referenceDisclosure("更多联想", card.moreMemory));
  return association;
}

function referenceDisclosure(label, value) {
  const reference = document.createElement("details");
  reference.className = "construction-details";
  const title = document.createElement("summary");
  title.textContent = label;
  const text = document.createElement("p");
  text.textContent = value;
  reference.append(title, text);
  return reference;
}

function appendReferenceData(card, destination) {
  if (card.rawEtymology && card.rawEtymology !== card.etymology) {
    destination.append(referenceDisclosure("原始词源资料", card.rawEtymology));
  }
  if (card.referenceTip && card.referenceTip !== card.note) {
    destination.append(referenceDisclosure("旧版参考提示", card.referenceTip));
  }
}

function renderDetails(card) {
  const {fields, sound, sources} = cardDetailSections(card, state?.settings.showIPA);
  sources.append(button("编辑卡片资料", async () => {
    const intent = viewRequest;
    try {
      await flushReviewEdits();
      if (intent === viewRequest && !busy && !swiping && !pendingNavigation && revealed?.key === card.key) await openEditor(card.key);
    } catch (error) { showError(error); }
  }));
  el("details").replaceChildren(...fields);
  const metadata = el("card-metadata");
  metadata.replaceChildren(...(sound.length ? [group("音标", sound.join(" · "))] : []));
  appendReferenceData(card, metadata);
  metadata.append(sources);
}

async function refreshRevealedDetails() {
  const before = revealed;
  if (!before) return;
  const result = await api("/api/card/" + keyPath(before.key));
  if (revealed === before &&
      ["lookup", "translationPending", "rawEtymology", "wikiSource", ...editFields].some(key => result[key] !== before[key])) {
    revealed = result;
    renderDetails(result);
  }
}

function answerExpanded() { return answerPanel.getAttribute("aria-hidden") === "false"; }

function reviewTiming(token, easing) {
  if (reducedMotion.matches || !swipeContent.animate) return;
  return {options: motionOptions(token, easing), animations: []};
}

function playReviewMotion(element, frames, timing, options = {}) {
  const animation = element.animate(frames, {...timing.options, fill: "both", ...options});
  if (timing.start != null) animation.startTime = timing.start;
  else if (!timing.animations.length) {
    // The frame clock starts after preparation, including any synchronous
    // measurement for the card and the dock. Pending effects hold frame zero.
    requestAnimationFrame(start => {
      timing.start = start;
      for (const motion of timing.animations) {
        if (motion.playState === "running") motion.startTime = start;
      }
    });
  }
  timing.animations.push(animation);
  return animation;
}

function resizeReviewElement(element, from, to, timing, options) {
  return playReviewMotion(element, [{height: from + "px"}, {height: to + "px"}], timing, options);
}

function currentMotionFrame(element) {
  const {transform, opacity} = getComputedStyle(element);
  return {transform, opacity};
}

function wantsVoteBar() {
  return view === "review" && studying && !!state?.current && !practice &&
    (windowsReview || answerExpanded());
}

function cancelVoteBarMotion() {
  for (const animation of voteBarAnimations || []) animation.cancel();
  voteBarAnimations = undefined;
}

function settleVoteBar(visible) {
  voteBarVisible = visible;
  voteDock.hidden = !visible;
  voteActions.inert = !visible || (mobile && swiping);
  cancelVoteBarMotion();
}

function moveVoteBar(visible, timing, options) {
  const from = voteDock.hidden ? barLowered : currentMotionFrame(voteActions);
  const height = voteDock.getBoundingClientRect().height;
  cancelVoteBarMotion();
  voteDock.hidden = false;
  const target = visible ? voteActions.getBoundingClientRect().height : 0;
  const motion = playReviewMotion(voteActions, [from, visible ? barRaised : barLowered], timing, options);
  voteBarAnimations = [motion];
  if (height !== target) voteBarAnimations.push(resizeReviewElement(voteDock, height, target, timing, options));
  return motion;
}

function syncVoteBar(timing) {
  // The flip owns both animation phases while the next card is being prepared.
  if (mobile && swiping) return;
  const visible = wantsVoteBar();
  if (visible === voteBarVisible) return;
  if (!mobile || !timing) {
    settleVoteBar(visible);
    return;
  }
  voteBarVisible = visible;
  voteActions.inert = !visible;
  try {
    const motion = moveVoteBar(visible, timing);
    motion.finished.then(() => {
      if (voteBarAnimations?.[0] === motion) settleVoteBar(visible);
    }).catch(() => {});
  } catch {
    settleVoteBar(visible);
  }
}

function settleAnswerMotion(expanded) {
  answerContent.hidden = !expanded;
  for (const animation of answerAnimation || []) animation.cancel();
  answerAnimation = undefined;
}

function closedAnswerHeight() {
  return parseFloat(getComputedStyle(answerPanel).minHeight);
}

function setAnswerExpanded(expanded, animate = true) {
  const changed = answerExpanded() !== expanded;
  if (!changed && animate) return;
  const timing = changed && animate ? reviewTiming("--motion-answer") : undefined;
  const visible = {opacity: 1, transform: "translateY(0)"};
  const concealed = {opacity: 0, transform: "translateY(-5px)"};
  const from = timing && answerAnimation ? currentMotionFrame(answerContent) : expanded ? concealed : visible;
  const height = timing && answerPanel.getBoundingClientRect().height;
  const rotation = timing && getComputedStyle(revealIcon).transform;

  if (timing) answerPanel.style.height = height + "px";
  settleAnswerMotion(expanded || !!timing);
  answerPanel.setAttribute("aria-hidden", String(!expanded));
  answerPanel.inert = !expanded;
  revealButton.setAttribute("aria-expanded", String(expanded));
  el("reveal-label").textContent = expanded ? "收起释义" : "查看中文释义";
  updateReviewControls();
  syncVoteBar(timing);
  if (expanded) fitNote();
  if (timing) {
    const style = expanded && getComputedStyle(answerContent);
    const target = expanded
      ? answerContent.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom)
      : closedAnswerHeight();
    const motions = [];
    answerAnimation = motions;
    try {
      const size = resizeReviewElement(answerPanel, height, target, timing);
      motions.push(size);
      motions.push(playReviewMotion(answerContent, [from, expanded ? visible : concealed], timing));
      motions.push(playReviewMotion(revealIcon, [
        {transform: rotation}, {transform: expanded ? "rotate(180deg)" : "rotate(0deg)"},
      ], timing));
      size.finished.then(() => {
        if (answerAnimation === motions) settleAnswerMotion(expanded);
      }).catch(() => {});
    } catch {
      settleAnswerMotion(expanded);
    } finally {
      answerPanel.style.height = "";
    }
  }
  if (expanded && swipeCue.dataset.gesture === "reveal") fadeSwipeCue(timing);
}

async function toggleReveal({animate = true, duringSlide = false, cardRequest} = {}) {
  const current = practice || state?.current;
  if (!current || (!studying && !practice) || busy || (swiping && !duringSlide) ||
      view !== "review" || revealButton.disabled) return;
  if (answerExpanded()) {
    if (!practice && state?.waitingForNext) return;
    if (answerPanel.contains(document.activeElement)) revealButton.focus({preventScroll: true});
    setAnswerExpanded(false, animate);
    return;
  }
  const intent = viewRequest;
  const request = ++revealRequest;
  revealButton.disabled = true;
  syncRevealGesture();
  try {
    if (!revealed) {
      const card = await (cardRequest || api("/api/card/" + keyPath(current.key)));
      if (view !== "review" || intent !== viewRequest || request !== revealRequest ||
          !sameCard(practice || state?.current, current) || (!studying && !practice) ||
          (swiping && !duringSlide)) return;
      savedNote = card.personalNote;
      el("personal-note").value = savedNote;
      noteClock = Math.max(noteClock, card.noteClock || 0);
      revealed = card;
      renderDetails(card);
    }
    setAnswerExpanded(true, animate);
  } catch (error) {
    if (intent === viewRequest && request === revealRequest) showError(error);
  } finally {
    if (request === revealRequest) {
      if (swipeCue.dataset.gesture === "reveal" && !swipeCueAnimation) {
        fadeSwipeCue(reviewTiming("--motion-card-in", "--motion-card-ease"));
      }
      revealButton.disabled = false;
      syncRevealGesture();
    }
  }
}

function noteDirty() { return !!revealed && el("personal-note").value !== savedNote; }

function fitNote() {
  if ((!mobile && !windowsReview) || CSS.supports("field-sizing", "content") || view !== "review" || !answerExpanded()) return;
  const note = el("personal-note");
  note.style.height = "auto";
  note.style.height = (note.scrollHeight + note.offsetHeight - note.clientHeight) + "px";
}

async function flushNote(background = false) {
  clearTimeout(noteTimer);
  while (noteJob) await noteJob;
  if (!noteDirty()) return;
  const key = revealed.key;
  const value = el("personal-note").value;
  const clock = noteClock;
  const job = api("/api/note/" + keyPath(key), {note: value, clock}, {keepalive: background});
  noteJob = job;
  try {
    const card = await job;
    if (revealed?.key === key && clock === noteClock) {
      savedNote = card.personalNote;
      if (savedNote !== value) { el("personal-note").value = savedNote; fitNote(); }
      el("note-status").textContent = "";
      el("note-status").classList.remove("note-error");
    }
  } catch (error) {
    if (revealed?.key === key && clock === noteClock) {
      el("note-status").textContent = "备注保存失败，请修改或离开编辑框后重试。";
      el("note-status").classList.add("note-error");
    }
    throw error;
  } finally { noteJob = undefined; }
}

async function flushReviewEdits() {
  await favoriteWrite?.job;
  await flushNote();
}

async function nextCard(beforeSwap) {
  if (!studying || practice || busy || pendingNavigation || !state?.waitingForNext) return;
  const {order} = state.current;
  busy = true;
  updateReviewControls();
  try {
    await flushReviewEdits();
    const result = await api("/api/review/next", {order});
    if (beforeSwap) await beforeSwap(result);
    showError();
    applyState(result, true);
    pageScroller().scrollTo({top: 0});
  } catch (error) {
    if (error.status === 409) await refreshState(viewRequest, {recoverReview: true}).catch(() => {});
    showError(error);
  } finally {
    busy = false;
    updateReviewControls();
    focusReview();
  }
}

async function resumeWaiting(options) {
  if (view !== "review" || practice || !state?.waitingForNext) return;
  studying = true;
  renderReview();
  if (!answerExpanded()) await toggleReveal(options);
}

function noteInput(event) {
  noteClock = Math.max(noteClock + 1, Date.now() * 1000);
  el("note-status").textContent = noteDirty() ? "正在保存…" : "";
  el("note-status").classList.remove("note-error");
  fitNote();
  clearTimeout(noteTimer);
  if (noteDirty() && !event?.isComposing) noteTimer = setTimeout(() => flushNote().catch(showError), 600);
}

async function vote(remembered, {beforeSwap, purpose} = {}) {
  if (view !== "review" || practice || busy || pendingNavigation ||
      (swiping && !beforeSwap) || state?.waitingForNext || !canAdvanceReview(purpose)) return;
  const {current, date} = state;
  busy = true;
  updateReviewControls();
  showError();
  let completed = false;
  try {
    await flushReviewEdits();
    const result = await api("/api/vote", {
      key: current.key, reviews: current.reviews, order: current.order, date, remembered, stay: !remembered,
      passToday: purpose === "day", masterWord: purpose === "master",
    });
    if (beforeSwap) await beforeSwap(result);
    applyState(result, remembered);
    if (remembered) pageScroller().scrollTo({top: 0});
    completed = result.taskCompleted && result.date === date &&
      result.taskDone === result.taskTotal && !result.current;
  } catch (error) {
    if (error.status === 409) await refreshState(viewRequest, {recoverReview: true}).catch(() => {});
    showError(error);
  } finally {
    busy = false;
    updateReviewControls();
    focusReview();
  }
  return completed;
}

async function requestUndo({offset = 0} = {}) {
  if (view !== "review" || !state?.canUndo || busy || swiping || practice || pendingNavigation) {
    if (offset) returnReviewSwipe(offset);
    return;
  }
  if (!state.waitingForNext) return slideReview({offset, reversing: true});

  returnReviewSwipe(offset);
  const changedCard = await undo();
  if (changedCard) await slideReview({reversing: true, undoResult: changedCard});
}

async function undo(beforeSwap, result) {
  busy = true;
  showError();
  updateReviewControls();
  let revealAfterUndo = false;
  let cardRequest;
  try {
    const {date, current} = state;
    if (!result) {
      await flushReviewEdits();
      result = await api("/api/undo", {});
    }
    // Waiting means the learner is still on the answered card. The server
    // restores its review count and order, which can change without a flip.
    if (!beforeSwap && (result.date !== date || result.current?.key !== current?.key)) return result;
    if (result.date === date && sameCard(result.current, current) && result.waitingForNext === state.waitingForNext) {
      applyState(result);
      return;
    }
    if (beforeSwap && result.current && (studying || result.waitingForNext)) {
      cardRequest = api("/api/card/" + keyPath(result.current.key));
      // Keep the old card visible while the restored answer is being prepared.
      // toggleReveal will report a failed read after the restored word appears.
      await cardRequest.catch(() => {});
    }
    if (beforeSwap) await beforeSwap(result);
    if (beforeSwap && result.current && studying) revealAfterUndo = !result.waitingForNext;
    applyState(result, Boolean(beforeSwap));
    if (beforeSwap) pageScroller().scrollTo({top: 0});
  } catch (error) { showError(error); }
  finally {
    busy = false;
    updateReviewControls();
    focusReview();
  }
  const revealOptions = {animate: false, duringSlide: true, cardRequest};
  if (state?.waitingForNext) await resumeWaiting(revealOptions);
  else if (revealAfterUndo && !answerExpanded()) await toggleReveal(revealOptions);
}

function canAdvanceReview(purpose) {
  if (!studying || !state?.current) return false;
  if (purpose === "master") return !state.waitingForNext && state.current.canMaster;
  if (purpose === "day") return !state.waitingForNext && !state.current.recall;
  return answerExpanded();
}

function sameReview({card, date, waiting}) {
  return date === state?.date && sameCard(card, practice || state?.current) &&
    waiting === Boolean(state?.waitingForNext);
}

function reviewSlideContent() {
  if (!flashcard.hidden) return swipeContent;
  if (!emptyPanel.hidden) return emptyPanel;
  if (!reviewStart.hidden) return reviewStart;
}

function resetReviewSlide(content) {
  if (content) content.style.transform = "";
}

function clearSwipeCue() {
  swipeCueAnimation?.cancel();
  swipeCueAnimation = undefined;
  swipeCue.style.opacity = "";
  swipeCue.style.transform = "";
  swipeCue.style.removeProperty("--swipe-cue-offset");
  delete swipeCue.dataset.gesture;
}

function fadeSwipeCue(timing, transform) {
  if (!swipeCue.dataset.gesture || swipeCueAnimation) return;
  if (!timing || document.hidden) {
    clearSwipeCue();
    return;
  }
  const from = currentMotionFrame(swipeCue);
  const to = {opacity: 0, transform: transform ?? from.transform};
  try {
    const motion = playReviewMotion(swipeCue, [from, to], timing);
    swipeCueAnimation = motion;
    motion.finished.then(() => {
      if (swipeCueAnimation === motion) clearSwipeCue();
    }).catch(() => {});
  } catch {
    clearSwipeCue();
  }
}

function cancelReviewReturn() {
  swipeReturn?.cancel();
  swipeReturn = undefined;
}

function returnReviewSwipe(offset, content = reviewSlideContent()) {
  cancelReviewReturn();
  resetReviewSlide(content);
  if (view !== "review" || content !== reviewSlideContent()) {
    clearSwipeCue();
    return;
  }
  const timing = reviewTiming("--motion-card-in", "--motion-card-ease");
  try {
    fadeSwipeCue(timing, swipeCue.dataset.gesture === "forward" ? "none" : undefined);
    if (!offset || !content || !timing || document.hidden) return;
    const animation = playReviewMotion(content, [
      {transform: `translateX(${offset}px)`}, {transform: "none"},
    ], timing, {fill: "none"});
    swipeReturn = animation;
    animation.finished.then(() => {
      if (swipeReturn === animation) swipeReturn = undefined;
    }).catch(() => {});
  } catch {
    clearSwipeCue();
  }
}

function reviewFrameHeight(content) {
  const style = getComputedStyle(reviewFrame);
  return content.getBoundingClientRect().height + parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
}

function frameEase(initialSlope) {
  // Equally spaced x controls make the slope 3 times the first y control.
  return `cubic-bezier(.333333,${initialSlope / 3},.666667,1)`;
}

function startReviewResize(from, forecast, duration, timing) {
  const animation = playReviewMotion(reviewFrame, [
    {height: from + "px", easing: frameEase(2)},
    {height: forecast + "px"},
  ], timing, {duration, easing: "linear"});
  return {animation, from, forecast, duration};
}

function retargetReviewResize(resize, from, target, timing) {
  const motion = resize?.animation;
  if (motion?.startTime == null || timing.start == null) {
    motion?.cancel();
    return playReviewMotion(reviewFrame, [{height: from + "px"}, {height: target + "px"}], timing);
  }
  // Keep the running clock and anchor the new target to the rendered height.
  // The forecast is a quadratic ease-out, so its current velocity is known.
  const elapsed = Math.max(0, timing.start - motion.startTime);
  const remaining = timing.options.duration;
  const velocity = 2 * (resize.forecast - resize.from) / resize.duration *
    Math.max(0, 1 - elapsed / resize.duration);
  const distance = target - from;
  const slope = distance ? Math.max(0, Math.min(3, velocity * remaining / distance)) : 0;
  const duration = elapsed + remaining;
  motion.effect.updateTiming({duration});
  motion.effect.setKeyframes([
    {height: from + "px", offset: elapsed / duration, easing: frameEase(slope)},
    {height: target + "px", offset: 1},
  ]);
  motion.startTime = timing.start - elapsed;
  return motion;
}

async function slideReview({offset = 0, reversing = false, purpose, undoResult} = {}) {
  if (view !== "review" || !state || practice || busy || swiping || pendingNavigation ||
      (reversing ? !state.canUndo : !canAdvanceReview(purpose))) return;
  const {current: card, date, waitingForNext} = state;
  const waiting = Boolean(waitingForNext);
  const direction = reversing ? 1 : -1;
  const exitTiming = reviewTiming("--motion-card-out", "--motion-card-ease");
  const entryTiming = reviewTiming("--motion-card-in", "--motion-card-ease");
  const oldContent = reviewSlideContent();
  const distance = exitTiming && oldContent ? oldContent.clientWidth : 0;
  const interruptedAnswer = answerAnimation;
  const toolbarMotions = [];
  let barTarget = mobile && voteBarVisible;
  let outgoing, incoming, resize, frameMotion, barMotion, toolbarHeight, completed, returnSwipe;
  cancelReviewReturn();
  resetReviewSlide(oldContent);
  swiping = true;
  reviewFrame.setAttribute("aria-busy", "true");
  if (mobile) voteActions.inert = true;
  updateReviewControls();
  const resizeToolbar = (from, to, timing) => {
    reviewToolbar.setAttribute("data-resizing", "");
    toolbarMotions.push(resizeReviewElement(reviewToolbar, from, to, timing));
  };
  const animateExit = async next => {
    if (!distance || reducedMotion.matches || document.hidden) return;
    const from = reviewFrame.getBoundingClientRect().height;
    const forecast = reversing || flashcard.hidden
      ? from
      : Math.min(from, reviewFrameHeight(cardFront) + closedAnswerHeight());
    const duration = exitTiming.options.duration + entryTiming.options.duration;
    toolbarHeight = reviewToolbar.getBoundingClientRect().height;
    if (interruptedAnswer === answerAnimation) {
      for (const animation of interruptedAnswer || []) animation.pause();
    }
    reviewFrame.setAttribute("data-flipping", "");
    const exit = direction * Math.max(distance, Math.abs(offset) + 24);
    outgoing = playReviewMotion(oldContent, [
      {transform: `translateX(${offset}px)`, opacity: 1},
      {transform: `translateX(${exit}px)`, opacity: 0},
    ], exitTiming);
    fadeSwipeCue(exitTiming, `translateX(${reversing ? 16 : exit}px)`);
    if (toolbarHeight && !hasReviewShortcuts(next)) {
      resizeToolbar(toolbarHeight, 0, exitTiming);
      toolbarMotions.push(playReviewMotion(reviewShortcuts, [
        {transform: "none", opacity: 1}, {transform: `translateX(${direction * 40}px)`, opacity: 0},
      ], exitTiming));
      toolbarHeight = 0;
    }
    // The outside edge keeps moving while the new content is swapped in.
    resize = startReviewResize(from, forecast, duration, exitTiming);
    frameMotion = resize.animation;
    if (!reversing && barTarget) {
      barTarget = false;
      barMotion = moveVoteBar(false, exitTiming, {duration, easing: frameEase(2)});
    }
    await outgoing.finished.catch(() => {});
  };
  const beforeSwap = next => animateExit(next).catch(() => {
    // The response has already committed. Apply it even if the visual transition fails.
    outgoing?.cancel();
    outgoing = undefined;
    frameMotion?.cancel();
    clearSwipeCue();
    for (const motion of toolbarMotions) motion.cancel();
    reviewFrame.removeAttribute("data-flipping");
    resetReviewSlide(oldContent);
  });
  const animateEntry = async (changed, content) => {
    const start = !changed ? currentMotionFrame(content) : {
      transform: content === swipeContent ? `translateX(${-direction * 24}px)` : "translateY(6px)",
      opacity: .55,
    };
    const from = reviewFrame.getBoundingClientRect().height;
    const goal = reviewFrameHeight(content === swipeContent ? flashcard : content);
    const shortcutsHeight = reviewShortcuts.getBoundingClientRect().height;
    entryTiming.start = document.timeline.currentTime;
    outgoing.cancel();
    resetReviewSlide(oldContent);
    incoming = playReviewMotion(content, [start, {transform: "none", opacity: 1}], entryTiming);
    frameMotion = retargetReviewResize(resize, from, goal, entryTiming);
    if (shortcutsHeight && shortcutsHeight !== toolbarHeight) {
      resizeToolbar(toolbarHeight, shortcutsHeight, entryTiming);
      if (!toolbarHeight) {
        toolbarMotions.push(playReviewMotion(reviewShortcuts, [
          {transform: `translateX(${-direction * 24}px)`, opacity: 0}, {transform: "none", opacity: 1},
        ], entryTiming));
      }
    }
    const barVisible = wantsVoteBar();
    if (mobile && barTarget !== barVisible) barMotion = moveVoteBar(barVisible, entryTiming);
    await Promise.allSettled([incoming.finished, frameMotion.finished, barMotion?.finished,
      ...toolbarMotions.map(motion => motion.finished)]);
  };
  try {
    // Hold the still-readable card at the user's release point until the
    // write succeeds. Otherwise the outgoing animation could leave a blank
    // card while local storage is busy, or slide away an unsaved answer.
    if (offset && exitTiming && oldContent) {
      oldContent.style.transform = `translateX(${offset}px)`;
      if (swipeCue.dataset.gesture === "forward") swipeCue.style.transform = oldContent.style.transform;
    }
    if (reversing) await undo(beforeSwap, undoResult);
    else if (waiting) await nextCard(beforeSwap);
    else completed = await vote(true, {beforeSwap, purpose});

    const changed = !sameReview({card, date, waiting});
    const incomingTarget = reviewSlideContent();
    returnSwipe = !outgoing && !changed;
    if (outgoing && incomingTarget && entryTiming && !reducedMotion.matches) {
      // Cleanup below reveals the committed result even if entry effects fail.
      await animateEntry(changed, incomingTarget).catch(() => {});
    }
  } finally {
    outgoing?.cancel();
    incoming?.cancel();
    frameMotion?.cancel();
    for (const motion of toolbarMotions) motion.cancel();
    reviewToolbar.removeAttribute("data-resizing");
    reviewFrame.removeAttribute("data-flipping");
    reviewFrame.removeAttribute("aria-busy");
    resetReviewSlide(oldContent);
    swiping = false;
    if (interruptedAnswer === answerAnimation) {
      for (const animation of interruptedAnswer || []) animation.play();
    }
    settleVoteBar(wantsVoteBar());
    updateReviewControls();
    if (returnSwipe) returnReviewSwipe(offset, oldContent);
    else clearSwipeCue();
  }
  if (completed && view === "review") window.WordReviewCelebrate(emptyPanel);
}

async function stopReview() {
  if (busy || swiping || pendingNavigation) return;
  const showLibrary = !!practice;
  busy = true;
  updateReviewControls();
  try {
    await flushReviewEdits();
    if (!showLibrary && studying) applyState(await api("/api/review/stop", {}));
    studying = false;
    practice = undefined;
    clearAnswer();
    renderReview();
  } catch (error) { showError(error); }
  finally {
    busy = false;
    updateReviewControls();
  }
  if (showLibrary && !practice) await changeView("library");
}

function positionNavigationIndicator() {
  const index = views.indexOf(view);
  if (mobile) {
    navigation.style.setProperty("--nav-index", index);
  } else {
    const active = navigationButtons[index];
    const {offsetWidth, offsetHeight, offsetLeft, offsetTop} = active;
    navigationIndicator.style.width = offsetWidth + "px";
    navigationIndicator.style.height = offsetHeight + "px";
    navigationIndicator.style.transform = `translate(${offsetLeft}px, ${offsetTop}px)`;
  }
  navigation.classList.add("has-indicator");
}

function pageScroller() { return mobile || windowsReview ? shell : window; }

function syncLibraryTop() {
  if (view !== "library" || document.body.classList.contains("editing-input")) {
    libraryTop.inert = true;
    return;
  }
  const inShell = pageScroller() === shell;
  const scroll = inShell ? shell.scrollTop : window.scrollY;
  const height = inShell ? shell.clientHeight : window.innerHeight;
  libraryTop.inert = scroll < height * .8;
}

async function displayView(next, {intent, top = 0, prepare, focus} = {}) {
  const previous = view;
  if (intent !== viewRequest) return;
  const update = () => {
    if (intent !== viewRequest) return;
    if (next !== "library") {
      if (previous === "library") clearLibraryBatchStatus();
      if (librarySelecting) setSelectionMode(false);
      else closeWordPreview();
    }
    if (previous !== next && shell.contains(document.activeElement)) document.activeElement.blur();
    view = next;
    document.body.dataset.view = next;
    if (next !== "review") {
      cancelReviewReturn();
      clearSwipeCue();
      settleAnswerMotion(answerExpanded());
      settleVoteBar(false);
    }
    for (const id of views) el(id + "-view").hidden = id !== next;
    prepare?.();
    for (const item of navigationButtons) {
      if (item.dataset.view === next) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    }
    positionNavigationIndicator();
    pageScroller().scrollTo({top});
    syncLibraryTop();
    focus?.focus({preventScroll: true});
    syncRevealGesture();
    if (next === "review") {
      syncVoteBar();
      fitNote();
    }
  };
  if (previous === next) {
    update();
    return;
  }
  pageTransition?.skipTransition();
  fallbackPageAnimation?.cancel();
  if (reducedMotion.matches) {
    update();
    return;
  }
  const direction = Math.sign(views.indexOf(next) - views.indexOf(previous));
  const shift = `${direction * 16}px`;
  if (!document.startViewTransition) {
    update();
    fallbackPageAnimation = el(next + "-view").animate?.([
      {opacity: .7, transform: `translateX(${shift})`}, {opacity: 1, transform: "none"},
    ], motionOptions("--motion-page"));
    return;
  }

  // Only the scroller is captured. Navigation and action buttons stay live.
  const root = document.documentElement;
  shell.classList.add("page-capture");
  root.style.setProperty("--page-shift", shift);
  const transition = document.startViewTransition(update);
  pageTransition = transition;
  const cleanup = () => {
    if (pageTransition !== transition) return;
    pageTransition = undefined;
    shell.classList.remove("page-capture");
    root.style.removeProperty("--page-shift");
  };
  transition.ready.catch(() => {}); // A newer tap can supersede the transition before capture.
  transition.finished.then(cleanup, cleanup);
  await transition.updateCallbackDone;
}

function isViewDestination(next, intent) {
  return intent === viewRequest && next === (pendingNavigation?.next ?? view);
}

function refreshViewContent(next) {
  if (next === "library") return refreshLibrary();
  if (next === "stats") return refreshStats();
  if (next === "add" && imported.length) return updateImportStatus();
}

async function changeView(next, temporary) {
  if (swiping || busy || restoringView) return;
  if (!el("restore-result").hidden) el("restore-result").hidden = true;
  const staying = next === view && !temporary && !(next === "review" && practice);
  if (!temporary && (pendingNavigation ? next === pendingNavigation.next && !pendingNavigation.temporary : staying)) return;
  const intent = ++viewRequest;
  pendingNavigation = {next, temporary};
  updateReviewControls();
  try {
    if (staying) return;
    if (next === "settings") return await openSettings(intent);
    if (view === "settings" && next === settingsFrom && !temporary) return await closeSettings(intent);
    if (view === "settings") {
      commitFocusedSetting();
      await flushSettings();
    }
    await flushReviewEdits();
    if (intent !== viewRequest) return;
    controls.close(false);
    const previous = view === "settings" ? settingsFrom : view;
    const transition = displayView(next, {intent, prepare() {
      const wasPractice = !!practice;
      practice = temporary;
      if (wasPractice || practice) clearAnswer();
      showError();
      if (next === "review") renderReview();
    }});
    await Promise.all([transition, refreshViewContent(next)]);
    if (intent !== viewRequest) return;
    if (next === "review") {
      if (previous !== next && studying && !practice) await startReview(intent);
      else await refreshState(intent);
      if (intent === viewRequest) await resumeWaiting();
    }
  } catch (error) {
    if (intent === viewRequest) showError(error);
  } finally {
    if (intent === viewRequest) {
      pendingNavigation = undefined;
      updateReviewControls();
    }
  }
}

async function startReview(intent) {
  if (busy || swiping || (intent === undefined && pendingNavigation)) return;
  const manual = intent === undefined;
  const old = state;
  if (manual) {
    intent = viewRequest;
    busy = true;
    el("restore-result").hidden = true;
    showError();
    updateReviewControls();
  }
  try {
    const result = await api("/api/review/start", {});
    if (intent !== viewRequest || view !== "review" || (!manual && (state !== old || busy || swiping))) return;
    studying = true;
    practice = undefined;
    applyState(result, manual);
    if (result.current) focusReview();
  } catch (error) {
    if (intent === viewRequest) showError(error);
  } finally {
    if (manual) {
      busy = false;
      updateReviewControls();
    }
    if (intent === viewRequest && state?.waitingForNext && !answerExpanded()) await toggleReveal();
  }
}

function englishVoice() {
  if (!window.speechSynthesis) return;
  const voices = speechSynthesis.getVoices().filter(v => v.localService && /^en\b/i.test(v.lang));
  return voices.find(v => v.lang === "en-US") || voices[0];
}
function updateVoice() {
  const native = window.WordReviewFiles;
  el("speak").hidden = native ? !native.canSpeak() : !englishVoice();
}
function speak() {
  if (window.WordReviewFiles) {
    window.WordReviewFiles.speak(el("word").textContent);
    return;
  }
  const voice = englishVoice();
  if (!voice) return;
  const utterance = new SpeechSynthesisUtterance(el("word").textContent);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

function libraryQuery() { return {query: el("search").value, filter: el("filter").value, sort: el("sort").value}; }

function showRowSelection(row) {
  const target = row.querySelector(".selection-target");
  const check = target.firstElementChild;
  target.hidden = !librarySelecting;
  check.checked = selected.has(row.dataset.wordKey);
  row.toggleAttribute("data-selected", librarySelecting && check.checked);
}

function showSelection(row) {
  const count = selected.size;
  const unavailable = librarySearchPending || !libraryRows.length;
  const toggle = el("toggle-selection");
  toggle.textContent = librarySelecting ? "完成多选" : "多选";
  toggle.setAttribute("aria-pressed", String(librarySelecting));
  toggle.disabled = !librarySelecting && unavailable;
  el("library-toolbar").toggleAttribute("data-selecting", librarySelecting);
  el("selection-actions").hidden = !librarySelecting;
  message("selection-count", count ? `已选 ${count} 个` : "");
  const scope = el("selection-scope");
  scope.disabled = unavailable;
  scope.querySelector('[value="clear"]').disabled = !count;
  controls.syncSelect(scope);
  el("batch-action").disabled = unavailable || !count;
  el("first-selection-submit").disabled = unavailable;
  el("export-list").disabled = unavailable;
  el("export-list").hidden = librarySelecting;
  wordList.toggleAttribute("data-selecting", librarySelecting);
  if (row) showRowSelection(row);
  else for (const entry of wordList.children) showRowSelection(entry);
  const trash = el("filter").value === "trash";
  for (const option of el("batch-action").options) {
    option.hidden = option.value === "restore" ? !trash : ["reset", "remove", "retry"].includes(option.value) && trash;
  }
  controls.syncSelect(el("batch-action"));
}

function showFirstSelection(show) {
  el("first-selection-form").hidden = !show;
  if (show) {
    el("first-selection-count").focus();
    el("first-selection-count").select();
  }
}

function clearSelection() {
  selected.clear();
  showFirstSelection(false);
}

function setSelectionMode(active, focus = false) {
  if (librarySelecting === active) return;
  librarySelecting = active;
  clearSelection();
  closeWordPreview();
  showSelection();
  if (focus) el("toggle-selection").focus({preventScroll: true});
}

function selectWord(entry, checked, row) {
  if (!librarySelecting || librarySearchPending) return;
  if (checked) selected.set(entry.key, entry.word);
  else selected.delete(entry.key);
  showSelection(row);
}

function selectMatching({invert = false, limit = libraryRows.length} = {}) {
  if (!librarySelecting || librarySearchPending || !libraryRows.length) return;
  const choices = invert ? libraryRows.filter(entry => !selected.has(entry.key)) : libraryRows.slice(0, limit);
  clearSelection();
  for (const entry of choices) selected.set(entry.key, entry.word);
  showSelection();
}

function cancelPreviewStart() {
  clearTimeout(previewStart?.timer);
  previewStart = undefined;
}

function hideWordPreview() {
  clearTimeout(previewDismiss);
  preview = undefined;
  if (wordPreview.open) wordPreview.close();
}

function closeWordPreview() {
  cancelPreviewStart();
  hideWordPreview();
}

function delayPreviewClose() {
  const leaving = preview;
  if (!leaving?.point) return;
  clearTimeout(previewDismiss);
  previewDismiss = setTimeout(() => {
    if (preview === leaving) hideWordPreview();
  }, 260);
}

function placeWordPreview({x, y}) {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft || 0;
  const top = viewport?.offsetTop || 0;
  const right = left + (viewport?.width || window.innerWidth);
  const bottom = top + (viewport?.height || window.innerHeight);
  const gap = 10;
  const below = bottom - y - 2 * gap;
  const above = y - top - 2 * gap;
  wordPreview.style.setProperty("--preview-width", right - left - 2 * gap + "px");
  wordPreview.style.setProperty("--preview-height", Math.max(below, above) + "px");
  const {width, height} = wordPreview.getBoundingClientRect();
  const showBelow = height <= below || below >= above;
  wordPreview.style.left = Math.max(left + gap, Math.min(x + gap, right - width - gap)) + "px";
  wordPreview.style.top = (showBelow ? y + gap : y - gap - height) + "px";
}

function renderWordPreview(card, progress) {
  const {fields, sound, sources} = cardDetailSections(card, true);
  const timing = document.createElement("p");
  timing.className = "preview-progress";
  timing.textContent = progress;
  const body = el("word-preview-content");
  body.replaceChildren(timing, ...fields, group("我的备注", card.personalNote, "暂无备注。"));
  for (const [label, value] of [["词性", card.pos], ["音标", sound.join(" · ")], ["搭配", card.collocations]]) {
    if (value) body.append(group(label, value));
  }
  appendReferenceData(card, body);
  if (sources.childElementCount) body.append(sources);
  el("word-preview-title").textContent = card.word;
}

async function openWordPreview(row, entry, progress, point) {
  if (view !== "library" || !row.isConnected || controls.isOpen() ||
      document.querySelector("dialog[open]:not(#word-preview)")) return;
  closeWordPreview();
  const pending = {row, point, progress};
  preview = pending;
  try {
    const card = await api("/api/card/" + keyPath(entry.key));
    if (preview !== pending || !row.isConnected || view !== "library" ||
        controls.isOpen() || document.querySelector("dialog[open]:not(#word-preview)")) return;
    pending.card = card;
    renderWordPreview(card, progress);
    wordPreview.classList.toggle("floating-preview", !!point);
    if (point) {
      const focus = document.activeElement;
      wordPreview.show();
      placeWordPreview(point);
      if (focus === document.body) document.activeElement.blur();
      else focus?.focus({preventScroll: true});
    } else wordPreview.showModal();
    el("word-preview-content").scrollTop = 0;
  } catch (error) {
    if (preview === pending) {
      hideWordPreview();
      showError(error);
    }
  }
}

function addWordPreview(target, row, entry, progress) {
  let longPressed = false;
  const arm = (event, hover) => {
    cancelPreviewStart();
    const start = {row, target, id: event.pointerId, hover, x: event.clientX, y: event.clientY};
    start.timer = setTimeout(() => {
      if (previewStart === start && (!hover || target.matches(":hover")) && !window.getSelection()?.toString()) {
        if (hover && !librarySelecting) openWordPreview(row, entry, progress, {x: start.x, y: start.y});
        if (!hover && !librarySearchPending) {
          longPressed = true;
          setSelectionMode(true);
          selectWord(entry, true, row);
        }
      }
      if (previewStart === start) cancelPreviewStart();
    }, hover ? 650 : 475);
    previewStart = start;
  };
  target.addEventListener("pointerenter", event => {
    if (mobile || librarySelecting || event.pointerType !== "mouse" || event.buttons) return;
    if (preview?.row === row) clearTimeout(previewDismiss);
    else arm(event, true);
  });
  target.addEventListener("pointerdown", event => {
    longPressed = false;
    cancelPreviewStart();
    if (mobile && event.pointerType === "touch" && event.isPrimary) arm(event, false);
  });
  target.addEventListener("click", () => {
    if (longPressed) { longPressed = false; return; }
    if (window.getSelection()?.toString()) return;
    if (librarySelecting) selectWord(entry, !selected.has(entry.key), row);
    else if (mobile) openWordPreview(row, entry, progress);
  });
  target.addEventListener("pointermove", event => {
    const start = previewStart;
    if (start?.row !== row || event.pointerId !== start.id) return;
    if (start.hover) {
      start.x = event.clientX;
      start.y = event.clientY;
    } else if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) {
      cancelPreviewStart();
    }
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) target.addEventListener(type, event => {
    if (previewStart?.row === row && previewStart.id === event.pointerId) cancelPreviewStart();
    if (type === "pointerleave" && preview?.row === row && !wordPreview.contains(event.relatedTarget)) delayPreviewClose();
  });
}

function addWordActions(row, entry, progress) {
  const edit = () => openEditor(entry.key).catch(showError);
  const act = name => () => batchAction(name, {keys: [entry.key]}, [entry.word]);
  const restore = act("restore");
  const items = [
    {label: "预览词条", icon: "review", pick: () => openWordPreview(row, entry, progress)},
    {label: "学习历史", icon: "history", pick: () => openHistory(entry).catch(showError)},
  ];
  if (entry.deleted) items.push({label: "恢复", icon: "backup", pick: restore});
  else {
    items.push({label: "编辑", icon: "edit", pick: edit});
    if (entry.mastered) items.push({label: "提前复习", icon: "review", pick: () => changeView("review", entry)});
    items.push({label: "重新学习", icon: "history", pick: act("reset")});
    items.push({label: "移入回收站", icon: "trash", danger: true, pick: act("remove")});
  }
  const actions = document.createElement("div");
  actions.className = "row-actions";
  actions.append(entry.deleted ? button("恢复", restore) : button("编辑", edit));
  const more = document.createElement("button");
  more.type = "button";
  more.className = "icon-button";
  more.setAttribute("aria-label", entry.word + " 的更多操作");
  more.setAttribute("aria-haspopup", "menu");
  more.setAttribute("aria-controls", "popup-list");
  more.setAttribute("aria-expanded", "false");
  more.append(controls.icon("more"));
  const show = point => {
    closeWordPreview();
    controls.context(more, entry.word, items, point);
  };
  more.onclick = () => show();
  more.onkeydown = event => {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      show();
    }
  };
  const acceptsMenu = target => !target.closest("input, button, a, textarea, [contenteditable], .selection-target");
  row.addEventListener("contextmenu", event => {
    if (!acceptsMenu(event.target)) return;
    event.preventDefault();
    if (librarySelecting || mobile && event.pointerType !== "mouse") return;
    show(event.clientX || event.clientY ? {x: event.clientX, y: event.clientY} : undefined);
  });
  actions.append(more);
  return actions;
}

async function refreshLibrary() {
  const requestID = ++listRequest;
  const intent = viewRequest;
  const current = () => requestID === listRequest && isViewDestination("library", intent);
  const query = libraryQuery();
  let data;
  try {
    data = await api("/api/cards?" + new URLSearchParams({...query, all: "true"}));
  } catch (error) {
    if (!current()) return;
    if (librarySearchPending && libraryRows.length) clearLibraryResults();
    if (librarySearchPending || !libraryRows.length) {
      setLibrarySearchPending(false);
      el("results").textContent = "";
      showLibraryEmpty(query, true);
      showSelection();
    }
    throw error;
  }
  if (!current()) return;
  setLibrarySearchPending(false);
  const status = `共 ${data.total} 个`;
  if (el("results").textContent !== status) el("results").textContent = status;
  el("lookup-bar").hidden = !data.pending;
  el("lookup-status").textContent = !data.online ? `有 ${data.pending} 个词待补充，联网查词已关闭。`
    : data.paused ? `在线词典暂时无法连接，${data.pending} 个词等待重试。` : `正在补充 ${data.pending} 个词。`;
  el("retry-all").hidden = !data.online || !data.paused;
  libraryLookupActive = data.online && data.pending > 0;
  syncLibraryRows(data.rows, data.goal);
  if (selected.size) {
    const matches = new Map(libraryRows.map(entry => [entry.key, entry.word]));
    for (const key of selected.keys()) {
      if (matches.has(key)) selected.set(key, matches.get(key));
      else selected.delete(key);
    }
  }
  showSelection();
  el("library-empty").hidden = !!libraryRows.length;
  if (!libraryRows.length) showLibraryEmpty(query);
  if (libraryBatchResult?.listFailed) {
    libraryBatchResult.listFailed = false;
    showLibraryBatchStatus();
  }
}

function libraryRow(entry, goal) {
  const row = document.createElement("article");
  row.className = "word-row";
  row.dataset.wordKey = entry.key;
  const check = document.createElement("input");
  check.type = "checkbox";
  check.setAttribute("aria-label", "选择 " + entry.word);
  check.onchange = () => selectWord(entry, check.checked, row);
  const checkTarget = document.createElement("label");
  checkTarget.className = "selection-target";
  checkTarget.append(check);
  const main = document.createElement("div");
  main.className = "word-main";
  const title = document.createElement("h3");
  const spelling = document.createElement("span");
  spelling.lang = "en";
  spelling.textContent = entry.word;
  const marker = document.createElement("span");
  marker.className = "word-status" + (entry.deleted ? " trash" : entry.mastered ? " mastered" : "");
  marker.textContent = entry.deleted ? "回收站" : entry.mastered ? (entry.legacyMastered ? "已掌握 · 旧规则" : "已掌握") : entry.lastTry ? "学习中" : "待复习";
  title.append(spelling, marker);
  const meaning = document.createElement("p");
  meaning.textContent = entry.meaning || (entry.lookup === "pending" ? "等待词典补充" : "暂无中文释义");
  const timing = document.createElement("small");
  const progress = entry.legacyMastered ? `旧规则连续 ${entry.legacyStreak || 0} 次` :
    masteryProgress(entry.streak, goal, entry.mastered);
  const legacy = entry.legacyStreak && !entry.legacyMastered ? ` · 旧规则记录 ${entry.legacyStreak} 次` : "";
  timing.textContent = `${progress}${legacy} · 错 ${entry.forgot} 次 · 最近复习 ${entry.lastTry || "—"}`;
  main.append(title, meaning, timing);
  addWordPreview(main, row, entry, timing.textContent);
  row.append(checkTarget, main, addWordActions(row, entry, timing.textContent));
  showRowSelection(row);
  return row;
}

function watchLibraryTail() {
  libraryObserver?.unobserve(libraryTail);
  libraryTail.hidden = wordList.childElementCount >= libraryRows.length;
  if (!libraryTail.hidden) libraryObserver?.observe(libraryTail);
}

function appendLibraryRows() {
  const start = wordList.childElementCount;
  const end = libraryObserver ? start + libraryBatchSize : libraryRows.length;
  const rows = document.createDocumentFragment();
  for (const entry of libraryRows.slice(start, end)) rows.append(libraryRow(entry, libraryGoal));
  wordList.append(rows);
  watchLibraryTail();
}

function syncLibraryRows(entries, goal) {
  const rendered = [...wordList.children];
  const previous = libraryRows;
  const sameGoal = libraryGoal === goal;
  libraryRows = entries;
  libraryGoal = goal;
  if (!rendered.length) return appendLibraryRows();
  // Keep unchanged rows in place so a background refresh preserves the scroll anchor.
  const existing = new Map(rendered.map((node, index) => [node.dataset.wordKey, {node, entry: previous[index]}]));
  const desired = entries.slice(0, Math.max(rendered.length, libraryBatchSize)).map(entry => {
    const old = existing.get(entry.key);
    return old && sameGoal && JSON.stringify(old.entry) === JSON.stringify(entry) ? old.node : libraryRow(entry, goal);
  });
  const retained = new Set(desired);
  for (const node of rendered) {
    if (retained.has(node)) continue;
    if (preview?.row === node || previewStart?.row === node) closeWordPreview();
    node.remove();
  }
  let position = wordList.firstElementChild;
  for (const node of desired) {
    if (node === position) position = position.nextElementSibling;
    else wordList.insertBefore(node, position);
  }
  watchLibraryTail();
}

function setLibrarySearchPending(pending) {
  librarySearchPending = pending;
  wordList.inert = pending;
  wordList.setAttribute("aria-busy", String(pending));
}

function showLibraryEmpty({query, filter}, failed = false) {
  const search = query.trim();
  const trash = filter === "trash";
  const action = el("library-empty-action");
  const set = (title, detail, label, perform) => {
    el("library-empty-title").textContent = title;
    el("library-empty-detail").textContent = detail;
    action.textContent = label;
    action.onclick = perform;
    el("library-empty").hidden = false;
  };
  const clearQuery = () => {
    el("search").value = "";
    el("search").focus();
    runSearch();
  };
  const clearFilter = () => {
    el("filter").value = "";
    controls.syncSelect(el("filter"));
    el("filter-control").focus();
    runSearch();
  };
  if (failed) {
    set("无法加载词库", "搜索和筛选条件已保留。", "重试", () => {
      el("search").focus();
      el("library-empty").hidden = true;
      setLibrarySearchPending(true);
      showSelection();
      refreshLibrary().catch(showError);
    });
  } else if (search) {
    set(trash ? "回收站中没有匹配的单词" : "没有匹配的单词", "可以换个关键词，或清除搜索后再看。", "清除搜索", clearQuery);
  } else if (filter === "favorite") {
    set("还没有收藏的单词", "点击单词卡右上角的星星即可收藏。", "返回词库", clearFilter);
  } else if (filter) {
    set(trash ? "回收站是空的" : "当前筛选没有单词", "可以返回全部单词。", trash ? "返回词库" : "清除筛选", clearFilter);
  } else {
    set("词库还是空的", "添加一个单词，或导入一批单词。", "添加单词", () => changeView("add"));
  }
}

function clearLibraryResults() {
  clearSelection();
  listRequest++;
  libraryRows = [];
  libraryLookupActive = false;
  closeWordPreview();
  wordList.replaceChildren();
  watchLibraryTail();
  el("library-empty").hidden = true;
  el("lookup-bar").hidden = true;
  el("results").textContent = "";
}

function showLibraryBatchStatus() {
  const result = libraryBatchResult;
  message("library-batch-status", result ? result.done +
    (result.listFailed ? "词库暂未刷新，请重试加载，无需再次操作。" : "") +
    (result.stateFailed ? "复习状态暂未刷新，无需再次操作。" : "") : "");
}

function clearLibraryBatchStatus() {
  libraryBatchResult = undefined;
  showLibraryBatchStatus();
}

function runSearch() {
  clearLibraryBatchStatus();
  clearLibraryResults();
  controls.close(false);
  setLibrarySearchPending(true);
  pageScroller().scrollTo({top: 0});
  syncLibraryTop();
  el("results").textContent = "正在搜索…";
  showSelection();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = undefined;
    if (view === "library") refreshLibrary().catch(showError);
  }, 130);
}

function ask(title, text, label, perform, danger = false, words = [], relearn) {
  if (actionDialog.open) return;
  confirmation = perform;
  el("action-title").textContent = title;
  el("action-text").textContent = text;
  el("action-confirm").textContent = label;
  el("action-confirm").classList.toggle("danger", danger);
  const details = el("action-words");
  details.hidden = !words.length;
  details.open = false;
  const examples = words.slice(0, 4).join("、");
  el("action-words-summary").textContent = words.length > 4 ? `${examples}等 ${words.length} 个词` : examples;
  el("action-words-list").textContent = words.join("、");
  el("reset-first-day").hidden = !relearn;
  el("reset-plan").disabled = el("reset-once").disabled = !relearn;
  if (relearn) {
    el(relearn.relearnDefaultOnce ? "reset-once" : "reset-plan").checked = true;
    el("reset-plan-count").textContent = `连对 ${relearn.dailyGoal} 次`;
  }
  message("action-status");
  actionDialog.showModal();
}

async function confirmAction(event) {
  event.preventDefault();
  const confirm = el("action-confirm");
  if (confirm.disabled || !actionDialog.open || !confirmation) return;
  const cancel = actionDialog.querySelector("[data-close]");
  const choices = el("reset-first-day");
  confirm.disabled = cancel.disabled = choices.disabled = true;
  message("action-status");
  try {
    await confirmation();
    actionDialog.close();
  } catch (error) { message("action-status", error.message); }
  finally {
    confirm.disabled = cancel.disabled = choices.disabled = false;
    if (actionDialog.open) confirm.focus({preventScroll: true});
  }
}

async function batchAction(action, items, words) {
  const actions = {
    remove: ["移入回收站", "词条、备注和学习历史会一并移入回收站，可以恢复。"],
    reset: ["重新学习", "所选词的记忆进度和掌握状态将清零。多词会打乱顺序，再按每日新词额度分批安排。词条、备注和答题历史会保留。"],
    restore: ["恢复词条", "卡片会恢复到词库，保留移入回收站前的学习进度。"],
    retry: ["联网补缺", "词典只填写空白字段。"],
  };
  if (action === "export") return exportCSV(items).catch(showError);
  if (!actions[action]) return;
  const [label, explain] = actions[action];
  const resetting = action === "reset";
  if (resetting && !state) {
    try { await refreshState(); }
    catch (error) { showError(error); return; }
    if (view !== "library" || !state) return;
  }
  clearLibraryBatchStatus();
  ask(`${label} · ${words.length} 个单词`, explain, label, async () => {
    const request = resetting ? {...items, firstDay: el("reset-once").checked ? "once" : "plan"} : items;
    const {count} = await api("/api/batch/" + action, request);
    if (resetting && count && state) {
      state = {...state, settings: {...state.settings, relearnDefaultOnce: request.firstDay === "once"}};
    }
    const done = count ? `已处理 ${count} 个单词：${label}。` : "没有词条需要变更。";
    const result = libraryBatchResult = {done};
    showLibraryBatchStatus();
    setLibrarySearchPending(true);
    setSelectionMode(false);
    showSelection();
    // Refresh failures are separate from the committed operation. Old rows
    // stay inactive until the refreshed list arrives or is discarded.
    const listUpdate = refreshLibrary();
    const stateUpdate = refreshState();
    listUpdate.catch(() => {
      if (result !== libraryBatchResult) return;
      result.listFailed = true;
      showLibraryBatchStatus();
    });
    stateUpdate.catch(() => {
      if (result !== libraryBatchResult) return;
      result.stateFailed = true;
      showLibraryBatchStatus();
    });
  }, action === "remove" || resetting, words, resetting ? state.settings : undefined);
}

async function exportCSV(items) {
  if (windowsReview) {
    await api("/api/export/windows", items);
    return;
  }
  const {filename} = await api("/api/export/filename");
  if (window.WordReviewFiles) {
    window.WordReviewFiles.pickFile("csv", JSON.stringify({filename, selection: items}));
    return;
  }
  const response = await request("/api/export", items);
  if (!response.ok) throw new Error("无法导出 CSV，请重试。");
  const url = URL.createObjectURL(await response.blob());
  const item = document.createElement("a");
  item.href = url;
  item.download = filename;
  item.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function openHistory(entry) {
  const history = await api("/api/history/" + keyPath(entry.key));
  const answers = history.filter(row => !row.undone && !row.practice && (row.kind === "yes" || row.kind === "no"));
  const wrong = answers.filter(row => row.kind === "no").length;
  el("history-title").textContent = entry.word + " · 学习历史";
  el("history-answer-count").textContent = `答错 ${wrong} / ${answers.length} 次`;
  const items = {
    add: "添加单词", reimport: "因重复录入重新学习", reset: "手动重新学习",
    yes: "记住了", no: "没记住", remove: "移入回收站", restore: "恢复到词库",
  };
  el("history-list").replaceChildren(...history.map(row => {
    const item = document.createElement("li");
    const rule = row.firstTryMastered ? "（首答直接掌握）" : row.legacy ? "（旧规则）" : row.recall ? "（易错词回顾）" : row.dayPassed ? (row.credit ? "（完成今日记忆）" : "（当天已计入）") : "";
    const suffix = rule + (row.undone ? "（已撤销）" : "");
    item.textContent = [row.day, items[row.kind] + suffix].join(" · ");
    return item;
  }));
  el("history-dialog").showModal();
}

async function openEditor(key) {
  const intent = viewRequest;
  const current = view === "review" ? practice || state?.current : undefined;
  closeWordPreview();
  const card = await api("/api/card/" + keyPath(key));
  if (intent !== viewRequest || document.querySelector("dialog[open]") ||
      (current && (busy || swiping || !sameCard(current, practice || state?.current)))) return;
  editing = card;
  el("edit-title").textContent = "编辑 " + editing.word;
  for (const field of editFields) el("edit-" + field).value = editing[field] || "";
  el("edit-raw-etymology").hidden = !editing.rawEtymology;
  el("edit-raw-etymology").open = false;
  el("edit-raw-etymology-text").textContent = editing.rawEtymology || "";
  el("use-raw-etymology").disabled = !!editing.etymology;
  el("retry-one").hidden = !!(editing.meaning && editing.pos && editing.examples && editing.exampleTranslation && editing.rawEtymology);
  el("retry-one").disabled = !state?.settings.online;
  message("edit-status");
  el("edit-dialog").showModal();
}

function editedFields(commitWord) {
  const updates = {};
  if (!editing) return updates;
  for (const field of editFields) {
    if (field === "word" && !commitWord) continue;
    const input = el("edit-" + field);
    if (input.value !== (editing[field] || "")) updates[field] = input.value;
  }
  return updates;
}

async function flushEdit(commitWord = false, background = false) {
  clearTimeout(editTimer);
  while (editJob) await editJob;
  if (!editing || !el("edit-dialog").open) return;
  const updates = editedFields(commitWord);
  if (!Object.keys(updates).length) return;
  if (updates.word !== undefined && !el("edit-word").reportValidity()) {
    throw new Error("请输入有效的英文拼写。");
  }
  const key = editing.key;
  const submittedTranslation = el("edit-exampleTranslation").value;
  const job = (async () => {
    const card = await api("/api/card/" + keyPath(key), updates, {keepalive: background && JSON.stringify(updates).length < 16000});
    editing = card;
    const translation = el("edit-exampleTranslation");
    if (translation.value === submittedTranslation && card.exampleTranslation !== submittedTranslation) {
      translation.value = card.exampleTranslation || "";
    }
    if (updates.word !== undefined && el("edit-word").value === updates.word) el("edit-word").value = card.word;
    el("edit-title").textContent = "编辑 " + card.word;
    if (revealed?.key === key) {
      revealed = card;
      noteClock = Math.max(noteClock, card.noteClock || 0);
      savedNote = card.personalNote;
      el("personal-note").value = savedNote;
      fitNote();
      renderDetails(card);
    }
    if (practice?.key === key) practice = card;
    message("edit-status");
  })();
  editJob = job;
  try { await job; }
  finally { if (editJob === job) editJob = undefined; }
}

function editError(error) { message("edit-status", error.message); }

async function closeEditor() {
  try {
    await flushEdit(true);
    el("edit-dialog").close();
    editing = undefined;
    if (view === "library") await refreshLibrary();
    await refreshState();
  } catch (error) { editError(error); }
}

async function retryOne() {
  try {
    await api("/api/batch/retry", {keys: [editing.key]});
    message("edit-status");
    el("retry-one").disabled = true;
  } catch (error) { message("edit-status", error.message); }
}

async function submitWords(event) {
  event.preventDefault();
  if (wordFileReading || importPreviewPending) return;
  const input = el("add-input");
  const viewIntent = viewRequest;
  const intent = wordFileRequest;
  const payload = {text: input.value, format: wordFileFormat};
  const current = () => view === "add" && viewIntent === viewRequest && intent === wordFileRequest && payload.text === input.value;
  importPreviewPending = true;
  updateImportSubmit();
  try {
    const plan = await api("/api/import-preview", payload);
    if (!current()) return;
    const numbers = `解析 ${plan.total} 项 · 新增 ${plan.new} · 重置 ${plan.reset} · 批内重复 ${plan.duplicates} · 无效 ${plan.invalid.length}`;
    if (!plan.new && !plan.reset) {
      message("import-status", numbers + (plan.invalid.length ? "\n请检查：" + plan.invalid.slice(0, 8).join("、") : ""));
      return;
    }
    const parts = [numbers];
    if (plan.reset) parts.push("将重新学习：" + plan.resetWords.join("、") + (plan.reset > plan.resetWords.length ? " 等" : ""),
      "复习进度清零；本次填入的词条资料覆盖旧值，空项保留旧值。更换例句但未提供译文时，不沿用旧译文。个人备注和学习历史保留。");
    if (plan.invalid.length) parts.push("将跳过无效项：" + plan.invalid.slice(0, 8).join("、"));
    ask("确认批量导入", parts.join("\n"), "确认导入", async () => {
      if (!current()) throw new Error("词表已变化，请重新预览。");
      const result = await api("/api/import", {...payload, token: plan.token});
      imported = result.keys;
      if (intent === wordFileRequest && input.value === payload.text) {
        input.value = "";
        clearWordFile();
      }
      importPending = false;
      message("import-lookup");
      const done = `已导入 ${result.keys.length} 个单词。`;
      message("import-status", done);
      // The write has committed. Refreshes must not keep the write dialog
      // open or offer to submit the same batch again.
      const completedIntent = wordFileRequest;
      const reportRefreshFailure = () => {
        if (imported !== result.keys || wordFileRequest !== completedIntent ||
            el("import-status").textContent !== done) return;
        message("import-status", done + "部分信息暂未刷新，可切换页面查看，无需重新导入。");
      };
      updateImportStatus().catch(reportRefreshFailure);
      refreshState().catch(reportRefreshFailure);
    });
  } catch (error) {
    if (current()) message("import-status", error.message);
  }
  finally {
    importPreviewPending = false;
    updateImportSubmit();
  }
}

function updateImportSubmit() {
  el("add-submit").disabled = wordFileReading || importPreviewPending;
}

async function updateImportStatus() {
  if (!imported.length) return;
  const keys = imported;
  const data = await api("/api/import-status", {keys});
  if (keys !== imported) return;
  importPending = data.pending > 0;
  if (!data.pending && !data.partial) {
    message("import-lookup");
    return;
  }
  let label = [data.partial && `资料缺项 ${data.partial}`, data.pending && `等待补全 ${data.pending}`].filter(Boolean).join(" · ");
  if (data.paused && importPending) label += "。暂时连不上在线词典，稍后会重试。";
  if (!data.online) label += "。联网补充已关闭。";
  message("import-lookup", label);
}

async function readWordFile(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const intent = ++wordFileRequest;
  if (file.size > 4 << 20) {
    wordFileReading = false;
    updateImportSubmit();
    message("import-status", "词表文件过大，请拆成多批。输入框内容未更改。");
    return;
  }
  wordFileReading = true;
  updateImportSubmit();
  message("import-status", "正在读取新词表…");
  try {
    const value = new TextDecoder("utf-8", {fatal: true}).decode(await file.arrayBuffer());
    if (intent !== wordFileRequest) return;
    const extension = file.name.toLowerCase().split(".").pop();
    wordFileFormat = ["csv", "json"].includes(extension) ? extension : "";
    el("add-input").value = value;
    message("import-status");
    message("word-file-status", `已读取 ${file.name}`);
  } catch {
    if (intent === wordFileRequest) message("import-status", "请将词表另存为 UTF-8 编码，再重新读取。输入框内容未更改。");
  } finally {
    if (intent === wordFileRequest) {
      wordFileReading = false;
      updateImportSubmit();
    }
  }
}

function clearWordFile() {
  wordFileRequest++;
  wordFileFormat = "";
  wordFileReading = false;
  updateImportSubmit();
  message("word-file-status");
  message("import-status");
}

async function copyCSVExample() {
  const sample = el("csv-example");
  try {
    await navigator.clipboard.writeText(sample.textContent);
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(sample);
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand("copy")) {
      message("csv-template-status", "已选中示例，可用系统复制操作。");
      return;
    }
    selection.removeAllRanges();
  }
  message("csv-template-status", "已复制 CSV 示例。");
}

async function refreshStats() {
  const intent = viewRequest;
  const data = await api("/api/stats");
  if (!isViewDestination("stats", intent)) return;
  const today = data.days[data.days.length - 1];
  const stats = [
    ["历史累计录入不同词", data.imported], ["当前词库", data.current], ["已掌握", data.mastered],
    ["未掌握", data.unmastered], ["回收站", data.trashed], ["今天复习的不同词", today.distinct], ["今日已完成的词", today.passed],
    ["今天记住操作", today.yes], ["今天没记住操作", today.no], ["累计复习操作", data.totalReviews],
    ["累计没记住操作", data.totalForgot], ["累计重新录入", data.totalReimport],
  ];
  const counts = el("stats-counts");
  for (const [index, [label, value]] of stats.entries()) {
    let amount = counts.children[index]?.lastElementChild;
    if (!amount) {
      const item = document.createElement("div");
      const title = document.createElement("span");
      amount = document.createElement("strong");
      title.textContent = label;
      item.append(title, amount);
      counts.append(item);
    }
    if (amount.textContent !== String(value)) amount.textContent = value;
  }
  window.WordReviewChart.update(data.days);
}

function customLimit() {
  const custom = el("daily-limit").value === "custom";
  el("custom-limit").hidden = !custom;
  el("custom-limit").required = custom;
  if (!custom) el("custom-limit").removeAttribute("aria-invalid");
}

function renderStudyRollover() {
  el("study-rollover-display").textContent = el("study-rollover").value || "选择时间";
}

function renderExamDate() {
  const date = el("exam-date");
  const [, month, day] = date.value.split("-").map(Number);
  const fixed = el("exam-mode").value === "fixed";
  const label = !date.value ? "选择日期" : fixed ? date.value : `${month} 月 ${day} 日`;
  el("exam-date-display").textContent = label;
  date.title = label;
}

function commitExamDate() {
  const field = el("exam-date");
  renderExamDate();
  if (!field.value || !field.validity.valid) {
    field.setAttribute("aria-invalid", "true");
    message("study-settings-status", "请输入有效的考试日期。此前的日期已保留。");
    return;
  }
  field.removeAttribute("aria-invalid");
  const date = el("exam-mode").value === "fixed" ? field.value : field.value.slice(5);
  message("study-settings-status");
  settingsDraft.examDate = date === "12-20" ? undefined : date;
}

function selectSettingsTab(active) {
  if (active.id !== "settings-data-tab" && !el("settings-data").hidden) dataFileRequest++;
  for (const tab of settingsTabs) {
    const selected = tab === active;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    el(tab.getAttribute("aria-controls")).hidden = !selected;
  }
}

async function openSettings(intent) {
  await flushReviewEdits();
  if (!state) await refreshState(intent);
  if (intent !== viewRequest || !state) return;
  const prefs = state.settings;
  settingsDraft = {...prefs};
  settingsSaved = {...prefs};
  el("daily-limit").value = [0, 10, 20, 40, 100, 200].includes(prefs.limit) ? String(prefs.limit) : "custom";
  el("custom-limit").value = prefs.limit || 20;
  el("goal").value = prefs.goal;
  el("daily-goal").value = prefs.dailyGoal;
  el("study-rollover").value = prefs.rollover || "05:00";
  renderStudyRollover();
  el("online").checked = prefs.online;
  el("show-ipa").checked = prefs.showIPA;
  const fixed = prefs.examDate?.length === 10;
  el("exam-mode").value = fixed ? "fixed" : "annual";
  el("exam-date").value = fixed ? prefs.examDate : state.exam.date;
  renderExamDate();
  customLimit();
  controls.syncSelect(el("daily-limit"));
  controls.syncSelect(el("exam-mode"));
  message("settings-status");
  message("study-settings-status");
  for (const input of el("settings-form").querySelectorAll("[aria-invalid]")) input.removeAttribute("aria-invalid");
  controls.close(false);
  settingsFrom = view;
  settingsOffset = (mobile || windowsReview) ? shell.scrollTop : window.scrollY;
  await Promise.all([
    displayView("settings", {intent, focus: el("settings-title")}),
    refreshRecovery(intent),
  ]);
}

async function closeSettings(intent) {
  commitFocusedSetting();
  await flushSettings();
  if (intent !== viewRequest) return;
  controls.close(false);
  // Keep the current card and scroll position when returning from settings.
  const next = settingsFrom;
  const focus = next === "review" && !el("flashcard").hidden ? el("review-view")
    : navigationButtons.find(button => button.dataset.view === next);
  await Promise.all([
    displayView(next, {intent, top: settingsOffset, focus}),
    refreshViewContent(next),
  ]);
  if (intent === viewRequest && next === "review") await resumeWaiting();
}

function commitSetting(input) {
  if (view !== "settings" || !settingsDraft) return;
  if (input.id === "study-rollover") {
    renderStudyRollover();
    if (!input.value || !input.validity.valid) {
      input.setAttribute("aria-invalid", "true");
      message("study-settings-status", "请输入有效的学习日结束时间。");
      return;
    }
    input.removeAttribute("aria-invalid");
    message("study-settings-status");
    settingsDraft.rollover = input.value === "05:00" ? undefined : input.value;
    return;
  }
  if (input.id === "exam-mode" || input.id === "exam-date") {
    commitExamDate();
    return;
  }
  if (input.id === "daily-limit") {
    customLimit();
    if (input.value === "custom") {
      el("custom-limit").focus();
      el("custom-limit").select();
    } else settingsDraft.limit = Number(input.value);
    return;
  }
  const key = {
    "custom-limit": "limit", "daily-goal": "dailyGoal", goal: "goal",
    "show-ipa": "showIPA", online: "online",
  }[input.id];
  if (!key || (input.id === "custom-limit" && input.hidden)) return;
  if (!input.validity.valid || (input.type === "number" && input.value === "")) {
    input.setAttribute("aria-invalid", "true");
    message("study-settings-status", "请输入范围内的整数。当前设置已保留。");
    return;
  }
  input.removeAttribute("aria-invalid");
  settingsDraft[key] = input.type === "checkbox" ? input.checked : Number(input.value);
}

function commitFocusedSetting() {
  const field = document.activeElement;
  if (view === "settings" && ["number", "date", "time"].includes(field?.type)) commitSetting(field);
}

function hasSettingChanges() {
  return settingsDraft && Object.keys(settingsDraft).some(key => settingsDraft[key] !== settingsSaved[key]);
}

async function flushSettings(background = false) {
  while (settingsJob) await settingsJob;
  if (restoreWriting || !hasSettingChanges()) return;
  const snapshot = {...settingsDraft};
  const job = (async () => {
    const next = await api("/api/settings", snapshot, {keepalive: background});
    settingsSaved = snapshot;
    applyState(next);
    message("study-settings-status");
  })();
  settingsJob = job;
  try { await job; }
  catch (error) { message("study-settings-status", error.message); throw error; }
  finally { if (settingsJob === job) settingsJob = undefined; }
}

async function reloadRestoredView() {
  const retry = el("retry-restored-view");
  if (retry.disabled) return;
  retry.disabled = true;
  retry.hidden = true;
  message("restore-result-text", "学习数据已保存。正在载入新的学习进度…");
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 8000);
  try {
    const next = await api("/api/state", undefined, {signal: abort.signal});
    studying = Boolean(next.waitingForNext);
    applyState(next, true);
    await displayView("review", {intent: viewRequest});
    restoringView = false;
    navigation.inert = el("settings-view").inert = el("review-view").inert = false;
    message("restore-result-text", "学习数据已保存，已载入新的学习进度。");
    el("review-view").focus({preventScroll: true});
    resumeWaiting({animate: false}).catch(showError);
  } catch {
    message("restore-result-text", "学习数据已保存，但页面暂未能载入。请重试加载，无需再次导入或恢复。");
    retry.hidden = false;
  } finally {
    clearTimeout(timeout);
    retry.disabled = false;
    if (!retry.hidden) retry.focus({preventScroll: true});
  }
}

function showRestored() {
  restoringView = true;
  viewRequest++;
  pendingNavigation = undefined;
  navigation.inert = el("settings-view").inert = el("review-view").inert = true;
  studying = false;
  practice = undefined;
  state = undefined;
  clearAnswer();
  showError();
  clearLibraryBatchStatus();
  clearLibraryResults();
  setLibrarySearchPending(false);
  imported = [];
  importPending = false;
  settingsDraft = settingsSaved = undefined;
  settingsOffset = 0;
  el("restore-result").hidden = false;
  pageScroller().scrollTo({top: 0});
  reloadRestoredView();
}

async function commitRestore(path, data) {
  restoreWriting = true;
  try {
    // A submitted write must finish before replacement. Unsubmitted settings
    // will be replaced with the settings from the backup.
    await settingsJob?.catch(() => {});
    await api(path, data);
    showRestored();
  } finally { restoreWriting = false; }
}

el("retry-restored-view").onclick = reloadRestoredView;

function showTransferPreview(data) {
  const created = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).format(new Date(data.createdAt));
  const overview = `文件生成时间（本机时间） ${created}
导出端学习日 ${data.sourceDay} · 本机学习日 ${data.deviceDay}
词条 ${data.words} 条 · 已掌握 ${data.mastered} 个 · 有备注 ${data.notes} 条 · 学习记录 ${data.events} 条`;
  if (data.blocked) {
    message("settings-status", overview + `
` + data.blocked);
    return;
  }
  const plan = data.continuation
    ? `继续当天任务，已完成 ${data.passed} 个词，还有 ${data.pending} 个词待记忆。`
    : "文件来自较早的学习日。复习会按本机当前日期安排。";
  ask("覆盖当前学习数据？", `${overview}
${plan}
确认后，程序会先备份本机数据，再完整替换词库、进度、设置和历史。`,
    "确认覆盖", async () => {
      await commitRestore("/api/transfer/commit", {token: data.token});
    }, true);
}

async function refreshRecovery(intent) {
  const data = await api("/api/transfer/recovery");
  if (isViewDestination("settings", intent)) el("transfer-recovery").hidden = !data.available;
}

function currentDataFile(intent, request) {
  return intent === viewRequest && request === dataFileRequest && view === "settings" &&
    !el("settings-data").hidden && !restoringView && !actionDialog.open;
}

async function pickTransfer(kind) {
  const opening = kind === "import";
  message("settings-status");
  if (window.WordReviewFiles) {
    if (opening) nativeTransferIntent = {intent: viewRequest, request: ++dataFileRequest};
    window.WordReviewFiles.pickFile(kind, "");
    return;
  }
  if (!windowsReview) {
    if (opening) el("transfer-file").click();
    else window.location.assign(kind === "recovery" ? "/api/transfer/recovery/download" : "/api/transfer/export");
    return;
  }
  const trigger = el("transfer-" + kind);
  const intent = viewRequest;
  const fileRequest = opening ? ++dataFileRequest : dataFileRequest;
  trigger.disabled = true;
  try {
    const path = opening ? "open" : kind === "recovery" ? "recovery" : "save";
    const data = await api("/api/transfer/windows/" + path, {});
    if (opening && !data.cancelled && currentDataFile(intent, fileRequest)) showTransferPreview(data);
  } catch (error) {
    if (!opening || currentDataFile(intent, fileRequest)) message("settings-status", error.message);
  }
  finally { trigger.disabled = false; }
}

if (mobile) {
  el("transfer-guide").textContent = "在「导出数据」中分享或保存 .lexi 文件，再到另一台设备导入。";
  window.wordReviewFlushNote = flushOnHide;
  window.wordReviewResume = () => refreshState().catch(showError);
  window.wordReviewSpeechChanged = updateVoice;
  window.wordReviewBack = () => {
    if (restoringView) return true;
    if (controls.close()) return true;
    const dialogs = all("dialog[open]");
    const last = dialogs[dialogs.length - 1];
    if (last) {
      if (last.id === "edit-dialog") closeEditor();
      else if (last.id !== "action-dialog" || !el("action-confirm").disabled) last.close();
      return true;
    }
    if (view === "library" && librarySelecting) { setSelectionMode(false); return true; }
    if (view === "settings") { changeView(settingsFrom); return true; }
    if (practice || studying && view === "review") {
      stopReview();
      return true;
    }
    if (view !== "review") {
      changeView("review");
      return true;
    }
    return false;
  };
  window.wordReviewFileResult = (kind, data, error) => {
    const target = kind === "template" ? "csv-template-status" : kind === "csv" ? "error" : "settings-status";
    if (kind === "import" && nativeTransferIntent) {
      const {intent, request} = nativeTransferIntent;
      nativeTransferIntent = undefined;
      if (!currentDataFile(intent, request)) return;
    }
    if (error) {
      message(target, error);
      return;
    }
    if (!data) return;
    try {
      const result = JSON.parse(data);
      if (result.cancelled) return;
      if (kind === "import") {
        changeView("settings").then(() => {
          if (view === "settings") {
            selectSettingsTab(el("settings-data-tab"));
            showTransferPreview(result);
          }
        });
      } else if (result.warning || result.filename) {
        message(target, result.warning || `已保存 ${result.filename}。`);
      } else if (kind === "template") {
        message(target, "已保存 CSV 模板。");
      }
    } catch (e) { message(target, e.message); }
  };
}

async function readTransferFile(event) {
  const file = event.target.files[0];
  event.target.value = "";
  const trigger = el("transfer-import");
  if (!file || trigger.disabled) return;
  const intent = viewRequest;
  const fileRequest = ++dataFileRequest;
  trigger.disabled = true;
  try {
    const data = await api("/api/transfer/preview", undefined, {
      method: "POST", headers: {"Content-Type": "application/json"}, body: file,
    });
    if (currentDataFile(intent, fileRequest)) showTransferPreview(data);
  } catch (error) {
    if (currentDataFile(intent, fileRequest)) message("settings-status", error.message);
  } finally { trigger.disabled = false; }
}

async function restoreFile(event) {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const intent = viewRequest;
  const fileRequest = ++dataFileRequest;
  try {
    if (file.size > 124 << 20) throw new Error("备份文件过大。");
    const backup = JSON.parse(await file.text());
    if (backup?.format === "wordreview.learning-state") {
      throw new Error("这是跨设备学习数据，请使用「导入数据」。");
    }
    if (!currentDataFile(intent, fileRequest)) return;
    ask("覆盖当前词库？", "恢复会替换现有词条、备注、学习历史和设置。程序会先在本地自动保存一份恢复前备份。", "确认覆盖", async () => {
      await commitRestore("/api/restore", backup);
    }, true);
  } catch (error) {
    if (currentDataFile(intent, fileRequest)) message("settings-status", error instanceof SyntaxError ? "这个文件不是有效的 JSON 备份。" : error.message);
  }
}

async function refreshStorage() {
  const data = await api("/api/storage");
  el("storage-path").textContent = mobile ? "应用私有存储" : data.database;
  message("storage-notice", data.notice);
}

function shortcutName(chord) {
  const names = {ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓",
    Add: "+", Subtract: "−", Multiply: "×", Divide: "÷", Decimal: ".", Equal: "=", Comma: ","};
  return chord.split("+").map(part => {
    if (!part.startsWith("Numpad")) return names[part] || part;
    const key = part.slice(6);
    return "小键盘 " + (names[key] || key);
  }).join(" + ");
}

function renderReviewKeys() {
  const hint = el("session-hint");
  hint.hidden = !state?.current;
  if (!reviewKeys) {
    hint.textContent = state?.waitingForNext ? "1 下一单词" : "Space 查看释义 · 1 没记住 · 2 记住了";
    return;
  }
  const {reveal, forgot, remember, next, undo} = Object.fromEntries(
    Object.entries(reviewKeys).map(([action, chord]) => [action, shortcutName(chord)]));
  hint.textContent = state?.waitingForNext
    ? `${next} 下一单词 · ${undo} 撤销`
    : `${reveal} 查看释义 · ${forgot} 没记住 · ${remember} 记住了`;
  el("forgot-key").textContent = state?.waitingForNext ? next : forgot;
  el("remember-key").textContent = remember;
  el("undo-key").hidden = false;
  el("undo-key").textContent = undo;
}

function renderShortcutSettings() {
  for (const label of all("[data-shortcut-label]")) {
    label.textContent = shortcutName(reviewKeys[label.dataset.shortcutLabel]);
  }
  renderReviewKeys();
}

function shortcutChord(event) {
  const {code, key, ctrlKey, altKey, shiftKey} = event;
  if (event.metaKey || event.getModifierState("AltGraph") || ["Dead", "Process", "Unidentified"].includes(key)) return;
  let base;
  if (/^Numpad(?:[0-9]|Enter|Add|Subtract|Multiply|Divide|Decimal|Equal|Comma)$/.test(code)) base = code;
  else if (/^[a-z0-9]$/i.test(key)) base = key.toUpperCase();
  else if (shiftKey && /^Digit[0-9]$/.test(code)) base = code.slice(-1);
  else if (key === " ") base = "Space";
  else if (/^(?:Enter|Arrow(?:Up|Down|Left|Right)|F(?:[1-9]|1[0-2]))$/.test(key)) base = key;
  if (base) return (ctrlKey ? "Ctrl+" : "") + (altKey ? "Alt+" : "") + (shiftKey ? "Shift+" : "") + base;
}

function openShortcutRecorder(trigger) {
  if (shortcutJob) return;
  recordingShortcut = trigger.dataset.shortcut;
  const title = el("shortcut-dialog-title");
  title.textContent = "设置「" + el("shortcut-" + recordingShortcut + "-name").textContent + "」快捷键";
  message("shortcut-status");
  message("shortcut-recording-status");
  shortcutDialog.showModal();
  title.focus();
}

async function saveShortcuts(update, status) {
  if (shortcutJob) return false;
  el("cancel-shortcut").disabled = el("reset-shortcuts").disabled = true;
  message(status);
  shortcutJob = api("/api/shortcuts", update, {keepalive: true});
  try {
    reviewKeys = await shortcutJob;
    renderShortcutSettings();
    return true;
  } catch (error) {
    message(status, error.message);
    return false;
  } finally {
    shortcutJob = undefined;
    el("cancel-shortcut").disabled = el("reset-shortcuts").disabled = false;
  }
}

async function recordShortcut(event) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.key === "Tab") return;
  if (event.key === "Escape") {
    event.preventDefault();
    if (!shortcutJob) shortcutDialog.close();
    return;
  }
  if (event.target === el("cancel-shortcut") && ["Enter", " "].includes(event.key) &&
      !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) return;
  if (["Control", "Alt", "Shift", "Meta", "AltGraph"].includes(event.key)) return;
  event.preventDefault();
  if (event.repeat || shortcutJob) return;
  const binding = shortcutChord(event);
  if (!binding) {
    message("shortcut-recording-status", "请选择字母、数字、小键盘、方向键、Enter、Space 或可用的功能键。");
    return;
  }
  if (await saveShortcuts({action: recordingShortcut, binding}, "shortcut-recording-status")) shortcutDialog.close();
}

function reviewKeyAllowed(event) {
  const target = event.target;
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || view !== "review" ||
      practice || controls.isOpen() || document.querySelector("dialog[open]") || !(target instanceof Element)) return false;
  const control = target.closest("input,textarea,select,button,a[href],summary,[contenteditable]");
  return !control || control === revealButton || control === el("undo") || voteActions.contains(control);
}

function windowsReviewKey(event) {
  if (!reviewKeyAllowed(event)) return;
  const chord = shortcutChord(event);
  if (!chord) return;
  const keys = Object.entries(reviewKeys);
  let actions = keys.filter(([, binding]) => binding === chord);
  // Main Enter and digits also work on the keypad until that key is assigned.
  if (!actions.length && /^(?:Enter|[0-9])$/.test(event.key) && chord.includes("Numpad")) {
    const shared = chord.replace("Numpad", "");
    actions = keys.filter(([, binding]) => binding === shared);
  }
  if (!actions.length) return;
  event.preventDefault();
  if (!state || event.repeat || busy || swiping || pendingNavigation || revealButton.disabled) return;
  const waiting = state.waitingForNext;
  const action = actions.length === 2 ? (waiting ? "next" : "reveal") : actions[0][0];
  if (action === "undo") {
    requestUndo();
    return;
  }
  if (!studying || !state.current) return;
  if (waiting) {
    if (action === "next") slideReview();
  } else if (answerExpanded()) {
    if (action === "forgot") vote(false);
    if (action === "remember") slideReview();
  } else if (action === "reveal") toggleReveal();
}

function keyboard(event) {
  if (shortcutDialog.open) { recordShortcut(event); return; }
  if (event.key === "Escape" && (preview || previewStart) && !controls.isOpen()) {
    event.preventDefault();
    closeWordPreview();
    return;
  }
  if (view === "library" && librarySelecting && event.key === "Escape" && !controls.isOpen() && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    if (!event.repeat) setSelectionMode(false, true);
    return;
  }
  if (view === "settings" && event.key === "Escape" && !controls.isOpen() && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    if (!event.repeat) changeView(settingsFrom);
    return;
  }
  if (windowsReview) { windowsReviewKey(event); return; }
  if (view !== "review" || event.repeat || event.altKey || event.isComposing || event.keyCode === 229 ||
      event.defaultPrevented || !(event.target instanceof Element) || event.target.isContentEditable ||
      event.target.closest("textarea,input,select,[contenteditable]") || controls.isOpen() || document.querySelector("dialog[open]")) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    event.preventDefault(); requestUndo(); return;
  }
  if (event.ctrlKey || event.metaKey) return;
  if (event.code === "Space" && !event.target.closest("button,a,.meaning-panel,.memory-panel")) {
    event.preventDefault(); toggleReveal();
  }
  const voteKeys = ["1", "2", "ArrowLeft", "ArrowRight"];
  if (voteKeys.includes(event.key) && !voteDock.hidden && answerExpanded()) {
    event.preventDefault();
    const remembered = event.key === "2" || event.key === "ArrowRight";
    if (remembered) {
      if (!state.waitingForNext) slideReview();
    } else if (state.waitingForNext) slideReview();
    else vote(false);
  }
}

if (windowsReview || mobile) document.body.append(voteDock);
if (windowsReview && !CSS.supports("field-sizing", "content")) {
  let noteWidth;
  new ResizeObserver(([entry]) => {
    if (entry.contentRect.width === noteWidth) return;
    noteWidth = entry.contentRect.width;
    fitNote();
  }).observe(el("personal-note").parentElement);
}

for (const form of all("form[data-validation]")) {
  const status = el(form.dataset.validation);
  form.addEventListener("invalid", event => {
    event.preventDefault();
    const input = event.target;
    input.setAttribute("aria-invalid", "true");
    if (input !== form.querySelector(":invalid")) return;
    const name = input.getAttribute("aria-label") || input.labels?.[0]?.textContent.trim() || "该字段";
    const detail = input.validity.valueMissing ? "不能为空。"
      : input.type === "number" ? `应为 ${input.min} 到 ${input.max} 之间的整数。` : "的内容格式无效。";
    status.setAttribute("data-invalid", "");
    message(status.id, name + detail);
    input.focus();
  }, true);
  form.addEventListener("input", event => {
    if (event.target.hasAttribute("aria-invalid") && event.target.validity.valid) {
      event.target.removeAttribute("aria-invalid");
    }
    if (status.hasAttribute("data-invalid") && !form.querySelector("[aria-invalid]")) {
      status.removeAttribute("data-invalid");
      message(status.id);
    }
  });
}

if (mobile) {
  const textField = "textarea, input[type=text], input[type=search], input[type=number], [contenteditable]";
  const viewport = window.visualViewport;
  let nativeKeyboard;
  let fullHeight = viewport?.height || window.innerHeight;
  let editingFrame, visibleHeight;
  const updateEditing = () => {
    const editing = document.activeElement?.matches(textField);
    const height = viewport?.height || window.innerHeight;
    if (!editing && !nativeKeyboard) fullHeight = height;
    else fullHeight = Math.max(fullHeight, height);
    const shown = nativeKeyboard ?? (editing && fullHeight - height > 95);
    document.body.classList.toggle("editing-input", Boolean(shown));
    syncLibraryTop();
    if (visibleHeight !== height) {
      visibleHeight = height;
      document.documentElement.style.setProperty("--visible-height", height + "px");
    }
  };
  const scheduleEditing = () => {
    if (editingFrame) return;
    editingFrame = requestAnimationFrame(() => { editingFrame = undefined; updateEditing(); });
  };
  window.wordReviewKeyboardChanged = shown => { nativeKeyboard = shown; scheduleEditing(); };
  document.addEventListener("focusin", scheduleEditing);
  document.addEventListener("focusout", scheduleEditing);
  viewport?.addEventListener("resize", scheduleEditing);
  window.addEventListener("resize", () => { scheduleEditing(); fitNote(); });
  updateEditing();
}

const reviewPressButtons = [el("pass-today"), el("master-word"), el("forgot"), el("pass"), favoriteToggle];
let multiTouch = false;
for (const button of reviewPressButtons) {
  let pressed, cancelClick;
  const moved = event => Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 10;
  const clearPress = event => {
    if (pressed?.id !== event.pointerId) return;
    // A touch target can keep implicit pointer capture after the finger leaves it.
    cancelClick = event.type !== "pointerup" || pressed.intent !== viewRequest || !sameReview(pressed) ||
      (pressed.touch && (multiTouch || pressed.cancelled || moved(event) ||
        !button.contains(document.elementFromPoint(event.clientX, event.clientY))));
    const activateTouch = pressed.touch && !cancelClick;
    pressed = undefined;
    button.removeAttribute("data-pressed");
    if (activateTouch) {
      // Use the validated release even if the WebView suppresses its click after a swipe.
      cancelClick = true;
      button.click();
    }
  };
  button.addEventListener("pointerdown", event => {
    const card = practice || state?.current;
    if (!event.isPrimary || event.button !== 0 || button.disabled || button.getAttribute("aria-disabled") === "true" || !card) return;
    cancelClick = false;
    pressed = {id: event.pointerId, touch: event.pointerType === "touch", x: event.clientX, y: event.clientY,
      intent: viewRequest, card, date: state?.date, waiting: Boolean(state?.waitingForNext)};
    if (pressed.touch) button.setAttribute("data-pressed", "");
  });
  button.addEventListener("pointermove", event => {
    if (pressed?.id === event.pointerId && pressed.touch && moved(event)) {
      pressed.cancelled = true;
      button.removeAttribute("data-pressed");
    }
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) button.addEventListener(type, clearPress);
  button.addEventListener("click", event => {
    if (cancelClick && event.detail) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}

if (mobile) {
  let drag;
  let frame;
  let suppressClickUntil = 0;
  const editingTarget = "input,textarea,select,[contenteditable]";
  const independentControl = editingTarget + ",button:not(#reveal),a,summary,[role=button]";
  const canSwipe = () => view === "review" && state && !busy && !swiping && !pendingNavigation &&
    !document.activeElement?.matches(editingTarget) &&
    !document.querySelector("dialog[open]") && !controls.isOpen() && !window.getSelection()?.toString();
  const canRevealBySwipe = () => shell.hasAttribute("data-swipe-reveal");
  const stillOnCard = () => drag.intent === viewRequest && drag.content === reviewSlideContent() && sameReview(drag);
  const offsetFor = (action, dx, dy) => action === "reveal" ? Math.max(0, dy)
    : action === "undo" ? Math.max(0, dx) : Math.min(0, dx);
  const slideOffset = (content, offset) => {
    // Preserve a readable portion of the card while a long swipe awaits a save.
    const limit = content.clientWidth * .25;
    return limit ? limit * Math.tanh(offset / limit) : 0;
  };

  function placeSwipeCue(action) {
    swipeCue.dataset.gesture = action;
    if (action === "reveal") return;
    const card = reviewFrame.getBoundingClientRect();
    const alertBottom = el("review-error").getBoundingClientRect().bottom;
    const top = Math.max(shell.getBoundingClientRect().top, alertBottom) - card.top;
    const maxOffset = Math.max(0, card.height - swipeCue.offsetHeight - 28);
    swipeCue.style.setProperty("--swipe-cue-offset", `${Math.max(0, Math.min(top, maxOffset))}px`);
  }

  function cancelDrag() {
    if (!drag) return;
    cancelAnimationFrame(frame);
    const {offset, content} = drag;
    drag = undefined;
    returnReviewSwipe(offset, content);
  }

  document.addEventListener("click", event => {
    const fromTouch = event.pointerType === "touch" || event.sourceCapabilities?.firesTouchEvents;
    if (fromTouch && event.detail && (multiTouch || performance.now() < suppressClickUntil)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return;
    if (!event.isPrimary) {
      multiTouch = true;
      for (const button of reviewPressButtons) button.removeAttribute("data-pressed");
      cancelDrag();
      return;
    }
    multiTouch = false;
    suppressClickUntil = 0;
    if (drag || !canSwipe() || !shell.contains(event.target) || event.target.closest(independentControl)) return;
    const content = reviewSlideContent();
    if (!content) return;
    const reveal = canRevealBySwipe();
    const forward = !practice && swipeContent.contains(event.target) && event.clientX >= 24 &&
      innerWidth - event.clientX >= 24 && canAdvanceReview();
    const undo = !practice && state.canUndo;
    if (!forward && !undo && !reveal) return;
    drag = {id: event.pointerId, x: event.clientX, y: event.clientY, offset: 0, content,
      tapReveal: revealButton.contains(event.target),
      forward, undo, reveal, card: practice || state.current, date: state.date,
      waiting: Boolean(state.waitingForNext), intent: viewRequest};
  });
  document.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    if (!canSwipe() || !stillOnCard()) { cancelDrag(); return; }
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    const x = Math.abs(dx);
    const y = Math.abs(dy);
    if (!drag.action) {
      if (drag.reveal && dy >= 12 && dy >= x * 1.35) {
        drag.action = "reveal";
        drag.threshold = 48;
        el("swipe-label").textContent = "查看中文释义";
        el("swipe-icon").setAttribute("href", "/icons.svg#down");
      } else if (x >= 12 && x >= y * 1.4) {
        const reversing = dx > 0;
        if (reversing ? !drag.undo : !drag.forward) { cancelDrag(); return; }
        drag.action = reversing ? "undo" : "forward";
        drag.threshold = reversing ? Math.max(52, Math.min(78, innerWidth * .18)) : Math.min(88, swipeContent.clientWidth * .21) * .75;
        el("swipe-label").textContent = reversing ? (drag.waiting ? "撤销没记住" : "撤销上一次") : drag.waiting ? "下一单词" : "记住了";
        el("swipe-icon").setAttribute("href", "/icons.svg#" + (reversing ? "arrow-left" : drag.waiting ? "right" : "check"));
      } else {
        if (y > 10 && y >= x && (!drag.reveal || dy < 0)) cancelDrag();
        return;
      }
      cancelReviewReturn();
      clearSwipeCue();
      placeSwipeCue(drag.action);
      document.body.setPointerCapture(event.pointerId);
    }
    suppressClickUntil = performance.now() + 350;
    const distance = offsetFor(drag.action, dx, dy);
    drag.offset = drag.action === "reveal" ? 0 : slideOffset(drag.content, distance);
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      if (drag.action !== "reveal") {
        const position = `translateX(${drag.offset}px)`;
        drag.content.style.transform = position;
        if (drag.action === "forward") swipeCue.style.transform = position;
      }
      swipeCue.style.opacity = Math.min(1, Math.abs(distance) / drag.threshold);
    });
  });
  document.addEventListener("pointercancel", event => { if (drag?.id === event.pointerId) cancelDrag(); });
  document.body.addEventListener("lostpointercapture", event => {
    if (event.target === document.body && drag?.id === event.pointerId) cancelDrag();
  });
  document.addEventListener("contextmenu", cancelDrag);
  document.addEventListener("selectionchange", () => { if (window.getSelection()?.toString()) cancelDrag(); });
  document.addEventListener("pointerup", async event => {
    if (drag?.id !== event.pointerId) return;
    const {action, threshold, content} = drag;
    if (action) suppressClickUntil = performance.now() + 350;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!action) {
      const tap = drag.tapReveal && Math.hypot(dx, dy) <= 10 && canSwipe() && stillOnCard() &&
        revealButton.contains(document.elementFromPoint(event.clientX, event.clientY));
      cancelDrag();
      if (tap) {
        suppressClickUntil = performance.now() + 350;
        revealButton.click();
      }
      return;
    }
    const distance = offsetFor(action, dx, dy);
    const onAxis = action === "reveal" ? dy >= Math.abs(dx) * 1.35 : Math.abs(dx) >= Math.abs(dy) * 1.4;
    if (!onAxis || Math.abs(distance) < threshold || !canSwipe() || !stillOnCard()) { cancelDrag(); return; }
    const reversing = action === "undo";
    const allowed = action === "reveal" ? canRevealBySwipe()
      : reversing ? state.canUndo : canAdvanceReview();
    if (!allowed) { cancelDrag(); return; }
    drag = undefined;
    cancelAnimationFrame(frame);
    swipeCue.style.opacity = "1";
    if (action === "reveal") {
      await toggleReveal();
      return;
    }
    const offset = slideOffset(content, distance);
    if (reversing) await requestUndo({offset});
    else await slideReview({offset});
  });
}

positionNavigationIndicator();
if (!mobile) {
  const navigationResize = new ResizeObserver(positionNavigationIndicator);
  navigationResize.observe(navigation);
  for (const item of navigationButtons) navigationResize.observe(item);
}
for (const item of navigationButtons) item.addEventListener("click", () => changeView(item.dataset.view));
wordPreview.addEventListener("pointerenter", () => clearTimeout(previewDismiss));
wordPreview.addEventListener("pointerleave", event => {
  if (!preview?.row.contains(event.relatedTarget)) delayPreviewClose();
});
let previewBackdropDown = false;
wordPreview.addEventListener("pointerdown", event => {
  previewBackdropDown = event.target === wordPreview && !preview?.point;
});
wordPreview.addEventListener("click", event => {
  if (previewBackdropDown && event.target === wordPreview) closeWordPreview();
  previewBackdropDown = false;
});
wordPreview.addEventListener("close", () => {
  if (!wordPreview.open) {
    preview = undefined;
    previewBackdropDown = false;
    clearTimeout(previewDismiss);
  }
});
document.addEventListener("pointerdown", event => {
  if (preview?.point && !wordPreview.contains(event.target)) hideWordPreview();
});
document.addEventListener("scroll", event => {
  if (view !== "library" || wordPreview.contains(event.target)) return;
  if (!previewStart?.hover || !previewStart.target.matches(":hover")) cancelPreviewStart();
  if (preview?.point) hideWordPreview();
}, {capture: true, passive: true});
window.addEventListener("resize", () => {
  if (preview?.point) hideWordPreview();
  syncLibraryTop();
});
pageScroller().addEventListener("scroll", syncLibraryTop, {passive: true});
for (const item of all("[data-close]")) item.addEventListener("click", () => {
  const dialog = item.closest("dialog");
  if (dialog.id === "edit-dialog") closeEditor();
  else dialog.close();
});
let hideGuide = document.documentElement.dataset.hideGuide === "true";
function openGuide() {
  el("guide-controls-title").textContent = mobile ? "Android 手势" : "Windows 快捷键";
  el("guide-windows").hidden = mobile;
  el("guide-android").hidden = !mobile;
  el("guide-custom-shortcuts").hidden = !windowsReview;
  el("guide-swipe-area").hidden = !mobile;
  el("guide-preview-tip").textContent = mobile ? "轻点词条可预览详情。" : "把鼠标停在词条上可预览详情。";
  el("guide-export-tip").textContent = mobile ? "在 Android 选择「分享数据」或「保存到手机」。" : "在 Windows 选择文件的保存位置。";
  el("hide-guide").checked = hideGuide;
  message("guide-error");
  el("guide-dialog").showModal();
  el("guide-dialog").querySelector(".dialog-body").scrollTop = 0;
}
el("open-guide").onclick = openGuide;
if (windowsReview) {
  el("shortcut-settings").hidden = false;
  renderShortcutSettings();
  for (const trigger of all("[data-shortcut]")) trigger.onclick = () => openShortcutRecorder(trigger);
  el("cancel-shortcut").onclick = () => shortcutDialog.close();
  shortcutDialog.addEventListener("cancel", event => { if (shortcutJob) event.preventDefault(); });
  el("reset-shortcuts").onclick = () => saveShortcuts({reset: true}, "shortcut-status");
}
el("guide-form").onsubmit = async event => {
  event.preventDefault();
  const hidden = el("hide-guide").checked;
  const confirm = el("guide-confirm");
  confirm.disabled = true;
  try {
    if (hidden !== hideGuide) await api("/api/guide", {hidden});
    hideGuide = hidden;
    el("guide-dialog").close();
  } catch (error) { message("guide-error", error.message); }
  finally { confirm.disabled = false; }
};
el("open-licenses").onclick = async event => {
  event.preventDefault();
  try {
    const dialog = el("license-dialog");
    el("license-text").textContent = "正在加载…";
    dialog.showModal();
    const response = await request("/licenses");
    if (!response.ok) throw new Error("无法读取第三方许可，请重试。");
    el("license-text").textContent = await response.text();
  } catch (error) { el("license-text").textContent = error.message; }
};
el("settings-tabs").onclick = event => {
  if (settingsTabs.includes(event.target)) selectSettingsTab(event.target);
};
el("settings-tabs").onkeydown = event => {
  const index = settingsTabs.indexOf(event.target);
  if (index < 0 || event.isComposing) return;
  const last = settingsTabs.length - 1;
  const next = {
    ArrowLeft: (index + last) % settingsTabs.length,
    ArrowRight: (index + 1) % settingsTabs.length,
    Home: 0, End: last,
  }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const active = settingsTabs[next];
  selectSettingsTab(active);
  active.focus();
};
el("settings-form").addEventListener("change", event => {
  commitSetting(event.target);
  flushSettings().catch(() => {});
});
el("settings-form").onsubmit = event => event.preventDefault();
el("settings-form").addEventListener("keydown", event => {
  const field = event.target;
  if ((field.type !== "number" && !(windowsReview && field.id === "study-rollover")) ||
      event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  commitSetting(field);
  field.blur();
  flushSettings().catch(() => {});
});
function showNativePicker(event) {
  const field = event.currentTarget;
  if (!field.showPicker) return;
  try {
    field.showPicker();
    event.preventDefault();
  } catch {
    // The native input can still open its picker on older WebViews.
  }
}
const studyRollover = el("study-rollover");
studyRollover.addEventListener("input", renderStudyRollover);
if (mobile) studyRollover.addEventListener("click", showNativePicker);
const examDateInput = el("exam-date");
examDateInput.addEventListener("click", showNativePicker);
examDateInput.addEventListener("input", renderExamDate);
examDateInput.addEventListener("keydown", event => {
  if (["Enter", " "].includes(event.key) && !event.isComposing && event.keyCode !== 229) showNativePicker(event);
});
const exportData = el("transfer-export");
if (mobile && window.WordReviewFiles) {
  exportData.setAttribute("aria-haspopup", "menu");
  exportData.setAttribute("aria-expanded", "false");
  exportData.setAttribute("aria-controls", "popup-list");
  exportData.onclick = () => controls.context(exportData, "导出数据", [
    {label: "分享数据", icon: "upload", pick: () => pickTransfer("share")},
    {label: "保存到手机", icon: "download", pick: () => pickTransfer("export")},
  ]);
} else {
  exportData.onclick = () => pickTransfer("export");
}
el("transfer-import").onclick = () => pickTransfer("import");
el("transfer-file").onchange = readTransferFile;
el("transfer-recovery").onclick = () => pickTransfer("recovery");
el("download-backup").onclick = event => {
  if (window.WordReviewFiles) {
    event.preventDefault();
    window.WordReviewFiles.pickFile("backup", "");
  } else if (windowsReview) {
    event.preventDefault();
    api("/api/backup/windows", {}).catch(error => message("settings-status", error.message));
  }
};
el("pick-restore").onclick = () => el("restore-file").click();
el("restore-file").onchange = restoreFile;
el("start-review").onclick = () => startReview();
el("undo").onclick = () => requestUndo();
el("reveal").onclick = () => toggleReveal();
favoriteToggle.onclick = event => {
  toggleFavorite();
  if (event.detail) focusReview();
};
el("forgot").onclick = () => state?.waitingForNext ? slideReview() : vote(false);
el("pass").onclick = () => slideReview();
el("pass-today").onclick = () => slideReview({purpose: "day"});
el("master-word").onclick = () => slideReview({purpose: "master"});
el("personal-note").oninput = noteInput;
el("personal-note").oncompositionend = noteInput;
el("personal-note").onblur = () => flushNote().catch(showError);
el("speak").onclick = speak;
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = updateVoice;
el("open-add").onclick = () => changeView("add");
libraryTop.onclick = () => {
  if (libraryTop.inert) return;
  pageScroller().scrollTo({top: 0, behavior: reducedMotion.matches ? "instant" : "smooth"});
  el("library-title").focus({preventScroll: true});
};
el("search").oninput = runSearch;
el("filter").onchange = runSearch;
el("sort").onchange = runSearch;
el("toggle-selection").onclick = () => setSelectionMode(!librarySelecting);
el("selection-scope").onchange = event => {
  const scope = event.target;
  const choice = scope.value;
  scope.value = "";
  controls.syncSelect(scope);
  switch (choice) {
    case "all": selectMatching(); break;
    case "invert": selectMatching({invert: true}); break;
    case "first": showFirstSelection(true); break;
    case "clear": clearSelection(); showSelection(); break;
  }
};
el("first-selection-form").onsubmit = event => {
  event.preventDefault();
  const count = el("first-selection-count").valueAsNumber;
  if (Number.isSafeInteger(count) && count > 0) {
    selectMatching({limit: count});
    el("selection-scope-control").focus({preventScroll: true});
  }
};
el("batch-action").onchange = (event) => {
  batchAction(event.target.value, {keys: [...selected.keys()]}, [...selected.values()]);
  event.target.value = "";
  controls.syncSelect(event.target);
};
el("export-list").onclick = () => exportCSV({...libraryQuery(), all: true}).catch(showError);
el("retry-all").onclick = () => api("/api/batch/retry", {filter: "partial", all: true}).then(refreshLibrary).catch(showError);
el("edit-form").onsubmit = event => { event.preventDefault(); closeEditor(); };
el("edit-dialog").addEventListener("cancel", event => { event.preventDefault(); closeEditor(); });
el("edit-form").addEventListener("input", event => {
  clearTimeout(editTimer);
  if (!event.isComposing && event.target.id !== "edit-word") editTimer = setTimeout(() => flushEdit().catch(editError), 600);
});
el("edit-form").addEventListener("compositionend", () => {
  clearTimeout(editTimer);
  editTimer = setTimeout(() => flushEdit().catch(editError), 600);
});
el("edit-form").addEventListener("focusout", event => {
  if (event.target.id.startsWith("edit-")) flushEdit(event.target.id === "edit-word").catch(editError);
});
el("retry-one").onclick = retryOne;
el("edit-etymology").addEventListener("input", event => {
  el("use-raw-etymology").disabled = !!event.target.value.trim();
});
el("use-raw-etymology").onclick = () => {
  const custom = el("edit-etymology");
  if (!editing?.rawEtymology || custom.value.trim()) return;
  custom.value = editing.rawEtymology;
  custom.dispatchEvent(new Event("input", {bubbles: true}));
  custom.focus();
};
el("action-form").onsubmit = confirmAction;
actionDialog.addEventListener("close", () => { if (!actionDialog.open) confirmation = undefined; });
actionDialog.addEventListener("cancel", event => {
  if (el("action-confirm").disabled) event.preventDefault();
});
el("add-form").onsubmit = submitWords;
el("pick-word-file").onclick = () => el("word-file").click();
el("word-file").onchange = readWordFile;
el("add-input").oninput = clearWordFile;
el("copy-csv-example").onclick = () => copyCSVExample();
for (const template of all("[data-csv-template]")) {
  template.onclick = event => {
    message("csv-template-status");
    if (window.WordReviewFiles) {
      event.preventDefault();
      window.WordReviewFiles.pickFile("template", template.dataset.csvTemplate);
    } else if (windowsReview) {
      event.preventDefault();
      api(template.getAttribute("href") + "/windows", {}).catch(error => message("csv-template-status", error.message));
    }
  };
}
document.addEventListener("keydown", keyboard);
function flushOnHide() {
  commitFocusedSetting();
  flushSettings(true).catch(() => {});
  flushNote(true).catch(showError);
  flushEdit(false, true).catch(editError);
}
if (window.wordReviewFinishClose) {
  window.wordReviewPrepareClose = async () => {
    let saved = false;
    try {
      commitFocusedSetting();
      await flushSettings();
      await flushReviewEdits();
      if (shortcutJob) await shortcutJob;
      if (editing) await flushEdit(true);
      saved = true;
    } catch (error) {
      if (editing) editError(error);
      else showError(error);
    }
    await window.wordReviewFinishClose(saved);
  };
  window.wordReviewWindowReady();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushOnHide();
});
window.addEventListener("pagehide", event => {
  flushOnHide();
  const ticket = Number(document.documentElement.dataset.windowTicket);
  if (ticket && !event.persisted) request("/api/window/closed", {ticket}, {keepalive: true}).catch(() => {});
});
if (windowsReview) window.addEventListener("beforeunload", event => {
  commitFocusedSetting();
  if (noteDirty() || favoriteWrite || editJob || shortcutJob || hasSettingChanges() || Object.keys(editedFields(true)).length) {
    flushOnHide();
    if (editing) flushEdit(true).catch(editError);
    event.preventDefault();
    event.returnValue = "";
  }
});
let tick = 0;
setInterval(async () => {
  if (busy || swiping || pendingNavigation || restoringView) return;
  tick++;
  try {
    if (view === "library" && libraryLookupActive && !searchTimer &&
        !controls.isOpen() && !document.querySelector("dialog[open]")) await refreshLibrary();
    if (view === "add" && importPending) await updateImportStatus();
    if (view === "review" && revealed && answerExpanded() && state.settings.online &&
        (revealed.lookup === "pending" || revealed.translationPending)) {
      await refreshRevealedDetails();
    }
    if (wordPreview.open && preview?.card && state?.settings.online &&
        (preview.card.translationPending || preview.card.lookup === "pending")) {
      const active = preview;
      const result = await api("/api/card/" + keyPath(active.card.key));
      if (preview === active && (result.lookup !== active.card.lookup ||
          result.exampleTranslation !== active.card.exampleTranslation || result.translationPending !== active.card.translationPending)) {
        active.card = result;
        renderWordPreview(result, active.progress);
        if (active.point) placeWordPreview(active.point);
      }
    }
    if (tick % 5 === 0) {
      if (view === "stats") await refreshStats();
      else await refreshState();
    }
  } catch (error) { showError(error); }
}, 4000);
if (document.documentElement.dataset.showGuide === "true") openGuide();
refreshState().then(resumeWaiting).catch(error => { el("review-empty").removeAttribute("aria-busy"); showError(error); });
refreshStorage().catch(showError);
