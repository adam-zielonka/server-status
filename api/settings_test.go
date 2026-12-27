package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func collectorSection(dataDir string) string {
	body, _ := json.Marshal(dataDir)
	return `"collector":{"data_dir":` + string(body) + `,"commands":{"node":"/usr/bin/node"}}`
}

func TestTelemetryAndHistoryRequireAuthentication(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "telemetry.json"), []byte(`{"enabled":true,"schema_version":3,"collected_at":"2026-01-01T00:00:00Z","services":[]}`), 0600)
	os.WriteFile(filepath.Join(dir, "history.ndjson"), []byte("{\"at\":\"2026-01-01T00:00:00Z\"}\n"), 0600)
	handler, client := testHandler(t, true, collectorSection(dir))
	for path, marker := range map[string]string{"/api/telemetry": `"services"`, "/api/history": `"at"`} {
		w := client("GET", path, "")
		if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), marker) || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: authenticated response missing or cacheable: %d", path, w.Code)
		}
		if again := client("GET", path, "", "If-None-Match", w.Header().Get("ETag")); again.Code != http.StatusNotModified {
			t.Fatalf("%s: unchanged data was sent again", path)
		}
		for _, token := range []string{"", "invalid"} {
			if denied := client("GET", path, "", "Authorization", "Bearer "+token, "If-None-Match", w.Header().Get("ETag")); denied.Code != http.StatusUnauthorized || strings.Contains(denied.Body.String(), marker) || denied.Header().Get("ETag") != "" {
				t.Fatalf("%s: disclosed without a session", path)
			}
		}
		if client("POST", path, "").Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s: accepted POST", path)
		}
	}
	_ = handler
}

