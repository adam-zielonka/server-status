package config

import (
	"fmt"
	"math"
	"net"
	"net/netip"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

var (
	unitPattern       = regexp.MustCompile(`^[A-Za-z0-9_@][A-Za-z0-9_.@:\\-]*\.(service|timer)$`)
	userPattern       = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.-]*\$?$`)
	repositoryPattern = regexp.MustCompile(`^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`)
	pgServicePattern  = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	hostnamePattern   = regexp.MustCompile(`^[A-Za-z0-9.-]{1,253}$`)
	commandPattern    = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,39}$`)
	aptPattern        = regexp.MustCompile(`^[a-z0-9][a-z0-9+.-]+$`)
	npmPattern        = regexp.MustCompile(`^(@[a-z0-9_-]+/)?[a-z0-9_.-]+$`)
	channelPattern    = regexp.MustCompile(`^[a-zA-Z0-9_-]+$`)
)

const (
	maxListItems     = 64
	maxSoftwareTools = 24
)

// ValidUnitName and ValidUserName are re-checked by the collector immediately
// before these values become process arguments.
func ValidUnitName(unit string) bool { return unitPattern.MatchString(unit) }
func ValidUserName(user string) bool { return userPattern.MatchString(user) }

// problems collects field-path messages. They describe the rule, never the
// rejected value.
type problems []string

func (p *problems) add(path, format string, args ...any) {
	*p = append(*p, path+": "+fmt.Sprintf(format, args...))
}

// Validate returns every problem found, or nil for a usable configuration.
func (c *Config) Validate() []string {
	var p problems
	c.Server.validate(&p)
	c.Collector.validate(&p)
	c.Monitoring.validate(&p, "monitoring", c.Collector.CommandRegistry())
	return p
}

// ValidateMonitoring checks panel-supplied settings against the programs
// registered in the root-owned file.
func ValidateMonitoring(m *Monitoring, registry map[string]string) []string {
	var p problems
	m.validate(&p, "monitoring", registry)
	return p
}

func (s Server) validate(p *problems) {
	if err := ValidateListen(s.Listen); err != nil {
		p.add("server.listen", "%s", err)
	}
	if strings.TrimSpace(s.Secret) == "" {
		p.add("server.secret", "is required")
	}
	if s.SessionTTLSeconds < MinSessionTTLSeconds || s.SessionTTLSeconds > MaxSessionTTLSeconds {
		p.add("server.session_ttl_seconds", "must be between %d and %d", MinSessionTTLSeconds, MaxSessionTTLSeconds)
	}
	if len(s.Users) == 0 {
		p.add("server.users", "at least one user is required")
	}
	names := map[string]bool{}
	for i, user := range s.Users {
		path := fmt.Sprintf("server.users[%d]", i)
		if !validName(user.Name) || strings.Contains(user.Name, ":") || names[user.Name] {
			p.add(path+".name", "must be nonblank, unique, without colons, control characters or surrounding whitespace")
		}
		if user.Password == "" {
			p.add(path+".password", "is required")
		}
		names[user.Name] = true
	}
}

// ValidateListen accepts host:port with an optional host; IPv6 uses brackets.
func ValidateListen(address string) error {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("must be host:port (use brackets around IPv6 addresses)")
	}
	if number, err := strconv.Atoi(port); err != nil || number < 1 || number > 65535 {
		return fmt.Errorf("port must be between 1 and 65535")
	}
	if host != "" && !validHost(host) {
		return fmt.Errorf("host must be an IP address or hostname")
	}
	return nil
}

func (c Collector) validate(p *problems) {
	if c.DataDir != "" && !validPath(c.DataDir) {
		p.add("collector.data_dir", "must be an absolute path")
	}
	if c.SampleIntervalSeconds < 10 || c.SampleIntervalSeconds > 3600 {
		p.add("collector.sample_interval_seconds", "must be between 10 and 3600")
	}
	if c.GitHubConfigDir != "" && !validPath(c.GitHubConfigDir) {
		p.add("collector.github_config_dir", "must be an absolute path")
	}
	if len(c.Commands) > maxListItems {
		p.add("collector.commands", "at most %d entries are supported", maxListItems)
	}
	for name, path := range c.Commands {
		if !commandPattern.MatchString(name) || !validPath(path) {
			p.add("collector.commands", "entries need a lowercase name and an absolute executable path")
			break
		}
	}
}

