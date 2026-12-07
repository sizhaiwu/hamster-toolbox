package main

import (
	"net/http"
	"time"
)

// Bound authentication body reads independently of uploads and media streams.
// A size limit alone does not stop a client holding a login slot indefinitely.
func requestReadDeadline(w http.ResponseWriter, r *http.Request, timeout time.Duration) func() {
	controller := http.NewResponseController(w)
	_ = controller.SetReadDeadline(time.Now().Add(timeout))
	return func() {
		// Close under the active deadline: net/http may drain an unread body on
		// handler return, which must not turn a timed-out request into a new wait.
		if r.Body != nil {
			_ = r.Body.Close()
		}
		_ = controller.SetReadDeadline(time.Time{})
	}
}
