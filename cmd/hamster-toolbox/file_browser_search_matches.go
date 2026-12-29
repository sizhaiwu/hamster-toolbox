package main

import (
	"container/heap"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Keep the worst retained result at the root. The final list still applies
// its normal sort, and the scan counts matches even after filling the page.
type searchMatches struct {
	items  []browserEntry
	limit  int
	before func(a, b browserEntry) bool
}

func newSearchMatches(req browserListRequest) searchMatches {
	var m searchMatches
	if req.ShowAll || req.RevealName != "" || req.RevealPath != "" || req.Offset < 0 || req.Offset >= 100000 || !browserPageSizeValid(req.PageSize) {
		return m
	}
	switch req.Sort {
	case "name", "modified", "type", "extension":
	default:
		return m // Other columns need metadata populated after scanning.
	}
	m.limit = req.Offset + req.PageSize
	less := browserEntryLess(req.Sort, req.Order, req.FolderOrder, toolbox.BrowserNameLess)
	m.before = func(a, b browserEntry) bool {
		if req.Relevance && a.searchScore != b.searchScore {
			return a.searchScore > b.searchScore
		}
		return less(a, b)
	}
	return m
}

func (m *searchMatches) Len() int           { return len(m.items) }
func (m *searchMatches) Less(i, j int) bool { return m.before(m.items[j], m.items[i]) }
func (m *searchMatches) Swap(i, j int)      { m.items[i], m.items[j] = m.items[j], m.items[i] }
func (m *searchMatches) Push(x any)         { m.items = append(m.items, x.(browserEntry)) }
func (m *searchMatches) Pop() any {
	n := len(m.items) - 1
	x := m.items[n]
	m.items[n] = browserEntry{}
	m.items = m.items[:n]
	return x
}

func (m *searchMatches) add(item browserEntry) {
	if m.limit == 0 || len(m.items) < m.limit {
		m.items = append(m.items, item)
		if len(m.items) == m.limit {
			heap.Init(m)
		}
	} else if m.before(item, m.items[0]) {
		m.items[0] = item
		heap.Fix(m, 0)
	}
}
