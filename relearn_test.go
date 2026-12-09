package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestBulkRelearnStartsOverWithinDailyLimit(t *testing.T) {
	s, path := newTestStore(t)
	const day, yesterday = "2026-12-08", "2026-12-07"
	const earlierWords, importedWords, limit = 104, 312, 200
	wordList := func(prefix string, count int) string {
		words := make([]string, count)
		for i := range words {
			words[i] = fmt.Sprintf("%s%c%c", prefix, 'a'+i/26, 'a'+i%26)
		}
		return strings.Join(words, ",")
	}
	setTestGoal(t, s, day, 6, 125)
	earlier := importTest(t, s, yesterday, wordList("earlier", earlierWords))
	for range earlierWords {
		nextVote(t, s, day, true)
	}
	today := importTest(t, s, day, wordList("today", importedWords))
	for range importedWords {
		masterCurrentWord(t, s, day)
	}
	if state := s.review(day); state.TaskDone != earlierWords+importedWords || state.Due != 0 {
		t.Fatalf("initial work should be complete: %+v", state)
	}
	if count, err := s.batch(day, selection{All: true}, "reset", relearnOneAnswer); err != nil || count != earlierWords+importedWords {
		t.Fatalf("reset all words: %d, %v", count, err)
	}
	settings := s.db.Settings
	settings.Limit, settings.DailyGoal = limit, 3
	state, err := s.changeSettings(day, settings)
	if err != nil || state.TaskDone != 0 || state.TaskTotal != limit || state.Due != limit || state.Mastered != 0 {
		t.Fatalf("new cycle should start at 0/%d: %+v, %v", limit, state, err)
	}
	plan := s.planReview(day)
	admitted := planNames(plan.old)
	importOrder := append(slices.Clone(earlier.Keys), today.Keys...)
	if len(admitted) != limit || slices.Equal(admitted, importOrder[:limit]) ||
		slices.ContainsFunc(admitted, func(key string) bool { return !s.db.Words[key].RelearnPending }) {
		t.Fatal("the daily selection should draw from the shuffled relearning queue")
	}
	if err := s.io.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	if withoutRestart := planNames(reopened.planReview(day).old); !slices.Equal(withoutRestart, admitted) {
		t.Fatal("reopening changed today's relearning selection")
	}
	for i := range limit {
		face := reopened.review(day).Current
		if face == nil || !face.Relearning || face.DailyTarget != 1 || !slices.Contains(admitted, face.Key) {
			t.Fatalf("unexpected card at position %d: %+v", i+1, face)
		}
		if result := nextVote(t, reopened, day, true); !result.DayPassed || result.Graduated ||
			result.TaskDone != i+1 || result.TaskTotal != limit {
			t.Fatalf("one answer should complete one scheduled word: %+v", result)
		}
	}
	if state := reopened.review(day); state.Current != nil || state.Due != 0 || state.TaskDone != limit ||
		state.Reviewed != earlierWords+importedWords {
		t.Fatalf("the rest of the batch should wait for another day: %+v", state)
	}
	next := reopened.planReview("2026-12-09")
	if next.state.TaskTotal != 2*limit || len(next.old) != 2*limit ||
		slices.ContainsFunc(next.old, func(card *wordCard) bool {
			return card.RelearnPending == slices.Contains(admitted, card.Key)
		}) {
		t.Fatalf("yesterday's unmastered words should return with a new batch that keeps its first-day choice: %+v", next.state)
	}
}

