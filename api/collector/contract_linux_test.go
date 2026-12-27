package collector

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"status/config"
)

func allModules(on bool) config.Modules {
	modules := config.Modules{}
	for _, id := range config.ModuleIDs {
		modules[id] = on
	}
	return modules
}

// Export only synthetic inputs assembled through real collector producers.
// CI passes these to the frontend validator without collecting from its host.
func TestFrontendContractFixtures(t *testing.T) {
	now := time.Date(2026, 11, 5, 12, 0, 0, 0, time.UTC)
	export := func(name string, value any) {
		t.Helper()
		body, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if dir := os.Getenv("SERVER_STATUS_CONTRACT_DIR"); dir != "" {
			if err := os.WriteFile(filepath.Join(dir, name+".json"), body, 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, unavailable := range []bool{false, true} {
		name := "telemetry-available"
		if unavailable {
			name = "telemetry-unavailable"
		}
		t.Run(name, func(t *testing.T) {
			s := sampler{commands: registry(map[string]string{"example": "/example/cli"}), query: func(_ context.Context, args []string, _ time.Duration, _ map[string]string) ([]byte, error) {
				if unavailable {
					return nil, errQuery
				}
				switch args[0] {
				case "/usr/bin/psql":
					return []byte(`{"bytes":1000,"connections":1,"tls":true}`), nil
				case "/usr/bin/du":
					return []byte("2048\t/example\n"), nil
				case "/usr/bin/gh":
					return []byte(`[{"status":"completed","conclusion":"success","createdAt":"2026-11-05T11:00:00Z","updatedAt":"2026-11-05T11:01:00Z","url":"https://github.com/example/project/actions/runs/1"}]`), nil
				case "/usr/bin/systemctl":
					return []byte("LoadState=loaded\nActiveState=inactive\nResult=success\nExecMainStatus=0\nExecMainStartTimestamp=Thu 2026-11-05 11:00:00 UTC\nExecMainExitTimestamp=Thu 2026-11-05 11:01:00 UTC\n"), nil
				case "/usr/bin/tailscale":
					if args[1] == "serve" {
						return []byte(`{"Web":{},"AllowFunnel":{}}`), nil
					}
					return []byte(`{"BackendState":"Running","TailscaleIPs":["100.64.0.10"],"Self":{"Online":true,"HostName":"example","DNSName":"example.test."}}`), nil
				}
				return nil, errQuery
			}}
			ctx := context.Background()
			backup := filepath.Join(t.TempDir(), "backup.json")
			if err := os.WriteFile(backup, []byte(`{"status":"healthy","checked_at":"2026-11-05T12:00:00Z","bytes":1000,"limit_bytes":10000,"latest_backup_bytes":100,"last_success_at":"2026-11-05T11:00:00Z"}`), 0600); err != nil {
				t.Fatal(err)
			}
			if unavailable {
				backup += ".missing"
			}
			processes := map[int]process{10: {Name: "example", Executable: "example", Start: 1, Ticks: 10, RSS: 1024}}
			// The first run has no earlier counters: CPU readings are unknown.
			earlier, elapsed := baseline(processes), 60.0
			var configError any
			if unavailable {
				earlier, elapsed, configError = nil, 0, "Saved settings are no longer valid for this server"
			}
			export(name, row{
				"schema_version": 3, "enabled": true, "collected_at": iso(now), "sample_interval_seconds": 60, "config_error": configError,
				"modules":       allModules(true),
				"resources":     row{"at": iso(now), "cpu_percent": nil, "memory_percent": nil, "disk_percent": 10.0, "cpu_capacity_cores": 2},
				"services":      s.services(ctx, []Unit{{Name: "Example", Unit: "example.service"}}, nil),
				"processes":     topProcesses(earlier, processes, elapsed, 100),
				"container":     row{"virtualization": "example", "cpu_count": 2, "cpuset": "0-1", "cpu_quota_cores": nil, "effective_cpu_cores": 2, "memory_limit_bytes": nil, "visible_memory_bytes": 10000, "memory_current_bytes": nil, "memory_working_set_bytes": nil, "container_uptime_seconds": 100, "host_uptime_seconds": 100, "limit_scope": "synthetic"},
				"tailscale":     s.tailscale(ctx),
				"directories":   s.directories(ctx, []Directory{{Name: "Example", Path: "/example"}}, nil, now, 900),
				"jobs":          []row{s.systemdJob(ctx, Job{Unit: Unit{Name: "Example system task", Unit: "example.service"}, Kind: "systemd", Category: "maintenance", MaxAgeSeconds: 86400}, nil), s.githubJob(ctx, Job{Unit: Unit{Name: "Example workflow"}, Kind: "github", Category: "backup", MaxAgeSeconds: 86400, Repository: "example/project", Workflow: "example.yml"}, nil, now, 300)},
				"databases":     s.databases(ctx, []Database{{Name: "Example database", Kind: "postgres", Service: "example", ServiceFile: "/private/example", LimitBytes: 10000}}, nil, now, 300),
				"backup_stores": collectBackupStores([]BackupStore{{Name: "Example store", StatusFile: backup, MaxAgeSeconds: 300}}, now),
				"tunnels":       []row{},
				"software":      s.software(ctx, Software{Tools: []SoftwareTool{{Name: "Example CLI", Kind: "npm", Package: "@example/cli", Command: "example"}}}, 21600, nil, now),
			})
		})
	}
	// Every optional module off: only the envelope and the allocation remain.
	export("telemetry-modules-off", row{
		"schema_version": 3, "enabled": true, "collected_at": iso(now), "sample_interval_seconds": 60, "config_error": nil,
		"modules":   allModules(false),
		"container": row{"virtualization": "example", "cpu_count": 2, "cpuset": "0-1", "cpu_quota_cores": nil, "effective_cpu_cores": 2, "memory_limit_bytes": nil, "visible_memory_bytes": 10000, "memory_current_bytes": nil, "memory_working_set_bytes": nil, "container_uptime_seconds": 100, "host_uptime_seconds": 100, "limit_scope": "synthetic"},
		"resources": nil, "services": nil, "processes": nil, "tailscale": nil, "directories": nil, "jobs": nil,
		"databases": nil, "tunnels": nil, "software": nil, "backup_stores": nil,
	})
	// History as the API serves it: the lines the collector wrote, as an array.
	path := filepath.Join(t.TempDir(), "history.ndjson")
	scanned := row{"at": iso(now.Add(-time.Minute)), "cpu_percent": 12.5, "cpu_capacity_cores": 2, "memory_percent": 30.0, "disk_percent": 10.0, "memory_bytes": 3000, "disk_used_bytes": 1000, "directory_bytes": row{"Example": 2048}}
	if err := compactHistory(path, scanned, nil, 0, 2, now.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	if err := appendHistory(path, row{"at": iso(now), "cpu_percent": nil, "cpu_capacity_cores": 2, "memory_percent": nil, "disk_percent": 10.0, "memory_bytes": nil, "disk_used_bytes": 1000}); err != nil {
		t.Fatal(err)
	}
	// With resources off a line carries directory sizes only.
	if err := appendHistory(path, row{"at": iso(now.Add(time.Minute)), "cpu_percent": nil, "cpu_capacity_cores": 2, "memory_percent": nil, "disk_percent": nil, "directory_bytes": row{"Example": 4096}}); err != nil {
		t.Fatal(err)
	}
	history, err := readHistory(path)
	if err != nil || len(history) != 3 {
		t.Fatalf("history fixture: %v %v", history, err)
	}
	export("history", history)
}
