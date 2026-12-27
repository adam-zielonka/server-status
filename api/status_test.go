package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"status/auth"
	"status/config"
	"strings"
	"sync/atomic"
	"testing"
)

var testPeers atomic.Int32

const testCredentials = `"server":{"listen":"127.0.0.1:4000","secret":"test-signing-key-only","users":[{"name":"example-user","password":"test-only"}]}`

// testConfig writes a version-2 file; sections are extra top-level members.
func testConfig(t *testing.T, sections ...string) string {
	t.Helper()
	body := `{"version":2,` + strings.Join(append([]string{testCredentials}, sections...), ",") + `}`
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

// testHandler serves the given configuration and returns a signed-in client.
func testHandler(t *testing.T, apiOnly bool, sections ...string) (http.Handler, func(method, path, body string, headers ...string) *httptest.ResponseRecorder) {
	t.Helper()
	settings, err := config.Load(testConfig(t, sections...))
	if err != nil {
		t.Fatal(err)
	}
	handler, err := newHandler(config.NewStore(settings), settings.Server.Listen, apiOnly)
	if err != nil {
		t.Fatal(err)
	}
	// Obtain a real bounded session through the Basic login interface.
	login := httptest.NewRequest(http.MethodGet, "/api/auth", nil)
	// Each handler signs in from its own address: sign-in attempts are
	// limited per peer for the whole test binary.
	login.RemoteAddr = fmt.Sprintf("192.0.2.%d:1234", testPeers.Add(1))
	login.SetBasicAuth("example-user", "test-only")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, login)
	var session struct {
		Data auth.Auth `json:"data"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &session); err != nil || session.Data.Token == "" {
		t.Fatalf("login failed: %d", response.Code)
	}
	return handler, func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+session.Data.Token)
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		for i := 0; i+1 < len(headers); i += 2 {
			r.Header.Set(headers[i], headers[i+1])
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
}

func TestCLI(t *testing.T) {
	path := testConfig(t)
	for _, tc := range []struct {
		name string
		args []string
		want string
	}{
		{"help", []string{"--help"}, "Usage:"},
		{"serve help", []string{"serve", "--help"}, "api-only"},
		{"short help", []string{"-h"}, "Usage:"},
		{"no command", nil, "Usage:"},
		{"config help", []string{"config", "check", "--help"}, "config"},
		{"migrate help", []string{"config", "migrate", "--help"}, "5.x"},
		{"collector help", []string{"collect", "--help"}, "required"},
		{"version", []string{"version"}, "server-status dev"},
		{"config check", []string{"config", "check", "--config", path}, "Configuration is valid."},
		{"example config check", []string{"config", "check", "--config", "../deploy/config.example.json"}, "Configuration is valid."},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var out bytes.Buffer
			if err := run(context.Background(), tc.args, &out, &out); err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(out.String(), tc.want) {
				t.Fatalf("output %q does not contain %q", out.String(), tc.want)
			}
			if strings.Contains(out.String(), "test-signing-key-only") || strings.Contains(out.String(), "test-only") {
				t.Fatal("configuration contents leaked to CLI output")
			}
		})
	}
	for _, args := range [][]string{
		{"unknown"}, {"serve", "--unknown"}, {"serve", "unexpected"},
		{"--config", path},
		{"config"}, {"config", "unknown"}, {"config", "check", "extra"},
		{"config", "check", "--config", filepath.Join(t.TempDir(), "missing")},
		{"collect"}, {"collect", "unexpected"}, {"config", "check", "--collector"},
		{"collect", "--config", path}, // no collector.data_dir
		{"config", "migrate"}, {"config", "migrate", "--config", path, "--collector", path},
		{"version", "extra"}, {"help", "extra"},
		{"serve", "--config", path, "--listen", "invalid"},
	} {
		if err := run(context.Background(), args, io.Discard, io.Discard); err == nil {
			t.Errorf("expected error for %v", args)
		}
	}
}

func TestListenAddress(t *testing.T) {
	for _, address := range []string{"127.0.0.1:4000", "localhost:8080", "[::1]:4000", ":4000"} {
		if err := config.ValidateListen(address); err != nil {
			t.Errorf("valid address %q: %v", address, err)
		}
	}
	for _, address := range []string{"localhost", "::1:4000", "localhost:0", "localhost:65536", "localhost:http"} {
		if config.ValidateListen(address) == nil {
			t.Errorf("accepted invalid address %q", address)
		}
	}
}

func TestEmbeddedDashboardAndAPI(t *testing.T) {
	handler, _ := testHandler(t, false)
	get := func(method, path string) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(method, path, nil))
		return w
	}
	root := get("GET", "/")
	if root.Code != 200 || !strings.Contains(root.Body.String(), `<div id="root">`) || !strings.Contains(root.Header().Get("Content-Type"), "text/html") {
		t.Fatalf("dashboard not served: %d %s", root.Code, root.Header())
	}
	if root.Header().Get("Cache-Control") != "no-cache" {
		t.Fatal("HTML must revalidate after binary upgrades")
	}
	asset := regexp.MustCompile(`src="\.?(/assets/[^"]+\.js)"`).FindStringSubmatch(root.Body.String())
	if len(asset) != 2 {
		t.Fatal("dashboard does not reference a built JavaScript entry point")
	}
	js := get("GET", asset[1])
	if js.Code != 200 || !strings.Contains(js.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("embedded JS not served: %d %s", js.Code, js.Header())
	}
	if !strings.Contains(js.Header().Get("Cache-Control"), "immutable") {
		t.Fatal("hashed assets should be cached")
	}
	for _, tc := range []struct {
		method, path string
		status       int
	}{
		{"HEAD", "/", 200},
		{"GET", "/api/ok", 401},
		{"GET", "/api/telemetry", 401},
		{"GET", "/api/history", 401},
		{"GET", "/api/settings", 401},
		{"PATCH", "/api/settings", 401},
		{"DELETE", "/api/settings", 401},
		{"POST", "/api/settings", 405},
		{"PUT", "/api/settings", 405},
		{"GET", "/api/config", 404},
		{"GET", "/api/net", 401},
		{"PUT", "/api/telemetry", 405},
		{"GET", "/api/missing", 404},
		{"GET", "/api/vhosts", 404},
		{"GET", "/api", 404},
		{"GET", "/assets/", 404},
		{"GET", "/assets/missing.js", 404},
		{"GET", "/config.json", 404},
		{"GET", "/.env", 404},
		{"GET", "/missing", 404},
		{"POST", "/", 405},
		{"POST", "/api/ok", 405},
		{"POST", "/api/auth", 405},
	} {
		if w := get(tc.method, tc.path); w.Code != tc.status {
			t.Errorf("%s %s: got %d, want %d", tc.method, tc.path, w.Code, tc.status)
		}
	}
	// Text assets are compressed for clients that accept it.
	packed := httptest.NewRecorder()
	compressed := httptest.NewRequest("GET", asset[1], nil)
	compressed.Header.Set("Accept-Encoding", "gzip")
	handler.ServeHTTP(packed, compressed)
	if reader, err := gzip.NewReader(packed.Body); err != nil || packed.Header().Get("Content-Encoding") != "gzip" || !strings.Contains(packed.Header().Get("Cache-Control"), "immutable") {
		t.Fatal("embedded JS must be served compressed on request")
	} else if body, _ := io.ReadAll(reader); string(body) != js.Body.String() || packed.Body.Len() >= js.Body.Len() {
		t.Fatal("compressed asset differs from the original")
	}
	apiOnly, _ := testHandler(t, true)
	w := httptest.NewRecorder()
	apiOnly.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 404 {
		t.Fatal("API-only mode served the frontend")
	}
}