func TestDailyNewWordLimitAddsTenRelearnReviews(t *testing.T) {
	s, path := newTestStore(t)
	const first, second, third = "2026-12-09", "2026-12-10", "2026-12-11"
	const limit, misses, remaining = 200, 10, 16
	options := s.db.Settings
	options.Limit, options.Goal, options.DailyGoal = limit, 1, 3
	if _, err := s.changeSettings(first, options); err != nil {
		t.Fatal(err)
	}
	importTest(t, s, "2026-12-08", numberedWords("relearn", 2*limit+remaining))
	if _, err := s.batch(first, selection{All: true}, "reset", relearnOneAnswer); err != nil {
		t.Fatal(err)
	}
	missed := make(map[string]bool)
	for range limit + misses*3 {
		state := s.review(first)
		if state.Current == nil {
			t.Fatalf("the first-day queue ended early: %+v", state)
		}
		key := state.Current.Key
		miss := state.Current.CanMaster && len(missed) < misses
		if miss {
			missed[key] = true
		}
		if got := nextVote(t, s, first, !miss); got.TaskTotal != limit ||
			(miss && (got.DailyTarget != 3 || got.DayPassed)) || (missed[key] && got.Graduated) {
			t.Fatalf("incorrect first-day result for %s: %+v", key, got)
		}
	}
	if state := s.review(first); state.TaskDone != limit || state.Current != nil || state.Mastered != limit-misses {
		t.Fatalf("first day should finish 200 words with ten still unmastered: %+v", state)
	}
	if err := s.io.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	for i := range limit + misses {
		state := reopened.review(second)
		if state.TaskDone != i || state.TaskTotal != limit+misses || state.Current == nil ||
			state.Current.Relearning == missed[state.Current.Key] {
			t.Fatalf("second day should keep every review alongside 200 new words: %+v", state)
		}
		if got := nextVote(t, reopened, second, true); !got.Graduated {
			t.Fatalf("the first correct answer should master either type of word: %+v", got)
		}
	}
	if state := reopened.review(third); state.TaskTotal != remaining {
		t.Fatalf("only the unstarted words should be scheduled on day three: %+v", state)
	}
}

func TestPartialRelearnKeepsUnselectedReviewSlots(t *testing.T) {
	s, _ := newTestStore(t)
	const day = "2026-12-08"
	setTestGoal(t, s, day, 6, 2)
	importTest(t, s, "2026-12-07", "apple, banana, cherry, date, elderberry")
	nextVote(t, s, day, true)
	nextVote(t, s, day, false)
	if count, err := s.batch(day, selection{Keys: []string{"apple", "cherry", "date"}}, "reset", relearnOneAnswer); err != nil || count != 3 {
		t.Fatalf("reschedule selected words: %d, %v", count, err)
	}
	plan := s.planReview(day)
	if plan.state.TaskTotal != 2 || plan.state.TaskDone != 0 || len(plan.old) != 1 ||
		!slices.Contains([]string{"apple", "cherry", "date"}, plan.old[0].Key) ||
		!slices.Equal(planNames(plan.repeats), []string{"banana"}) {
		t.Fatalf("selected words must share the quota with the unfinished review: %+v", plan.state)
	}
}

func TestTransferRebuildsAnOldRelearnQueue(t *testing.T) {
	s, _ := newTestStore(t)
	const day = "2026-12-08"
	when := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	setTestGoal(t, s, day, 6, 2)
	importTest(t, s, day, "apple, banana, cherry, date")
	if _, err := s.batch(day, selection{All: true}, "reset", relearnOneAnswer); err != nil {
		t.Fatal(err)
	}
	// Older resets could leave a priority flag from reimporting the word.
	s.db.Words["apple"].ExtraDay = day
	oldTask := s.captureTaskRules(day, reviewRulesBeforeRelearnLimit)
	currentTask := s.captureTask(day)
	if len(oldTask.Pending) != 4 || len(currentTask.Pending) != 2 {
		t.Fatalf("unexpected queue sizes: old=%v current=%v", oldTask.Pending, currentTask.Pending)
	}
	raw, err := json.Marshal(transferPayload{
		CreatedAt: when, DayEnds: s.db.nextStudyDay(when), Database: s.db, Task: oldTask,
	})
	if err != nil {
		t.Fatal(err)
	}
	oldFile, err := json.Marshal(transferEnvelope{
		Format: transferFormat, Version: transferVersionWithChoices,
		SHA256: fmt.Sprintf("%x", sha256.Sum256(raw)), Payload: raw,
	})
	if err != nil {
		t.Fatal(err)
	}
	old, err := parseTransfer(oldFile)
	if err != nil || !old.Task.matchesQueue(currentTask) || old.Database.Words["apple"].ExtraDay != day {
		t.Fatalf("old data should open with the corrected queue: %+v, %v", old.Task, err)
	}
	file, err := s.transferBytes(when)
	if err != nil {
		t.Fatal(err)
	}
	var envelope transferEnvelope
	if err := json.Unmarshal(file, &envelope); err != nil || envelope.Version != transferVersionWithRelearnQueue {
		t.Fatalf("the changed queue needs the new transfer version: %d, %v", envelope.Version, err)
	}
	updated, err := parseTransfer(file)
	if err != nil || !updated.Task.matchesQueue(currentTask) {
		t.Fatalf("new transfers should preserve the corrected queue: %+v, %v", updated.Task, err)
	}
}

