package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// MaxPanelBytes bounds a settings request body.
const MaxPanelBytes = maxConfigBytes

// A setting is one value of the monitoring section, addressed by its path
// below "monitoring". The dashboard changes settings one at a time; only those
// that differ from the configuration file are stored.
var settingKeys = func() []string {
	keys := []string{
		"alerts.cpu_percent", "alerts.memory_percent", "alerts.disk_percent",
		"alerts.software_updates", "alerts.tailscale_key_days",
		"intervals.directories_seconds", "intervals.remote_seconds", "intervals.software_seconds",
		"cpu_capacity_cores", "ports.hosts", "ports.services", "services", "directories", "tasks",
		"databases", "tunnels", "discover_tunnels", "backup_stores", "software.apt", "software.tools",
	}
	for _, id := range ModuleIDs {
		keys = append(keys, "modules."+id)
	}
	sort.Strings(keys)
	return keys
}()

// SettingKeys returns every path a settings request may name.
func SettingKeys() []string { return slices.Clone(settingKeys) }

// Patch is a settings request: values to set and settings to return to the
// configuration file's value.
type Patch struct {
	Set   map[string]json.RawMessage `json:"set"`
	Reset []string                   `json:"reset"`
}

// ParsePatch strictly decodes a settings request. Only known settings can be
// named, so a request can never reach server or collector configuration.
func ParsePatch(body []byte) (Patch, error) {
	var patch Patch
	if err := decodeStrict(body, &patch); err != nil {
		return Patch{}, err
	}
	if len(patch.Set)+len(patch.Reset) == 0 {
		return Patch{}, errors.New("set or reset is required")
	}
	if len(patch.Set)+len(patch.Reset) > 2*len(settingKeys) {
		return Patch{}, errors.New("too many settings in one request")
	}
	for key, value := range patch.Set {
		if !knownSetting(key) {
			return Patch{}, errors.New("set: names an unknown setting")
		}
		// Only the CPU capacity has a meaningful null (automatic); anything
		// else returns to its default through reset.
		if key != "cpu_capacity_cores" && bytes.Equal(bytes.TrimSpace(value), []byte("null")) {
			return Patch{}, errors.New("set: a setting cannot be null; reset it instead")
		}
	}
	for _, key := range patch.Reset {
		if !knownSetting(key) {
			return Patch{}, errors.New("reset: names an unknown setting")
		}
	}
	return patch, nil
}

func knownSetting(key string) bool {
	_, found := slices.BinarySearch(settingKeys, key)
	return found
}

// tree is the generic JSON form of a monitoring section. Settings are read and
// written by path in this form, so no per-setting code is needed.
type tree = map[string]any

func toTree(m Monitoring) tree {
	body, _ := json.Marshal(m)
	return decodeTree(body).(tree)
}

func decodeTree(body []byte) any {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	var value any
	if decoder.Decode(&value) != nil {
		return nil
	}
	return value
}

func treeGet(root tree, key string) any {
	var value any = root
	for _, part := range strings.Split(key, ".") {
		object, ok := value.(tree)
		if !ok {
			return nil
		}
		value = object[part]
	}
	return value
}

func treeSet(root tree, key string, value any) {
	parts := strings.Split(key, ".")
	for _, part := range parts[:len(parts)-1] {
		next, ok := root[part].(tree)
		if !ok {
			next = tree{}
			root[part] = next
		}
		root = next
	}
	root[parts[len(parts)-1]] = value
}

func sameJSON(a, b any) bool {
	first, _ := json.Marshal(a)
	second, _ := json.Marshal(b)
	return bytes.Equal(first, second)
}

