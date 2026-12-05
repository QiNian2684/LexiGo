package main

import (
	"math/rand/v2"
	"slices"
	"time"
)

type dailyReview struct {
	count  int
	target int
}

type firstReviewRule string

const (
	firstSuccessMasters firstReviewRule = "mastery"
	relearnOneSuccess   firstReviewRule = "relearn-once"
)

type ordinaryDayRule struct {
	dailyReview
	retryTarget int
	first       firstReviewRule
}

func (p progress) retryTarget(day string, normal int) int {
	if p.RelearnDay != "" && p.RelearnDay == day {
		return 1
	}
	return normal
}

func (s *store) ordinaryDayRule(day string, card *wordCard, passToday bool) ordinaryDayRule {
	options := s.db.Settings
	rule := ordinaryDayRule{dailyReview: card.dailyState(day, options.DailyGoal), retryTarget: options.DailyGoal}
	if (card.RelearnDay != "" && card.RelearnDay == day) ||
		(options.RelearnOnce && card.DailyDay == "" && s.manuallyReset(card.ID)) {
		rule.first, rule.target, rule.retryTarget = relearnOneSuccess, 1, 1
	} else if !passToday && options.FirstTryMastery && card.DailyDay == "" {
		rule.first, rule.target = firstSuccessMasters, 1
	}
	return rule
}

func (s *store) manuallyReset(id uint64) bool {
	// The cycle can start days after the reset. Practice and independent
	// recall do not close the window for its first ordinary answer.
	for _, item := range slices.Backward(s.db.Events) {
		if item.Card != id || item.Undone {
			continue
		}
		switch item.Kind {
		case "reset":
			return true
		case "add", "reimport":
			return false
		}
	}
	return false
}

func (p progress) dailyState(day string, defaultTarget int) dailyReview {
	if day == p.DailyDay {
		return dailyReview{count: p.DailyCount, target: p.DailyTarget}
	}
	if p.LastPass != "" && p.LastPass < day {
		return dailyReview{target: 1}
	}
	return dailyReview{target: defaultTarget}
}

func (p progress) passedOn(day string) bool {
	return p.DailyDay == day && p.LastPass == day
}

func (p *progress) answer(day string, correct, passToday bool, rule ordinaryDayRule, dayAlreadyCredited bool, previousAnswers int, entry *event) {
	if p.DailyDay != day {
		target := rule.retryTarget
		if correct {
			target = rule.target
		}
		p.DailyDay, p.DailyCount, p.DailyTarget = day, 0, target
	}
	if rule.first == relearnOneSuccess {
		p.RelearnDay = day
	}
	entry.FirstTryMastered = correct && rule.first == firstSuccessMasters
	p.recordAnswer(day, correct, entry)
	if correct {
		if passToday {
			p.DailyCount = p.DailyTarget
		} else {
			p.DailyCount++
		}
		if p.DailyCount >= p.DailyTarget {
			// A newly mastered cycle records one actual completion day.
			p.passDaily(day, dayAlreadyCredited && !entry.FirstTryMastered, entry)
			return
		}
	} else {
		p.DailyCount = 0
	}
	p.RepeatAt = uint64(previousAnswers + 1)
	// Keep the existing persisted range for backups. The review planner
	// combines this salt with today's answer position to choose its delay.
	p.RetryGap = 2 + rand.IntN(4)
}

func (p *progress) recordAnswer(day string, correct bool, entry *event) {
	p.LastTry = day
	p.Reviews++
	if correct {
		entry.Kind = "yes"
		p.LastYes = day
	} else {
		entry.Kind = "no"
		p.LastNo = day
		p.Forgot++
	}
}

func (p *progress) passDaily(day string, dayAlreadyCredited bool, entry *event) {
	p.LastPass = day
	p.RepeatAt, p.RetryGap = 0, 0
	entry.DayPassed = true
	if !dayAlreadyCredited {
		p.Streak++
		entry.Credit = true
	}
}

func (p progress) qualifiesForMastery(goal int, id uint64, history []event) bool {
	if p.Streak < goal || p.LastPass == "" {
		return false
	}
	first := ""
	for i := len(history) - 1; i >= 0; i-- {
		item := history[i]
		if item.Card != id || item.Undone || item.Legacy || item.Practice || item.Recall {
			continue
		}
		if item.Kind == "reset" || item.Kind == "reimport" {
			break
		}
		if item.Day == p.LastPass && (item.Kind == "yes" || item.Kind == "no") {
			first = item.Kind
		}
	}
	return first == "yes"
}

func (p *progress) reviseDailyGoal(day string, target int, credited bool, lastAnswer *event) {
	if p.DailyCount >= target {
		// Recognize a pass on the existing correct answer so the history and
		// statistics agree, without inserting an extra answer.
		if lastAnswer == nil || lastAnswer.Kind != "yes" {
			return
		}
		p.DailyCount = target
		p.passDaily(day, credited, lastAnswer)
	}
	p.DailyTarget = target
}

func (p progress) validDailyState() bool {
	if p.LegacyMastered && !p.Mastered {
		return false
	}
	if p.RelearnDay != "" {
		if _, err := time.Parse(time.DateOnly, p.RelearnDay); err != nil || p.RelearnDay > p.DailyDay ||
			(p.RelearnDay == p.DailyDay && p.DailyTarget != 1) {
			return false
		}
	}
	if p.DailyDay == "" {
		return p.DailyCount == 0 && p.DailyTarget == 0 && p.RepeatAt == 0 && p.RetryGap == 0 && p.LastPass == ""
	}
	if p.DailyTarget < 1 || p.DailyTarget > 99 || p.DailyCount < 0 || p.DailyCount > p.DailyTarget {
		return false
	}
	if p.passedOn(p.DailyDay) {
		return p.DailyCount == p.DailyTarget && p.RepeatAt == 0 && p.RetryGap == 0
	}
	return p.DailyCount < p.DailyTarget && p.RepeatAt > 0 && p.RetryGap >= 2 && p.RetryGap <= 5
}
