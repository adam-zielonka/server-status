// Package config loads the single configuration file shared by the HTTP
// service and the collector.
//
// The file has three sections with different owners:
//
//   - server and collector are managed only in the root-owned file. They hold
//     credentials, the listener, storage locations and the registry of programs
//     the collector may execute.
//   - monitoring describes what is observed and holds the defaults of every
//     dashboard setting. The settings pages override single settings, which are
//     stored separately; they can only refer to registered programs by name.
package config

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Version is the configuration file format described in docs/configuration.md.
// Version 2 files (6.x) are still read: they differ only in how Tailscale is
// switched on and lack the settings added in 7.0.
const (
	Version         = 3
	previousVersion = 2
)

const (
	DefaultSessionTTLSeconds = 43200
	MinSessionTTLSeconds     = 300
	MaxSessionTTLSeconds     = 604800

	maxConfigBytes = 256 * 1024
)

type Config struct {
	Version    int        `json:"version"`
	Server     Server     `json:"server"`
	Collector  Collector  `json:"collector"`
	Monitoring Monitoring `json:"monitoring"`
}

type Server struct {
	Listen            string `json:"listen"`
	SessionTTLSeconds int    `json:"session_ttl_seconds,omitempty"`
	Secret            string `json:"secret"`
	Users             []User `json:"users"`
}

type User struct {
	Name     string `json:"name"`
	Password string `json:"password"`
}

// Collector holds deployment facts that must match the installed units. An
// empty DataDir means the collector is not installed: the API then serves host
// metrics and port checks only.
type Collector struct {
	DataDir               string `json:"data_dir,omitempty"`
	SampleIntervalSeconds int    `json:"sample_interval_seconds,omitempty"`
	GitHubConfigDir       string `json:"github_config_dir,omitempty"`
	// Commands maps a symbolic name to a trusted absolute executable. Entries
	// replace or extend DefaultCommands; software checks refer to them by name.
	Commands map[string]string `json:"commands,omitempty"`
}

type Monitoring struct {
	Modules          Modules   `json:"modules"`
	Alerts           Alerts    `json:"alerts"`
	Ports            Ports     `json:"ports"`
	Intervals        Intervals `json:"intervals"`
	CPUCapacityCores *float64  `json:"cpu_capacity_cores"`
	// Tailscale is the version 2 switch. It is accepted only in version 2
	// files and becomes modules.tailscale when read.
	Tailscale   *bool       `json:"tailscale,omitempty"`
	Services    []Unit      `json:"services"`
	Directories []Directory `json:"directories"`
	Tasks       []Job       `json:"tasks"`
	Databases   []Database  `json:"databases"`
	Tunnels     []Tunnel    `json:"tunnels"`
	// DiscoverTunnels adds running cloudflared connectors with a loopback
	// --metrics listener to the configured tunnels.
	DiscoverTunnels bool          `json:"discover_tunnels"`
	BackupStores    []BackupStore `json:"backup_stores"`
	Software        Software      `json:"software"`
}

// Module identifiers. A module is one part of the dashboard that can be turned
// off: the collector then skips it, the API stops serving it and every
// dashboard hides it.
const (
	ModuleResources    = "resources"
	ModuleServices     = "services"
	ModulePorts        = "ports"
	ModuleProcesses    = "processes"
	ModuleFilesystems  = "filesystems"
	ModuleDirectories  = "directories"
	ModuleDatabases    = "databases"
	ModuleBackupStores = "backup_stores"
	ModuleNetwork      = "network"
	ModuleTailscale    = "tailscale"
	ModuleTunnels      = "tunnels"
	ModuleSystem       = "system"
	ModuleTasks        = "tasks"
	ModuleSoftware     = "software"
)

// ModuleIDs lists every module in the order the dashboard presents them.
var ModuleIDs = []string{
	ModuleResources, ModuleServices, ModulePorts, ModuleProcesses, ModuleFilesystems,
	ModuleDirectories, ModuleDatabases, ModuleBackupStores, ModuleNetwork, ModuleTailscale,
	ModuleTunnels, ModuleSystem, ModuleTasks, ModuleSoftware,
}

// Modules maps each module identifier to whether it is turned on.
type Modules map[string]bool

// On reports whether any of the named modules is turned on.
func (m Modules) On(ids ...string) bool {
	for _, id := range ids {
		if m[id] {
			return true
		}
	}
	return false
}

