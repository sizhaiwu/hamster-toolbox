//go:build !windows

package main

import "net/http"

type homeRecentFiles struct{}

func (*fileBrowser) homeRecentAPI(w http.ResponseWriter, r *http.Request) {
	http.NotFound(w, r)
}
