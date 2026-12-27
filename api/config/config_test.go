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
	// Every module is on until it is turned off, except Tailscale.
	if len(m.Modules) != len(ModuleIDs) || !m.Modules.On(ModuleServices) || m.Modules.On(ModuleTailscale) || !m.Modules.On(ModuleTailscale, ModuleTasks) ||
		m.Alerts != (Alerts{85, 90, 85, true, 14}) || cfg.Version != Version {
		t.Fatalf("unexpected module or alert defaults: %+v %+v", m.Modules, m.Alerts)
	}
	// Version 3 is the current format; version 2 files from 6.x load unchanged.
	current := strings.Replace(validConfig, `"version":2`, `"version":3`, 1)
	for body, tailscale := range map[string]bool{
		with(`"monitoring":{"tailscale":true}`):  true,
		with(`"monitoring":{"tailscale":false}`): false,
		strings.TrimSuffix(current, "}") + `,"monitoring":{"modules":{"tailscale":true,"software":false},"alerts":{"disk_percent":70}}}`: true,
	} {
		cfg, err := Load(writeConfig(t, body))
		if err != nil || cfg.Monitoring.Modules.On(ModuleTailscale) != tailscale || cfg.Monitoring.Tailscale != nil || !cfg.Monitoring.Modules.On(ModuleServices) {
			t.Fatalf("modules not read from %s: %v", body, err)
		}
		if strings.Contains(body, "alerts") && (cfg.Monitoring.Alerts.DiskPercent != 70 || cfg.Monitoring.Alerts.CPUPercent != 85 || !cfg.Monitoring.Alerts.SoftwareUpdates || cfg.Monitoring.Modules.On(ModuleSoftware)) {
			t.Fatalf("partial sections must keep the other defaults: %+v", cfg.Monitoring)
		}
	}
	for _, body := range []string{
		strings.Replace(validConfig, `"version":2`, `"version":4`, 1),
		strings.TrimSuffix(current, "}") + `,"monitoring":{"tailscale":true}}`,
		with(`"monitoring":{"modules":{"unknown":true}}`),
		with(`"monitoring":{"alerts":{"cpu_percent":0}}`),
		with(`"monitoring":{"alerts":{"tailscale_key_days":-1}}`),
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

// monitoringProblems validates one monitoring section against the default
// command registry plus an operator-registered "node".
func monitoringProblems(t *testing.T, body string) []string {
	t.Helper()
	var decoded struct {
		Monitoring Monitoring `json:"monitoring"`
	}
	decoded.Monitoring = DefaultMonitoring()
	if err := decodeStrict([]byte(`{"monitoring":`+body+`}`), &decoded); err != nil {
		return []string{err.Error()}
	}
	decoded.Monitoring.normalize()
	return ValidateMonitoring(&decoded.Monitoring, Collector{Commands: map[string]string{"node": "/usr/bin/node"}}.CommandRegistry())
}

func TestMonitoringValidation(t *testing.T) {
	valid := `{
		"ports":{"hosts":["127.0.0.1","example.test"],"services":[{"name":"SSH","port":22}]},
		"intervals":{"directories_seconds":600,"remote_seconds":120,"software_seconds":3600},
		"cpu_capacity_cores":0.5,"modules":{"tailscale":true,"processes":false},
		"alerts":{"cpu_percent":70,"memory_percent":100,"disk_percent":1,"software_updates":false,"tailscale_key_days":0},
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
		"monitoring.modules":                           `{"modules":{"everything":true}}`,
		"monitoring.alerts.memory_percent":             `{"alerts":{"memory_percent":101}}`,
		"monitoring.alerts.tailscale_key_days":         `{"alerts":{"tailscale_key_days":366}}`,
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
		`{"set":{"services":[]},"server":{"secret":"replaced"}}`,
		`{"set":{"collector.commands":{"node":"/bin/sh"}}}`,
		`{"set":{"server.secret":"replaced"}}`,
		`{"set":{"monitoring":{}}}`,
		`{"set":{"software":{"tools":[]}}}`,
		`{"set":{"modules":{"tailscale":true}}}`,
		`{"set":{"modules.unknown":true}}`,
		`{"set":{"tailscale":true}}`,
		`{"set":{"services":null}}`,
		`{"reset":["collector.commands"]}`,
		`{"reset":["*"]}`,
		`{"set":{}}`, `{}`, `null`, `[]`,
	} {
		if _, err := ParsePatch([]byte(body)); err == nil {
			t.Errorf("settings request reached something that is not a setting: %s", body)
		}
	}
	for _, body := range []string{
		`{"set":{"modules.tailscale":true,"cpu_capacity_cores":null,"software.tools":[]}}`,
		`{"reset":["services","alerts.cpu_percent"]}`,
	} {
		if _, err := ParsePatch([]byte(body)); err != nil {
			t.Errorf("valid settings request rejected: %s: %v", body, err)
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

func patch(t *testing.T, body string) Patch {
	t.Helper()
	parsed, err := ParsePatch([]byte(body))
	if err != nil {
		t.Fatalf("%s: %v", body, err)
	}
	return parsed
}

func savedFile(t *testing.T, cfg *Config) string {
	t.Helper()
	body, err := os.ReadFile(cfg.Collector.PanelFile())
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

func TestSettingsOverrideSingleValues(t *testing.T) {
	cfg := panelConfig(t)
	store := NewStore(cfg)
	initial := store.Effective()
	if !store.Editable() || len(initial.Overrides) != 0 || !initial.UpdatedAt.IsZero() || initial.Monitoring.Services[0].Name != "File" {
		t.Fatal("unexpected initial state")
	}
	apply := func(body string) {
		t.Helper()
		if problems, err := store.Apply(patch(t, body)); err != nil || len(problems) > 0 {
			t.Fatalf("%s rejected: %v %v", body, problems, err)
		}
	}
	apply(`{"set":{"modules.processes":false,"alerts.disk_percent":70,"software.tools":[{"name":"Node.js","kind":"node","command":"node"}]}}`)
	effective := store.Effective()
	if strings.Join(effective.Overrides, " ") != "alerts.disk_percent modules.processes software.tools" || effective.UpdatedAt.IsZero() ||
		effective.Monitoring.Modules.On(ModuleProcesses) || effective.Monitoring.Alerts.DiskPercent != 70 || effective.Monitoring.Software.Tools[0].Command != "node" {
		t.Fatalf("settings not in force: %+v", effective)
	}
	// Everything not overridden still follows the file, and the defaults are
	// reported so a setting can be returned to them.
	if effective.Monitoring.Services[0].Name != "File" || !effective.Defaults.Modules.On(ModuleProcesses) || effective.Defaults.Alerts.DiskPercent != 85 || len(effective.Defaults.Software.Tools) != 0 {
		t.Fatalf("unexpected defaults: %+v", effective.Defaults)
	}
	// The collector process resolves the same result from disk.
	if fromDisk := cfg.EffectiveMonitoring(); fromDisk.Monitoring.Modules.On(ModuleProcesses) || fromDisk.Monitoring.Alerts.DiskPercent != 70 || len(fromDisk.Overrides) != 3 {
		t.Fatal("collector does not see saved settings")
	}
	if info, err := os.Stat(cfg.Collector.PanelFile()); err != nil || info.Mode().Perm() != 0600 {
		t.Fatal("saved settings must be private")
	}
	entries, _ := os.ReadDir(filepath.Dir(cfg.Collector.PanelFile()))
	if len(entries) != 1 {
		t.Fatal("temporary file leaked")
	}
	// Only differences are stored: setting a value back to the file's value,
	// or resetting it, removes it from the saved file.
	apply(`{"set":{"alerts.disk_percent":85},"reset":["software.tools"]}`)
	if file := savedFile(t, cfg); strings.Contains(file, "disk_percent") || strings.Contains(file, "software") || !strings.Contains(file, `"modules.processes": false`) {
		t.Fatalf("unexpected saved file: %s", file)
	}
	if effective = store.Effective(); strings.Join(effective.Overrides, " ") != "modules.processes" || effective.Monitoring.Alerts.DiskPercent != 85 {
		t.Fatalf("unexpected overrides: %v", effective.Overrides)
	}
	// Values are stored normalized, so an equivalent value is not a change.
	apply(`{"set":{"services":[{"name":"File","unit":"file.service","user":""}],"intervals.remote_seconds":300}}`)
	if effective = store.Effective(); strings.Join(effective.Overrides, " ") != "modules.processes" {
		t.Fatalf("an equal value was stored as a change: %v", effective.Overrides)
	}
	// The CPU capacity can be set and returned to automatic.
	apply(`{"set":{"cpu_capacity_cores":0.5}}`)
	if capacity := store.Effective().Monitoring.CPUCapacityCores; capacity == nil || *capacity != 0.5 {
		t.Fatal("CPU capacity not set")
	}
	apply(`{"set":{"cpu_capacity_cores":null}}`)
	if effective = store.Effective(); effective.Monitoring.CPUCapacityCores != nil || strings.Join(effective.Overrides, " ") != "modules.processes" {
		t.Fatalf("CPU capacity not automatic: %v", effective.Overrides)
	}
	// Invalid input reports problems by path and changes nothing.
	for body, want := range map[string]string{
		`{"set":{"services":[{"unit":"--help"}]}}`:                                                "monitoring.services[0].unit: ",
		`{"set":{"alerts.cpu_percent":0}}`:                                                        "monitoring.alerts.cpu_percent: ",
		`{"set":{"modules.processes":"no"}}`:                                                      "monitoring",
		`{"set":{"software.tools":[{"name":"X","kind":"manual","command":"sh"}]}}`:                "monitoring.software.tools[0].command: ",
		`{"set":{"software.tools":[{"name":"X","kind":"manual","command":"node","path":"/sh"}]}}`: "monitoring",
		`{"set":{"services":{"name":"File"}}}`:                                                    "monitoring",
	} {
		problems, err := store.Apply(patch(t, body))
		if err != nil || len(problems) == 0 || !strings.HasPrefix(problems[0], want) || strings.Contains(strings.Join(problems, " "), "--help") {
			t.Fatalf("%s: unexpected problems: %v %v", body, problems, err)
		}
	}
	if effective = store.Effective(); strings.Join(effective.Overrides, " ") != "modules.processes" || effective.Monitoring.Services[0].Name != "File" {
		t.Fatal("rejected settings changed the configuration")
	}
	// Returned settings are copies: callers cannot mutate the store.
	effective.Monitoring.Services[0].Name, effective.Monitoring.Modules[ModuleServices], effective.Overrides[0] = "mutated", false, "mutated"
	if again := store.Effective(); again.Monitoring.Services[0].Name != "File" || !again.Monitoring.Modules.On(ModuleServices) || again.Overrides[0] != "modules.processes" {
		t.Fatal("effective settings share memory with the store")
	}
	if err := store.Reset(); err != nil || len(store.Effective().Overrides) != 0 || !store.Effective().Monitoring.Modules.On(ModuleProcesses) {
		t.Fatal("reset did not restore the file's monitoring section")
	}
	if _, err := os.Stat(cfg.Collector.PanelFile()); !os.IsNotExist(err) {
		t.Fatal("restoring every default must remove the saved file")
	}
	if err := store.Reset(); err != nil {
		t.Fatal("reset without saved settings must succeed")
	}
}

// A file change by root is seen through the settings that were not overridden.
func TestFileChangesShowThroughUnchangedSettings(t *testing.T) {
	cfg := panelConfig(t)
	store := NewStore(cfg)
	if problems, err := store.Apply(patch(t, `{"set":{"modules.tailscale":true}}`)); err != nil || len(problems) > 0 {
		t.Fatal(problems, err)
	}
	cfg.Monitoring.Services = []Unit{{Name: "Edited", Unit: "edited.service"}}
	cfg.Monitoring.Modules[ModuleTailscale] = true
	effective := cfg.EffectiveMonitoring()
	if effective.Monitoring.Services[0].Name != "Edited" || !effective.Monitoring.Modules.On(ModuleTailscale) || len(effective.Overrides) != 0 {
		t.Fatalf("file change hidden or equal override still reported: %+v", effective)
	}
}

func TestLegacyPanelFileIsReadUntilSettingsAreSaved(t *testing.T) {
	cfg := panelConfig(t)
	legacy := cfg.Collector.LegacyPanelFile()
	if err := os.MkdirAll(filepath.Dir(legacy), 0700); err != nil {
		t.Fatal(err)
	}
	// 6.x stored the whole section, including values equal to the file's.
	original := `{"version":2,"monitoring":{"tailscale":true,"discover_tunnels":true,"services":[{"name":"File","unit":"file.service"}],"directories":[{"name":"Logs","path":"/var/log"}]}}`
	if err := os.WriteFile(legacy, []byte(original), 0600); err != nil {
		t.Fatal(err)
	}
	store := NewStore(cfg)
	effective := store.Effective()
	if strings.Join(effective.Overrides, " ") != "directories discover_tunnels modules.tailscale" || !effective.Monitoring.Modules.On(ModuleTailscale) ||
		effective.Monitoring.Directories[0].Name != "Logs" || effective.UpdatedAt.IsZero() || effective.Error != "" {
		t.Fatalf("6.x panel settings not converted: %+v", effective)
	}
	// The first change writes the new file with the converted settings; the
	// 6.x file stays as it was for a return to 6.x.
	if problems, err := store.Apply(patch(t, `{"set":{"modules.software":false},"reset":["discover_tunnels"]}`)); err != nil || len(problems) > 0 {
		t.Fatal(problems, err)
	}
	effective = store.Effective()
	if strings.Join(effective.Overrides, " ") != "directories modules.software modules.tailscale" || effective.Monitoring.DiscoverTunnels {
		t.Fatalf("converted settings lost on first save: %v", effective.Overrides)
	}
	if body, _ := os.ReadFile(legacy); string(body) != original {
		t.Fatal("the 6.x panel file was modified")
	}
	// Restoring defaults must not bring the 6.x settings back.
	if err := store.Reset(); err != nil {
		t.Fatal(err)
	}
	if effective = store.Effective(); len(effective.Overrides) != 0 || effective.Monitoring.Modules.On(ModuleTailscale) || len(effective.Monitoring.Directories) != 0 {
		t.Fatalf("6.x panel settings returned after a reset: %+v", effective.Overrides)
	}
	if fromDisk := cfg.EffectiveMonitoring(); len(fromDisk.Overrides) != 0 {
		t.Fatal("the collector still applies the 6.x panel file")
	}
	// An invalid 6.x file is reported like any other rejected settings.
	os.Remove(cfg.Collector.PanelFile())
	os.WriteFile(legacy, []byte(`{"version":2,"monitoring":{"services":[{"unit":"--help.service"}]}}`), 0600)
	if effective = cfg.EffectiveMonitoring(); effective.Error == "" || effective.Monitoring.Services[0].Name != "File" {
		t.Fatal("invalid 6.x panel settings must fall back to the file")
	}
}

func TestUntrustedSettingsFileCannotEscalate(t *testing.T) {
	cfg := panelConfig(t)
	store := NewStore(cfg)
	path := cfg.Collector.PanelFile()
	for name, body := range map[string]string{
		"privileged section":  `{"version":3,"overrides":{},"collector":{"commands":{"node":"/bin/sh"}}}`,
		"privileged setting":  `{"version":3,"overrides":{"collector.commands":{"node":"/bin/sh"}}}`,
		"server setting":      `{"version":3,"overrides":{"server.secret":"x"}}`,
		"whole section":       `{"version":3,"overrides":{"software":{"apt":true,"tools":[]}}}`,
		"unregistered tool":   `{"version":3,"overrides":{"software.tools":[{"name":"X","kind":"manual","command":"sh"}]}}`,
		"executable path":     `{"version":3,"overrides":{"software.tools":[{"name":"X","kind":"manual","command":"node","executable":"/bin/sh"}]}}`,
		"wrong version":       `{"version":2,"overrides":{}}`,
		"6.x shape":           `{"version":2,"monitoring":{}}`,
		"not JSON":            `[service]`,
		"invalid unit option": `{"version":3,"overrides":{"services":[{"unit":"--help.service"}]}}`,
		"wrong value type":    `{"version":3,"overrides":{"modules.services":"off"}}`,
	} {
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		for _, effective := range []Effective{cfg.EffectiveMonitoring(), store.Effective()} {
			if len(effective.Overrides) != 0 || effective.Error == "" || effective.Monitoring.Services[0].Name != "File" || !effective.Monitoring.Modules.On(ModuleServices) {
				t.Fatalf("%s: rejected settings must fall back to the file with an error", name)
			}
		}
	}
	// Rejected settings are repaired by resetting the offending one.
	os.WriteFile(path, []byte(`{"version":3,"overrides":{"modules.tasks":false,"services":[{"unit":"--help.service"}]}}`), 0600)
	if problems, err := store.Apply(patch(t, `{"set":{"modules.network":false}}`)); err != nil || len(problems) == 0 {
		t.Fatal("a change on top of rejected settings must report what is wrong")
	}
	if problems, err := store.Apply(patch(t, `{"reset":["services"]}`)); err != nil || len(problems) > 0 {
		t.Fatal(problems, err)
	}
	if effective := store.Effective(); effective.Error != "" || strings.Join(effective.Overrides, " ") != "modules.tasks" {
		t.Fatalf("settings not repaired: %+v", effective)
	}
	// A symbolic link is never followed, even to an otherwise valid document.
	target := filepath.Join(t.TempDir(), "target.json")
	if err := os.WriteFile(target, []byte(`{"version":3,"overrides":{"services":[{"name":"Linked","unit":"linked.service"}]}}`), 0600); err != nil {
		t.Fatal(err)
	}
	os.Remove(path)
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	if effective := cfg.EffectiveMonitoring(); len(effective.Overrides) != 0 || effective.Error == "" {
		t.Fatal("symbolic link was followed")
	}
	// Removing the file outside the service is noticed without a restart.
	os.Remove(path)
	if effective := store.Effective(); len(effective.Overrides) != 0 || effective.Error != "" {
		t.Fatal("removed settings file still reported")
	}
}

func TestSettingsRequireWritableDataDirectory(t *testing.T) {
	cfg, err := Load(writeConfig(t, validConfig))
	if err != nil {
		t.Fatal(err)
	}
	store := NewStore(cfg)
	if store.Editable() {
		t.Fatal("settings must be read-only without a data directory")
	}
	if _, err := store.Apply(patch(t, `{"set":{"modules.tasks":false}}`)); err != ErrNotEditable {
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
			for n := range 50 {
				on := store.Modules().On(ModuleTailscale)
				if i%2 == 0 {
					body := `{"set":{"modules.tailscale":true}}`
					if on || n%5 == 0 {
						body = `{"reset":["modules.tailscale"]}`
					}
					if problems, err := store.Apply(patch(t, body)); err != nil || len(problems) > 0 {
						t.Error("concurrent save failed")
					}
				}
			}
		}()
	}
	wg.Wait()
}

func TestSettingKeysCoverTheMonitoringSection(t *testing.T) {
	// Every leaf of the section is a setting, so nothing is unreachable from
	// the dashboard and nothing else can be named.
	var leaves []string
	var walk func(prefix string, value any)
	walk = func(prefix string, value any) {
		object, ok := value.(tree)
		if !ok {
			leaves = append(leaves, prefix)
			return
		}
		for key, child := range object {
			walk(strings.TrimPrefix(prefix+"."+key, "."), child)
		}
	}
	walk("", toTree(DefaultMonitoring()))
	keys := SettingKeys()
	if len(leaves) != len(keys) {
		t.Fatalf("settings and section differ: %v vs %v", leaves, keys)
	}
	for _, leaf := range leaves {
		if !knownSetting(leaf) {
			t.Errorf("%s is not a setting", leaf)
		}
	}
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
	if !m.Modules.On(ModuleTailscale) || !m.Modules.On(ModuleSoftware) || m.Alerts.CPUPercent != 85 {
		t.Fatalf("modules or alerts not converted: %+v %+v", m.Modules, m.Alerts)
	}
	// The converted document is a loadable current-format file.
	body := string(mustJSON(t, cfg))
	if reloaded, err := Load(writeConfig(t, body)); err != nil || !strings.Contains(body, `"version":3`) || strings.Contains(body, `"tailscale":true,"services"`) || !reloaded.Monitoring.Modules.On(ModuleTailscale) {
		t.Fatalf("converted file is not a version 3 file: %v", err)
	}
	if _, _, err := Migrate(writeConfig(t, `{"listen":{"host":"127.0.0.1","port":4000},"auth":{"secret":"s","users":[{"name":"a","pass":"sensitive-sentinel"}]},"services":[{"name":"SSH","port":"sensitive-sentinel"}]}`), ""); err == nil || strings.Contains(err.Error(), "sensitive-sentinel") {
		t.Fatalf("unconvertible file must fail without exposing values: %v", err)
	}
}

func TestMigrateVersion2File(t *testing.T) {
	old := writeConfig(t, with(`"collector":{"data_dir":"/var/lib/example"},"monitoring":{"tailscale":true,"cpu_capacity_cores":1,"services":[{"name":"SSH","unit":"ssh.service"}]}`))
	cfg, notes, err := Migrate(old, "")
	if err != nil || len(notes) == 0 {
		t.Fatal(err)
	}
	body := string(mustJSON(t, cfg))
	reloaded, err := Load(writeConfig(t, body))
	if err != nil || !strings.Contains(body, `"version":3`) || !reloaded.Monitoring.Modules.On(ModuleTailscale) || reloaded.Monitoring.Services[0].Unit != "ssh.service" ||
		*reloaded.Monitoring.CPUCapacityCores != 1 || reloaded.Server.Users[0].Password != "test-only" {
		t.Fatalf("version 2 file not converted: %v %s", err, body)
	}
	// A collector file belongs to the 5.x conversion only.
	if _, _, err := Migrate(old, old); err == nil {
		t.Fatal("a version 2 file was accepted as a 5.x pair")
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
