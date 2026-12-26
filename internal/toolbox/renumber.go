package toolbox

import (
	"context"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

var parenthesizedNumber = regexp.MustCompile("(?i)^\\(NO[. _-]*([0-9]+)\\)(.*)$")

// Read the old marker separately from the requested output format. Keep the
// description verbatim, including any numbers or statistics inside it.
func oldNumberParts(name string, custom []*regexp.Regexp, allowBare bool) (prefix, digits, tail string) {
	if p, d, t, ok := matchCustomNumber(custom, name); ok {
		return p, d, t
	}
	if m := parenthesizedNumber.FindStringSubmatch(name); m != nil {
		return "", m[1], m[2]
	}
	if m := unnamedNO.FindStringSubmatchIndex(name); m != nil {
		return "", name[m[2]:m[3]], name[m[3]:]
	}
	if m := plainNumber.FindStringSubmatch(name); m != nil && (allowBare || name != m[1]) {
		return "", m[1], strings.TrimPrefix(strings.TrimLeft(name[len(m[1]):], " \t"), "-")
	}
	if p, _, _, _, ok := parseNumbered(name); ok {
		m := numberedDirectory.FindStringSubmatchIndex(name)
		return p, name[m[4]:m[5]], name[m[5]:]
	}
	return "", "", ""
}

func buildRenumberPlan(ctx context.Context, c Config, log func(string)) (*Plan, error) {
	var custom []*regexp.Regexp
	if c.NumberStyle == "custom" {
		patterns, err := customNumberPatterns(c)
		if err != nil {
			return nil, err
		}
		custom = patterns
	}
	entries, err := numberEntries(ctx, c.Root)
	if err != nil {
		return nil, err
	}
	type candidate struct {
		numberEntry
		old         int
		description string
	}
	var pending []candidate
	occupied := map[int]bool{}
	filter := strings.ToLower(c.NumberFilter)
	for _, d := range entries {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		prefix, digits, tail := oldNumberParts(d.name, custom, c.NumberStyle == "number")
		if digits == "" {
			continue
		}
		old, err := strconv.Atoi(digits)
		if err != nil {
			continue
		}
		if !strings.Contains(strings.ToLower(d.name), filter) {
			occupied[old] = true
			continue
		}
		description := strings.TrimLeft(tail, " \t")
		if prefix != "" && numberingName(c) == "" {
			description = strings.TrimSpace(prefix + " " + description)
		}
		pending = append(pending, candidate{d, old, description})
	}
	sort.Slice(pending, func(i, j int) bool {
		if pending[i].old != pending[j].old {
			return pending[i].old < pending[j].old
		}
		return naturalLess(pending[i].name, pending[j].name)
	})
	if int64(c.StartNumber)+int64(len(pending))-1 > 999999999 {
		return nil, fmt.Errorf("本次资源数量超出编号上限，请降低起始编号")
	}
	p := &Plan{Config: c, Created: time.Now(), Items: []Item{}}
	var oldNumbers []int
	destinations := make(map[int]int)
	for i, d := range pending {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		n := c.StartNumber + i
		format := c
		format.NumberKeepOriginal = c.NumberKeepOriginal && d.description != ""
		name := formatNumberedName(format, n)
		if format.NumberKeepOriginal {
			name += " " + d.description
		}
		// An unchanged directory still consumes its position in the sequence.
		if d.name == name {
			continue
		}
		it := Item{Source: d.path, Target: filepath.Join(c.Root, name), Size: d.info.Size(), Modified: d.info.ModTime(), Note: fmt.Sprintf("%d → %0*d", d.old, c.NumberDigits, n)}
		if !validName(name) {
			it.Conflict = "编号后名称不合法或过长"
		} else if occupied[n] {
			it.Conflict = "新编号已被筛选范围外的目录使用"
		}
		destinations[n] = len(p.Items)
		oldNumbers = append(oldNumbers, d.old)
		p.Items = append(p.Items, it)
	}
	checkPlanConflicts(p)
	orderRenumberMoves(p, oldNumbers, destinations)
	log(fmt.Sprintf("扫描完成：%d 项", len(p.Items)))
	return p, nil
}

// Preserve numeric preview order. When shifting e.g. 001,002 to 002,003,
// release 002 first. Never clear a conflict for an unrelated target, a
// blocked move or a cycle. Execution still rechecks and moves without replacement.
func orderRenumberMoves(p *Plan, oldNumbers []int, destinations map[int]int) {
	// Every old number has at most one recipient. Multiple folders can
	// share that old number, and all of them must vacate it first.
	waiting := make([]int, len(p.Items))
	vacated := make(map[string]int, len(p.Items))
	for i, old := range oldNumbers {
		if recipient, ok := destinations[old]; ok && recipient != i {
			waiting[recipient]++
			vacated[sourceKey(p.Items[i].Source)] = recipient
		}
	}
	for i, it := range p.Items {
		if it.Conflict == targetExistsConflict {
			if recipient, ok := vacated[sourceKey(it.Target)]; ok && recipient == i {
				p.Items[i].Conflict = ""
			}
		}
		if p.Items[i].Conflict == "" && waiting[i] == 0 {
			p.renumberOrder = append(p.renumberOrder, i)
		}
	}
	for i := 0; i < len(p.renumberOrder); i++ {
		index := p.renumberOrder[i]
		if next, ok := destinations[oldNumbers[index]]; ok && next != index {
			waiting[next]--
			if waiting[next] == 0 && p.Items[next].Conflict == "" {
				p.renumberOrder = append(p.renumberOrder, next)
			}
		}
	}
	for i, it := range p.Items {
		if waiting[i] > 0 && it.Conflict == "" {
			p.Items[i].Conflict = targetExistsConflict
		}
		if p.Items[i].Conflict != "" {
			p.renumberOrder = append(p.renumberOrder, i)
		}
	}
}
