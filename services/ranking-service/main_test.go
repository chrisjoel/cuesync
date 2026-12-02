package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHealthz(t *testing.T) {
	rec := httptest.NewRecorder()
	newMux("").ServeHTTP(rec, httptest.NewRequest("GET", "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d", rec.Code)
	}
}

func TestComputeRejectsBadOriginAndBadBody(t *testing.T) {
	mux := newMux("s3cret")

	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, httptest.NewRequest("POST", "/v1/elo/compute", strings.NewReader(`{}`)))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("want 401 without secret, got %d", rec.Code)
	}

	req := httptest.NewRequest("POST", "/v1/elo/compute", strings.NewReader(`{"winner":"z"}`))
	req.Header.Set("x-origin-secret", "s3cret")
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("want 400 for bad winner, got %d", rec.Code)
	}
}

func TestComputeHappyPath(t *testing.T) {
	body := `{"a":{"rating":1500,"games":100},"b":{"rating":1500,"games":100},"winner":"a"}`
	req := httptest.NewRequest("POST", "/v1/elo/compute", strings.NewReader(body))
	req.Header.Set("x-origin-secret", "s3cret")
	rec := httptest.NewRecorder()
	newMux("s3cret").ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"a":1510`) {
		t.Fatalf("unexpected response %d %s", rec.Code, rec.Body.String())
	}
}
