package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func passWord(t *testing.T, s *store, day string, target int) voteResult {
	t.Helper()
	for i := 1; i <= target; i++ {
		result := nextVote(t, s, day, true)
		if result.DailyCount != i || result.DailyTarget != target || result.DayPassed != (i == target) {
			t.Fatalf("answer %d: %+v", i, result)
		}
		if i < target && (result.Credited || result.Remembered != 0 || result.Due != 1) {
			t.Fatalf("credited before daily pass: %+v", result)
		}
		if i == target {
			return result
		}
	}
	panic("no responses")
}

func TestFirstPassThenFirstAnswerPassesOnLaterLearningDays(t *testing.T) {
	s, _ := newTestStore(t)
	importTest(t, s, "2026-11-01", "crucial")
	days := []string{"2026-11-01", "2026-11-02", "2026-11-05", "2026-11-08", "2026-11-10", "2026-11-16"}
	for i, day := range days {
		target := 1
		if i == 0 {
			target = 3
		}
		state := s.review(day)
		if state.Current.DailyCount != 0 || state.Current.Streak != i || state.Current.DailyTarget != target {
			t.Fatalf("gap or new learning day: %+v", state)
		}
		result := passWord(t, s, day, target)
		card := s.db.Words["crucial"]
		if !result.Credited || result.Due != 0 || result.Remembered != 1 || result.Reviewed != 1 ||
			card.Streak != i+1 || card.Mastered != (i == 5) {
			t.Fatalf("day %s: %+v card=%+v", day, result, card)
		}
		if _, err := s.vote(day, card.Key, card.Reviews, card.Order, true); err != errStaleReview {
			t.Fatal("a passed word was accepted again")
		}
	}
	if state := s.review("2026-11-20"); state.Due != 0 || state.Mastered != 1 {
		t.Fatalf("mastered card reappeared: %+v", state)
	}
}

func TestMasteryWaitsWhenTheLastRequiredDayStartsWithAMiss(t *testing.T) {
	s, path := newTestStore(t)
	const first, second, third, fourth, fifth = "2026-11-01", "2026-11-02", "2026-11-04", "2026-11-06", "2026-11-07"
	options := s.db.Settings
	options.Goal, options.DailyGoal = 3, 2
	if _, err := s.changeSettings(first, options); err != nil {
		t.Fatal(err)
	}
	importTest(t, s, first, "apple")
	for _, day := range []string{first, second, third} {
		target := 2
		if day == second {
			target = 1
		} else {
			nextVote(t, s, day, false)
		}
		if result := passWord(t, s, day, target); !result.Credited || result.Graduated || result.Due != 0 || result.Remembered != 1 {
			t.Fatalf("%s: daily success must count without mastering the word: %+v", day, result)
		}
	}
	if err := s.io.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	options.Goal = 2
	before, err := reopened.changeSettings(fourth, options)
	if err != nil || before.Current == nil || before.Current.Streak != 3 {
		t.Fatalf("reopening or lowering the goal bypassed the extra review: %+v (%v)", before, err)
	}
	nextVote(t, reopened, fourth, false)
	if result := passWord(t, reopened, fourth, 2); result.Graduated || !result.Credited {
		t.Fatalf("another first miss must extend the review again: %+v", result)
	}
	if result := passWord(t, reopened, fifth, 1); !result.Graduated || result.Mastered != 1 {
		t.Fatalf("first-try recall should end the extra reviews: %+v", result)
	}
	back, err := reopened.undo(fifth)
	if err != nil || back.Current == nil || back.Current.Streak != 4 || back.Mastered != 0 {
		t.Fatalf("undo must restore the outstanding first-try requirement: %+v (%v)", back, err)
	}
	nextVote(t, reopened, fifth, false)
	if result := passWord(t, reopened, fifth, 2); result.Graduated {
		t.Fatalf("undone first-try recall must not count: %+v", result)
	}
}

func TestMasteryUsesFirstAnswersFromCompletedDaysSinceReset(t *testing.T) {
	s, _ := newTestStore(t)
	const first, unfinished, second, third = "2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"
	options := s.db.Settings
	options.Goal, options.DailyGoal = 1, 2
	if _, err := s.changeSettings(first, options); err != nil {
		t.Fatal(err)
	}
	importTest(t, s, first, "apple")
	if result := passWord(t, s, first, 2); !result.Graduated {
		t.Fatalf("expected mastery in the first learning cycle: %+v", result)
	}
	if _, err := s.batch(unfinished, selection{Keys: []string{"apple"}}, "reset", ""); err != nil {
		t.Fatal(err)
	}
	nextVote(t, s, unfinished, true)
	nextVote(t, s, second, false)
	nextVote(t, s, second, true)
	options.DailyGoal = 1
	updated, err := s.changeSettings(second, options)
	if err != nil || updated.Due != 0 || updated.Mastered != 0 || s.db.Words["apple"].Streak != 1 {
		t.Fatalf("a shorter daily target passed the day, but must not bypass mastery: %+v (%v)", updated, err)
	}
	if result := passWord(t, s, third, 1); !result.Graduated {
		t.Fatalf("the first completed day with first-try recall must grant mastery: %+v", result)
	}
}

