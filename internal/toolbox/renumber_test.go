package toolbox

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func renumberFixture(t *testing.T, names ...string) Config {
	t.Helper()
	c := DefaultConfig()
	c.Root = t.TempDir()
	c.Tool, c.NumberOrder, c.NumberStyle, c.NumberTemplate = "number", "existing", "custom", "(No.{number})"
	c.StartNumber = 74
	for _, name := range names {
		file(t, filepath.Join(c.Root, name, "marker"), []byte(name))
	}
	return c
}

func TestRenumberPreservesOrderAndDescription(t *testing.T) {
	c := renumberFixture(t, "作者 NO.094 A [2P]", "作者 NO.054 Z [1P]", "作者 NO.056 X 2024", "未编号", "piano001", "2024")
	before := c
	before.NumberOrder = "name"
	plain, err := BuildPlan(context.Background(), before, quiet)
	if err != nil || len(plain.Items) != 3 {
		t.Fatal(plain, err)
	}
	want := []string{"(No.074) 作者 Z [1P]", "(No.075) 作者 X 2024", "(No.076) 作者 A [2P]"}
	p, err := BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != len(want) {
		t.Fatal(p, err)
	}
	for i, it := range p.Items {
		if filepath.Base(it.Target) != want[i] || it.Conflict != "" {
			t.Fatal(it)
		}
		if _, err := os.Stat(it.Source); err != nil {
			t.Fatal(err)
		}
	}
	if r := Execute(context.Background(), p, quiet, progress); r.Success != 3 {
		t.Fatal(r)
	}
	for i, it := range p.Items {
		body, err := os.ReadFile(filepath.Join(c.Root, want[i], "marker"))
		if err != nil || string(body) != filepath.Base(it.Source) {
			t.Fatal(it, err)
		}
	}
	q, err := BuildPlan(context.Background(), c, quiet)
	if err != nil || len(q.Items) != 0 {
		t.Fatal(q, err)
	}
}

func TestRenumberOverlappingTargets(t *testing.T) {
	for _, tc := range []struct {
		start       int
		names, want []string
	}{
		{2, []string{"001", "002", "003"}, []string{"002", "003", "004"}},
		{1, []string{"002", "003", "004"}, []string{"001", "002", "003"}},
		{1, []string{"001", "003", "010"}, []string{"002", "003"}},
	} {
		c := renumberFixture(t, tc.names...)
		c.NumberStyle = "number"
		c.StartNumber = tc.start
		p, err := BuildPlan(context.Background(), c, quiet)
		if err != nil || len(p.Items) != len(tc.want) {
			t.Fatal(p, err)
		}
		if r := Execute(context.Background(), p, quiet, progress); r.Success != len(tc.want) {
			t.Fatal(r, p.Items)
		}
		for i, it := range p.Items {
			body, err := os.ReadFile(filepath.Join(c.Root, tc.want[i], "marker"))
			if err != nil || string(body) != filepath.Base(it.Source) {
				t.Fatal(it, err)
			}
		}
	}
}

func TestRenumberFilterConflictAndLateTarget(t *testing.T) {
	c := renumberFixture(t, "作者 NO.054 A", "作者 NO.074 B")
	c.NumberFilter = "054"
	p, err := BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != 1 || p.Items[0].Conflict == "" {
		t.Fatal(p, err)
	}
	c.NumberFilter = ""
	p, err = BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != 2 {
		t.Fatal(p, err)
	}
	file(t, filepath.Join(p.Items[0].Target, "marker"), []byte("protected"))
	r := Execute(context.Background(), p, quiet, progress)
	if r.Failed != 1 || r.Success != 1 {
		t.Fatal(r)
	}
	if b, err := os.ReadFile(filepath.Join(p.Items[0].Target, "marker")); err != nil || string(b) != "protected" {
		t.Fatal(err)
	}
}

func TestRenumberFormatsAndTies(t *testing.T) {
	c := renumberFixture(t, "A_NO.10 Z", "A no2 B10", "A no2 B2", "(No.32) S", "055 - C", "第100期 D")
	c.NumberTemplate = "第{number}期"
	want := []string{"第074期 A B2", "第075期 A B10", "第076期 A Z", "第077期 S", "第078期 C", "第079期 D"}
	p, err := BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != len(want) {
		t.Fatal(p, err)
	}
	for i, it := range p.Items {
		if filepath.Base(it.Target) != want[i] {
			t.Fatal(i, it)
		}
	}
	c.NumberKeepOriginal = false
	p, err = BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != len(want) || filepath.Base(p.Items[0].Target) != "第074期" {
		t.Fatal(p, err)
	}
}

func TestRenumberBlockedChain(t *testing.T) {
	c := renumberFixture(t, "NO.001 A", "NO.002 B", "NO.003 C")
	c.StartNumber = 2
	p, err := BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != 3 {
		t.Fatal(p, err)
	}
	file(t, filepath.Join(p.Items[2].Target, "marker"), []byte("other"))
	if r := Execute(context.Background(), p, quiet, progress); r.Failed != 1 || r.Skipped != 2 || r.Success != 0 {
		t.Fatal(r)
	}
	for _, it := range p.Items {
		if _, err := os.Stat(it.Source); err != nil {
			t.Fatal(err)
		}
	}
	// Block the last move with a file, so it is not a numbering candidate.
	c = renumberFixture(t, "NO.001 A", "NO.002 B", "NO.003 C")
	c.StartNumber = 2
	file(t, filepath.Join(c.Root, "(No.004) C"), []byte("protected"))
	p, err = BuildPlan(context.Background(), c, quiet)
	if err != nil || len(p.Items) != 3 {
		t.Fatal(p, err)
	}
	for _, it := range p.Items {
		if it.Conflict == "" {
			t.Fatal(it)
		}
	}
}
