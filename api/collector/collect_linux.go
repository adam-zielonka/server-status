package collector

import (
	"context"
	"errors"
	"os"
	"strings"
	"time"

	"status/config"

	"github.com/tklauser/go-sysconf"
	"golang.org/x/sys/unix"
)

var errCollection = errors.New("telemetry collection failed; check configuration and local permissions")

// Run collects one sample. The lock prevents concurrent writers, which also
// lets every output use a fixed temporary file name.
func Run(ctx context.Context, cfg *config.Config) error {
	if !cfg.Collector.Enabled() {
		return errors.New("collector.data_dir is not configured")
	}
	lock, err := os.OpenFile(cfg.Collector.LockFile(), os.O_CREATE|os.O_WRONLY|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return errCollection
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		if errors.Is(err, unix.EWOULDBLOCK) {
			return nil
		}
		return errCollection
	}
	defer unix.Flock(int(lock.Fd()), unix.LOCK_UN)
	s := sampler{query: runCommand, commands: cfg.Collector.CommandRegistry(), githubConfigDir: cfg.Collector.GitHubConfigDir}
	if err := s.collect(ctx, cfg); err != nil {
		return errCollection
	}
	return nil
}

// counters is what one run leaves for the next. CPU usage is the difference
// between two runs, so it averages the whole interval and needs no waiting.
type counters struct {
	BootID       string         `json:"boot_id"`
	BootSeconds  float64        `json:"boot_seconds"`
	CPUUsageUsec *int64         `json:"cpu_usage_usec"`
	Processes    map[int]ticked `json:"processes"`
	// Virtualization cannot change while the system is up, so it is detected
	// once per boot instead of starting a program on every run.
	Virtualization string `json:"virtualization,omitempty"`
	// History bookkeeping: when expired samples were last dropped and which
	// CPU capacity the stored percentages refer to.
	HistoryCompactedAt time.Time `json:"history_compacted_at"`
	HistoryCapacity    float64   `json:"history_capacity"`
}

// ticked identifies a process by PID and start time; a reused PID never
// inherits the previous process's counter.
type ticked struct {
	Start uint64 `json:"start"`
	Ticks uint64 `json:"ticks"`
}

// elapsedSince returns the seconds between two runs of the same boot, or zero
// when no trustworthy baseline exists (first run, reboot, or a long pause).
func (c counters) elapsedSince(previous counters, limit time.Duration) float64 {
	elapsed := c.BootSeconds - previous.BootSeconds
	if previous.BootID != c.BootID || previous.BootSeconds <= 0 || elapsed <= 0 || elapsed > limit.Seconds() {
		return 0
	}
	return elapsed
}