func TestCLIRejectsInvalidAPIConfigWithoutDisclosure(t *testing.T) {
	original, err := os.ReadFile(testConfig(t))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ name, body string }{
		{"empty user", strings.Replace(string(original), `{"name":"example-user","password":"test-only"}`, `{}`, 1)},
		{"unknown field", strings.TrimSuffix(string(original), "}") + `,"sensitive-sentinel":true}`},
		{"invalid TTL", strings.Replace(string(original), `"secret":`, `"session_ttl_seconds":1,"secret":`, 1)},
		{"wrong field type", strings.Replace(string(original), `"listen":"127.0.0.1:4000"`, `"listen":["sensitive-sentinel"]`, 1)},
		{"trailing JSON", string(original) + `{}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "invalid.json")
			if err := os.WriteFile(path, []byte(tc.body), 0600); err != nil {
				t.Fatal(err)
			}
			var out bytes.Buffer
			err := run(context.Background(), []string{"config", "check", "--config", path}, &out, &out)
			if err == nil {
				t.Fatal("CLI accepted invalid API configuration")
			}
			combined := out.String() + err.Error()
			for _, value := range []string{"sensitive-sentinel", "test-signing-key-only", "test-only", "example-user"} {
				if strings.Contains(combined, value) {
					t.Fatal("CLI disclosed configuration contents")
				}
			}
			if strings.Contains(out.String(), "Configuration is valid.") {
				t.Fatal("CLI reported success for invalid configuration")
			}
		})
	}
}

func TestMigrateCommandProducesLoadableConfiguration(t *testing.T) {
	dir := t.TempDir()
	api, collector := filepath.Join(dir, "api.json"), filepath.Join(dir, "collector.json")
	os.WriteFile(api, []byte(`{"listen":{"host":"127.0.0.1","port":4000},"auth":{"secret":"legacy-secret","users":[{"name":"example","pass":"legacy-pass"}]},"services":[{"name":"SSH","port":"22"}],"hosts":["127.0.0.1"]}`), 0600)
	os.WriteFile(collector, []byte(`{"snapshot_file":"/var/lib/example/telemetry.json","state_file":"/var/lib/example/state.json","units":[{"name":"SSH","unit":"ssh.service"}],"software":{"tools":[{"name":"Node.js","kind":"node","executable":"/usr/bin/node"}]}}`), 0600)
	var out, notes bytes.Buffer
	if err := run(context.Background(), []string{"config", "migrate", "--config", api, "--collector", collector}, &out, &notes); err != nil {
		t.Fatal(err)
	}
	if notes.Len() == 0 || strings.Contains(notes.String(), "legacy-") {
		t.Fatalf("notes must describe follow-up steps without credentials: %q", notes.String())
	}
	converted := filepath.Join(dir, "config.json")
	if err := os.WriteFile(converted, out.Bytes(), 0600); err != nil {
		t.Fatal(err)
	}
	settings, err := config.Load(converted)
	if err != nil {
		t.Fatal(err)
	}
	if settings.Collector.DataDir != "/var/lib/example" || settings.Monitoring.Services[0].Unit != "ssh.service" || settings.Monitoring.Software.Tools[0].Command != "node" {
		t.Fatalf("unexpected conversion: %+v", settings)
	}
	// A version 2 file is rewritten in the current format with its credentials
	// and nothing is said about them on the notes stream.
	out.Reset()
	notes.Reset()
	if err := run(context.Background(), []string{"config", "migrate", "--config", testConfig(t, `"monitoring":{"tailscale":true}`)}, &out, &notes); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(out.String(), `"version": 3`) || !strings.Contains(out.String(), `"tailscale": true`) || strings.Contains(out.String(), `"tailscale": true,\n    "services"`) ||
		notes.Len() == 0 || strings.Contains(notes.String(), "test-") {
		t.Fatalf("version 2 file not converted: %s %s", out.String(), notes.String())
	}
	// 5.x files are recognized by the other commands and point here.
	for _, command := range [][]string{{"config", "check", "--config", api}, {"collect", "--config", collector}} {
		if err := run(context.Background(), command, io.Discard, io.Discard); err == nil || !strings.Contains(err.Error(), "config migrate") {
			t.Fatalf("%v: expected a migration hint, got %v", command, err)
		}
	}
}