// defaultModule is the built-in state of a module. Everything is shown until
// it is turned off, except Tailscale: it runs a program that may be absent.
func defaultModule(id string) bool { return id != ModuleTailscale }

// Alerts decide when a reading is reported as an issue on the dashboard.
type Alerts struct {
	CPUPercent       int  `json:"cpu_percent"`
	MemoryPercent    int  `json:"memory_percent"`
	DiskPercent      int  `json:"disk_percent"`
	SoftwareUpdates  bool `json:"software_updates"`
	TailscaleKeyDays int  `json:"tailscale_key_days"`
}

// DefaultMonitoring returns the built-in value of every setting. Files and
// saved settings are decoded over it, so an absent field keeps its default.
func DefaultMonitoring() Monitoring {
	m := Monitoring{
		Alerts:    Alerts{CPUPercent: 85, MemoryPercent: 90, DiskPercent: 85, SoftwareUpdates: true, TailscaleKeyDays: 14},
		Intervals: Intervals{DirectoriesSeconds: 900, RemoteSeconds: 300, SoftwareSeconds: 21600},
	}
	m.normalize()
	return m
}

// Ports are TCP connection checks made by the HTTP service on request.
type Ports struct {
	Hosts    []string      `json:"hosts"`
	Services []PortService `json:"services"`
}

type PortService struct {
	Name string `json:"name"`
	Port int    `json:"port"`
}

// Intervals bound how often slower sources are refreshed. Fast local sources
// are read on every collector run.
type Intervals struct {
	DirectoriesSeconds int `json:"directories_seconds"`
	RemoteSeconds      int `json:"remote_seconds"`
	SoftwareSeconds    int `json:"software_seconds"`
}

type Unit struct {
	Name string `json:"name"`
	Unit string `json:"unit,omitempty"`
	User string `json:"user,omitempty"`
}

type Directory struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

type Job struct {
	Unit
	Kind          string `json:"kind"`
	Category      string `json:"category,omitempty"`
	Timer         string `json:"timer,omitempty"`
	Repository    string `json:"repository,omitempty"`
	Workflow      string `json:"workflow,omitempty"`
	MaxAgeSeconds int    `json:"max_age_seconds"`
}

type Database struct {
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Service     string `json:"service,omitempty"`
	ServiceFile string `json:"service_file,omitempty"`
	ConfigFile  string `json:"config_file,omitempty"`
	LimitBytes  int64  `json:"limit_bytes"`
}

type Tunnel struct {
	Name                string   `json:"name"`
	Hostnames           []string `json:"hostnames"`
	MetricsPort         int      `json:"metrics_port"`
	ExpectedConnections int      `json:"expected_connections"`
}

// BackupStore reads sanitized measurements from a separate backup checker.
// The collector never receives remote credentials or runs backup operations.
type BackupStore struct {
	Name          string `json:"name"`
	StatusFile    string `json:"status_file"`
	MaxAgeSeconds int    `json:"max_age_seconds"`
}

type Software struct {
	APT   bool           `json:"apt"`
	Tools []SoftwareTool `json:"tools"`
}

type SoftwareTool struct {
	Name           string `json:"name"`
	Kind           string `json:"kind"`
	Command        string `json:"command,omitempty"`
	Package        string `json:"package,omitempty"`
	Repository     string `json:"repository,omitempty"`
	Channel        string `json:"channel,omitempty"`
	VersionCommand string `json:"version_command,omitempty"`
}

// Enabled reports whether any software check is configured.
func (s Software) Enabled() bool { return s.APT || len(s.Tools) > 0 }

// DefaultCommands are explicit rather than searched through the privileged
// process's PATH. The file's collector.commands may override or extend them.
var DefaultCommands = map[string]string{
	"systemctl": "/usr/bin/systemctl", "runuser": "/usr/sbin/runuser",
	"du": "/usr/bin/du", "gh": "/usr/bin/gh", "psql": "/usr/bin/psql",
	"tailscale": "/usr/bin/tailscale", "systemd-detect-virt": "/usr/bin/systemd-detect-virt",
	"apt": "/usr/bin/apt", "apt-cache": "/usr/bin/apt-cache",
	"dpkg": "/usr/bin/dpkg", "dpkg-query": "/usr/bin/dpkg-query",
}

