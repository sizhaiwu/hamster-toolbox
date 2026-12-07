package main

import (
	"io"
	"sort"
	"time"
)

const sshOutputLimit = 2 * 1024 * 1024

type serverActivityKey struct{}

type sshOutput struct {
	seq  uint64
	data []byte
}
type sshSessionInfo struct {
	ID, Profile, Name, Directory, StreamURL, Fingerprint string
	Cols, Rows                                           int
	Logging                                              bool
	LogError                                             string
	Ended                                                bool
	Started                                              time.Time
	Local                                                bool
	Shell                                                string
}

// Keep bounded output independently of viewers. Leaving a page must neither
// close SSH nor block a remote process once a viewer's network buffer fills.
func (t *sshTerminal) Write(p []byte) (int, error) {
	select {
	case <-t.done:
		return 0, io.ErrClosedPipe
	default:
	}
	if len(p) == 0 {
		return 0, nil
	}
	n := len(p)
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.log != nil {
		t.log.write(p)
	}
	for len(p) > 0 {
		size := min(len(p), 16*1024)
		b := append([]byte(nil), p[:size]...)
		t.sequence++
		t.history = append(t.history, sshOutput{seq: t.sequence, data: b})
		t.historyBytes += len(b)
		p = p[size:]
	}
	for t.historyBytes > sshOutputLimit || len(t.history) > 4096 {
		t.historyBytes -= len(t.history[0].data)
		t.history[0] = sshOutput{}
		t.history = t.history[1:]
	}
	close(t.changed)
	t.changed = make(chan struct{})
	return n, nil
}
func (t *sshTerminal) output(cursor uint64) ([]sshOutput, <-chan struct{}, bool, string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	start := 0
	truncated := false
	if len(t.history) > 0 {
		first := t.history[0].seq
		if cursor+1 < first {
			truncated = true
		} else if cursor >= first {
			start = min(len(t.history), int(cursor-first+1))
		}
	}
	end := min(len(t.history), start+32)
	return append([]sshOutput(nil), t.history[start:end]...), t.changed, truncated, t.ended
}
func (t *sshTerminal) info() sshSessionInfo {
	t.mu.Lock()
	defer t.mu.Unlock()
	logging := t.log != nil && t.log.file != nil
	logError := ""
	if t.log != nil {
		logError = t.log.err
	}
	info := sshSessionInfo{Logging: logging, LogError: logError, ID: t.id, Profile: t.profile, Name: t.name, Directory: t.directory, Cols: t.cols, Rows: t.rows, Ended: t.ended != "", Started: t.started}
	if t.local != nil {
		info.Local, info.Shell = true, t.local.shell
	}
	return info
}

// The caller holds m.mu; public data never includes credentials or output.
func (m *serverManager) sessionInfos(owner string) []sshSessionInfo {
	result := []sshSessionInfo{}
	for _, t := range m.sessions {
		if t.owner == owner {
			result = append(result, t.info())
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Started.Before(result[j].Started) })
	return result
}