// collect takes one sample. A module that is turned off costs nothing: its
// programs are not started, its files are not read and its section of the
// snapshot is null.
func (s sampler) collect(ctx context.Context, cfg *config.Config) error {
	files := cfg.Collector
	effective := cfg.EffectiveMonitoring()
	monitoring := effective.Monitoring
	on := monitoring.Modules.On
	previous := readObject(files.SnapshotFile())
	var before counters
	readJSON(files.StateFile(), &before)
	now := time.Now()
	ticks, err := sysconf.Sysconf(sysconf.SC_CLK_TCK)
	if err != nil || ticks < 1 {
		return errCollection
	}
	var after counters
	if after.BootSeconds, err = bootSeconds(); err != nil {
		return err
	}
	if id, err := os.ReadFile("/proc/sys/kernel/random/boot_id"); err == nil {
		after.BootID = strings.TrimSpace(string(id))
	}
	if after.BootID != "" && after.BootID == before.BootID {
		after.Virtualization = before.Virtualization
	}
	// Allocation is always read: it is a handful of small files and the
	// denominator of every percentage.
	container, err := s.container(ctx, float64(ticks), after.Virtualization)
	if err != nil {
		return err
	}
	// An undetected environment is looked up again on the next run.
	if virt := text(container["virtualization"]); virt != undetectedVirtualization {
		after.Virtualization = virt
	}
	applyCPUCapacity(container, monitoring.CPUCapacityCores)
	capacity := numeric(container["effective_cpu_cores"])
	interval := time.Duration(files.SampleIntervalSeconds) * time.Second
	elapsed := after.elapsedSince(before, max(5*interval, 5*time.Minute))

	snapshot := row{
		"schema_version": 3, "enabled": true, "sample_interval_seconds": files.SampleIntervalSeconds,
		"config_error": nullable(effective.Error), "modules": monitoring.Modules, "container": container,
		"resources": nil, "services": nil, "processes": nil, "tailscale": nil, "directories": nil, "jobs": nil,
		"databases": nil, "tunnels": nil, "software": nil, "backup_stores": nil,
	}

	// The process table serves two modules; it is read once, or not at all.
	var processes map[int]process
	discover := on(config.ModuleTunnels) && monitoring.DiscoverTunnels
	if on(config.ModuleProcesses) || discover {
		processes = readProcesses("/proc")
	}
	if on(config.ModuleProcesses) {
		after.Processes = make(map[int]ticked, len(processes))
		for pid, p := range processes {
			after.Processes[pid] = ticked{Start: p.Start, Ticks: p.Ticks}
		}
		var earlier map[int]ticked
		if elapsed > 0 {
			earlier = before.Processes
		}
		snapshot["processes"] = topProcesses(earlier, processes, elapsed, float64(ticks))
	}

	var units []Unit
	var tasks []Job
	if on(config.ModuleServices) {
		units = monitoring.Services
	}
	if on(config.ModuleTasks) {
		tasks = monitoring.Tasks
	}
	s.systemd = s.systemdUnits(ctx, units, tasks)
	if on(config.ModuleServices) {
		snapshot["services"] = s.services(ctx, units, rows(previous["services"]))
	}
	if on(config.ModuleTasks) {
		oldJobs := byName(rows(previous["jobs"]), "name")
		jobs := []row{}
		for _, item := range tasks {
			old := oldJobs[item.Name]
			if item.Kind == "systemd" {
				jobs = append(jobs, s.systemdJob(ctx, item, old))
			} else {
				jobs = append(jobs, s.githubJob(ctx, item, old, now, monitoring.Intervals.RemoteSeconds))
			}
		}
		snapshot["jobs"] = jobs
	}

	// One history line holds the resource sample and any directory sizes
	// measured in this run. With resources off, a line is written only when a
	// directory was measured.
	var point row
	if on(config.ModuleResources) {
		after.CPUUsageUsec = optionalCPUCounter()
		var cpu any
		if elapsed > 0 && capacity > 0 && before.CPUUsageUsec != nil && after.CPUUsageUsec != nil && *after.CPUUsageUsec >= *before.CPUUsageUsec {
			cpu = round(float64(*after.CPUUsageUsec-*before.CPUUsageUsec)/1e6/elapsed/capacity*100, 2)
		}
		var disk unix.Statfs_t
		if err := unix.Statfs("/", &disk); err != nil {
			return err
		}
		total := float64(disk.Blocks) * float64(disk.Bsize)
		used := float64(disk.Blocks-disk.Bfree) * float64(disk.Bsize)
		available := float64(disk.Bavail) * float64(disk.Bsize)
		if total <= 0 {
			return errCollection
		}
		diskPercent := float64(0)
		if used+available > 0 {
			diskPercent = round(used/(used+available)*100, 2)
		}
		limit := numeric(container["visible_memory_bytes"])
		if value := container["memory_limit_bytes"].(*int64); value != nil && *value > 0 {
			limit = float64(*value)
		}
		var memoryPercent any
		memory := container["memory_working_set_bytes"]
		if memory != nil && limit > 0 {
			memoryPercent = round(numeric(memory)/limit*100, 2)
		}
		point = row{"at": iso(now), "cpu_percent": cpu, "cpu_capacity_cores": capacity, "memory_percent": memoryPercent, "disk_percent": diskPercent, "memory_bytes": memory, "disk_used_bytes": int64(used)}
		snapshot["resources"] = point
	}
	if on(config.ModuleDirectories) {
		directories := s.directories(ctx, monitoring.Directories, rows(previous["directories"]), now, monitoring.Intervals.DirectoriesSeconds)
		snapshot["directories"] = directories
		scanned := row{}
		for _, entry := range directories {
			if entry["bytes"] != nil && entry["error"] == nil && entry["collected_at"] == iso(now) {
				scanned[text(entry["name"])] = entry["bytes"]
			}
		}
		if len(scanned) > 0 {
			if point == nil {
				point = row{"at": iso(now), "cpu_percent": nil, "cpu_capacity_cores": capacity, "memory_percent": nil, "disk_percent": nil}
			}
			point["directory_bytes"] = scanned
		}
	}

	if on(config.ModuleTunnels) {
		tunnels := monitoring.Tunnels
		if discover {
			tunnels = discoverTunnels("/proc", processes, tunnels)
		}
		snapshot["tunnels"] = collectTunnels(ctx, tunnels)
	}
	if on(config.ModuleTailscale) {
		snapshot["tailscale"] = s.tailscale(ctx)
	}
	if on(config.ModuleDatabases) {
		snapshot["databases"] = s.databases(ctx, monitoring.Databases, rows(previous["databases"]), now, monitoring.Intervals.RemoteSeconds)
	}
	if on(config.ModuleSoftware) {
		snapshot["software"] = s.software(ctx, monitoring.Software, monitoring.Intervals.SoftwareSeconds, previous["software"], now)
	}
	if on(config.ModuleBackupStores) {
		snapshot["backup_stores"] = collectBackupStores(monitoring.BackupStores, now)
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	after.HistoryCompactedAt, after.HistoryCapacity = before.HistoryCompactedAt, before.HistoryCapacity
	if point != nil {
		after.HistoryCapacity = capacity
		sinceCompaction := now.Sub(before.HistoryCompactedAt)
		if _, err := os.Stat(files.HistoryFile()); err != nil || before.HistoryCapacity != capacity || sinceCompaction < 0 || sinceCompaction >= historyCompactEvery {
			legacyContainer, _ := previous["container"].(map[string]any)
			err = compactHistory(files.HistoryFile(), point, rows(previous["history"]), numeric(legacyContainer["effective_cpu_cores"]), capacity, now)
			after.HistoryCompactedAt = now
		} else {
			err = appendHistory(files.HistoryFile(), point)
		}
		if err != nil {
			return err
		}
	}
	// Counters are disposable; losing them costs one CPU reading. The snapshot
	// also carries observed task outcomes, so it is synced before replacing.
	if err := atomicJSON(files.StateFile(), after, 0600, false); err != nil {
		return err
	}
	snapshot["collected_at"] = iso(time.Now())
	return atomicJSON(files.SnapshotFile(), snapshot, 0640, true)
}

func optionalCPUCounter() *int64 {
	value, ok := numericFields("/sys/fs/cgroup/cpu.stat")["usage_usec"]
	if !ok || value < 0 {
		return nil
	}
	return &value
}