func TestManualRelearnRetryOnFirstReviewDay(t *testing.T) {
	s, path := newTestStore(t)
	const resetDay, firstDay, secondDay = "2026-12-01", "2026-12-03", "2026-12-04"
	importTest(t, s, resetDay, "crucial")
	options := s.db.Settings
	options.Online = false
	if _, err := s.changeSettings(resetDay, options); err != nil {
		t.Fatal(err)
	}
	if count, err := s.batch(resetDay, selection{All: true}, "reset", relearnOneAnswer); err != nil || count != 1 {
		t.Fatalf("batch relearn: %d, %v", count, err)
	}
	if face := s.review(firstDay).Current; face == nil || face.DailyTarget != 1 || !face.Relearning {
		t.Fatalf("the first actual review day needs one correct answer: %+v", face)
	}
	if result := nextVote(t, s, firstDay, false); result.DailyTarget != 3 || result.DayPassed {
		t.Fatalf("a first miss must use the configured retry target: %+v", result)
	}
	// Simulate a first miss saved by a release that used 1 as the retry target.
	s.db.Words["crucial"].DailyTarget = 1
	mustSave(t, s, "crucial")
	when := time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC)
	legacyFile, err := s.transferBytes(when)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.io.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	if face := reopened.review(firstDay).Current; face == nil || face.DailyTarget != 3 || !face.Relearning {
		t.Fatalf("reopening should use the configured target for the unfinished day: %+v", face)
	}
	legacy, err := parseTransfer(legacyFile)
	if err != nil {
		t.Fatal(err)
	}
	copy, _ := newTestStore(t)
	if err := copy.restore(legacy.Database); err != nil {
		t.Fatal(err)
	}
	if got := nextVote(t, copy, firstDay, true); got.DayPassed || got.DailyCount != 1 || got.DailyTarget != 3 {
		t.Fatalf("an unfinished retry from a legacy transfer should use the configured target: %+v", got)
	}
	options.DailyGoal = 4
	if _, err := reopened.changeSettings(firstDay, options); err != nil {
		t.Fatal(err)
	}
	nextVote(t, reopened, firstDay, true)
	reopened.db.Words["crucial"].Favorite = true
	file, err := reopened.transferBytes(when)
	if err != nil {
		t.Fatal(err)
	}
	var envelope transferEnvelope
	if err := json.Unmarshal(file, &envelope); err != nil || envelope.Version != transferVersionWithNewWordLimit {
		t.Fatalf("a relearn retry target greater than one needs the new transfer version: %d, %v", envelope.Version, err)
	}
	snapshot, err := parseTransfer(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := copy.restore(snapshot.Database); err != nil {
		t.Fatal(err)
	}
	for count := 2; count <= 4; count++ {
		got := nextVote(t, copy, firstDay, true)
		if got.DailyTarget != 4 || got.DailyCount != count || got.Graduated ||
			got.DayPassed != (count == 4) || got.Credited != (count == 4) || got.TaskDone != count/4 {
			t.Fatalf("retry after restoring: %+v", got)
		}
	}
	if state, err := copy.undo(firstDay); err != nil || state.Current == nil || state.Current.DailyTarget != 4 || state.Current.DailyCount != 3 ||
		!state.Current.Relearning || state.TaskDone != 0 {
		t.Fatalf("undo must restore the active first-day target: %+v, %v", state, err)
	}
	nextVote(t, copy, firstDay, true)
	if got := nextVote(t, copy, secondDay, false); got.DailyTarget != 4 || got.DayPassed {
		t.Fatalf("subsequent learning days must obey the regular goal after a miss: %+v", got)
	}
	file, err = copy.transferBytes(when.AddDate(0, 0, 1))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(file, &envelope); err != nil || envelope.Version != transferVersionWithNewWordLimit {
		t.Fatalf("an undo snapshot also needs the new transfer version: %d, %v", envelope.Version, err)
	}
}

