package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const validConfig = `{"version":2,"server":{"listen":"[::1]:4000","secret":"test-secret-only","users":[{"name":"example","password":"test-only"}]}}`

func writeConfig(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "settings.json")
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

// with inserts extra top-level sections into the valid base document.
func with(sections string) string {
	return strings.TrimSuffix(validConfig, "}") + "," + sections + "}"
}

func TestLoadDefaultsAndValidation(t *testing.T) {
	cfg, err := Load(writeConfig(t, validConfig))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Server.SessionTTLSeconds != DefaultSessionTTLSeconds || cfg.Collector.SampleIntervalSeconds != 60 || cfg.Collector.Enabled() {
		t.Fatal("unexpected server or collector defaults")
	}
	m := cfg.Monitoring
	if m.Intervals != (Intervals{900, 300, 21600}) || m.Services == nil || m.Ports.Hosts == nil || m.Software.Tools == nil || m.Software.Enabled() {
		t.Fatalf("unexpected monitoring defaults: %+v", m)
	}
	for _, body := range []string{
		"null", "[]", "invalid JSON", "{}",
		strings.Replace(validConfig, `"version":2`, `"version":1`, 1),
		strings.Replace(validConfig, `[::1]:4000`, `[::1]:0`, 1),
		strings.Replace(validConfig, `[::1]:4000`, `[::1]:65536`, 1),
		strings.Replace(validConfig, `[::1]:4000`, `::1`, 1),
		strings.Replace(validConfig, `"test-secret-only"`, `" "`, 1),
		strings.Replace(validConfig, `[{"name":"example","password":"test-only"}]`, `[]`, 1),
		strings.Replace(validConfig, `"password":"test-only"`, `"password":""`, 1),
		strings.Replace(validConfig, `"name":"example"`, `"name":"a:b"`, 1),
		strings.Replace(validConfig, `"secret":`, `"session_ttl_seconds":299,"secret":`, 1),
		with(`"collector":{"data_dir":"relative"}`),
		with(`"collector":{"sample_interval_seconds":5}`),
		with(`"collector":{"github_config_dir":"relative"}`),
		with(`"collector":{"commands":{"gh":"relative"}}`),
		with(`"collector":{"commands":{"Bad Name":"/bin/tool"}}`),
	} {
		if _, err := Load(writeConfig(t, body)); err == nil {
			t.Errorf("accepted invalid config %s", body)
		}
	}
	for _, listen := range []string{":4000", "127.0.0.1:4000", "localhost:4000", "[fe80::1%eth0]:4000"} {
		if _, err := Load(writeConfig(t, strings.Replace(validConfig, `[::1]:4000`, listen, 1))); err != nil {
			t.Errorf("rejected listen address %s: %v", listen, err)
		}
	}
}

