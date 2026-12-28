package main

import (
	"errors"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/mozillazg/go-pinyin"
)

type fileQuery struct {
	spellings                                               map[rune]string
	terms, types, extensions, content, tags                 []string
	exact, similar, onlyFiles, onlyDirs                     bool
	size, folderSize, count, total, width, height, duration numberMatch
	date                                                    numberMatch
	archive                                                 string
}
type numberMatch func(float64) bool

var queryWords = regexp.MustCompile(`(?:[^\s"]+|"[^"]*")+`)
var searchNumber = regexp.MustCompile("^(\\d+(?:\\.\\d+)?)([a-z]*)$")

func numberFilter(s, kind string) numberMatch {
	parse := func(v string) (float64, bool) {
		m := searchNumber.FindStringSubmatch(v)
		if m == nil {
			return 0, false
		}
		n, e := strconv.ParseFloat(m[1], 64)
		if e != nil {
			return 0, false
		}
		if m[2] == "" {
			return n, true
		}
		var mul float64
		switch kind {
		case "size", "foldersize":
			mul = map[string]float64{"b": 1, "kb": 1024, "k": 1024, "mb": 1 << 20, "m": 1 << 20, "gb": 1 << 30, "g": 1 << 30, "tb": 1 << 40, "t": 1 << 40}[strings.ReplaceAll(m[2], "i", "")]
		case "duration":
			mul = map[string]float64{"s": 1, "m": 60, "h": 3600}[m[2]]
		}
		return n * mul, mul > 0
	}
	return comparison(s, parse)
}
func comparison(s string, parse func(string) (float64, bool)) numberMatch {
	op := ""
	for _, prefix := range []string{">=", "<=", ">", "<", "="} {
		if strings.HasPrefix(s, prefix) {
			op = prefix
			s = strings.TrimPrefix(s, prefix)
			break
		}
	}
	a, b, pair := strings.Cut(s, "..")
	lo, ok := parse(a)
	if !ok {
		return nil
	}
	if pair {
		hi, ok := parse(b)
		if !ok || hi < lo || op != "" {
			return nil
		}
		return func(n float64) bool { return n >= lo && n <= hi }
	}
	return func(n float64) bool {
		switch op {
		case ">":
			return n > lo
		case "<":
			return n < lo
		case ">=":
			return n >= lo
		case "<=":
			return n <= lo
		}
		return n == lo
	}
}
func dateFilter(s string, now time.Time) numberMatch {
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	between := func(start, end time.Time) numberMatch {
		return func(t float64) bool { return t >= float64(start.Unix()) && t < float64(end.Unix()) }
	}
	switch s {
	case "today", "今天":
		return between(today, today.AddDate(0, 0, 1))
	case "yesterday", "昨天":
		return between(today.AddDate(0, 0, -1), today)
	case "thisweek", "本周", "本週":
		return between(today.AddDate(0, 0, -(int(today.Weekday())+6)%7), now.Add(time.Second))
	case "thismonth", "本月":
		return between(today.AddDate(0, 0, 1-today.Day()), now.Add(time.Second))
	}
	if n, err := strconv.Atoi(s[:max(0, len(s)-1)]); err == nil && n > 0 && n < 100000 {
		if d := map[byte]time.Duration{'d': 24 * time.Hour, 'w': 168 * time.Hour, 'h': time.Hour}[s[len(s)-1]]; d != 0 && n <= 10000 {
			return between(now.Add(-time.Duration(n)*d), now.Add(time.Second))
		}
	}
	parse := func(v string) (time.Time, time.Time, bool) {
		if t, e := time.ParseInLocation("2006-01-02", v, now.Location()); e == nil {
			return t, t.AddDate(0, 0, 1), true
		}
		t, e := time.ParseInLocation("2006-01", v, now.Location())
		return t, t.AddDate(0, 1, 0), e == nil
	}
	a, b, pair := strings.Cut(s, "..")
	if t, end, ok := parse(a); ok {
		if pair {
			var valid bool
			_, end, valid = parse(b)
			if !valid || !end.After(t) {
				return nil
			}
		}
		return between(t, end)
	}
	return comparison(s, func(v string) (float64, bool) { t, _, ok := parse(v); return float64(t.Unix()), ok })
}
func parseFileQuery(s string) (fileQuery, error) {
	var q fileQuery
	bad := errors.New("搜索条件无效，请检查数值、单位或日期")
	if len(s) > 2048 {
		return q, bad
	}
	s = strings.TrimSpace(strings.ToLower(s))
	q.exact = strings.HasPrefix(s, "'")
	for _, word := range queryWords.FindAllString(strings.TrimPrefix(s, "'"), -1) {
		word = strings.ReplaceAll(word, "\"", "")
		key, v, filter := strings.Cut(word, ":")
		if !filter {
			if word != "" {
				q.terms = append(q.terms, word)
			}
			continue
		}
		parts := strings.FieldsFunc(v, func(c rune) bool { return c == ';' || c == ',' })
		switch key {
		case "type":
			q.types = append(q.types, parts...)
		case "ext":
			for _, ext := range parts {
				q.extensions = append(q.extensions, strings.TrimPrefix(ext, "."))
			}
		case "tag":
			q.tags = append(q.tags, v)
		case "file", "folder":
			if key == "file" {
				q.onlyFiles = true
			} else {
				q.onlyDirs = true
			}
			if v != "" {
				q.terms = append(q.terms, v)
			}
		case "similar":
			q.similar = v == "on"
		case "content":
			if v != "" {
				q.content = append(q.content, v)
			}
		case "archive":
			if v != "encrypted" && v != "split" {
				return q, bad
			}
			q.archive = v
		case "dm":
			q.date = dateFilter(v, time.Now())
			if q.date == nil {
				return q, bad
			}
		case "resolution":
			w, h, ok := strings.Cut(strings.ReplaceAll(v, "×", "x"), "x")
			q.width = numberFilter(w, "width")
			q.height = numberFilter(h, "height")
			if !ok || q.width == nil || q.height == nil {
				return q, bad
			}
		case "size", "foldersize", "count", "total", "width", "height", "duration":
			if key == "size" || key == "foldersize" {
				if r := map[string]string{"empty": "0", "tiny": "1..16kb", "small": "16385..1mb", "medium": "1048577..128mb", "large": "134217729..1gb", "huge": "1073741825..4gb", "gigantic": ">4gb"}[v]; r != "" {
					v = r
				}
			}
			f := numberFilter(v, key)
			if f == nil {
				return q, bad
			}
			dest := map[string]*numberMatch{"size": &q.size, "foldersize": &q.folderSize, "count": &q.count, "total": &q.total, "width": &q.width, "height": &q.height, "duration": &q.duration}[key]
			*dest = f
		default:
			q.terms = append(q.terms, word)
		}
	}
	return q, nil
}

