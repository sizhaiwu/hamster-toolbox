package toolbox

import "context"

// BrowserMoveReport belongs to a single local transfer. Moves which finish
// normally still use a single history step for a complete directory.
type BrowserMoveReport struct {
	Removed []BrowserTransferChange
	Pending []string
	Skipped []string
}

type moveReportKey struct{}

func WithBrowserMoveReport(ctx context.Context, report *BrowserMoveReport) context.Context {
	return context.WithValue(ctx, moveReportKey{}, report)
}

func moveReport(ctx context.Context) *BrowserMoveReport {
	report, _ := ctx.Value(moveReportKey{}).(*BrowserMoveReport)
	return report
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
