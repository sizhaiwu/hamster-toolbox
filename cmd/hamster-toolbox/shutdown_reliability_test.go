package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestServiceShutdownFlushesPendingNotesBackup(t *testing.T) {
	flushed := false
	s := &server{notes: &notesMemory{key: []byte("synthetic-key"), session: "synthetic-session", backupFlush: func() { flushed = true }}}
	s.finishServiceShutdown()
	if !flushed || len(s.notes.key) != 0 || s.notes.session != "" {
		t.Fatal("shutdown did not flush notes backup and clear credentials")
	}
}

func TestServiceDrainWaitsForAcceptedWriteAndRejectsNewTasks(t *testing.T) {
	s := &server{token: "synthetic-shutdown-owner"}
	entered, finish := make(chan struct{}), make(chan struct{})
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-finish
		_, _ = io.WriteString(w, "saved")
	}))
	defer local.Close()
	requestDone := make(chan error, 1)
	go func() {
		response, err := http.Get(local.URL)
		if err == nil {
			_, err = io.ReadAll(response.Body)
			response.Body.Close()
		}
		requestDone <- err
	}()
	<-entered
	drained := make(chan struct{})
	go func() { s.drainHTTP(local.Config); close(drained) }()
	deadline := time.After(time.Second)
	for !s.stopping.Load() {
		select {
		case <-deadline:
			t.Fatal("shutdown did not gate new mutations")
		default:
			time.Sleep(time.Millisecond)
		}
	}
	w := httptest.NewRecorder()
	r := httptest.NewRequest("POST", "http://localhost/api/execute", strings.NewReader(`{"PlanID":"synthetic"}`))
	r.Header.Set("X-Toolbox-Token", s.token)
	s.guard(s.api)(w, r)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatal("shutdown accepted API mutation", w.Code)
	}
	// Also protect a request that passed the guard before stopping and was
	// waiting for the task dispatch mutex.
	w = httptest.NewRecorder()
	if !s.routeToolTask(w, r) || w.Code != http.StatusServiceUnavailable {
		t.Fatal("late task request bypassed shutdown gate", w.Code)
	}
	select {
	case <-drained:
		t.Fatal("active write was aborted rather than drained")
	default:
	}
	close(finish)
	select {
	case <-drained:
	case <-time.After(2 * time.Second):
		t.Fatal("completed handler prevented shutdown")
	}
	if err := <-requestDone; err != nil {
		t.Fatal("accepted response was lost", err)
	}
}
