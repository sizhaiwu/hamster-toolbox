package main

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/sizhaiwu/hamster-toolbox/internal/toolbox"
)

// Exercise the authenticated handler, including request decoding, task
// summaries, locking and JSON encoding, without a socket or filesystem.
func BenchmarkTaskPoll(b *testing.B) {
	root := &server{token: "test"}
	s := root.toolTask("rename")
	s.state = state{Tool: "rename", Status: "running", TaskID: "test-task", Total: 5000, Done: 3100, Config: publicTaskConfig(toolbox.Config{Tool: "rename", Root: "D:/samples", Find: "IMG_", Replace: "Photo_"})}
	for i := 0; i < 3100; i++ {
		s.line(fmt.Sprintf("完成：D:/samples/旅行照片/IMG_%05d.jpg → D:/samples/旅行照片/Photo_%05d.jpg", i, i))
	}
	handler := root.guard(root.api)
	for _, delta := range []int{0, 1, 25, 3000} {
		b.Run(fmt.Sprintf("new-%d", delta), func(b *testing.B) {
			body := fmt.Sprintf(`{"Summary":true,"LogTaskID":"test-task","LogCursor":%d}`, 3100-delta)
			size := 0
			b.ReportAllocs()
			for b.Loop() {
				r := httptest.NewRequest("POST", "/api/state", strings.NewReader(body))
				r.Header.Set("X-Toolbox-Token", root.token)
				r.Header.Set("X-Toolbox-Tool", "rename")
				w := httptest.NewRecorder()
				handler(w, r)
				if w.Code != 200 {
					b.Fatal(w.Code)
				}
				size = w.Body.Len()
			}
			b.ReportMetric(float64(size), "bytes/response")
		})
	}
}