var splitVolume = regexp.MustCompile(`(?i)\.(?:part\d+\.rar|r\d\d|z\d\d|(?:zip|rar|7z)\.\d{3,})$`)

func (q *fileQuery) basic(e browserEntry) bool {
	if q.onlyFiles && e.Dir || q.onlyDirs && !e.Dir || q.size != nil && (e.Dir || !q.size(float64(e.Size))) || q.date != nil && !q.date(float64(e.Modified.Unix())) {
		return false
	}
	if (q.folderSize != nil || q.count != nil || q.total != nil) && !e.Dir {
		return false
	}
	if q.duration != nil && e.Kind != "video" && e.Kind != "audio" || (q.width != nil || q.height != nil) && e.Kind != "video" && e.Kind != "image" {
		return false
	}
	if q.archive == "split" && (e.Dir || !splitVolume.MatchString(e.Name)) || q.archive == "encrypted" && (e.Dir || e.Kind != "archive") {
		return false
	}
	if len(q.content) > 0 && e.Dir {
		return false
	}
	if len(q.extensions) == 0 && len(q.types) == 0 {
		return true
	}
	name := strings.ToLower(e.Name)
	if len(q.extensions) > 0 {
		found := false
		for _, ext := range q.extensions {
			if !e.Dir && strings.HasSuffix(name, "."+ext) {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	if len(q.types) == 0 {
		return true
	}
	ext := filepath.Ext(name)
	for _, t := range q.types {
		if e.Dir {
			if t == "folder" {
				return true
			}
			continue
		}
		if t == e.Kind || t == "file" || t == "archive" && splitVolume.MatchString(name) {
			return true
		}
		switch t {
		case "document":
			if e.Kind == "text" || e.Kind == "pdf" || strings.Contains(" .doc .docx .odt .ppt .pptx .xls .xlsx .rtf ", " "+ext+" ") {
				return true
			}
		case "code":
			if strings.Contains(" .go .rs .c .cpp .h .css .html .py .java .js .ts .tsx .jsx .ps1 .bat .php .sql ", " "+ext+" ") {
				return true
			}
		case "app":
			if ext == ".exe" || ext == ".msi" || ext == ".app" {
				return true
			}
		}
	}
	return false
}
func (q *fileQuery) searchSpelling(name string) (string, string) {
	if q.spellings == nil {
		q.spellings = make(map[rune]string)
	}
	var full, short strings.Builder
	for _, c := range name {
		if unicode.Is(unicode.Han, c) {
			syllable, ok := q.spellings[c]
			if !ok {
				if p := pinyin.SinglePinyin(c, pinyin.Args{Style: pinyin.Normal}); len(p) > 0 {
					syllable = p[0]
				}
				if len(q.spellings) < 4096 {
					q.spellings[c] = syllable
				}
			}
			if syllable != "" {
				full.WriteString(syllable)
				short.WriteByte(syllable[0])
				continue
			}
		}
		full.WriteRune(c)
		short.WriteRune(c)
	}
	return full.String(), short.String()
}
func subsequence(s, t string) bool {
	for _, c := range t {
		i := strings.IndexRune(s, c)
		if i < 0 {
			return false
		}
		s = s[i+len(string(c)):]
	}
	return true
}

// Literal hits precede transliteration and non-contiguous matches. Patterns
// are anchored to the complete filename. Brackets in media names are literal.
func (q *fileQuery) score(e browserEntry) (int, bool) {
	if len(q.terms) == 0 {
		return 0, false
	}
	name := strings.ToLower(e.Name)
	score := 0
	var full, short string
	for _, term := range q.terms {
		if strings.ContainsAny(term, "/\\") {
			parent, last := filepath.Split(filepath.FromSlash(strings.ReplaceAll(term, "\\", "/")))
			if !strings.Contains(strings.ToLower(filepath.Dir(e.Path))+string(filepath.Separator), parent) {
				return -1, false
			}
			term = last
		}
		if strings.ContainsAny(term, "*?") {
			if term == "*" || term == "*.*" {
				continue
			}
			if ok, _ := filepath.Match(strings.ReplaceAll(term, "[", "[[]"), name); !ok {
				return -1, false
			}
			continue
		}
		if i := strings.Index(name, term); i >= 0 {
			if i == 0 {
				score += 20
				if name == term {
					score += 20
				}
			} else {
				score += 10
			}
			continue
		}
		if !q.exact && strings.IndexFunc(term, func(c rune) bool { return c >= 'a' && c <= 'z' }) >= 0 && strings.IndexFunc(name, func(c rune) bool { return unicode.Is(unicode.Han, c) }) >= 0 && strings.IndexFunc(term, func(c rune) bool { return c > 127 }) < 0 {
			if full == "" {
				full, short = q.searchSpelling(name)
			}
			if strings.Contains(full, term) || strings.Contains(short, term) {
				score += 5
				continue
			}
		}
		if q.exact || !subsequence(name, term) {
			return -1, false
		}
		score = -100000
	}
	return max(0, score), score < 0
}
