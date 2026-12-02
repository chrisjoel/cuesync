package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"
)

// originAuthorized compares the gateway secret in constant time.
// An empty configured secret keeps local dev working: the check stays off.
func originAuthorized(got, want string) bool {
	if want == "" {
		return true
	}
	gb, wb := []byte(got), []byte(want)
	if len(gb) != len(wb) {
		subtle.ConstantTimeCompare(wb, wb)
		return false
	}
	return subtle.ConstantTimeCompare(gb, wb) == 1
}

type bracketRequest struct {
	Format  string   `json:"format"`
	Players []string `json:"players"` // ordered by seed, best first
}

func newMux(originSecret string) *http.ServeMux {
	mux := http.NewServeMux()

	// Kubernetes probes
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
	})

	mux.HandleFunc("POST /v1/brackets", func(w http.ResponseWriter, r *http.Request) {
		if !originAuthorized(r.Header.Get("x-origin-secret"), originSecret) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "bad_origin"})
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
		var req bracketRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_json"})
			return
		}
		b, err := Build(req.Format, req.Players)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid_request", "detail": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, b)
	})
	return mux
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	secret := os.Getenv("ORIGIN_SHARED_SECRET")
	if os.Getenv("APP_ENV") == "production" && secret == "" {
		logger.Error("ORIGIN_SHARED_SECRET is required in production")
		os.Exit(1)
	}

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           newMux(secret),
		ReadHeaderTimeout: 5 * time.Second,
	}

	// Graceful shutdown on SIGTERM (what Kubernetes sends before killing a pod).
	go func() {
		stop := make(chan os.Signal, 1)
		signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
		<-stop
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()

	logger.Info("tournament-service listening", "port", port)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		logger.Error("server failed", "err", err)
		os.Exit(1)
	}
}