func TestRelearnOneDayMasteryRequiresFirstCorrectAnswer(t *testing.T) {
	const day, nextDay, finalDay = "2026-12-09", "2026-12-10", "2026-12-11"
	for _, originalDay := range []string{"2026-12-08", day} {
		t.Run(originalDay, func(t *testing.T) {
			s, _ := newTestStore(t)
			options := s.db.Settings
			options.Limit, options.Goal, options.DailyGoal = 200, 1, 3
			if _, err := s.changeSettings(originalDay, options); err != nil {
				t.Fatal(err)
			}
			importTest(t, s, originalDay, "apple")
			if got := passWord(t, s, originalDay, 3); !got.Graduated {
				t.Fatalf("expected apple to start out mastered: %+v", got)
			}
			if _, err := s.batch(day, selection{All: true}, "reset", relearnOneAnswer); err != nil {
				t.Fatal(err)
			}
			if got := passWord(t, s, day, 1); !got.Graduated || !got.TaskCompleted || got.Credited != (originalDay != day) {
				t.Fatalf("a first correct answer should master apple again: %+v", got)
			}
			if stats := s.stats(day); stats.Days[29].Passed != 1 || s.db.Words["apple"].Streak != 1 {
				t.Fatal("the new cycle and today's statistics should each count one completed day")
			}
			if state, err := s.undo(day); err != nil || state.Current == nil || !state.Current.Relearning || state.Mastered != 0 {
				t.Fatalf("undo should restore the first-answer choice: %+v, %v", state, err)
			}
			for i, missedDay := range []string{day, nextDay} {
				if got := nextVote(t, s, missedDay, false); got.DayPassed || got.DailyCount != 0 || got.DailyTarget != 3 {
					t.Fatalf("first miss on %s should require three consecutive answers: %+v", missedDay, got)
				}
				nextVote(t, s, missedDay, true)
				if got := nextVote(t, s, missedDay, false); got.DayPassed || got.DailyCount != 0 {
					t.Fatalf("a retry miss should clear consecutive answers: %+v", got)
				}
				if got := passWord(t, s, missedDay, 3); got.Graduated || !got.TaskCompleted || s.db.Words["apple"].Streak != i+1 {
					t.Fatalf("three consecutive answers should finish only the day: %+v", got)
				}
			}
			if got := passWord(t, s, finalDay, 1); !got.Graduated || !got.TaskCompleted || got.Due != 0 {
				t.Fatalf("a correct first answer on a later study day should master apple: %+v", got)
			}
		})
	}
}

func TestRelearnOnceDoesNotChangeOtherLearningCycles(t *testing.T) {
	for _, name := range []string{"new", "reimport", "follow plan"} {
		t.Run(name, func(t *testing.T) {
			s, _ := newTestStore(t)
			const day = "2026-12-04"
			s.db.Settings.RelearnDefaultOnce = true
			importTest(t, s, day, "crucial")
			if name != "new" {
				firstDay := relearnFollowPlan
				if name == "reimport" {
					firstDay = relearnOneAnswer
				}
				if _, err := s.batch(day, selection{Keys: []string{"crucial"}}, "reset", firstDay); err != nil {
					t.Fatal(err)
				}
			}
			if name == "reimport" {
				importTest(t, s, day, "word,meaning\ncrucial,新的释义")
			}
			if result := nextVote(t, s, day, true); result.DailyTarget != defaultDailyGoal || result.DayPassed {
				t.Fatalf("a regular cycle must retain its normal daily target: %+v", result)
			}
			if name == "reimport" && s.db.Words["crucial"].Meaning != "新的释义" {
				t.Fatal("reimport must still update provided details")
			}
		})
	}
}

