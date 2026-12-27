package collector

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"status/config"
)

// collectorConfig is a minimal root-owned configuration for a temporary data
// directory. Tests collect from the real host but run no external command.
func collectorConfig(t *testing.T) *config.Config {
	t.Helper()
	capacity := 1.0
	monitoring := config.DefaultMonitoring()
	monitoring.CPUCapacityCores = &capacity
	monitoring.Services = []Unit{{Name: "File", Unit: "file.service"}}
	return &config.Config{
		Version:    config.Version,
		Collector:  config.Collector{DataDir: t.TempDir(), SampleIntervalSeconds: 60},
		Monitoring: monitoring,
	}
}

func historyLines(t *testing.T, cfg *config.Config) []row {
	t.Helper()
	history, err := readHistory(cfg.Collector.HistoryFile())
	if err != nil {
		t.Fatal(err)
	}
	return history
}

func TestCollectionAveragesBetweenRunsAndAppendsHistory(t *testing.T) {
	cfg := collectorConfig(t)
	files := cfg.Collector
	var commands []string
	s := sampler{query: func(_ context.Context, args []string, _ time.Duration, _ map[string]string) ([]byte, error) {
		commands = append(commands, filepath.Base(args[0]))
		return nil, errQuery
	}}
	if err := s.collect(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	first := readObject(files.SnapshotFile())
	if first["schema_version"] != float64(3) || first["enabled"] != true || first["sample_interval_seconds"] != float64(60) || first["config_error"] != nil {
		t.Fatalf("unexpected envelope: %v", first)
	}
	if modules, _ := first["modules"].(map[string]any); len(modules) != len(config.ModuleIDs) || modules["services"] != true || modules["tailscale"] != false || first["tailscale"] != nil {
		t.Fatalf("the snapshot must say which modules it covers: %v", first["modules"])
	}
	for _, retired := range []string{"history", "cpu_capacity", "sample_at"} {
		if _, exists := first[retired]; exists {
			t.Fatalf("%s must not be published in the snapshot", retired)
		}
	}
	// Without an earlier run there is no interval to average: unknown, not zero.
	resources := first["resources"].(map[string]any)
	processes := first["processes"].(map[string]any)
	if resources["cpu_percent"] != nil || processes["sample_seconds"] != nil || len(rows(processes["items"])) == 0 || len(rows(processes["groups"])) == 0 {
		t.Fatalf("first run must publish processes without CPU estimates: %v", resources)
	}
	for _, item := range rows(processes["items"]) {
		if item["cpu_percent"] != nil {
			t.Fatal("first run invented a process CPU reading")
		}
	}
	if _, duplicated := processes["top_cpu"]; duplicated {
		t.Fatal("process rows must be published once")
	}
	time.Sleep(20 * time.Millisecond)
	if err := s.collect(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	second := readObject(files.SnapshotFile())
	resources = second["resources"].(map[string]any)
	processes = second["processes"].(map[string]any)
	if _, ok := resources["cpu_percent"].(float64); !ok {
		t.Fatal("second run must average CPU since the first")
	}
	if seconds, ok := processes["sample_seconds"].(float64); !ok || seconds <= 0 || seconds > 5 {
		t.Fatalf("unexpected sampling window: %v", processes["sample_seconds"])
	}
	history := historyLines(t, cfg)
	if len(history) != 2 || history[1]["at"] != resources["at"] || history[0]["cpu_percent"] != nil {
		t.Fatalf("each run must add exactly one sample: %v", history)
	}
	for path, mode := range map[string]os.FileMode{files.SnapshotFile(): 0640, files.HistoryFile(): 0640, files.StateFile(): 0600} {
		if info, err := os.Stat(path); err != nil || info.Mode().Perm() != mode {
			t.Fatalf("%s: unexpected permissions", filepath.Base(path))
		}
	}
	entries, _ := os.ReadDir(files.DataDir)
	if len(entries) != 3 {
		t.Fatalf("unexpected files in the data directory: %v", entries)
	}
	if strings.Contains(strings.Join(commands, " "), "sleep") || len(commands) == 0 {
		t.Fatalf("unexpected commands: %v", commands)
	}

	// Counters from another boot are not a baseline.
	var state counters
	readJSON(files.StateFile(), &state)
	state.BootID = "another-boot"
	if err := atomicJSON(files.StateFile(), state, 0600, false); err != nil {
		t.Fatal(err)
	}
	if err := s.collect(context.Background(), cfg); err != nil {
		t.Fatal(err)
	}
	if readObject(files.SnapshotFile())["resources"].(map[string]any)["cpu_percent"] != nil {
		t.Fatal("CPU was computed across a reboot")
	}
}

func TestHistoryCompactionCalibrationAndTornLines(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	path := filepath.Join(t.TempDir(), "history.ndjson")
	point := func(age time.Duration, cpu float64) row {
		return row{"at": iso(now.Add(-age)), "cpu_percent": cpu, "cpu_capacity_cores": 2.0, "memory_percent": 30.0, "disk_percent": 40.0}
	}
	for _, p := range []row{point(25*time.Hour, 10), point(2*time.Hour, 20), point(time.Hour, 30)} {
		if err := appendHistory(path, p); err != nil {
			t.Fatal(err)
		}
	}
	// A crash can leave an incomplete final line; it is skipped, not fatal.
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString(`{"at":"2026-`)
	f.Close()
	if history, err := readHistory(path); err != nil || len(history) != 3 {
		t.Fatalf("torn line handling: %v %v", history, err)
	}
	// Halving the capacity doubles stored percentages exactly once and drops
	// the sample older than the retained window.
	if err := compactHistory(path, row{"at": iso(now), "cpu_percent": 50.0, "cpu_capacity_cores": 1.0}, nil, 0, 1, now); err != nil {
		t.Fatal(err)
	}
	history, err := readHistory(path)
	if err != nil || len(history) != 3 || history[0]["cpu_percent"] != 40.0 || history[1]["cpu_percent"] != 60.0 || history[2]["cpu_percent"] != 50.0 || history[0]["cpu_capacity_cores"] != 1.0 {
		t.Fatalf("unexpected compacted history: %v %v", history, err)
	}
	if err := compactHistory(path, row{"at": iso(now.Add(time.Second)), "cpu_percent": 5.0, "cpu_capacity_cores": 1.0}, nil, 0, 1, now.Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if history, _ = readHistory(path); len(history) != 4 || history[0]["cpu_percent"] != 40.0 {
		t.Fatal("repeated compaction rescaled history again")
	}
}

func TestUpgradeImportsHistoryFromLegacySnapshot(t *testing.T) {
	cfg := collectorConfig(t)
	now := time.Now().UTC().Truncate(time.Second)
	legacy := row{
		"schema_version": 1, "enabled": true, "collected_at": iso(now.Add(-time.Minute)),
		"container":    row{"effective_cpu_cores": 1.0},
		"cpu_capacity": row{"peak_cores": 1.0, "observed_since": iso(now.Add(-time.Hour))},
		"history": []row{
			{"at": iso(now.Add(-48 * time.Hour)), "cpu_percent": 1.0, "cpu_capacity_cores": 1.0},
			{"at": iso(now.Add(-time.Minute)), "cpu_percent": 25.0, "cpu_usage_cores": 0.25, "cpu_capacity_cores": 1.0, "memory_percent": 30.0, "disk_percent": 40.0, "directory_bytes": row{"Example": 1024.0}},
		},
		"jobs": []row{{"name": "Backup", "kind": "systemd", "status": "success", "last_success_at": iso(now.Add(-time.Hour)), "completed_at": iso(now.Add(-time.Hour))}},
	}
	if err := atomicJSON(cfg.Collector.SnapshotFile(), legacy, 0640, false); err != nil {
		t.Fatal(err)
	}
	cfg.Monitoring.Tasks = []Job{{Unit: Unit{Name: "Backup", Unit: "backup.service"}, Kind: "systemd", Category: "backup", MaxAgeSeconds: 86400}}
	s := sampler{query: queryFailure}
	for range 2 {
		if err := s.collect(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		history := historyLines(t, cfg)
		imported := history[0]
		if imported["at"] != iso(now.Add(-time.Minute)) || imported["cpu_percent"] != 25.0 || imported["directory_bytes"].(map[string]any)["Example"] != 1024.0 {
			t.Fatalf("retained 5.x sample changed or expired sample kept: %v", history)
		}
		if _, exists := imported["cpu_usage_cores"]; exists {
			t.Fatal("retired field imported")
		}
		// Durable task observations in the previous snapshot survive the upgrade.
		job := rows(readObject(cfg.Collector.SnapshotFile())["jobs"])[0]
		if job["last_success_at"] != iso(now.Add(-time.Hour)) || job["status"] != "success" {
			t.Fatalf("observed task outcome lost: %v", job)
		}
	}
	if len(historyLines(t, cfg)) != 3 {
		t.Fatal("import must happen once")
	}
}

func TestSavedSettingsApplyOnNextRunAndInvalidOnesAreReported(t *testing.T) {
	cfg := collectorConfig(t)
	s := sampler{query: queryFailure}
	units := func() []string {
		t.Helper()
		if err := s.collect(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		var result []string
		for _, service := range rows(readObject(cfg.Collector.SnapshotFile())["services"]) {
			result = append(result, text(service["unit"]))
		}
		return result
	}
	if got := units(); len(got) != 1 || got[0] != "file.service" {
		t.Fatalf("file configuration not used: %v", got)
	}
	panel := cfg.Collector.PanelFile()
	if err := os.MkdirAll(filepath.Dir(panel), 0700); err != nil {
		t.Fatal(err)
	}
	write := func(path, body string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	// A 6.x panel file keeps applying until settings are saved by 7.0.
	write(cfg.Collector.LegacyPanelFile(), `{"version":2,"monitoring":{"cpu_capacity_cores":1,"services":[{"name":"Legacy","unit":"legacy.service"}]}}`)
	if got := units(); len(got) != 1 || got[0] != "legacy.service" {
		t.Fatalf("6.x panel settings not applied: %v", got)
	}
	write(panel, `{"version":3,"overrides":{"services":[{"name":"Panel","unit":"panel.service"}]}}`)
	if got := units(); len(got) != 1 || got[0] != "panel.service" {
		t.Fatalf("saved settings not applied: %v", got)
	}
	if readObject(cfg.Collector.SnapshotFile())["config_error"] != nil {
		t.Fatal("valid saved settings reported as an error")
	}
	// An option-like unit name never reaches a command line.
	write(panel, `{"version":3,"overrides":{"services":[{"name":"Panel","unit":"--help.service"}]}}`)
	if got := units(); len(got) != 1 || got[0] != "file.service" {
		t.Fatalf("rejected settings were used: %v", got)
	}
	body, _ := json.Marshal(readObject(cfg.Collector.SnapshotFile())["config_error"])
	if !strings.Contains(string(body), "Saved settings") || strings.Contains(string(body), "--help") {
		t.Fatalf("unexpected configuration error: %s", body)
	}
}

// A module that is off must cost nothing: no program runs for it and nothing
// about it is published.
func TestModulesTurnedOffAreNotCollected(t *testing.T) {
	cfg := collectorConfig(t)
	files := cfg.Collector
	cfg.Monitoring.Directories = []Directory{{Name: "Data", Path: "/srv/data"}}
	cfg.Monitoring.Tasks = []Job{{Unit: Unit{Name: "Backup", Unit: "backup.service"}, Kind: "systemd", Category: "backup", MaxAgeSeconds: 86400}}
	cfg.Monitoring.Databases = []Database{{Name: "DB", Kind: "postgres", Service: "example", ServiceFile: "/private/pg", LimitBytes: 1000}}
	cfg.Monitoring.Software = Software{APT: true}
	cfg.Monitoring.DiscoverTunnels = true
	for _, id := range config.ModuleIDs {
		cfg.Monitoring.Modules[id] = false
	}
	var commands []string
	s := sampler{query: func(_ context.Context, args []string, _ time.Duration, _ map[string]string) ([]byte, error) {
		commands = append(commands, filepath.Base(args[0]))
		if filepath.Base(args[0]) == "du" {
			return []byte("4096\t/srv/data\n"), nil
		}
		return []byte("lxc\n"), nil
	}}
	collect := func() row {
		t.Helper()
		commands = nil
		if err := s.collect(context.Background(), cfg); err != nil {
			t.Fatal(err)
		}
		return readObject(files.SnapshotFile())
	}
	snapshot := collect()
	if strings.Join(commands, " ") != "systemd-detect-virt" {
		t.Fatalf("modules that are off started programs: %v", commands)
	}
	for _, section := range []string{"resources", "services", "processes", "tailscale", "directories", "jobs", "databases", "tunnels", "software", "backup_stores"} {
		if value, present := snapshot[section]; !present || value != nil {
			t.Fatalf("%s must be null while its module is off: %v", section, value)
		}
	}
	if snapshot["container"] == nil || snapshot["enabled"] != true {
		t.Fatal("the envelope and allocation are always published")
	}
	if _, err := os.Stat(files.HistoryFile()); !os.IsNotExist(err) {
		t.Fatal("history was recorded with resources and directories off")
	}
	var state counters
	readJSON(files.StateFile(), &state)
	if len(state.Processes) != 0 || state.CPUUsageUsec != nil || state.Virtualization != "lxc" {
		t.Fatalf("unexpected state for modules that are off: %+v", state)
	}
	// The environment is detected once per boot, not on every run.
	if collect(); len(commands) != 0 {
		t.Fatalf("an idle run started programs: %v", commands)
	}

	// Directory sizes still reach history without resource samples.
	cfg.Monitoring.Modules[config.ModuleDirectories] = true
	snapshot = collect()
	if strings.Join(commands, " ") != "du" || len(rows(snapshot["directories"])) != 1 || snapshot["resources"] != nil {
		t.Fatalf("only the directory scan should run: %v", commands)
	}
	history := historyLines(t, cfg)
	if len(history) != 1 || history[0]["cpu_percent"] != nil || history[0]["disk_percent"] != nil || history[0]["directory_bytes"].(map[string]any)["Data"] != float64(4096) {
		t.Fatalf("unexpected directory history: %v", history)
	}
	// Within the directory interval the size is reused, not measured again.
	if collect(); len(commands) != 0 {
		t.Fatalf("a fresh directory size was measured again: %v", commands)
	}

	// Turning a module back on starts from a clean first sample.
	cfg.Monitoring.Modules[config.ModuleResources], cfg.Monitoring.Modules[config.ModuleProcesses] = true, true
	snapshot = collect()
	if resources := snapshot["resources"].(map[string]any); resources["cpu_percent"] != nil || resources["disk_percent"] == nil {
		t.Fatalf("the first resource sample after a pause cannot have a CPU average: %v", resources)
	}
	if len(rows(snapshot["processes"].(map[string]any)["items"])) == 0 {
		t.Fatal("processes were not collected after being turned on")
	}
}

// The data directory should belong to the collector alone, but a link planted
// there must still never redirect a privileged write.
func TestWritesDoNotFollowPlantedLinks(t *testing.T) {
	dir := t.TempDir()
	victim := filepath.Join(dir, "victim")
	if err := os.WriteFile(victim, []byte("untouched"), 0600); err != nil {
		t.Fatal(err)
	}
	snapshot := filepath.Join(dir, "telemetry.json")
	if err := os.Symlink(victim, snapshot+".tmp"); err != nil {
		t.Fatal(err)
	}
	if err := atomicJSON(snapshot, row{"generation": 1}, 0640, false); err != nil {
		t.Fatal(err)
	}
	history := filepath.Join(dir, "history.ndjson")
	if err := os.Symlink(victim, history); err != nil {
		t.Fatal(err)
	}
	if appendHistory(history, row{"at": "2026-01-01T00:00:00Z"}) == nil {
		t.Fatal("history was appended through a symbolic link")
	}
	if body, _ := os.ReadFile(victim); string(body) != "untouched" {
		t.Fatalf("a planted link redirected a write: %q", body)
	}
	if info, err := os.Lstat(snapshot); err != nil || !info.Mode().IsRegular() {
		t.Fatal("snapshot was not written as a regular file")
	}
}

func TestSystemdUnitsAreReadInOneCallPerManager(t *testing.T) {
	block := func(state string) string {
		return "LoadState=loaded\nActiveState=" + state + "\nResult=success\n"
	}
	services := []Unit{{Name: "A", Unit: "a.service"}, {Name: "B", Unit: "b.service"}, {Name: "Bad", Unit: "--help.service"}}
	tasks := []Job{
		{Unit: Unit{Name: "Task", Unit: "task.service"}, Kind: "systemd", Timer: "task.timer"},
		{Unit: Unit{Name: "Again", Unit: "a.service"}, Kind: "systemd"},
		{Unit: Unit{Name: "Workflow"}, Kind: "github"},
	}
	var calls [][]string
	output := strings.Join([]string{block("active"), block("failed"), block("inactive"), block("active")}, "\n")
	s := sampler{query: func(_ context.Context, args []string, _ time.Duration, _ map[string]string) ([]byte, error) {
		calls = append(calls, args)
		return []byte(output), nil
	}}
	s.systemd = s.systemdUnits(context.Background(), services, tasks)
	want := []string{"/usr/bin/systemctl", "show", "a.service", "b.service", "task.service", "task.timer", "--property=" + properties}
	if len(calls) != 1 || strings.Join(calls[0], " ") != strings.Join(want, " ") {
		t.Fatalf("expected one batched call without duplicates or invalid names, got %v", calls)
	}
	result := s.services(context.Background(), services, nil)
	if result[0]["state"] != "active" || result[1]["state"] != "failed" || result[2]["state"] != "unknown" || result[2]["error"] == nil {
		t.Fatalf("blocks were not matched to units in order: %v", result)
	}
	if timer, err := s.systemdProperties(context.Background(), tasks[0].Unit, "task.timer"); err != nil || timer["ActiveState"] != "active" {
		t.Fatal("timer block not matched")
	}
	if len(calls) != 1 {
		t.Fatalf("batched units were queried again: %v", calls)
	}
	// Output that does not line up with the request is not trusted at all:
	// every unit is then queried on its own.
	calls, output = nil, block("active")
	s.systemd = s.systemdUnits(context.Background(), services, tasks)
	if len(s.systemd) != 0 {
		t.Fatal("mismatched output was used")
	}
	if result = s.services(context.Background(), services[:2], nil); len(calls) != 3 || result[1]["state"] != "active" {
		t.Fatalf("expected a fallback call per unit, got %d calls", len(calls))
	}
}
