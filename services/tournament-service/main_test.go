package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func post(t *testing.T, secret, header, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest("POST", "/v1/brackets", strings.NewReader(body))
	if header != "" {
		req.Header.Set("x-origin-secret", header)
	}
	rec := httptest.NewRecorder()
	newMux(secret).ServeHTTP(rec, req)
	return rec
}

func TestProbes(t *testing.T) {
	for _, p := range []string{"/healthz", "/readyz"} {
		rec := httptest.NewRecorder()
		newMux("").ServeHTTP(rec, httptest.NewRequest("GET", p, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: want 200, got %d", p, rec.Code)
		}
	}
}

func TestBracketsRejectsBadOrigin(t *testing.T) {
	if rec := post(t, "s3cret", "", `{}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("want 401, got %d", rec.Code)
	}
	if rec := post(t, "s3cret", "wrong", `{}`); rec.Code != http.StatusUnauthorized {
		t.Fatalf("want 401 for wrong secret, got %d", rec.Code)
	}
}

func TestBracketsBadRequests(t *testing.T) {
	bodies := map[string]string{
		"not json":      `nope`,
		"unknown fmt":   `{"format":"swiss","players":["a","b"]}`,
		"one player":    `{"format":"single","players":["a"]}`,
		"duplicate ids": `{"format":"double","players":["a","a"]}`,
	}
	for name, body := range bodies {
		rec := post(t, "s3cret", "s3cret", body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("%s: want 400, got %d (%s)", name, rec.Code, rec.Body.String())
		}
	}
}

func TestBracketsHappyPath(t *testing.T) {
	rec := post(t, "s3cret", "s3cret", `{"format":"single","players":["a","b","c","d","e"]}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var b Bracket
	if err := json.Unmarshal(rec.Body.Bytes(), &b); err != nil {
		t.Fatal(err)
	}
	if b.Format != "single" || b.Size != 8 || len(b.Matches) != 7 {
		t.Fatalf("unexpected bracket: format=%s size=%d matches=%d", b.Format, b.Size, len(b.Matches))
	}
}
