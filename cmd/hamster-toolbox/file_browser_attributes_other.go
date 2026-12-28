//go:build !windows

package main

import "net/http"

func (b *fileBrowser) attributesAPI(w http.ResponseWriter, r *http.Request, local bool) {
	http.NotFound(w, r)
}
