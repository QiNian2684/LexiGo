package main

import (
	"encoding/json"
	"testing"
	"time"
)

func TestManualRelearnOneAnswerOnFirstReviewDay(t *testing.T) {
	s, path := newTestStore(t)
	const resetDay, firstDay, secondDay = "2026-12-01", "2026-12-03", "2026-12-04"
	importTest(t, s, resetDay, "crucial")
	options := s.db.Settings
	options.FirstTryMastery, options.RelearnOnce, options.Online = true, true, false
	if _, err := s.changeSettings(resetDay, options); err != nil {
		t.Fatal(err)
	}
	if count, err := s.batch(resetDay, selection{All: true}, "reset"); err != nil || count != 1 {
		t.Fatalf("batch relearn: %d, %v", count, err)
	}
	if face := s.review(firstDay).Current; face == nil || face.DailyTarget != 1 || face.FirstRule != relearnOneSuccess {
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
	options.RelearnOnce, options.DailyGoal = false, 4
	if _, err := reopened.changeSettings(firstDay, options); err != nil {
		t.Fatal(err)
	}
	file, err := reopened.transferBytes(time.Date(2026, 12, 3, 12, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	var envelope transferEnvelope
	if err := json.Unmarshal(file, &envelope); err != nil || envelope.Version != transferVersion {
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
		state.Current.FirstRule != relearnOneSuccess || state.TaskDone != 0 {
		t.Fatalf("undo must restore the active first-day target: %+v, %v", state, err)
	}
	nextVote(t, copy, firstDay, true)
	if got := nextVote(t, copy, secondDay, false); got.DailyTarget != 4 || got.DayPassed {
		t.Fatalf("subsequent learning days must obey the regular goal after a miss: %+v", got)
	}
}

func TestRelearnOnceDoesNotChangeOtherLearningCycles(t *testing.T) {
	for _, name := range []string{"new", "reimport", "disabled"} {
		t.Run(name, func(t *testing.T) {
			s, _ := newTestStore(t)
			const day = "2026-12-04"
			options := s.db.Settings
			options.RelearnOnce = name != "disabled"
			if _, err := s.changeSettings(day, options); err != nil {
				t.Fatal(err)
			}
			importTest(t, s, day, "crucial")
			if name != "new" {
				if _, err := s.batch(day, selection{Keys: []string{"crucial"}}, "reset"); err != nil {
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

func TestRelearnOnceTakesPrecedenceOverFirstTryMastery(t *testing.T) {
	s, _ := newTestStore(t)
	const day = "2026-12-04"
	importTest(t, s, day, "crucial")
	options := s.db.Settings
	options.FirstTryMastery, options.RelearnOnce = true, true
	if _, err := s.changeSettings(day, options); err != nil {
		t.Fatal(err)
	}
	if _, err := s.batch(day, selection{Keys: []string{"crucial"}}, "reset"); err != nil {
		t.Fatal(err)
	}
	if got := nextVote(t, s, day, true); !got.DayPassed || !got.Credited || got.Graduated {
		t.Fatalf("a correct first answer after manual reset should finish today's work only: %+v", got)
	}
	if state, err := s.undo(day); err != nil || state.Current == nil || state.Current.DailyTarget != 1 {
		t.Fatalf("undo must restore first-review eligibility: %+v, %v", state, err)
	}
}