func (m *Monitoring) validate(p *problems, root string, registry map[string]string) {
	at := func(section string, index int, field string) string {
		return fmt.Sprintf("%s.%s[%d].%s", root, section, index, field)
	}
	limit := func(section string, count, maximum int) {
		if count > maximum {
			p.add(root+"."+section, "at most %d entries are supported", maximum)
		}
	}
	between := func(path string, value, low, high int) {
		if value < low || value > high {
			p.add(path, "must be between %d and %d", low, high)
		}
	}
	// unique reports a repeated key once per repetition.
	unique := func(seen map[string]bool, key, path, what string) {
		if seen[key] {
			p.add(path, "%s must be unique", what)
		}
		seen[key] = true
	}

	for id := range m.Modules {
		if !slices.Contains(ModuleIDs, id) {
			p.add(root+".modules", "contains an unknown module")
			break
		}
	}
	between(root+".alerts.cpu_percent", m.Alerts.CPUPercent, 1, 100)
	between(root+".alerts.memory_percent", m.Alerts.MemoryPercent, 1, 100)
	between(root+".alerts.disk_percent", m.Alerts.DiskPercent, 1, 100)
	between(root+".alerts.tailscale_key_days", m.Alerts.TailscaleKeyDays, 0, 365)

	limit("ports.hosts", len(m.Ports.Hosts), 32)
	for i, host := range m.Ports.Hosts {
		if !validHost(host) {
			p.add(fmt.Sprintf("%s.ports.hosts[%d]", root, i), "must be an IP address or hostname without a port")
		}
	}
	limit("ports.services", len(m.Ports.Services), maxListItems)
	names := map[string]bool{}
	for i, service := range m.Ports.Services {
		if !validName(service.Name) {
			p.add(at("ports.services", i, "name"), "is required, without control characters or surrounding whitespace")
		}
		unique(names, service.Name, at("ports.services", i, "name"), "name")
		between(at("ports.services", i, "port"), service.Port, 1, 65535)
	}

	between(root+".intervals.directories_seconds", m.Intervals.DirectoriesSeconds, 60, 86400)
	between(root+".intervals.remote_seconds", m.Intervals.RemoteSeconds, 60, 86400)
	between(root+".intervals.software_seconds", m.Intervals.SoftwareSeconds, 3600, 604800)
	if c := m.CPUCapacityCores; c != nil && (*c <= 0 || math.IsNaN(*c) || math.IsInf(*c, 0)) {
		p.add(root+".cpu_capacity_cores", "must be a positive number of cores")
	}

	limit("services", len(m.Services), maxListItems)
	ids := map[string]bool{}
	for i, item := range m.Services {
		if item.Name != "" && !validName(item.Name) {
			p.add(at("services", i, "name"), "must not contain control characters or surrounding whitespace")
		}
		validateUnit(p, item, func(field string) string { return at("services", i, field) })
		unique(ids, item.User+":"+item.Unit, at("services", i, "unit"), "unit")
	}

	limit("directories", len(m.Directories), maxListItems)
	names = map[string]bool{}
	for i, item := range m.Directories {
		if !validName(item.Name) {
			p.add(at("directories", i, "name"), "is required, without control characters or surrounding whitespace")
		}
		unique(names, item.Name, at("directories", i, "name"), "name")
		if !validPath(item.Path) {
			p.add(at("directories", i, "path"), "must be an absolute path")
		}
	}

	limit("tasks", len(m.Tasks), maxListItems)
	names = map[string]bool{}
	for i, item := range m.Tasks {
		field := func(name string) string { return at("tasks", i, name) }
		if !validName(item.Name) {
			p.add(field("name"), "is required, without control characters or surrounding whitespace")
		}
		unique(names, item.Name, field("name"), "name")
		if !validName(item.Category) || len(item.Category) > 40 {
			p.add(field("category"), "must be a short label")
		}
		between(field("max_age_seconds"), item.MaxAgeSeconds, 1, 31536000)
		switch item.Kind {
		case "systemd":
			validateUnit(p, item.Unit, field)
			if item.Timer != "" && !ValidUnitName(item.Timer) {
				p.add(field("timer"), "must be a systemd timer unit name")
			}
			if item.Repository != "" || item.Workflow != "" {
				p.add(field("kind"), "systemd tasks do not use repository or workflow")
			}
		case "github":
			if !repositoryPattern.MatchString(item.Repository) {
				p.add(field("repository"), "must be owner/repository")
			}
			if !validName(item.Workflow) || strings.HasPrefix(item.Workflow, "-") {
				p.add(field("workflow"), "must be a workflow file name")
			}
			if item.Unit.Unit != "" || item.User != "" || item.Timer != "" {
				p.add(field("kind"), "GitHub tasks do not use unit, user or timer")
			}
		default:
			p.add(field("kind"), "must be systemd or github")
		}
	}

	limit("databases", len(m.Databases), maxListItems)
	names = map[string]bool{}
	for i, item := range m.Databases {
		field := func(name string) string { return at("databases", i, name) }
		if !validName(item.Name) {
			p.add(field("name"), "is required, without control characters or surrounding whitespace")
		}
		unique(names, item.Name, field("name"), "name")
		if item.LimitBytes <= 0 {
			p.add(field("limit_bytes"), "must be a positive number of bytes")
		}
		switch item.Kind {
		case "postgres":
			if !pgServicePattern.MatchString(item.Service) {
				p.add(field("service"), "must be a libpq service name")
			}
			if !validPath(item.ServiceFile) {
				p.add(field("service_file"), "must be an absolute path")
			}
			if item.ConfigFile != "" {
				p.add(field("config_file"), "is used only by mysql and mariadb")
			}
		case "mysql", "mariadb":
			if !validPath(item.ConfigFile) {
				p.add(field("config_file"), "must be an absolute path")
			}
			if item.Service != "" || item.ServiceFile != "" {
				p.add(field("service"), "service and service_file are used only by postgres")
			}
		default:
			p.add(field("kind"), "must be postgres, mysql or mariadb")
		}
	}

	limit("tunnels", len(m.Tunnels), maxListItems)
	ports := map[string]bool{}
	for i, item := range m.Tunnels {
		field := func(name string) string { return at("tunnels", i, name) }
		if !validName(item.Name) {
			p.add(field("name"), "is required, without control characters or surrounding whitespace")
		}
		between(field("metrics_port"), item.MetricsPort, 1, 65535)
		unique(ports, strconv.Itoa(item.MetricsPort), field("metrics_port"), "metrics port")
		between(field("expected_connections"), item.ExpectedConnections, 1, 100)
		if len(item.Hostnames) > 32 {
			p.add(field("hostnames"), "at most 32 entries are supported")
		}
		for _, host := range item.Hostnames {
			if !hostnamePattern.MatchString(host) {
				p.add(field("hostnames"), "must be host names without scheme, port or path")
				break
			}
		}
	}

	limit("backup_stores", len(m.BackupStores), maxListItems)
	names = map[string]bool{}
	for i, item := range m.BackupStores {
		field := func(name string) string { return at("backup_stores", i, name) }
		if !validName(item.Name) {
			p.add(field("name"), "is required, without control characters or surrounding whitespace")
		}
		unique(names, item.Name, field("name"), "name")
		if !validPath(item.StatusFile) {
			p.add(field("status_file"), "must be an absolute path")
		}
		between(field("max_age_seconds"), item.MaxAgeSeconds, 60, 604800)
	}

	limit("software.tools", len(m.Software.Tools), maxSoftwareTools)
	names = map[string]bool{}
	for i, tool := range m.Software.Tools {
		field := func(name string) string { return at("software.tools", i, name) }
		if !validName(tool.Name) {
			p.add(field("name"), "is required, without control characters or surrounding whitespace")
		}
		unique(names, tool.Name, field("name"), "name")
		if tool.VersionCommand != "" && tool.VersionCommand != "version" {
			p.add(field("version_command"), "must be empty or version")
		}
		// Only programs registered in the root-owned file may be executed.
		if tool.Kind == "apt" {
			if tool.Command != "" {
				p.add(field("command"), "is not used by apt tools")
			}
		} else if registry[tool.Command] == "" {
			p.add(field("command"), "must name an entry of collector.commands")
		}
		switch tool.Kind {
		case "apt":
			if !aptPattern.MatchString(tool.Package) {
				p.add(field("package"), "must be a Debian package name")
			}
		case "npm":
			if !npmPattern.MatchString(tool.Package) {
				p.add(field("package"), "must be an npm package name")
			}
			if tool.Channel != "" && !channelPattern.MatchString(tool.Channel) {
				p.add(field("channel"), "must be an npm dist-tag")
			}
		case "github":
			if !repositoryPattern.MatchString(tool.Repository) {
				p.add(field("repository"), "must be owner/repository")
			}
		case "node", "go", "manual":
		default:
			p.add(field("kind"), "must be npm, github, node, go, apt or manual")
		}
	}
}