func TestSettingsAPI(t *testing.T) {
	dir := t.TempDir()
	_, client := testHandler(t, true, collectorSection(dir), `"monitoring":{"ports":{"hosts":["127.0.0.1"],"services":[{"name":"File","port":1}]},"services":[{"name":"File","unit":"file.service"}]}`)
	type monitoring struct {
		Modules  map[string]bool               `json:"modules"`
		Alerts   map[string]any                `json:"alerts"`
		Services []struct{ Name, Unit string } `json:"services"`
		Software struct {
			Tools []struct{ Name, Command string } `json:"tools"`
		} `json:"software"`
	}
	type view struct {
		Data struct {
			Editable  bool       `json:"editable"`
			Values    monitoring `json:"values"`
			Defaults  monitoring `json:"defaults"`
			Overrides []string   `json:"overrides"`
			UpdatedAt *string    `json:"updated_at"`
			Error     *string    `json:"error"`
			Collector struct {
				Commands map[string]string `json:"commands"`
			} `json:"collector"`
		} `json:"data"`
		Errors []string `json:"errors"`
	}
	read := func(method, body string, status int, headers ...string) view {
		t.Helper()
		w := client(method, "/api/settings", body, headers...)
		var result view
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != status {
			t.Fatalf("%s /api/settings: got %d %s, want %d", method, w.Code, w.Body, status)
		}
		for _, secret := range []string{"test-signing-key-only", "test-only"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatal("settings response disclosed credentials")
			}
		}
		return result
	}
	initial := read("GET", "", 200)
	if !initial.Data.Editable || initial.Data.Overrides == nil || len(initial.Data.Overrides) != 0 || initial.Data.UpdatedAt != nil || initial.Data.Error != nil ||
		initial.Data.Values.Services[0].Name != "File" || initial.Data.Collector.Commands["node"] != "/usr/bin/node" || initial.Data.Collector.Commands["du"] == "" ||
		len(initial.Data.Values.Modules) != 14 || !initial.Data.Values.Modules["services"] || initial.Data.Values.Modules["tailscale"] || initial.Data.Values.Alerts["cpu_percent"] != float64(85) {
		t.Fatalf("unexpected initial settings: %+v", initial.Data)
	}
	// The frontend contract check validates this exact payload.
	export := func(name string) {
		if fixtures := os.Getenv("SERVER_STATUS_CONTRACT_DIR"); fixtures != "" {
			var envelope struct{ Data json.RawMessage }
			json.Unmarshal(client("GET", "/api/settings", "").Body.Bytes(), &envelope)
			if err := os.WriteFile(filepath.Join(fixtures, name+".json"), envelope.Data, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	export("settings-defaults")

	saved := read("PATCH", `{"set":{"ports.services":[{"name":"Panel","port":2}],"modules.network":false,"cpu_capacity_cores":0.5,
		"services":[{"name":"Panel","unit":"panel.service"}],"software.tools":[{"name":"Node.js","kind":"node","command":"node"}]}}`, 200)
	if strings.Join(saved.Data.Overrides, " ") != "cpu_capacity_cores modules.network ports.services services software.tools" || saved.Data.UpdatedAt == nil ||
		saved.Data.Values.Services[0].Unit != "panel.service" || saved.Data.Values.Software.Tools[0].Command != "node" || saved.Data.Values.Modules["network"] ||
		saved.Data.Defaults.Services[0].Unit != "file.service" || !saved.Data.Defaults.Modules["network"] {
		t.Fatalf("settings not saved: %+v", saved.Data)
	}
	export("settings-changed")
	// Port checks use the saved settings immediately, without a restart.
	if ports := client("GET", "/api/services", ""); !strings.Contains(ports.Body.String(), `"name":"Panel"`) || strings.Contains(ports.Body.String(), `"name":"File"`) {
		t.Fatalf("port checks did not pick up saved settings: %s", ports.Body)
	}
	// One setting returns to the file's value without touching the others.
	if one := read("PATCH", `{"reset":["services"]}`, 200); one.Data.Values.Services[0].Unit != "file.service" || len(one.Data.Overrides) != 4 {
		t.Fatalf("single reset failed: %+v", one.Data)
	}

	for name, tc := range map[string]struct {
		body   string
		status int
		want   string
	}{
		"invalid field":       {`{"set":{"services":[{"name":"Bad","unit":"--help"}]}}`, 400, "monitoring.services[0].unit: "},
		"unregistered tool":   {`{"set":{"software.tools":[{"name":"Shell","kind":"manual","command":"sh"}]}}`, 400, "monitoring.software.tools[0].command: "},
		"executable path":     {`{"set":{"software.tools":[{"name":"Shell","kind":"manual","command":"node","executable":"/bin/sh"}]}}`, 400, "monitoring: "},
		"collector section":   {`{"set":{"services":[]},"collector":{"commands":{"node":"/bin/sh"}}}`, 400, ""},
		"collector setting":   {`{"set":{"collector.commands":{"node":"/bin/sh"}}}`, 400, "set: "},
		"server setting":      {`{"set":{"server.secret":"replaced"}}`, 400, "set: "},
		"whole section":       {`{"set":{"monitoring":{}}}`, 400, "set: "},
		"empty request":       {`{}`, 400, ""},
		"not JSON":            {`monitoring`, 400, ""},
		"oversized":           {`{"set":{"modules.tailscale":true` + strings.Repeat(" ", 300*1024) + `}}`, 413, ""},
		"wrong content type":  {`{"set":{"modules.tailscale":true}}`, 415, ""},
		"duplicate key trick": {`{"set":{"modules.tailscale":true,"modules.tailscale":false}}`, 400, ""},
	} {
		headers := []string{}
		if name == "wrong content type" {
			headers = []string{"Content-Type", "text/plain"}
		}
		rejected := read("PATCH", tc.body, tc.status, headers...)
		if len(rejected.Errors) == 0 || !strings.HasPrefix(rejected.Errors[0], tc.want) || strings.Contains(strings.Join(rejected.Errors, " "), "--help") {
			t.Errorf("%s: unexpected errors %v", name, rejected.Errors)
		}
	}
	if after := read("GET", "", 200); len(after.Data.Overrides) != 4 || after.Data.Values.Software.Tools[0].Command != "node" {
		t.Fatal("a rejected request changed the settings")
	}

	reset := read("DELETE", "", 200)
	if len(reset.Data.Overrides) != 0 || reset.Data.Values.Services[0].Name != "File" || !reset.Data.Values.Modules["network"] {
		t.Fatalf("reset did not restore the file's section: %+v", reset.Data)
	}
	if _, err := os.Stat(filepath.Join(dir, "panel", "settings.json")); !os.IsNotExist(err) {
		t.Fatal("saved settings file must be removed")
	}
	// The 6.x endpoint and method are gone.
	if client("GET", "/api/config", "").Code != http.StatusNotFound || client("PUT", "/api/settings", `{"set":{"modules.tailscale":true}}`).Code != http.StatusMethodNotAllowed {
		t.Fatal("retired settings interface still answers")
	}

	// Without a collector data directory settings are read-only.
	_, basic := testHandler(t, true)
	if w := basic("GET", "/api/settings", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"editable":false`) {
		t.Fatalf("basic mode must report read-only settings: %s", w.Body)
	}
	for _, method := range []string{"PATCH", "DELETE"} {
		if w := basic(method, "/api/settings", `{"set":{"modules.tailscale":true}}`); w.Code != http.StatusConflict {
			t.Fatalf("%s in read-only mode: got %d", method, w.Code)
		}
	}
}

// A module that is off is not served: the reading is never taken.
func TestModulesGateTheirEndpoints(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "history.ndjson"), []byte("{\"at\":\"2026-01-01T00:00:00Z\"}\n"), 0600)
	handler, client := testHandler(t, true, collectorSection(dir), `"monitoring":{"modules":{"network":false,"ports":false,"system":false,"resources":false,"filesystems":false,"directories":false}}`)
	off := []string{"/api/net", "/api/services", "/api/load-average", "/api/memory", "/api/file-system", "/api/history"}
	for _, path := range off {
		w := client("GET", path, "")
		if w.Code != http.StatusNotFound || !strings.Contains(w.Body.String(), "turned off") {
			t.Errorf("%s: served while its module is off: %d %s", path, w.Code, w.Body)
		}
		// Whether a module is on is not disclosed without a session.
		anonymous := httptest.NewRecorder()
		handler.ServeHTTP(anonymous, httptest.NewRequest("GET", path, nil))
		if anonymous.Code != http.StatusUnauthorized {
			t.Errorf("%s: module state disclosed without a session: %d", path, anonymous.Code)
		}
	}
	// The host name is always available, and a switch applies at once.
	if w := client("GET", "/api/system", ""); w.Code != http.StatusOK {
		t.Fatalf("system information must not depend on a module: %d", w.Code)
	}
	for _, change := range []struct{ body, served string }{
		{`{"set":{"modules.system":true}}`, "/api/memory /api/load-average"},
		{`{"set":{"modules.system":false,"modules.resources":true}}`, "/api/memory /api/file-system /api/history"},
		{`{"set":{"modules.resources":false,"modules.directories":true}}`, "/api/history"},
		{`{"set":{"modules.directories":false,"modules.filesystems":true,"modules.network":true,"modules.ports":true}}`, "/api/file-system /api/net /api/services"},
	} {
		if w := client("PATCH", "/api/settings", change.body); w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", change.body, w.Code, w.Body)
		}
		for _, path := range off {
			want := http.StatusNotFound
			if strings.Contains(change.served+" ", path+" ") {
				want = http.StatusOK
			}
			if w := client("GET", path, ""); w.Code != want {
				t.Errorf("after %s, %s: got %d, want %d", change.body, path, w.Code, want)
			}
		}
	}
}
