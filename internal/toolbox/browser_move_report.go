package toolbox

import "context"

// BrowserMoveReport belongs to a single local transfer. Moves which finish
// normally still use a single history step for a complete directory.
type BrowserMoveReport struct {
	Removed []BrowserTransferChange
	Pending []string
	Skipped []string

	// The first error's source item, even if all its children are already
	// moved. Never infer the failing item from the order of Pending.
	FailedPath, FailedPhase string
	FailedDir               bool
}

type moveReportKey struct{}

func WithBrowserMoveReport(ctx context.Context, report *BrowserMoveReport) context.Context {
	return context.WithValue(ctx, moveReportKey{}, report)
}

func moveReport(ctx context.Context) *BrowserMoveReport {
	report, _ := ctx.Value(moveReportKey{}).(*BrowserMoveReport)
	return report
}

func recordMoveFailure(ctx context.Context, path, phase string, dir bool) {
	if report := moveReport(ctx); report != nil && report.FailedPhase == "" {
		report.FailedPath, report.FailedPhase, report.FailedDir = path, phase, dir
	}
}

func recordMoveCleanup(ctx context.Context, change BrowserTransferChange) {
	if report := moveReport(ctx); report != nil {
		report.Removed = append(report.Removed, change)
	}
}

func recordMovePending(ctx context.Context, source, _ string) {
	if report := moveReport(ctx); report != nil {
		report.Pending = append(report.Pending, source)
	}
}