func validateUnit(p *problems, item Unit, field func(string) string) {
	if !ValidUnitName(item.Unit) {
		p.add(field("unit"), "must be a systemd service or timer unit name")
	}
	if item.User != "" && !ValidUserName(item.User) {
		p.add(field("user"), "must be a local account name")
	}
}

func validName(name string) bool {
	return name != "" && len(name) <= 120 && strings.TrimSpace(name) == name && strings.IndexFunc(name, unicode.IsControl) < 0
}

func validPath(path string) bool {
	return filepath.IsAbs(path) && len(path) <= 4096 && strings.IndexFunc(path, unicode.IsControl) < 0
}

func validHost(host string) bool {
	if host == "" || strings.TrimSpace(host) != host {
		return false
	}
	if address, err := netip.ParseAddr(host); err == nil {
		return address.Zone() == "" || (address.Is6() && validName(address.Zone()) && !strings.ContainsAny(address.Zone(), "/\\%[]:"))
	}
	// Accept ASCII DNS names (including localhost and a terminal root dot)
	// without resolving them or requiring network access during config checks.
	host = strings.TrimSuffix(host, ".")
	if len(host) == 0 || len(host) > 253 || strings.Contains(host, ":") {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, char := range label {
			if !(char >= 'a' && char <= 'z' || char >= 'A' && char <= 'Z' || char >= '0' && char <= '9' || char == '-') {
				return false
			}
		}
	}
	return true
}
