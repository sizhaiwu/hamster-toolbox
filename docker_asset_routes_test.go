package main

import (
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestDockerStylesheetRoutes(t *testing.T) {
	s, _, _ := workspaceFixture(t)
	handler := s.httpHandler()
	page := httptest.NewRecorder()
	handler.ServeHTTP(page, httptest.NewRequest("GET", "/docker.html?session="+s.token, nil))
	if page.Code != http.StatusOK {
		t.Fatal(page.Code)
	}
	links := regexp.MustCompile(`<link rel="stylesheet" href="([^"]+)"`).FindAllStringSubmatch(page.Body.String(), -1)
	if len(links) < 5 {
		t.Fatal("missing stylesheet links")
	}
	for _, link := range links {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest("GET", link[1], nil))
		if response.Code != http.StatusOK || !strings.HasPrefix(response.Header().Get("Content-Type"), "text/css") {
			t.Errorf("stylesheet %s returned %d %s", link[1], response.Code, response.Header().Get("Content-Type"))
		}
	}
}
