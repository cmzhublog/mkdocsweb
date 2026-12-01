package main

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStaticAssetsUseImmutableCacheAndGzip(t *testing.T) {
	app, _ := setup(t)
	dir := app.cfg.StaticDir
	if err := os.MkdirAll(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	body := strings.Repeat("console.log('mermaid');\n", 500)
	if err := os.WriteFile(filepath.Join(dir, "assets", "mermaid.js"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<html><body>ok</body></html>"), 0o644); err != nil {
		t.Fatal(err)
	}

	r := httptest.NewRequest("GET", "https://app.test/assets/mermaid.js", nil)
	r.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	app.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("asset status = %d", w.Code)
	}
	if got := w.Header().Get("Cache-Control"); !strings.Contains(got, "immutable") {
		t.Fatalf("asset cache-control = %q", got)
	}
	if got := w.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("asset content-encoding = %q", got)
	}
	compressed := w.Body.Len()
	zr, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := io.ReadAll(zr)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != body {
		t.Fatal("decompressed body differs from file")
	}
	if compressed >= len(body) {
		t.Fatalf("response not compressed: %d >= %d", compressed, len(body))
	}

	plain := httptest.NewRequest("GET", "https://app.test/assets/mermaid.js", nil)
	pw := httptest.NewRecorder()
	app.ServeHTTP(pw, plain)
	if got := pw.Header().Get("Content-Encoding"); got != "" {
		t.Fatalf("plain response content-encoding = %q", got)
	}
	if pw.Body.String() != body {
		t.Fatal("plain response body differs from file")
	}

	index := httptest.NewRequest("GET", "https://app.test/", nil)
	iw := httptest.NewRecorder()
	app.ServeHTTP(iw, index)
	if got := iw.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("index cache-control = %q", got)
	}
}