// CommandRegistry returns the effective name-to-executable map.
func (c Collector) CommandRegistry() map[string]string {
	registry := make(map[string]string, len(DefaultCommands)+len(c.Commands))
	for name, path := range DefaultCommands {
		registry[name] = path
	}
	for name, path := range c.Commands {
		registry[name] = path
	}
	return registry
}

// Enabled reports whether a collector data directory is configured.
func (c Collector) Enabled() bool { return c.DataDir != "" }

func (c Collector) SnapshotFile() string { return filepath.Join(c.DataDir, "telemetry.json") }
func (c Collector) HistoryFile() string  { return filepath.Join(c.DataDir, "history.ndjson") }
func (c Collector) StateFile() string    { return filepath.Join(c.DataDir, "state.json") }
func (c Collector) LockFile() string     { return filepath.Join(c.DataDir, "collector.lock") }

// PanelFile holds the settings changed on the dashboard. It is written by the
// unprivileged HTTP service and only read by the collector, which treats it as
// untrusted input.
func (c Collector) PanelFile() string {
	return filepath.Join(c.DataDir, "panel", "settings.json")
}

// LegacyPanelFile is the 6.x file that replaced the whole monitoring section.
// It is read until settings are first saved by 7.0 and never modified, so a
// return to 6.x finds it as it was.
func (c Collector) LegacyPanelFile() string {
	return filepath.Join(c.DataDir, "panel", "monitoring.json")
}

// Load reads and validates a configuration file. Errors name fields but never
// repeat supplied values, since the file holds credentials.
func Load(path string) (*Config, error) {
	if path == "" {
		path = "config.json"
	}
	body, err := readRegular(path, false)
	if err != nil {
		return nil, errors.New("configuration file could not be read")
	}
	cfg := &Config{Monitoring: DefaultMonitoring()}
	if err := decodeStrict(body, cfg); err != nil {
		if legacyShape(body) {
			return nil, errors.New("configuration uses the 5.x format; convert it with: server-status config migrate")
		}
		return nil, fmt.Errorf("invalid configuration: %w", err)
	}
	if cfg.Version != Version && cfg.Version != previousVersion {
		return nil, fmt.Errorf("invalid configuration: version must be %d", Version)
	}
	if cfg.Version == Version && cfg.Monitoring.Tailscale != nil {
		return nil, errors.New("invalid configuration: monitoring.tailscale: use monitoring.modules.tailscale in version 3")
	}
	cfg.Version = Version
	cfg.normalize()
	if problems := cfg.Validate(); len(problems) > 0 {
		return nil, fmt.Errorf("invalid configuration: %s", summarize(problems))
	}
	return cfg, nil
}

func summarize(problems []string) string {
	const shown = 5
	if len(problems) > shown {
		return fmt.Sprintf("%s; and %d more", strings.Join(problems[:shown], "; "), len(problems)-shown)
	}
	return strings.Join(problems, "; ")
}

// readRegular bounds input and refuses devices and pipes. Untrusted files are
// additionally opened without following a final symbolic link.
func readRegular(path string, untrusted bool) ([]byte, error) {
	f, err := openFile(path, untrusted)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	body, err := io.ReadAll(io.LimitReader(f, maxConfigBytes+1))
	if err != nil || len(body) > maxConfigBytes {
		return nil, errors.New("file is unreadable or too large")
	}
	return body, nil
}

// decodeStrict rejects what encoding/json silently tolerates: unknown,
// duplicate and case-variant keys, and trailing data.
func decodeStrict(body []byte, target any) error {
	if !strictJSON(body) {
		return errors.New("expected one JSON object with unique lowercase field names")
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		var mismatch *json.UnmarshalTypeError
		// Map keys are supplied by the file; only schema field names are echoed.
		if errors.As(err, &mismatch) && mismatch.Field != "" && !strings.HasPrefix(mismatch.Field, "collector.commands") {
			return fmt.Errorf("%s: wrong value type", mismatch.Field)
		}
		return errors.New("unknown field or wrong value type")
	}
	return nil
}

func (c *Config) normalize() {
	if c.Server.SessionTTLSeconds == 0 {
		c.Server.SessionTTLSeconds = DefaultSessionTTLSeconds
	}
	if c.Collector.SampleIntervalSeconds == 0 {
		c.Collector.SampleIntervalSeconds = 60
	}
	c.Monitoring.normalize()
}