func TestRelearnAndMasteryAreIndependentActions(t *testing.T) {
	s, _ := newTestStore(t)
	const day = "2026-12-04"
	importTest(t, s, day, "crucial")
	if _, err := s.batch(day, selection{Keys: []string{"crucial"}}, "reset", relearnOneAnswer); err != nil {
		t.Fatal(err)
	}
	if got := nextVote(t, s, day, true); !got.DayPassed || !got.Credited || got.Graduated {
		t.Fatalf("a correct first answer after manual reset should finish today's work only: %+v", got)
	}
	if state, err := s.undo(day); err != nil || state.Current == nil || state.Current.DailyTarget != 1 || !state.Current.CanMaster {
		t.Fatalf("undo must restore first-review eligibility: %+v, %v", state, err)
	}
	if got := masterCurrentWord(t, s, day); !got.Graduated || !got.TaskCompleted {
		t.Fatalf("explicit mastery should still work for a word being relearned: %+v", got)
	}
}

func TestRelearnChoiceIsScopedToSelectedWords(t *testing.T) {
	s, _ := newTestStore(t)
	const day = "2026-12-04"
	importTest(t, s, day, "crucial, subtle, apple")
	for _, group := range []struct {
		key      string
		firstDay relearnFirstDay
	}{{"crucial", relearnOneAnswer}, {"subtle", relearnFollowPlan}} {
		if count, err := s.batch(day, selection{Keys: []string{group.key}}, "reset", group.firstDay); err != nil || count != 1 {
			t.Fatalf("reset %s: %d, %v", group.key, count, err)
		}
	}
	file, err := s.transferBytes(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := parseTransfer(file)
	if err != nil {
		t.Fatal(err)
	}
	copy, _ := newTestStore(t)
	if err := copy.restore(snapshot.Database); err != nil {
		t.Fatal(err)
	}
	if copy.db.Settings.RelearnDefaultOnce {
		t.Fatal("the next dialog should default to the most recent choice")
	}
	for _, key := range []string{"crucial", "subtle", "apple"} {
		if got := copy.db.Words[key].RelearnPending; got != (key == "crucial") {
			t.Fatalf("the other batch or transfer altered the choice for %s: %v", key, got)
		}
	}
}

func TestLegacySettingsMigrationPreservesQueuedRelearning(t *testing.T) {
	s, path := newTestStore(t)
	const day = "2026-12-04"
	importTest(t, s, day, "crucial, subtle")
	if _, err := s.batch(day, selection{Keys: []string{"crucial"}}, "reset", relearnFollowPlan); err != nil {
		t.Fatal(err)
	}
	s.db.Settings.FirstTryMastery, s.db.Settings.RelearnOnce = true, true
	if err := s.save(nil, len(s.db.Events)); err != nil {
		t.Fatal(err)
	}
	oldFile, err := s.transferBytes(time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.io.Close(); err != nil {
		t.Fatal(err)
	}
	check := func(upgraded *store) {
		t.Helper()
		prefs := upgraded.db.Settings
		if prefs.FirstTryMastery || prefs.RelearnOnce || !prefs.RelearnDefaultOnce {
			t.Fatalf("wrong migrated settings: %+v", prefs)
		}
		if !upgraded.db.Words["crucial"].RelearnPending || upgraded.db.Words["subtle"].RelearnPending {
			t.Fatal("migration must apply the previous relearn choice only to reset words")
		}
	}
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	check(reopened)
	snapshot, err := parseTransfer(oldFile)
	if err != nil {
		t.Fatal(err)
	}
	restored, _ := newTestStore(t)
	if err := restored.restore(snapshot.Database); err != nil {
		t.Fatal(err)
	}
	check(restored)
}