func TestDefaultConfigurationLookup(t *testing.T) {
	t.Chdir(t.TempDir())
	if _, err := Load(""); err == nil {
		t.Fatal("expected missing default config error")
	}
	if err := os.WriteFile("config.json", []byte(validConfig), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(""); err != nil {
		t.Fatal(err)
	}
}

func TestStrictConfigurationJSON(t *testing.T) {
	for _, tc := range []struct{ name, body string }{
		{"trailing object", validConfig + `{}`},
		{"trailing garbage", validConfig + `invalid`},
		{"comment", validConfig + ` // comment`},
		{"unknown root", with(`"sensitive-sentinel":true`)},
		{"unknown server field", strings.Replace(validConfig, `"secret":`, `"sensitive-sentinel":true,"secret":`, 1)},
		{"unknown user field", strings.Replace(validConfig, `"password":`, `"sensitive-sentinel":true,"password":`, 1)},
		{"unknown monitoring field", with(`"monitoring":{"sensitive-sentinel":true}`)},
		{"unknown nested field", with(`"monitoring":{"ports":{"services":[{"name":"SSH","port":22,"sensitive-sentinel":true}]}}`)},
		{"duplicate root", strings.Replace(validConfig, `"server":`, `"server":{},"server":`, 1)},
		{"duplicate secret", strings.Replace(validConfig, `"secret":`, `"secret":"sensitive-sentinel","secret":`, 1)},
		{"escaped duplicate", strings.Replace(validConfig, `"secret":`, `"secret":"sensitive-sentinel","secret":`, 1)},
		{"wrong field case", strings.Replace(validConfig, `"secret":`, `"Secret":`, 1)},
		{"null server", strings.Replace(validConfig, `{"listen":"[::1]:4000","secret":"test-secret-only","users":[{"name":"example","password":"test-only"}]}`, `null`, 1)},
		{"null secret", strings.Replace(validConfig, `"secret":"test-secret-only"`, `"secret":null`, 1)},
		{"null user", strings.Replace(validConfig, `[{"name":"example","password":"test-only"}]`, `[null]`, 1)},
		{"nonobject user", strings.Replace(validConfig, `[{"name":"example","password":"test-only"}]`, `["sensitive-sentinel"]`, 1)},
		{"wrong users type", strings.Replace(validConfig, `[{"name":"example","password":"test-only"}]`, `{}`, 1)},
		{"wrong listen type", strings.Replace(validConfig, `"listen":"[::1]:4000"`, `"listen":{"host":"sensitive-sentinel"}`, 1)},
		{"string port", with(`"monitoring":{"ports":{"services":[{"name":"SSH","port":"sensitive-sentinel"}]}}`)},
		{"fractional port", with(`"monitoring":{"ports":{"services":[{"name":"SSH","port":22.5}]}}`)},
		{"wrong command type", with(`"collector":{"commands":{"sensitive-sentinel":5}}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := Load(writeConfig(t, tc.body))
			if err == nil {
				t.Fatal("accepted invalid JSON structure")
			}
			if strings.Contains(err.Error(), "sensitive-sentinel") {
				t.Fatalf("error exposed supplied contents: %v", err)
			}
		})
	}
	for _, suffix := range []string{``, "\n\t ", ` `} {
		if _, err := Load(writeConfig(t, validConfig+suffix)); err != nil {
			t.Fatal(err)
		}
	}
}

func TestLegacyFormatIsRecognized(t *testing.T) {
	for _, body := range []string{
		`{"listen":{"host":"127.0.0.1","port":4000},"auth":{"secret":"x","users":[{"name":"a","pass":"b"}]}}`,
		`{"snapshot_file":"/private/snapshot","state_file":"/private/state"}`,
	} {
		_, err := Load(writeConfig(t, body))
		if err == nil || !strings.Contains(err.Error(), "config migrate") {
			t.Fatalf("5.x file must point to migration: %v", err)
		}
	}
}

func TestCredentials(t *testing.T) {
	server := Server{Users: []User{{Name: "example", Password: " pass:with:colons "}}}
	if server.CheckPassword("example", " pass:with:colons ") != nil {
		t.Fatal("valid password rejected")
	}
	for _, attempt := range [][2]string{{"example", "pass:with:colons"}, {"example", ""}, {"missing", " pass:with:colons "}, {"", ""}} {
		if server.CheckPassword(attempt[0], attempt[1]) == nil {
			t.Fatalf("accepted invalid credentials %q", attempt)
		}
	}
}

// monitoringProblems validates one monitoring document against the default
// command registry plus an operator-registered "node".
func monitoringProblems(t *testing.T, body string) []string {
	t.Helper()
	m, err := ParseMonitoring([]byte(`{"monitoring":` + body + `}`))
	if err != nil {
		return []string{err.Error()}
	}
	m.normalize()
	return ValidateMonitoring(&m, Collector{Commands: map[string]string{"node": "/usr/bin/node"}}.CommandRegistry())
}

func TestMonitoringValidation(t *testing.T) {
	valid := `{
		"ports":{"hosts":["127.0.0.1","example.test"],"services":[{"name":"SSH","port":22}]},
		"intervals":{"directories_seconds":600,"remote_seconds":120,"software_seconds":3600},
		"cpu_capacity_cores":0.5,"tailscale":true,
		"services":[{"name":"SSH","unit":"ssh.service"},{"name":"User","unit":"ssh.service","user":"example"}],
		"directories":[{"name":"Logs","path":"/var/log"}],
		"tasks":[{"name":"Backup","kind":"systemd","unit":"backup.service","timer":"backup.timer","category":"backup","max_age_seconds":7200},
		         {"name":"Workflow","kind":"github","repository":"example/project","workflow":"backup.yml"}],
		"databases":[{"name":"PG","service":"example","service_file":"/private/pg","limit_bytes":1000},
		             {"name":"My","kind":"mysql","config_file":"/private/mysql.json","limit_bytes":1000}],
		"tunnels":[{"name":"Tunnel","hostnames":["app.example.com"],"metrics_port":20241}],
		"backup_stores":[{"name":"Store","status_file":"/private/status.json","max_age_seconds":1800}],
		"software":{"apt":true,"tools":[{"name":"Node.js","kind":"node","command":"node"},{"name":"Git","kind":"apt","package":"git"},
		            {"name":"gh","kind":"github","repository":"cli/cli","command":"gh","version_command":"version"}]}
	}`
	if problems := monitoringProblems(t, valid); len(problems) > 0 {
		t.Fatalf("valid monitoring rejected: %v", problems)
	}
	if problems := monitoringProblems(t, `{}`); len(problems) > 0 {
		t.Fatalf("empty monitoring rejected: %v", problems)
	}
	for path, body := range map[string]string{
		"monitoring.ports.hosts[0]":                    `{"ports":{"hosts":["example.test:22"]}}`,
		"monitoring.ports.services[0].port":            `{"ports":{"services":[{"name":"SSH","port":0}]}}`,
		"monitoring.ports.services[1].name":            `{"ports":{"services":[{"name":"SSH","port":22},{"name":"SSH","port":23}]}}`,
		"monitoring.intervals.directories_seconds":     `{"intervals":{"directories_seconds":5}}`,
		"monitoring.intervals.software_seconds":        `{"intervals":{"software_seconds":60}}`,
		"monitoring.cpu_capacity_cores":                `{"cpu_capacity_cores":0}`,
		"monitoring.services[0].unit":                  `{"services":[{"unit":"--help.service"}]}`,
		"monitoring.services[0].user":                  `{"services":[{"unit":"ssh.service","user":"-u"}]}`,
		"monitoring.services[1].unit":                  `{"services":[{"unit":"ssh.service"},{"unit":"ssh.service"}]}`,
		"monitoring.directories[0].path":               `{"directories":[{"name":"Data","path":"relative"}]}`,
		"monitoring.directories[1].name":               `{"directories":[{"name":"Data","path":"/a"},{"name":"Data","path":"/b"}]}`,
		"monitoring.tasks[0].kind":                     `{"tasks":[{"name":"Task","kind":"shell"}]}`,
		"monitoring.tasks[0].workflow":                 `{"tasks":[{"name":"Task","kind":"github","repository":"example/project","workflow":"--help"}]}`,
		"monitoring.tasks[0].timer":                    `{"tasks":[{"name":"Task","kind":"systemd","unit":"a.service","timer":"--help"}]}`,
		"monitoring.databases[0].limit_bytes":          `{"databases":[{"name":"DB","service":"example","service_file":"/private/pg","limit_bytes":0}]}`,
		"monitoring.databases[0].config_file":          `{"databases":[{"name":"DB","kind":"mysql","config_file":"relative","limit_bytes":1}]}`,
		"monitoring.databases[0].kind":                 `{"databases":[{"name":"DB","kind":"sqlite","limit_bytes":1}]}`,
		"monitoring.tunnels[0].expected_connections":   `{"tunnels":[{"name":"T","metrics_port":20241,"expected_connections":101}]}`,
		"monitoring.tunnels[1].metrics_port":           `{"tunnels":[{"name":"T","metrics_port":20241},{"name":"U","metrics_port":20241}]}`,
		"monitoring.tunnels[0].hostnames":              `{"tunnels":[{"name":"T","metrics_port":20241,"hostnames":["https://example.com/private"]}]}`,
		"monitoring.backup_stores[0].status_file":      `{"backup_stores":[{"name":"B","status_file":"relative","max_age_seconds":1800}]}`,
		"monitoring.backup_stores[0].max_age_seconds":  `{"backup_stores":[{"name":"B","status_file":"/private/check","max_age_seconds":0}]}`,
		"monitoring.software.tools[0].package":         `{"software":{"tools":[{"name":"CLI","kind":"apt","package":"--help"}]}}`,
		"monitoring.software.tools[0].version_command": `{"software":{"tools":[{"name":"CLI","kind":"manual","command":"node","version_command":"update"}]}}`,
		"monitoring.software.tools[0].kind":            `{"software":{"tools":[{"name":"CLI","kind":"shell","command":"node"}]}}`,
	} {
		problems := monitoringProblems(t, body)
		if len(problems) == 0 || !strings.HasPrefix(strings.Join(problems, "\n"), path+": ") && !strings.Contains(strings.Join(problems, "\n"), "\n"+path+": ") {
			t.Errorf("%s: expected a problem at this path, got %v", path, problems)
		}
	}
}

// The panel may reference registered programs by name but can never supply a
// path: there is no field that takes one.
func TestSoftwareToolsUseOnlyRegisteredCommands(t *testing.T) {
	for _, body := range []string{
		`{"software":{"tools":[{"name":"CLI","kind":"manual","command":"/bin/sh"}]}}`,
		`{"software":{"tools":[{"name":"CLI","kind":"manual","command":"unregistered"}]}}`,
		`{"software":{"tools":[{"name":"CLI","kind":"manual"}]}}`,
		`{"software":{"tools":[{"name":"CLI","kind":"manual","command":"node","executable":"/bin/sh"}]}}`,
	} {
		if len(monitoringProblems(t, body)) == 0 {
			t.Errorf("accepted unregistered program: %s", body)
		}
	}
	for _, body := range []string{
		`{"monitoring":{},"server":{"secret":"replaced"}}`,
		`{"monitoring":{},"collector":{"commands":{"node":"/bin/sh"}}}`,
		`{"collector":{"commands":{"node":"/bin/sh"}}}`,
		`{}`, `null`, `[]`,
	} {
		if _, err := ParseMonitoring([]byte(body)); err == nil {
			t.Errorf("settings request reached a privileged section: %s", body)
		}
	}
}

func panelConfig(t *testing.T) *Config {
	t.Helper()
	body := with(`"collector":{"data_dir":` + string(mustJSON(t, t.TempDir())) + `,"commands":{"node":"/usr/bin/node"}},"monitoring":{"services":[{"name":"File","unit":"file.service"}]}`)
	cfg, err := Load(writeConfig(t, body))
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	body, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return body
}

func TestPanelSettingsReplaceMonitoringOnly(t *testing.T) {
	cfg := panelConfig(t)
	store := NewStore(cfg)
	if !store.Editable() || store.Effective().Source != "file" || store.Effective().Monitoring.Services[0].Name != "File" {
		t.Fatal("unexpected initial state")
	}
	edited := store.Effective().Monitoring
	edited.Services = []Unit{{Name: "Panel", Unit: "panel.service"}}
	edited.Software.Tools = []SoftwareTool{{Name: "Node.js", Kind: "node", Command: "node"}}
	if problems, err := store.Save(edited); err != nil || len(problems) > 0 {
		t.Fatalf("valid settings rejected: %v %v", problems, err)
	}
	effective := store.Effective()
	if effective.Source != "panel" || effective.UpdatedAt.IsZero() || effective.Monitoring.Services[0].Name != "Panel" || effective.Monitoring.Intervals.RemoteSeconds != 300 {
		t.Fatalf("saved settings not in force: %+v", effective)
	}
	// The collector process resolves the same result from disk.
	if fromDisk := cfg.EffectiveMonitoring(); fromDisk.Source != "panel" || fromDisk.Monitoring.Services[0].Unit != "panel.service" {
		t.Fatal("collector does not see saved settings")
	}
	if info, err := os.Stat(cfg.Collector.PanelFile()); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("panel settings must be private")
	}
	entries, _ := os.ReadDir(filepath.Dir(cfg.Collector.PanelFile()))
	if len(entries) != 1 {
		t.Fatal("temporary file leaked")
	}
	// Invalid input reports problems and changes nothing.
	edited.Services = []Unit{{Unit: "--help"}}
	problems, err := store.Save(edited)
	if err != nil || len(problems) != 1 || !strings.HasPrefix(problems[0], "monitoring.services[0].unit: ") {
		t.Fatalf("unexpected problems: %v %v", problems, err)
	}
	if store.Effective().Monitoring.Services[0].Name != "Panel" {
		t.Fatal("rejected settings changed the configuration")
	}
	// Returned settings are copies: callers cannot mutate the store.
	store.Effective().Monitoring.Services[0].Name = "mutated"
	if store.Effective().Monitoring.Services[0].Name != "Panel" {
		t.Fatal("effective settings share memory with the store")
	}
	if err := store.Reset(); err != nil || store.Effective().Source != "file" || store.Effective().Monitoring.Services[0].Name != "File" {
		t.Fatal("reset did not restore the file's monitoring section")
	}
	if err := store.Reset(); err != nil {
		t.Fatal("reset without saved settings must succeed")
	}
}

func TestUntrustedPanelFileCannotEscalate(t *testing.T) {
	cfg := panelConfig(t)
	store := NewStore(cfg)
	path := cfg.Collector.PanelFile()
	for name, body := range map[string]string{
		"privileged section":  `{"version":2,"monitoring":{},"collector":{"commands":{"node":"/bin/sh"}}}`,
		"server section":      `{"version":2,"monitoring":{},"server":{"secret":"x"}}`,
		"unregistered tool":   `{"version":2,"monitoring":{"software":{"tools":[{"name":"X","kind":"manual","command":"sh"}]}}}`,
		"executable path":     `{"version":2,"monitoring":{"software":{"tools":[{"name":"X","kind":"manual","command":"node","executable":"/bin/sh"}]}}}`,
		"wrong version":       `{"version":1,"monitoring":{}}`,
		"not JSON":            `[service]`,
		"invalid unit option": `{"version":2,"monitoring":{"services":[{"unit":"--help.service"}]}}`,
	} {
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		for _, effective := range []Effective{cfg.EffectiveMonitoring(), store.Effective()} {
			if effective.Source != "file" || effective.Error == "" || effective.Monitoring.Services[0].Name != "File" {
				t.Fatalf("%s: rejected panel file must fall back to the file with an error", name)
			}
		}
	}
	// A symbolic link is never followed, even to an otherwise valid document.
	target := filepath.Join(t.TempDir(), "target.json")
	if err := os.WriteFile(target, []byte(`{"version":2,"monitoring":{"services":[{"name":"Linked","unit":"linked.service"}]}}`), 0600); err != nil {
		t.Fatal(err)
	}
	os.Remove(path)
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	if effective := cfg.EffectiveMonitoring(); effective.Source != "file" || effective.Error == "" {
		t.Fatal("symbolic link was followed")
	}
	// Removing the file outside the service is noticed without a restart.
	os.Remove(path)
	if effective := store.Effective(); effective.Source != "file" || effective.Error != "" {
		t.Fatal("removed panel file still reported")
	}
}

func TestPanelRequiresWritableDataDirectory(t *testing.T) {
	cfg, err := Load(writeConfig(t, validConfig))
	if err != nil {
		t.Fatal(err)
	}
	store := NewStore(cfg)
	if store.Editable() {
		t.Fatal("panel must be read-only without a data directory")
	}
	if _, err := store.Save(store.Effective().Monitoring); err != ErrNotEditable {
		t.Fatalf("unexpected save result: %v", err)
	}
	if store.Reset() != ErrNotEditable {
		t.Fatal("reset must be refused")
	}
}

func TestConcurrentStoreAccess(t *testing.T) {
	store := NewStore(panelConfig(t))
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 50 {
				m := store.Effective().Monitoring
				if i%2 == 0 {
					m.Tailscale = !m.Tailscale
					if problems, err := store.Save(m); err != nil || len(problems) > 0 {
						t.Error("concurrent save failed")
					}
				}
			}
		}()
	}
	wg.Wait()
}

func TestMigrateLegacyFiles(t *testing.T) {
	api := writeConfig(t, `{"listen":{"host":"127.0.0.1","port":4000},"auth":{"secret":"legacy-secret","session_ttl_seconds":600,"users":[{"name":"example","pass":"legacy-pass"}]},
		"services":[{"name":"SSH","port":"22"}],"hosts":["127.0.0.1"],"telemetry_file":"/var/lib/example/telemetry.json","external":{"ignored":true}}`)
	collector := writeConfig(t, `{"snapshot_file":"/var/lib/example/telemetry.json","state_file":"/var/lib/example-state/state.json",
		"sample_interval_seconds":60,"directory_interval_seconds":600,"github_interval_seconds":120,"cpu_capacity_cores":1,"tailscale":true,
		"units":[{"name":"SSH","unit":"ssh.service"}],"directories":[{"name":"Logs","path":"/var/log"}],
		"jobs":[{"name":"Backup","kind":"systemd","unit":"backup.service","timer":"backup.timer","category":"backup","max_age_seconds":7200},
		        {"name":"Workflow","kind":"github","repository":"example/project","workflow":"backup.yml"}],
		"databases":[{"name":"PG","service":"example","service_file":"/private/pg","limit_bytes":1000},{"name":"My","kind":"mysql","mysql_config_file":"/private/my.json","limit_bytes":1000}],
		"tunnels":[{"name":"Tunnel","hostnames":["app.example.com"],"metrics_port":20241}],
		"backup_stores":[{"name":"Store","status_file":"/private/status.json","max_age_seconds":1800}],
		"commands":{"gh":"/usr/local/bin/gh"},"github_config_dir":"/private/gh","agent_queue":{"ignored":true},
		"software":{"interval_seconds":7200,"apt":true,"tools":[{"name":"Node.js","kind":"node","executable":"/usr/bin/node"},
			{"name":"Other Node","kind":"manual","executable":"/opt/other/node"},{"name":"GitHub CLI","kind":"github","repository":"cli/cli","executable":"/usr/local/bin/gh","version_command":"version"},
			{"name":"Git","kind":"apt","package":"git"}]}}`)
	cfg, notes, err := Migrate(api, collector)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Server.Listen != "127.0.0.1:4000" || cfg.Server.Users[0].Password != "legacy-pass" || cfg.Server.SessionTTLSeconds != 600 || cfg.Collector.DataDir != "/var/lib/example" {
		t.Fatalf("server or storage not converted: %+v %+v", cfg.Server, cfg.Collector)
	}
	m := cfg.Monitoring
	if m.Ports.Services[0].Port != 22 || m.Intervals != (Intervals{600, 120, 7200}) || len(m.Tasks) != 2 || m.Tasks[1].MaxAgeSeconds != 86400 ||
		m.Databases[0].Kind != "postgres" || m.Databases[1].ConfigFile != "/private/my.json" || m.Tunnels[0].ExpectedConnections != 4 {
		t.Fatalf("monitoring not converted: %+v", m)
	}
	// Executables become registry entries; equal paths share a name and a name
	// already taken by another path gets a suffix.
	registry := cfg.Collector.CommandRegistry()
	tools := m.Software.Tools
	if registry[tools[0].Command] != "/usr/bin/node" || registry[tools[1].Command] != "/opt/other/node" || tools[0].Command == tools[1].Command ||
		tools[2].Command != "gh" || registry["gh"] != "/usr/local/bin/gh" || tools[3].Command != "" {
		t.Fatalf("tool executables not registered: %+v %v", tools, cfg.Collector.Commands)
	}
	if len(notes) == 0 {
		t.Fatal("expected follow-up notes")
	}
	// The converted document is a loadable version-2 file.
	if _, err := Load(writeConfig(t, string(mustJSON(t, cfg)))); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Migrate(writeConfig(t, `{"listen":{"host":"127.0.0.1","port":4000},"auth":{"secret":"s","users":[{"name":"a","pass":"sensitive-sentinel"}]},"services":[{"name":"SSH","port":"sensitive-sentinel"}]}`), ""); err == nil || strings.Contains(err.Error(), "sensitive-sentinel") {
		t.Fatalf("unconvertible file must fail without exposing values: %v", err)
	}
}

func TestTrackedExampleConfigurations(t *testing.T) {
	for _, name := range []string{"config.example.json", "config.minimal.json"} {
		cfg, err := Load(filepath.Join("..", "..", "deploy", name))
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if name == "config.example.json" && (!cfg.Collector.Enabled() || !cfg.Monitoring.Software.Enabled() || len(cfg.Monitoring.Tasks) == 0) {
			t.Fatal("full example must exercise the optional sections")
		}
	}
}
