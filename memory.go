package main

import (
	"math/rand/v2"
	"time"
)

type dailyReview struct {
	count  int
	target int
}

type ordinaryDayRule struct {
	dailyReview
	retryTarget int
	relearning  bool
}

func (p progress) ordinaryDayRule(day string, normal int) ordinaryDayRule {
	relearnDay := p.RelearnDay != "" && p.RelearnDay == day
	daily := p.dailyState(day, normal)
	if p.RelearnPending {
		daily.target = 1
	} else if relearnDay && daily.target == 1 && !p.passedOn(day) {
		// Earlier releases could save an unfinished relearn retry with target 1.
		daily.target = normal
	}
	return ordinaryDayRule{
		dailyReview: daily, retryTarget: normal, relearning: p.RelearnPending || relearnDay,
	}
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

type answerPurpose uint8

const (
	countAnswer answerPurpose = iota
	finishDay
	masterWord
)

func (p *progress) answer(day string, correct bool, purpose answerPurpose, rule ordinaryDayRule, dayAlreadyCredited bool, previousAnswers int, entry *event) {
	if p.DailyDay != day {
		target := rule.retryTarget
		if correct {
			target = rule.target
		}
		if purpose == masterWord {
			target = 1
		}
		p.DailyDay, p.DailyCount, p.DailyTarget = day, 0, target
	} else {
		p.DailyTarget = rule.target
	}
	if rule.relearning {
		p.RelearnDay, p.RelearnPending = day, false
	}
	entry.FirstTryMastered = purpose == masterWord
	p.recordAnswer(day, correct, entry)
	if correct {
		if purpose != countAnswer {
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
	entry.Credit = !dayAlreadyCredited
	// A first-day relearn pass counts in the new cycle even if a previous
	// cycle already received the history credit for this word today.
	if entry.Credit || (p.RelearnDay == day && p.Streak == 0) {
		p.Streak++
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
	if p.RelearnPending && (p.DailyDay != "" || p.RelearnDay != "" || p.Mastered) {
		return false
	}
	if p.RelearnDay != "" {
		if _, err := time.Parse(time.DateOnly, p.RelearnDay); err != nil || p.RelearnDay > p.DailyDay {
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
