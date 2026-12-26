package toolbox

import (
	"context"
	"errors"
	"sync"
	"time"
)

// A control belongs to one request. Never wait with a destination removed
// or while holding a handle that prevents another application from writing.
type BrowserTransferControl struct {
	mu       sync.Mutex
	resume   chan struct{}
	until    time.Time
	cancel   context.CancelFunc
	canceled bool
}
type transferControlKey struct{}

func (c *BrowserTransferControl) Context(ctx context.Context) context.Context {
	c.mu.Lock()
	defer c.mu.Unlock()
	ctx, c.cancel = context.WithCancel(ctx)
	if c.canceled {
		c.cancel()
	}
	return context.WithValue(ctx, transferControlKey{}, c)
}

// Cancel also interrupts a paused request and is safe before Context or on release.
func (c *BrowserTransferControl) Cancel() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.canceled = true
	if c.cancel != nil {
		c.cancel()
	}
}
func (c *BrowserTransferControl) Pause(paused bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if paused && c.resume == nil {
		c.resume = make(chan struct{})
		c.until = time.Now().Add(5 * time.Minute)
	} else if !paused && c.resume != nil {
		close(c.resume)
		c.resume = nil
	}
}
func transferCheckpoint(ctx context.Context) error {
	c, _ := ctx.Value(transferControlKey{}).(*BrowserTransferControl)
	if c == nil {
		return ctx.Err()
	}
	for ctx.Err() == nil {
		c.mu.Lock()
		resume, until := c.resume, c.until
		c.mu.Unlock()
		if resume == nil {
			return nil
		}
		timer := time.NewTimer(time.Until(until))
		select {
		case <-resume:
		case <-ctx.Done():
		case <-timer.C:
			return errors.New("暂停超时，传输已停止")
		}
		timer.Stop()
	}
	return ctx.Err()
}

var errTransferPaused = errors.New("传输已暂停")

// A pinned operation must return and close both handles before waiting.
func transferInterrupt(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if c, _ := ctx.Value(transferControlKey{}).(*BrowserTransferControl); c != nil {
		c.mu.Lock()
		paused := c.resume != nil
		c.mu.Unlock()
		if paused {
			return errTransferPaused
		}
	}
	return nil
}

func transferStep(ctx context.Context, run func() error) error {
	for {
		if err := transferCheckpoint(ctx); err != nil {
			return err
		}
		if err := run(); err != errTransferPaused {
			return err
		}
	}
}

type transferPhaseKey struct{}

// WithBrowserTransferPhase reports verification and cleanup separately from
// bytes copied. Calls within a transfer are serialized with copy progress.
// A merge restarts the phase counters for each published item.
func WithBrowserTransferPhase(ctx context.Context, report func(phase string, done, total int64)) context.Context {
	return context.WithValue(ctx, transferPhaseKey{}, report)
}

func reportTransferPhase(ctx context.Context, phase string, done, total int64) {
	if report, _ := ctx.Value(transferPhaseKey{}).(func(string, int64, int64)); report != nil {
		report(phase, done, total)
	}
}