// resolve applies overrides to the file's monitoring section. It returns the
// resulting settings, the overrides that actually differ from the file in
// their normalized form, and any validation problems. An error means a value
// had the wrong shape for its setting.
func resolve(base Monitoring, overrides map[string]json.RawMessage, registry map[string]string) (Monitoring, map[string]json.RawMessage, []string, error) {
	merged := toTree(base)
	for key, raw := range overrides {
		if !knownSetting(key) {
			return Monitoring{}, nil, nil, errors.New("names an unknown setting")
		}
		treeSet(merged, key, decodeTree(raw))
	}
	body, err := json.Marshal(tree{"monitoring": merged})
	if err != nil {
		return Monitoring{}, nil, nil, err
	}
	var decoded struct {
		Monitoring Monitoring `json:"monitoring"`
	}
	if err := decodeStrict(body, &decoded); err != nil {
		return Monitoring{}, nil, nil, err
	}
	result := decoded.Monitoring
	result.normalize()
	problems := ValidateMonitoring(&result, registry)
	before, after := toTree(base), toTree(result)
	kept := map[string]json.RawMessage{}
	for key := range overrides {
		if value := treeGet(after, key); !sameJSON(value, treeGet(before, key)) {
			kept[key], _ = json.Marshal(value)
		}
	}
	return result, kept, problems, nil
}

// panelFile is the on-disk form of settings changed on the dashboard.
type panelFile struct {
	Version   int                        `json:"version"`
	Overrides map[string]json.RawMessage `json:"overrides"`
}

// legacyPanelFile is the 6.x form: a complete monitoring section.
type legacyPanelFile struct {
	Version    int        `json:"version"`
	Monitoring Monitoring `json:"monitoring"`
}

// Effective is the monitoring configuration in force and where it came from.
type Effective struct {
	Monitoring Monitoring
	// Defaults is the configuration file's section: what every setting returns
	// to when it is reset.
	Defaults Monitoring
	// Overrides lists the settings changed on the dashboard, sorted.
	Overrides []string
	UpdatedAt time.Time
	// Error is set when saved settings exist but were rejected; the file's
	// monitoring section is then used.
	Error string
}

// savedOverrides reads the settings saved on the dashboard. The files are
// untrusted input. A 6.x panel file is converted in memory: every setting in
// which it differs from the configuration file becomes an override.
func (c *Config) savedOverrides() (overrides map[string]json.RawMessage, updated time.Time, problem string) {
	path := c.Collector.PanelFile()
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return c.legacyOverrides()
	}
	body, err := readRegular(path, true)
	if err != nil {
		return nil, time.Time{}, "Saved settings could not be read"
	}
	var saved panelFile
	if decodeStrict(body, &saved) != nil || saved.Version != Version {
		return nil, time.Time{}, "Saved settings have an unsupported format"
	}
	for key := range saved.Overrides {
		if !knownSetting(key) {
			return nil, time.Time{}, "Saved settings have an unsupported format"
		}
	}
	return saved.Overrides, info.ModTime(), ""
}

func (c *Config) legacyOverrides() (map[string]json.RawMessage, time.Time, string) {
	path := c.Collector.LegacyPanelFile()
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, time.Time{}, ""
	}
	body, err := readRegular(path, true)
	if err != nil {
		return nil, time.Time{}, "Saved settings could not be read"
	}
	saved := legacyPanelFile{Monitoring: DefaultMonitoring()}
	if decodeStrict(body, &saved) != nil || saved.Version != previousVersion {
		return nil, time.Time{}, "Saved settings have an unsupported format"
	}
	saved.Monitoring.normalize()
	before, after := toTree(c.Monitoring), toTree(saved.Monitoring)
	overrides := map[string]json.RawMessage{}
	for _, key := range settingKeys {
		if value := treeGet(after, key); !sameJSON(value, treeGet(before, key)) {
			overrides[key], _ = json.Marshal(value)
		}
	}
	return overrides, info.ModTime(), ""
}

// EffectiveMonitoring resolves the file's monitoring section against the
// settings saved on the dashboard. The collector calls it on every run and the
// HTTP service whenever the saved settings change.
func (c *Config) EffectiveMonitoring() Effective {
	file := Effective{Monitoring: c.Monitoring.Clone(), Defaults: c.Monitoring.Clone(), Overrides: []string{}}
	if !c.Collector.Enabled() {
		return file
	}
	overrides, updated, problem := c.savedOverrides()
	if problem != "" {
		file.Error = problem
		return file
	}
	if overrides == nil {
		return file
	}
	monitoring, kept, problems, err := resolve(c.Monitoring, overrides, c.Collector.CommandRegistry())
	if err != nil || len(problems) > 0 {
		file.Error = "Saved settings are no longer valid for this server"
		return file
	}
	file.Monitoring, file.UpdatedAt, file.Overrides = monitoring, updated, sortedKeys(kept)
	return file
}

