package config

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// panelFile is the on-disk form of settings saved from the dashboard. It can
// hold only the monitoring section; strict decoding rejects anything else.
type panelFile struct {
	Version    int        `json:"version"`
	Monitoring Monitoring `json:"monitoring"`
}

// MaxPanelBytes bounds a settings request body.
const MaxPanelBytes = maxConfigBytes

// ParseMonitoring strictly decodes a settings request: {"monitoring": {...}}.
// Any other section is rejected, so a request can never reach server or
// collector settings.
func ParseMonitoring(body []byte) (Monitoring, error) {
	var request struct {
		Monitoring *Monitoring `json:"monitoring"`
	}
	if err := decodeStrict(body, &request); err != nil {
		return Monitoring{}, err
	}
	if request.Monitoring == nil {
		return Monitoring{}, errors.New("monitoring: is required")
	}
	return *request.Monitoring, nil
}

// Effective is the monitoring configuration in force and where it came from.
type Effective struct {
	Monitoring Monitoring
	// Source is "panel" when saved panel settings replace the file's section.
	Source    string
	UpdatedAt time.Time
	// Error is set when panel settings exist but were rejected; the file's
	// monitoring section is then used.
	Error string
}

// EffectiveMonitoring resolves the file's monitoring section against panel
// settings. The collector calls it on every run and the HTTP service whenever
// the panel file changes. The panel file is untrusted input.
func (c *Config) EffectiveMonitoring() Effective {
	file := Effective{Monitoring: c.Monitoring.Clone(), Source: "file"}
	if !c.Collector.Enabled() {
		return file
	}
	path := c.Collector.PanelFile()
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return file
	}
	body, err := readRegular(path, true)
	if err != nil {
		file.Error = "Saved panel settings could not be read"
		return file
	}
	var saved panelFile
	if decodeStrict(body, &saved) != nil || saved.Version != Version {
		file.Error = "Saved panel settings have an unsupported format"
		return file
	}
	saved.Monitoring.normalize()
	if len(ValidateMonitoring(&saved.Monitoring, c.Collector.CommandRegistry())) > 0 {
		file.Error = "Saved panel settings are no longer valid for this server"
		return file
	}
	return Effective{Monitoring: saved.Monitoring, Source: "panel", UpdatedAt: info.ModTime()}
}

// Store gives the HTTP service the current configuration and applies panel
// changes. The root-owned file is read once at startup and never written.
type Store struct {
	base *Config

	mu       sync.Mutex
	current  Effective
	stamp    fileStamp
	editable bool
}

type fileStamp struct {
	exists  bool
	size    int64
	modTime time.Time
}

func stampOf(path string) fileStamp {
	info, err := os.Lstat(path)
	if err != nil {
		return fileStamp{}
	}
	return fileStamp{exists: true, size: info.Size(), modTime: info.ModTime()}
}

func NewStore(base *Config) *Store {
	s := &Store{base: base}
	if base.Collector.Enabled() {
		s.editable = writableDir(filepath.Dir(base.Collector.PanelFile()))
	}
	s.reload()
	return s
}

// writableDir creates the panel directory when the service user may do so and
// verifies that settings can actually be saved there. It never creates the
// data directory itself, which must belong to the collector's account.
func writableDir(dir string) bool {
	if err := os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return false
	}
	probe, err := os.CreateTemp(dir, ".probe-*")
	if err != nil {
		return false
	}
	probe.Close()
	return os.Remove(probe.Name()) == nil
}

func (s *Store) reload() {
	if s.base.Collector.Enabled() {
		s.stamp = stampOf(s.base.Collector.PanelFile())
	}
	s.current = s.base.EffectiveMonitoring()
}

func (s *Store) Server() Server       { return s.base.Server }
func (s *Store) Collector() Collector { return s.base.Collector }
func (s *Store) Editable() bool       { return s.editable }

// Effective returns the settings in force, noticing panel files changed or
// removed outside this process (for example by an administrator).
func (s *Store) Effective() Effective {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.base.Collector.Enabled() && stampOf(s.base.Collector.PanelFile()) != s.stamp {
		s.reload()
	}
	current := s.current
	current.Monitoring = current.Monitoring.Clone()
	return current
}

var ErrNotEditable = errors.New("panel settings are not enabled on this server")

// Save validates and persists panel settings. It returns field problems for
// invalid input; nothing is written unless the whole section is valid.
func (s *Store) Save(monitoring Monitoring) (problems []string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.editable {
		return nil, ErrNotEditable
	}
	monitoring.normalize()
	if problems := ValidateMonitoring(&monitoring, s.base.Collector.CommandRegistry()); len(problems) > 0 {
		return problems, nil
	}
	body, err := json.MarshalIndent(panelFile{Version: Version, Monitoring: monitoring}, "", "  ")
	if err != nil {
		return nil, err
	}
	path := s.base.Collector.PanelFile()
	// One writer under the mutex, so a fixed temporary name cannot collide and
	// an interrupted save leaves at most this one file behind.
	temporary := path + ".tmp"
	if err := os.WriteFile(temporary, append(body, '\n'), 0600); err != nil {
		return nil, err
	}
	if err := os.Rename(temporary, path); err != nil {
		os.Remove(temporary)
		return nil, err
	}
	s.reload()
	return nil, nil
}

// Reset discards panel settings; the file's monitoring section applies again.
func (s *Store) Reset() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.editable {
		return ErrNotEditable
	}
	if err := os.Remove(s.base.Collector.PanelFile()); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	s.reload()
	return nil
}