func TestWrongAnswerAndRollover(t *testing.T) {
	s, path := newTestStore(t)
	importTest(t, s, "2026-11-01", "apple")
	passWord(t, s, "2026-11-01", 3)
	const day = "2026-11-07"
	first := nextVote(t, s, day, false)
	if first.DayPassed || first.Credited || first.DailyTarget != 3 || first.Current.DailyTarget != 3 {
		t.Fatalf("a first miss must restore the normal target: %+v", first)
	}
	nextVote(t, s, day, true)
	wrong := nextVote(t, s, day, false)
	if wrong.DailyCount != 0 || wrong.Current.Streak != 1 || wrong.Current.DailyCount != 0 {
		t.Fatalf("wrong answer touched day streak or failed to reset local count: %+v", wrong)
	}
	nextVote(t, s, day, true)
	s.io.Close()
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	if r := reopened.review(day); r.Current.DailyCount != 1 || r.Current.Streak != 1 {
		t.Fatalf("same-day reopen lost progress: %+v", r)
	}
	nextVote(t, reopened, day, true)
	if r := nextVote(t, reopened, day, true); !r.Credited || reopened.db.Words["apple"].Streak != 2 {
		t.Fatalf("wrong answer blocked a later legitimate pass: %+v", r)
	}
	nextVote(t, reopened, "2026-11-10", false)
	nextVote(t, reopened, "2026-11-10", true)
	if state := reopened.review("2026-11-16"); state.Current.Streak != 2 || state.Current.DailyCount != 0 {
		t.Fatalf("an unfinished day changed the accumulated pass count: %+v", state)
	}
	if r := passWord(t, reopened, "2026-11-16", 1); !r.Credited || reopened.db.Words["apple"].Streak != 3 {
		t.Fatalf("did not accumulate a third day: %+v", r)
	}
}

func TestLaterDayFallbackUsesConfiguredTargetAndUndoRestoresFirstAnswer(t *testing.T) {
	s, _ := newTestStore(t)
	const first, learned, review = "2026-11-01", "2026-11-02", "2026-11-03"
	options := s.db.Settings
	options.DailyGoal, options.Goal = 4, 2
	if _, err := s.changeSettings(first, options); err != nil {
		t.Fatal(err)
	}
	importTest(t, s, first, "apple")
	nextVote(t, s, first, true)
	// A partly studied word has yet to earn its first daily pass.
	passWord(t, s, learned, 4)

	current := s.review(review).Current
	if current.DailyTarget != 1 {
		t.Fatalf("expected one correct first answer after a pass: %+v", current)
	}
	hold, err := s.recordVote(review, current.Key, current.Reviews, current.Order, false, true, countAnswer)
	if err != nil || !hold.Waiting || hold.DailyTarget != 4 || hold.Current.DailyCount != 0 {
		t.Fatalf("held first miss did not switch to the configured goal: %+v (%v)", hold, err)
	}
	back, err := s.undo(review)
	if err != nil || back.Waiting || back.Current == nil || *back.Current != *current {
		t.Fatalf("undo of the first miss did not restore the one-answer target: %+v (%v)", back, err)
	}
	if r := passWord(t, s, review, 1); !r.Graduated || r.Due != 0 || !validDatabase(s.db) {
		t.Fatalf("first correct answer did not credit the last day: %+v", r)
	}
	back, err = s.undo(review)
	if err != nil || back.Mastered != 0 || back.Current == nil || *back.Current != *current {
		t.Fatalf("undo of the quick pass did not restore progress: %+v (%v)", back, err)
	}
	nextVote(t, s, review, false)
	if r := passWord(t, s, review, 4); r.Graduated || !r.Credited || r.Due != 0 {
		t.Fatalf("fallback must credit the day without granting mastery: %+v", r)
	}
	if r := passWord(t, s, "2026-11-04", 1); !r.Graduated {
		t.Fatalf("first correct answer on the next completed day must grant mastery: %+v", r)
	}
}

