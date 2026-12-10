package main

import (
	"encoding/json"
	"net/http"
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
	os.WriteFile(filepath.Join(dir, "telemetry.json"), []byte(`{"enabled":true,"schema_version":2,"collected_at":"2026-01-01T00:00:00Z","services":[]}`), 0600)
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

func TestSettingsPanelAPI(t *testing.T) {
	dir := t.TempDir()
	_, client := testHandler(t, true, collectorSection(dir), `"monitoring":{"ports":{"hosts":["127.0.0.1"],"services":[{"name":"File","port":1}]},"services":[{"name":"File","unit":"file.service"}]}`)
	type view struct {
		Data struct {
			Editable   bool    `json:"editable"`
			Source     string  `json:"source"`
			UpdatedAt  *string `json:"updated_at"`
			Error      *string `json:"error"`
			Monitoring struct {
				Services []struct{ Name, Unit string } `json:"services"`
				Software struct {
					Tools []struct{ Name, Command string } `json:"tools"`
				} `json:"software"`
			} `json:"monitoring"`
			Collector struct {
				Commands map[string]string `json:"commands"`
			} `json:"collector"`
		} `json:"data"`
		Errors []string `json:"errors"`
	}
	read := func(method, body string, status int, headers ...string) view {
		t.Helper()
		w := client(method, "/api/config", body, headers...)
		var result view
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || w.Code != status {
			t.Fatalf("%s /api/config: got %d %s, want %d", method, w.Code, w.Body, status)
		}
		for _, secret := range []string{"test-signing-key-only", "test-only"} {
			if strings.Contains(w.Body.String(), secret) {
				t.Fatal("settings response disclosed credentials")
			}
		}
		return result
	}
	initial := read("GET", "", 200)
	if !initial.Data.Editable || initial.Data.Source != "file" || initial.Data.UpdatedAt != nil || initial.Data.Error != nil ||
		initial.Data.Monitoring.Services[0].Name != "File" || initial.Data.Collector.Commands["node"] != "/usr/bin/node" || initial.Data.Collector.Commands["du"] == "" {
		t.Fatalf("unexpected initial settings: %+v", initial.Data)
	}
	// The frontend contract check validates this exact payload.
	if fixtures := os.Getenv("SERVER_STATUS_CONTRACT_DIR"); fixtures != "" {
		body, _ := json.Marshal(json.RawMessage(client("GET", "/api/config", "").Body.Bytes()))
		var envelope struct{ Data json.RawMessage }
		json.Unmarshal(body, &envelope)
		if err := os.WriteFile(filepath.Join(fixtures, "config.json"), envelope.Data, 0600); err != nil {
			t.Fatal(err)
		}
	}

	saved := read("PUT", `{"monitoring":{"ports":{"hosts":["127.0.0.1"],"services":[{"name":"Panel","port":2}]},"cpu_capacity_cores":null,
		"services":[{"name":"Panel","unit":"panel.service"}],"software":{"apt":false,"tools":[{"name":"Node.js","kind":"node","command":"node"}]}}}`, 200)
	if saved.Data.Source != "panel" || saved.Data.UpdatedAt == nil || saved.Data.Monitoring.Services[0].Unit != "panel.service" || saved.Data.Monitoring.Software.Tools[0].Command != "node" {
		t.Fatalf("settings not saved: %+v", saved.Data)
	}
	// Port checks use the saved settings immediately, without a restart.
	if ports := client("GET", "/api/services", ""); !strings.Contains(ports.Body.String(), `"name":"Panel"`) || strings.Contains(ports.Body.String(), `"name":"File"`) {
		t.Fatalf("port checks did not pick up saved settings: %s", ports.Body)
	}

	for name, tc := range map[string]struct {
		body   string
		status int
		want   string
	}{
		"invalid field":       {`{"monitoring":{"services":[{"name":"Bad","unit":"--help"}]}}`, 400, "monitoring.services[0].unit: "},
		"unregistered tool":   {`{"monitoring":{"software":{"tools":[{"name":"Shell","kind":"manual","command":"sh"}]}}}`, 400, "monitoring.software.tools[0].command: "},
		"executable path":     {`{"monitoring":{"software":{"tools":[{"name":"Shell","kind":"manual","command":"node","executable":"/bin/sh"}]}}}`, 400, ""},
		"collector section":   {`{"monitoring":{},"collector":{"commands":{"node":"/bin/sh"}}}`, 400, ""},
		"server section":      {`{"monitoring":{},"server":{"secret":"replaced"}}`, 400, ""},
		"missing monitoring":  {`{}`, 400, "monitoring"},
		"not JSON":            {`monitoring`, 400, ""},
		"oversized":           {`{"monitoring":{"tailscale":true` + strings.Repeat(" ", 300*1024) + `}}`, 413, ""},
		"wrong content type":  {`{"monitoring":{}}`, 415, ""},
		"duplicate key trick": {`{"monitoring":{"tailscale":true,"tailscale":false}}`, 400, ""},
	} {
		headers := []string{}
		if name == "wrong content type" {
			headers = []string{"Content-Type", "text/plain"}
		}
		rejected := read("PUT", tc.body, tc.status, headers...)
		if len(rejected.Errors) == 0 || !strings.HasPrefix(rejected.Errors[0], tc.want) || strings.Contains(strings.Join(rejected.Errors, " "), "--help") {
			t.Errorf("%s: unexpected errors %v", name, rejected.Errors)
		}
	}
	if after := read("GET", "", 200); after.Data.Monitoring.Services[0].Unit != "panel.service" {
		t.Fatal("a rejected request changed the settings")
	}

	reset := read("DELETE", "", 200)
	if reset.Data.Source != "file" || reset.Data.Monitoring.Services[0].Name != "File" {
		t.Fatalf("reset did not restore the file's section: %+v", reset.Data)
	}
	if _, err := os.Stat(filepath.Join(dir, "panel", "monitoring.json")); !os.IsNotExist(err) {
		t.Fatal("panel settings file must be removed")
	}

	// Without a collector data directory the panel is read-only.
	_, basic := testHandler(t, true)
	if w := basic("GET", "/api/config", ""); w.Code != 200 || !strings.Contains(w.Body.String(), `"editable":false`) {
		t.Fatalf("basic mode must report a read-only panel: %s", w.Body)
	}
	for _, method := range []string{"PUT", "DELETE"} {
		if w := basic(method, "/api/config", `{"monitoring":{}}`); w.Code != http.StatusConflict {
			t.Fatalf("%s in read-only mode: got %d", method, w.Code)
		}
	}
}