func sortedKeys(values map[string]json.RawMessage) []string {
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}

// Store gives the HTTP service the current configuration and applies settings
// changed on the dashboard. The root-owned file is read once at startup and
// never written.
type Store struct {
	base *Config

	mu       sync.Mutex
	current  Effective
	stamp    [2]fileStamp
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

func (s *Store) stamps() [2]fileStamp {
	if !s.base.Collector.Enabled() {
		return [2]fileStamp{}
	}
	return [2]fileStamp{stampOf(s.base.Collector.PanelFile()), stampOf(s.base.Collector.LegacyPanelFile())}
}

func (s *Store) reload() {
	s.stamp = s.stamps()
	s.current = s.base.EffectiveMonitoring()
}

func (s *Store) Server() Server       { return s.base.Server }
func (s *Store) Collector() Collector { return s.base.Collector }
func (s *Store) Editable() bool       { return s.editable }

// Effective returns the settings in force, noticing saved settings changed or
// removed outside this process (for example by an administrator).
func (s *Store) Effective() Effective {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.stamps() != s.stamp {
		s.reload()
	}
	current := s.current
	current.Monitoring, current.Defaults = current.Monitoring.Clone(), current.Defaults.Clone()
	current.Overrides = slices.Clone(current.Overrides)
	return current
}

// Modules returns which modules are turned on.
func (s *Store) Modules() Modules { return s.Effective().Monitoring.Modules }

var ErrNotEditable = errors.New("settings cannot be changed on this server")

// Apply changes single settings. It returns field problems for invalid input;
// nothing is written unless the resulting settings are valid as a whole.
// Settings equal to the configuration file's value are not stored.
func (s *Store) Apply(patch Patch) (problems []string, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.editable {
		return nil, ErrNotEditable
	}
	// Start from what is saved, even if it is currently rejected: resetting
	// the offending setting is how an operator repairs it.
	overrides, _, _ := s.base.savedOverrides()
	next := map[string]json.RawMessage{}
	for key, value := range overrides {
		next[key] = value
	}
	for key, value := range patch.Set {
		next[key] = value
	}
	for _, key := range patch.Reset {
		delete(next, key)
	}
	_, kept, problems, err := resolve(s.base.Monitoring, next, s.base.Collector.CommandRegistry())
	if err != nil {
		return []string{fmt.Sprintf("monitoring: %s", err)}, nil
	}
	if len(problems) > 0 {
		return problems, nil
	}
	if err := s.write(kept); err != nil {
		return nil, err
	}
	s.reload()
	return nil, nil
}

func (s *Store) write(overrides map[string]json.RawMessage) error {
	body, err := json.MarshalIndent(panelFile{Version: Version, Overrides: overrides}, "", "  ")
	if err != nil {
		return err
	}
	path := s.base.Collector.PanelFile()
	// One writer under the mutex, so a fixed temporary name cannot collide and
	// an interrupted save leaves at most this one file behind.
	temporary := path + ".tmp"
	if err := os.WriteFile(temporary, append(body, '\n'), 0600); err != nil {
		return err
	}
	if err := os.Rename(temporary, path); err != nil {
		os.Remove(temporary)
		return err
	}
	return nil
}

// Reset discards every saved setting; the configuration file applies again.
// A 6.x panel file is left in place for a return to 6.x, so an empty settings
// file is written to keep it from applying.
func (s *Store) Reset() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.editable {
		return ErrNotEditable
	}
	var err error
	if _, legacy := os.Lstat(s.base.Collector.LegacyPanelFile()); legacy == nil {
		err = s.write(map[string]json.RawMessage{})
	} else if err = os.Remove(s.base.Collector.PanelFile()); errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	if err != nil {
		return err
	}
	s.reload()
	return nil
}