func TestFortyWordsThreeRounds(t *testing.T) {
	s, _ := newTestStore(t)
	const day = "2026-11-16"
	options := s.db.Settings
	options.Limit = 40
	if _, err := s.changeSettings(day, options); err != nil {
		t.Fatal(err)
	}
	var input string
	for i := 0; i < 45; i++ {
		input += fmt.Sprintf("schedule%c%c,", 'a'+rune(i/26), 'a'+rune(i%26))
	}
	importTest(t, s, "2026-11-15", input)
	state := s.shuffleReview(day)
	seen := map[string]int{}
	recent := []string{}
	previous := ""
	for i := 0; i < 120; i++ {
		if state.Current == nil || state.Planned != 40 || state.Reviewed > 40 {
			t.Fatalf("attempt %d: %+v", i, state)
		}
		key := state.Current.Key
		if state.Current.DailyCount != seen[key] || (previous == key && state.Due > 1) {
			t.Fatalf("wrong interleaving or repeated card: %q at %d", key, i)
		}
		seen[key]++
		recent = append(recent, key)
		if len(recent) >= 3 && recent[len(recent)-3] == key && state.Due > 3 {
			t.Fatalf("excessive repetition: %v", recent[len(recent)-3:])
		}
		previous = key
		result := nextVote(t, s, day, true)
		if result.DayPassed != (seen[key] == 3) {
			t.Fatalf("wrong pass for %q: %+v", key, result)
		}
		state = result.reviewState
		if i == 24 {
			state = s.shuffleReview(day)
		}
	}
	if state.Due != 0 || state.Remembered != 40 || state.Reviewed != 40 || len(seen) != 40 || state.OverflowNew != 0 {
		t.Fatalf("wrong final progress: %+v", state)
	}
}

func TestThresholdChangeAndManualReset(t *testing.T) {
	s, _ := newTestStore(t)
	const day = "2026-11-16"
	importTest(t, s, day, "crucial")
	nextVote(t, s, day, true)
	options := s.db.Settings
	options.DailyGoal, options.Goal = 2, 5
	if _, err := s.changeSettings(day, options); err != nil {
		t.Fatal(err)
	}
	if r := nextVote(t, s, day, true); r.DailyTarget != 2 || !r.DayPassed || !r.Credited {
		t.Fatalf("daily pass missing: %+v", r)
	}
	if _, err := s.batch(day, selection{Keys: []string{"crucial"}}, "reset", ""); err != nil {
		t.Fatal(err)
	}
	if p := s.db.Words["crucial"]; p.Streak != 0 || p.DailyCount != 0 || p.LastPass != "" || p.Mastered {
		t.Fatalf("manual reset incomplete: %+v", p)
	}
	if r := nextVote(t, s, day, true); r.DayPassed || r.DailyTarget != 2 {
		t.Fatalf("reset card did not get new threshold: %+v", r)
	}
	if r := nextVote(t, s, day, true); !r.DayPassed || r.Credited {
		t.Fatalf("reset earned a second credit: %+v", r)
	}
}

func TestLowerDailyGoalAppliesToStartedCards(t *testing.T) {
	const day = "2026-11-16"
	for _, count := range []int{2, 3, 4} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			s, path := newTestStore(t)
			options := s.db.Settings
			options.DailyGoal = 5
			if _, err := s.changeSettings(day, options); err != nil {
				t.Fatal(err)
			}
			importTest(t, s, day, "crucial")
			for range count {
				nextVote(t, s, day, true)
			}
			options.DailyGoal = 3
			updated, err := s.changeSettings(day, options)
			if err != nil {
				t.Fatal(err)
			}
			card := s.db.Words["crucial"]
			wantPass := count >= 3
			if card.passedOn(day) != wantPass || card.DailyCount != min(count, 3) ||
				card.DailyTarget != 3 || card.Reviews != count || (updated.Current == nil) != wantPass {
				t.Fatalf("unexpected review state %+v, progress %+v", updated, card.progress)
			}
			if stats := s.stats(day); stats.TotalReviews != count || (stats.Days[29].Passed == 1) != wantPass {
				t.Fatalf("resaving changed the answer count or missed the pass: %+v", stats)
			}
			if !validDatabase(s.db) || s.attendance(day).credited[card.ID] != wantPass {
				t.Fatal("daily goal change lost backup compatibility or the earned credit")
			}
			reopened, err := openStore(path)
			if err != nil {
				t.Fatal(err)
			}
			defer reopened.io.Close()
			if reopened.db.Words["crucial"].progress != card.progress || reopened.db.Settings != options {
				t.Fatal("daily goal change was not persisted")
			}
			if count == 2 {
				if r := nextVote(t, s, day, true); !r.DayPassed || !r.Credited || r.DailyTarget != 3 {
					t.Fatalf("the third answer should pass immediately: %+v", r)
				}
				return
			}
			// Raising the setting does not revoke an existing pass.
			options.DailyGoal = 6
			if _, err := s.changeSettings(day, options); err != nil || !card.passedOn(day) || card.Streak != 1 {
				t.Fatalf("existing pass changed: %v, %+v", err, card.progress)
			}
			options.DailyGoal = 3
			if _, err := s.changeSettings(day, options); err != nil {
				t.Fatal(err)
			}
			for remaining := count - 1; remaining >= 2; remaining-- {
				if _, err := s.undo(day); err != nil {
					t.Fatal(err)
				}
				if card.DailyCount != remaining || card.DailyTarget != 3 ||
					card.passedOn(day) != (remaining >= 3) || s.attendance(day).credited[card.ID] != (remaining >= 3) ||
					!validDatabase(s.db) {
					t.Fatalf("undo restored the wrong daily goal or credit: %+v", card.progress)
				}
			}
		})
	}
}

