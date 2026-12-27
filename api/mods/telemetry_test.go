package mods

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"status/config"
)

const validSnapshot = `{"schema_version":3,"enabled":true,"collected_at":"2026-01-01T00:00:00Z","services":[]}`

func request(handler http.HandlerFunc, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	for i := 0; i+1 < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	handler(w, r)
	return w
}

func TestTelemetrySnapshotValidation(t *testing.T) {
	collector := config.Collector{DataDir: t.TempDir()}
	snapshots := NewSnapshots(collector)
	write := func(body string) {
		t.Helper()
		if err := os.WriteFile(collector.SnapshotFile(), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		// Distinct modification times, as successive collector runs produce.
		at := time.Now().Add(time.Duration(len(body)) * time.Second)
		os.Chtimes(collector.SnapshotFile(), at, at)
	}
	if w := request(snapshots.Telemetry); w.Code != 500 || strings.Contains(w.Body.String(), collector.DataDir) {
		t.Fatalf("missing snapshot must be a pathless error: %d %s", w.Code, w.Body)
	}
	for _, body := range []string{`null`, `[]`, `{`,
		`{"schema_version":1,"enabled":true,"collected_at":"now"}`,
		`{"schema_version":2,"enabled":true,"collected_at":"now"}`,
		`{"schema_version":3,"enabled":false,"collected_at":"now"}`,
		`{"schema_version":3,"enabled":true}`,
		strings.Repeat(" ", maxSnapshotBytes+1),
	} {
		write(body)
		if w := request(snapshots.Telemetry); w.Code != 500 || w.Header().Get("ETag") != "" {
			t.Fatalf("accepted invalid snapshot: %.40s", body)
		}
	}
	write(validSnapshot + "\n")
	w := request(snapshots.Telemetry)
	if w.Code != 200 || w.Body.String() != `{"data":`+validSnapshot+`}` || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("valid snapshot failed: %d %s", w.Code, w.Body)
	}
	if disabled := request(NewSnapshots(config.Collector{}).Telemetry); disabled.Body.String() != `{"data":{"enabled":false}}` {
		t.Fatalf("unconfigured collector must report disabled: %s", disabled.Body)
	}
}

func TestConditionalAndCompressedResponses(t *testing.T) {
	collector := config.Collector{DataDir: t.TempDir()}
	snapshots := NewSnapshots(collector)
	if err := os.WriteFile(collector.SnapshotFile(), []byte(validSnapshot), 0600); err != nil {
		t.Fatal(err)
	}
	first := request(snapshots.Telemetry)
	etag := first.Header().Get("ETag")
	if etag == "" || first.Header().Get("Content-Encoding") != "" {
		t.Fatal("expected an uncompressed response with a validator")
	}
	if unchanged := request(snapshots.Telemetry, "If-None-Match", etag); unchanged.Code != http.StatusNotModified || unchanged.Body.Len() != 0 {
		t.Fatalf("unchanged snapshot must not be sent again: %d", unchanged.Code)
	}
	packed := request(snapshots.Telemetry, "Accept-Encoding", "gzip, br")
	reader, err := gzip.NewReader(packed.Body)
	if err != nil || packed.Header().Get("Content-Encoding") != "gzip" || packed.Header().Get("ETag") != etag {
		t.Fatal("expected a gzip response with the same validator")
	}
	if body, _ := io.ReadAll(reader); string(body) != first.Body.String() {
		t.Fatal("compressed body differs")
	}
	// A new collection changes the validator; the old one no longer matches.
	next := strings.Replace(validSnapshot, "00:00:00Z", "00:01:00Z", 1)
	if err := os.WriteFile(collector.SnapshotFile(), []byte(next), 0600); err != nil {
		t.Fatal(err)
	}
	later := time.Now().Add(time.Minute)
	os.Chtimes(collector.SnapshotFile(), later, later)
	if changed := request(snapshots.Telemetry, "If-None-Match", etag); changed.Code != 200 || changed.Header().Get("ETag") == etag || !strings.Contains(changed.Body.String(), "00:01:00Z") {
		t.Fatal("changed snapshot was not served")
	}
}

func TestHistoryLinesBecomeAnArray(t *testing.T) {
	collector := config.Collector{DataDir: t.TempDir()}
	snapshots := NewSnapshots(collector)
	if w := request(snapshots.History); w.Code != 200 || w.Body.String() != `{"data":[]}` {
		t.Fatalf("history that is still collecting must be empty: %d %s", w.Code, w.Body)
	}
	// Includes a blank line, a non-object and the torn tail of an interrupted append.
	lines := "{\"at\":\"2026-01-01T00:00:00Z\",\"cpu_percent\":1}\n\n[1]\n{\"at\":\"2026-01-01T00:01:00Z\",\"cpu_percent\":null}\n{\"at\":\"2026-"
	if err := os.WriteFile(collector.HistoryFile(), []byte(lines), 0600); err != nil {
		t.Fatal(err)
	}
	w := request(snapshots.History)
	want := `{"data":[{"at":"2026-01-01T00:00:00Z","cpu_percent":1},{"at":"2026-01-01T00:01:00Z","cpu_percent":null}]}`
	if w.Code != 200 || w.Body.String() != want || w.Header().Get("ETag") == "" {
		t.Fatalf("unexpected history: %d %s", w.Code, w.Body)
	}
	if disabled := request(NewSnapshots(config.Collector{}).History); disabled.Body.String() != `{"data":[]}` {
		t.Fatal("unconfigured collector must report empty history")
	}
}
