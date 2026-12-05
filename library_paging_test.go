package main

import (
	"fmt"
	"math"
	"slices"
	"testing"
)

func TestLibraryClampsPagesWithinFilteredResults(t *testing.T) {
	s := store{db: database{Words: make(map[string]*wordCard)}}
	for i := 0; i < 1036; i++ {
		key := fmt.Sprintf("word%04d", i)
		card := &wordCard{Key: key, Word: key}
		if i < 25 {
			card.Meaning = "一个筛选结果"
		}
		s.db.Words[key] = card
	}

	check := func(criteria selection, requested, page, pages, total, rows int) listResult {
		t.Helper()
		result := s.list(criteria, requested, false)
		if result.Page != page || result.Pages != pages || result.Total != total || len(result.Rows) != rows {
			t.Fatalf("%+v page %d: got page %d/%d with %d of %d words", criteria, requested, result.Page, result.Pages, len(result.Rows), result.Total)
		}
		return result
	}
	check(selection{}, 4, 4, 44, 1036, 24)
	all := s.list(selection{}, 44, true)
	if all.Page != 0 || all.Pages != 1 || all.Total != 1036 || len(all.Rows) != 1036 || all.Rows[1035].Key != "word1035" {
		t.Fatal("the continuous list must include the last word without any page requests")
	}
	check(selection{}, math.MaxInt, 43, 44, 1036, 4)
	subset := selection{Query: "筛选"}
	last := check(subset, 1, 1, 2, 25, 1)
	s.db.Words[last.Rows[0].Key].Deleted = true
	check(subset, 1, 0, 1, 24, 24)
	check(selection{Filter: "trash"}, -1, 0, 1, 1, 1)
	check(selection{Query: "不存在"}, 1, 0, 0, 0, 0)
}

func TestLibrarySortAndPrefixAcrossPages(t *testing.T) {
	s := store{db: database{Words: make(map[string]*wordCard)}}
	for i := range 60 {
		key := fmt.Sprintf("word%02d", i)
		s.db.Words[key] = &wordCard{ID: uint64(60 - i), Key: key, Word: key,
			progress: progress{Forgot: i / 2}, AddedDay: "2026-12-04"}
	}
	s.db.Words["word59"].Deleted = true
	for _, test := range []struct {
		sort  string
		first []string
	}{
		{"", []string{"word00", "word01"}},
		{"word-desc", []string{"word58", "word57"}},
		{"added", []string{"word00", "word01"}},
		{"added-asc", []string{"word58", "word57"}},
		{"forgot", []string{"word58", "word56"}},
		{"forgot-asc", []string{"word00", "word01"}},
	} {
		criteria := selection{Sort: test.sort}
		matches := s.wordChoices(criteria, 50)
		if len(matches) != 50 || !slices.Equal([]string{matches[0].Key, matches[1].Key}, test.first) {
			t.Fatalf("sort %q returned the wrong prefix: %v", test.sort, matches)
		}
		page := s.list(criteria, 1, false)
		if matches[24].Key != page.Rows[0].Key || page.Total != 59 {
			t.Fatalf("sort %q: page and bulk order disagree: %+v", test.sort, page)
		}
	}
	if matches := s.wordChoices(selection{Filter: "trash"}, 50); len(matches) != 1 || matches[0].Key != "word59" {
		t.Fatalf("bulk choices must stay inside the filter: %+v", matches)
	}
}