func TestDailyGoalChangeRollsBackIfHistoryWriteFails(t *testing.T) {
	s, path := newTestStore(t)
	const day = "2026-11-16"
	options := s.db.Settings
	options.DailyGoal = 5
	if _, err := s.changeSettings(day, options); err != nil {
		t.Fatal(err)
	}
	importTest(t, s, day, "crucial")
	for range 4 {
		nextVote(t, s, day, true)
	}
	before, err := json.Marshal(s.db)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.io.Exec("CREATE TRIGGER reject_goal_update BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'blocked'); END"); err != nil {
		t.Fatal(err)
	}
	options.DailyGoal = 3
	if _, err := s.changeSettings(day, options); err == nil {
		t.Fatal("settings change unexpectedly succeeded")
	}
	reopened, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.io.Close()
	for _, db := range []database{s.db, reopened.db} {
		data, err := json.Marshal(db)
		if err != nil || string(data) != string(before) {
			t.Fatal("failed settings change modified the settings, card, or history")
		}
	}
}

func TestExistingSQLiteAndOldJSONRestore(t *testing.T) {
	s, path := newTestStore(t)
	const day = "2026-11-16"
	setTestGoal(t, s, day, 6, 40)
	importTest(t, s, day, "active, mastered")
	active := s.db.Words["active"]
	active.PersonalNote = "要保留的旧备注"
	nextVote(t, s, day, true)
	s.db.Words["mastered"].Mastered = true
	s.db.Words["mastered"].Streak = 6
	s.db.Words["mastered"].Reviews = 6
	s.db.Version = 2
	s.db.Settings.DailyGoal = 0
	keys := []string{"active", "mastered"}
	if err := s.persist(s.db, keys, 0, false); err != nil {
		t.Fatal(err)
	}
	old := s.db
	s.io.Close()
	migrated, err := openStore(path)
	if err != nil {
		t.Fatal(err)
	}
	defer migrated.io.Close()
	card := migrated.db.Words["active"]
	if !migrated.upgraded || migrated.db.Version != 3 || migrated.db.Settings.DailyGoal != 3 ||
		migrated.db.Settings.Limit != 40 || card.PersonalNote != active.PersonalNote || card.Streak != 0 ||
		card.LegacyStreak != 1 || card.DailyDay != "" || !migrated.db.Words["mastered"].LegacyMastered ||
		len(migrated.db.Events) != len(old.Events) || !migrated.db.Events[2].Legacy {
		t.Fatalf("lost v2 content: %+v", migrated.db)
	}
	if state := migrated.review(day); state.Due != 1 || state.Reviewed != 0 || state.Mastered != 1 || state.CanUndo {
		t.Fatalf("legacy answers incorrectly count for new review: %+v", state)
	}
	backups, err := filepath.Glob(filepath.Join(filepath.Dir(path), "backups", "before-dual-memory-v2-*.json"))
	if err != nil || len(backups) != 1 {
		t.Fatalf("expected a pre-upgrade backup: %v %v", backups, err)
	}
	raw, err := os.ReadFile(backups[0])
	if err != nil {
		t.Fatal(err)
	}
	var saved database
	if err := json.Unmarshal(raw, &saved); err != nil || saved.Version != 2 || saved.Words["active"].Streak != 1 {
		t.Fatalf("pre-upgrade backup changed: %v", err)
	}
	if err := migrated.restore(saved); err != nil {
		t.Fatalf("legacy JSON is no longer accepted: %v", err)
	}
	if state := migrated.review(day); state.Mastered != 1 || state.Current.Streak != 0 {
		t.Fatalf("legacy backup restore did not follow migration rules: %+v", state)
	}
}
