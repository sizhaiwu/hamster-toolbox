package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTaskPollLogWindow(t *testing.T) {
	s := &server{state: state{TaskID: "job"}}
	for i := 0; i < 3000; i++ {
		s.line("duplicate")
	}
	s.line("latest\nnext line")
	for _, tc := range []struct {
		body                string
		count, keep, cursor int
	}{
		{`{}`, 3000, 0, 3001},
		{`{"Summary":true}`, 3000, 0, 3001},
		{`{"Summary":true,"OmitLogs":true}`, 0, 0, 0},
		{`{"Summary":true,"LogTaskID":"other","LogCursor":3000}`, 3000, 0, 3001},
		{`{"Summary":true,"LogTaskID":"job","LogCursor":3002}`, 3000, 0, 3001},
		{`{"Summary":true,"LogTaskID":"job","LogCursor":1}`, 3000, 0, 3001},
		{`{"Summary":true,"LogTaskID":"job","LogCursor":3000}`, 1, 2999, 3001},
		{`{"Summary":true,"LogTaskID":"job","LogCursor":3001}`, 0, 3000, 3001},
	} {
		w := httptest.NewRecorder()
		s.api(w, httptest.NewRequest("POST", "/api/state", strings.NewReader(tc.body)))
		var got state
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if len(got.Logs) != tc.count || got.LogRetained != tc.keep || got.LogCursor != tc.cursor ||
			tc.count > 0 && !strings.HasSuffix(got.Logs[tc.count-1], "latest\nnext line") {
			t.Errorf("%s: got %d logs, retained %d, cursor %d", tc.body, len(got.Logs), got.LogRetained, got.LogCursor)
		}
	}
	w := httptest.NewRecorder()
	s.api(w, httptest.NewRequest("POST", "/api/log", nil))
	if w.Body.String() != strings.Join(s.state.Logs, "\n") || len(s.state.Logs) != 3000 {
		t.Fatal("log export or shared snapshot changed")
	}
}
