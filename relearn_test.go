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
	if next := reopened.review("2026-12-09"); next.TaskTotal != limit || next.Current == nil ||
		!next.Current.Relearning || next.Current.DailyTarget != 1 || slices.Contains(admitted, next.Current.Key) {
		t.Fatalf("remaining words should keep their first-day choice: %+v", next)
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

func TestManualRelearnOneAnswerOnFirstReviewDay(t *testing.T) {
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
	if result := nextVote(t, s, firstDay, false); result.DailyTarget != 1 || result.DayPassed {
		t.Fatalf("a miss must still be retried with one correct answer: %+v", result)
	}
	if err := s.io.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	options.DailyGoal = 4
	if _, err := reopened.changeSettings(firstDay, options); err != nil {
		t.Fatal(err)
	}
	file, err := reopened.transferBytes(time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	var envelope transferEnvelope
	if err := json.Unmarshal(file, &envelope); err != nil || envelope.Version != transferVersionWithChoices {
		t.Fatalf("an active first-day rule needs the new transfer format: %d, %v", envelope.Version, err)
	}
	snapshot, err := parseTransfer(file)
	if err != nil {
		t.Fatal(err)
	}
	copy, _ := newTestStore(t)
	if err := copy.restore(snapshot.Database); err != nil {
		t.Fatal(err)
	}
	got := nextVote(t, copy, firstDay, true)
	if !got.DayPassed || !got.Credited || got.Graduated || got.DailyTarget != 1 || got.TaskDone != 1 {
		t.Fatalf("the first day should finish without shortcut mastery: %+v", got)
	}
	if state, err := copy.undo(firstDay); err != nil || state.Current == nil || state.Current.DailyTarget != 1 ||
		!state.Current.Relearning || state.TaskDone != 0 {
		t.Fatalf("undo must restore the active first-day target: %+v, %v", state, err)
	}
	nextVote(t, copy, firstDay, true)
	if got := nextVote(t, copy, secondDay, false); got.DailyTarget != 4 || got.DayPassed {
		t.Fatalf("subsequent learning days must obey the regular goal after a miss: %+v", got)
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
