package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Migrate converts an older configuration into the current format: either a
// version 2 file (6.x), or the two 5.x files (API configuration and,
// optionally, the collector configuration). It returns notes about manual
// follow-up steps. The result is validated like any other file.
func Migrate(apiPath, collectorPath string) (*Config, []string, error) {
	if body, err := os.ReadFile(apiPath); err == nil && !legacyShape(body) && collectorPath == "" {
		cfg, err := Load(apiPath)
		if err != nil {
			return nil, nil, err
		}
		return cfg, []string{
			"Version 2 files keep working unchanged; replacing the file is optional.",
			"Settings changed on the dashboard are stored separately and are not part of this file.",
		}, nil
	}
	var api struct {
		Listen struct {
			Host string `json:"host"`
			Port int    `json:"port"`
		} `json:"listen"`
		Auth struct {
			Users []struct {
				Name string `json:"name"`
				Pass string `json:"pass"`
			} `json:"users"`
			Secret            string `json:"secret"`
			SessionTTLSeconds int    `json:"session_ttl_seconds"`
		} `json:"auth"`
		Services []struct {
			Name string `json:"name"`
			Port string `json:"port"`
		} `json:"services"`
		Hosts         []string `json:"hosts"`
		TelemetryFile string   `json:"telemetry_file"`
	}
	if err := readLegacy(apiPath, &api); err != nil {
		return nil, nil, errors.New("5.x API configuration could not be read as JSON")
	}
	cfg := &Config{Version: Version, Monitoring: DefaultMonitoring()}
	var notes []string
	cfg.Server.Listen = net.JoinHostPort(api.Listen.Host, strconv.Itoa(api.Listen.Port))
	cfg.Server.Secret = api.Auth.Secret
	cfg.Server.SessionTTLSeconds = api.Auth.SessionTTLSeconds
	for _, user := range api.Auth.Users {
		cfg.Server.Users = append(cfg.Server.Users, User{Name: user.Name, Password: user.Pass})
	}
	cfg.Monitoring.Ports.Hosts = api.Hosts
	for _, service := range api.Services {
		port, _ := strconv.Atoi(service.Port)
		cfg.Monitoring.Ports.Services = append(cfg.Monitoring.Ports.Services, PortService{Name: service.Name, Port: port})
	}
	snapshot := api.TelemetryFile

	if collectorPath != "" {
		var old struct {
			SnapshotFile      string            `json:"snapshot_file"`
			SampleInterval    int               `json:"sample_interval_seconds"`
			DirectoryInterval int               `json:"directory_interval_seconds"`
			GitHubInterval    int               `json:"github_interval_seconds"`
			CPUCapacityCores  *float64          `json:"cpu_capacity_cores"`
			Tailscale         bool              `json:"tailscale"`
			Units             []Unit            `json:"units"`
			Directories       []Directory       `json:"directories"`
			Commands          map[string]string `json:"commands"`
			GitHubConfigDir   string            `json:"github_config_dir"`
			Jobs              []struct {
				Unit
				Kind       string `json:"kind"`
				Category   string `json:"category"`
				Timer      string `json:"timer"`
				Repository string `json:"repository"`
				Workflow   string `json:"workflow"`
				MaxAge     int    `json:"max_age_seconds"`
			} `json:"jobs"`
			Databases []struct {
				Name            string `json:"name"`
				Kind            string `json:"kind"`
				Service         string `json:"service"`
				ServiceFile     string `json:"service_file"`
				MySQLConfigFile string `json:"mysql_config_file"`
				LimitBytes      int64  `json:"limit_bytes"`
			} `json:"databases"`
			Tunnels []struct {
				Name        string   `json:"name"`
				Hostnames   []string `json:"hostnames"`
				MetricsPort int      `json:"metrics_port"`
				Expected    int      `json:"expected_connections"`
			} `json:"tunnels"`
			BackupStores []BackupStore `json:"backup_stores"`
			Software     *struct {
				Interval int  `json:"interval_seconds"`
				APT      bool `json:"apt"`
				Tools    []struct {
					SoftwareTool
					Executable string `json:"executable"`
				} `json:"tools"`
			} `json:"software"`
		}
		if err := readLegacy(collectorPath, &old); err != nil {
			return nil, nil, errors.New("5.x collector configuration could not be read as JSON")
		}
		if old.SnapshotFile != "" {
			if snapshot != "" && filepath.Clean(snapshot) != filepath.Clean(old.SnapshotFile) {
				notes = append(notes, "The API telemetry_file and the collector snapshot_file differed; the collector's directory is used.")
			}
			snapshot = old.SnapshotFile
		}
		cfg.Collector.SampleIntervalSeconds = old.SampleInterval
		cfg.Collector.GitHubConfigDir = old.GitHubConfigDir
		cfg.Collector.Commands = old.Commands
		m := &cfg.Monitoring
		m.Intervals = Intervals{DirectoriesSeconds: old.DirectoryInterval, RemoteSeconds: old.GitHubInterval}
		m.CPUCapacityCores, m.Modules[ModuleTailscale] = old.CPUCapacityCores, old.Tailscale
		m.Services, m.Directories, m.BackupStores = old.Units, old.Directories, old.BackupStores
		for _, job := range old.Jobs {
			m.Tasks = append(m.Tasks, Job{Unit: job.Unit, Kind: job.Kind, Category: job.Category, Timer: job.Timer,
				Repository: job.Repository, Workflow: job.Workflow, MaxAgeSeconds: job.MaxAge})
		}
		for _, db := range old.Databases {
			m.Databases = append(m.Databases, Database{Name: db.Name, Kind: db.Kind, Service: db.Service,
				ServiceFile: db.ServiceFile, ConfigFile: db.MySQLConfigFile, LimitBytes: db.LimitBytes})
		}
		for _, tunnel := range old.Tunnels {
			m.Tunnels = append(m.Tunnels, Tunnel{Name: tunnel.Name, Hostnames: tunnel.Hostnames,
				MetricsPort: tunnel.MetricsPort, ExpectedConnections: tunnel.Expected})
		}
		if old.Software != nil {
			m.Intervals.SoftwareSeconds = old.Software.Interval
			m.Software.APT = old.Software.APT
			for _, tool := range old.Software.Tools {
				next := tool.SoftwareTool
				if tool.Kind != "apt" {
					next.Command = cfg.Collector.register(tool.Executable)
				}
				m.Software.Tools = append(m.Software.Tools, next)
			}
			if len(old.Software.Tools) > 0 {
				notes = append(notes, "Software tool executables moved to collector.commands; tools now refer to them by name.")
			}
		}
	}

	if snapshot != "" {
		cfg.Collector.DataDir = filepath.Dir(snapshot)
		if filepath.Base(snapshot) != "telemetry.json" {
			notes = append(notes, fmt.Sprintf("Rename the snapshot to %s; 6.0 uses fixed file names inside data_dir.", cfg.Collector.SnapshotFile()))
		}
		notes = append(notes,
			"The separate collector state file is no longer used and can be removed after the first 6.0 collection.",
			"Resource history is imported from the existing snapshot on the first 6.0 collection.")
	}
	cfg.normalize()
	if problems := cfg.Validate(); len(problems) > 0 {
		return nil, nil, fmt.Errorf("the 5.x configuration cannot be converted automatically: %s", summarize(problems))
	}
	return cfg, notes, nil
}

func readLegacy(path string, target any) error {
	body, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(body, target)
}

// register returns the registry name for an executable, adding an entry when
// no existing name already resolves to that path.
func (c *Collector) register(executable string) string {
	registry := c.CommandRegistry()
	base := strings.ToLower(filepath.Base(executable))
	name := strings.Trim(strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '.' || r == '_' || r == '-' {
			return r
		}
		return '-'
	}, base), "-._")
	if name == "" {
		name = "tool"
	}
	if len(name) > 36 {
		name = name[:36]
	}
	for candidate, suffix := name, 2; ; candidate, suffix = fmt.Sprintf("%s-%d", name, suffix), suffix+1 {
		switch registry[candidate] {
		case executable:
			return candidate
		case "":
			if c.Commands == nil {
				c.Commands = map[string]string{}
			}
			c.Commands[candidate] = executable
			return candidate
		}
	}
}