// normalize fills defaults so the file, the panel and the collector all see
// the same explicit values.
func (m *Monitoring) normalize() {
	modules := make(Modules, len(ModuleIDs))
	for id, on := range m.Modules {
		modules[id] = on
	}
	for _, id := range ModuleIDs {
		if _, set := modules[id]; !set {
			modules[id] = defaultModule(id)
		}
	}
	if m.Tailscale != nil {
		modules[ModuleTailscale], m.Tailscale = *m.Tailscale, nil
	}
	m.Modules = modules
	if m.Intervals.DirectoriesSeconds == 0 {
		m.Intervals.DirectoriesSeconds = 900
	}
	if m.Intervals.RemoteSeconds == 0 {
		m.Intervals.RemoteSeconds = 300
	}
	if m.Intervals.SoftwareSeconds == 0 {
		m.Intervals.SoftwareSeconds = 21600
	}
	m.Ports.Hosts = present(m.Ports.Hosts)
	m.Ports.Services = present(m.Ports.Services)
	m.Services = present(m.Services)
	m.Directories = present(m.Directories)
	m.Tasks = present(m.Tasks)
	m.Databases = present(m.Databases)
	m.Tunnels = present(m.Tunnels)
	m.BackupStores = present(m.BackupStores)
	m.Software.Tools = present(m.Software.Tools)
	for i := range m.Tasks {
		if m.Tasks[i].Category == "" {
			m.Tasks[i].Category = "maintenance"
		}
		if m.Tasks[i].MaxAgeSeconds == 0 {
			m.Tasks[i].MaxAgeSeconds = 86400
		}
	}
	for i := range m.Databases {
		if m.Databases[i].Kind == "" {
			m.Databases[i].Kind = "postgres"
		}
	}
	for i := range m.Tunnels {
		m.Tunnels[i].Hostnames = present(m.Tunnels[i].Hostnames)
		if m.Tunnels[i].ExpectedConnections == 0 {
			m.Tunnels[i].ExpectedConnections = 4
		}
	}
}

// present keeps empty lists as [] in JSON, which the panel edits in place.
func present[T any](items []T) []T {
	if items == nil {
		return []T{}
	}
	return items
}

// Clone returns a deep copy, so callers may hold it across later saves.
func (m Monitoring) Clone() Monitoring {
	next := m
	next.Modules = make(Modules, len(m.Modules))
	for id, on := range m.Modules {
		next.Modules[id] = on
	}
	if m.CPUCapacityCores != nil {
		capacity := *m.CPUCapacityCores
		next.CPUCapacityCores = &capacity
	}
	next.Ports.Hosts = slices.Clone(m.Ports.Hosts)
	next.Ports.Services = slices.Clone(m.Ports.Services)
	next.Services = slices.Clone(m.Services)
	next.Directories = slices.Clone(m.Directories)
	next.Tasks = slices.Clone(m.Tasks)
	next.Databases = slices.Clone(m.Databases)
	next.BackupStores = slices.Clone(m.BackupStores)
	next.Software.Tools = slices.Clone(m.Software.Tools)
	next.Tunnels = slices.Clone(m.Tunnels)
	for i := range next.Tunnels {
		next.Tunnels[i].Hostnames = slices.Clone(next.Tunnels[i].Hostnames)
	}
	return next
}

func (s Server) FindUser(name string) (User, error) {
	for _, user := range s.Users {
		if user.Name == name {
			return user, nil
		}
	}
	return User{}, errors.New("user not found")
}

func (s Server) CheckPassword(name, password string) error {
	user, err := s.FindUser(name)
	if err != nil || password == "" {
		return errors.New("invalid credentials")
	}
	// Compare fixed-size digests so password length does not affect comparison.
	expected, supplied := sha256.Sum256([]byte(user.Password)), sha256.Sum256([]byte(password))
	if subtle.ConstantTimeCompare(expected[:], supplied[:]) != 1 {
		return errors.New("invalid credentials")
	}
	return nil
}

// legacyShape recognizes 5.x API or collector files to give a useful hint.
func legacyShape(body []byte) bool {
	var keys map[string]json.RawMessage
	if json.Unmarshal(body, &keys) != nil {
		return false
	}
	for _, key := range []string{"auth", "snapshot_file", "telemetry_file"} {
		if _, ok := keys[key]; ok {
			return true
		}
	}
	return false
}

func openFile(path string, untrusted bool) (*os.File, error) {
	if untrusted {
		return openNoFollow(path)
	}
	return os.Open(path)
}
