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

func (s sampler) collect(ctx context.Context, cfg *config.Config) error {
	files := cfg.Collector
	effective := cfg.EffectiveMonitoring()
	monitoring := effective.Monitoring
	previous := readObject(files.SnapshotFile())
	var before counters
	readJSON(files.StateFile(), &before)
	now := time.Now()
	ticks, err := sysconf.Sysconf(sysconf.SC_CLK_TCK)
	if err != nil || ticks < 1 {
		return errCollection
	}
	container, err := s.container(ctx, float64(ticks))
	if err != nil {
		return err
	}
	applyCPUCapacity(container, monitoring.CPUCapacityCores)
	capacity := numeric(container["effective_cpu_cores"])

	processes := readProcesses("/proc")
	after := counters{CPUUsageUsec: optionalCPUCounter(), Processes: make(map[int]ticked, len(processes))}
	if after.BootSeconds, err = bootSeconds(); err != nil {
		return err
	}
	if id, err := os.ReadFile("/proc/sys/kernel/random/boot_id"); err == nil {
		after.BootID = strings.TrimSpace(string(id))
	}
	for pid, p := range processes {
		after.Processes[pid] = ticked{Start: p.Start, Ticks: p.Ticks}
	}
	interval := time.Duration(files.SampleIntervalSeconds) * time.Second
	elapsed := after.elapsedSince(before, max(5*interval, 5*time.Minute))
	var cpu any
	if elapsed > 0 && capacity > 0 && before.CPUUsageUsec != nil && after.CPUUsageUsec != nil && *after.CPUUsageUsec >= *before.CPUUsageUsec {
		cpu = round(float64(*after.CPUUsageUsec-*before.CPUUsageUsec)/1e6/elapsed/capacity*100, 2)
	}
	var earlier map[int]ticked
	if elapsed > 0 {
		earlier = before.Processes
	}

	s.systemd = s.systemdUnits(ctx, monitoring.Services, monitoring.Tasks)
	directories := s.directories(ctx, monitoring.Directories, rows(previous["directories"]), now, monitoring.Intervals.DirectoriesSeconds)
	services := s.services(ctx, monitoring.Services, rows(previous["services"]))
	oldJobs := byName(rows(previous["jobs"]), "name")
	jobs := []row{}
	for _, item := range monitoring.Tasks {
		old := oldJobs[item.Name]
		if item.Kind == "systemd" {
			jobs = append(jobs, s.systemdJob(ctx, item, old))
		} else {
			jobs = append(jobs, s.githubJob(ctx, item, old, now, monitoring.Intervals.RemoteSeconds))
		}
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
	point := row{"at": iso(now), "cpu_percent": cpu, "cpu_capacity_cores": capacity, "memory_percent": memoryPercent, "disk_percent": diskPercent, "memory_bytes": memory, "disk_used_bytes": int64(used)}
	// Directory sizes enter history only when measured, not on every sample.
	scanned := row{}
	for _, entry := range directories {
		if entry["bytes"] != nil && entry["error"] == nil && entry["collected_at"] == point["at"] {
			scanned[text(entry["name"])] = entry["bytes"]
		}
	}
	if len(scanned) > 0 {
		point["directory_bytes"] = scanned
	}

	tunnels := monitoring.Tunnels
	if monitoring.DiscoverTunnels {
		tunnels = discoverTunnels("/proc", processes, tunnels)
	}
	var tailscale any
	if monitoring.Tailscale {
		tailscale = s.tailscale(ctx)
	}
	snapshot := row{
		"schema_version": 2, "enabled": true, "sample_interval_seconds": files.SampleIntervalSeconds,
		"config_error": nullable(effective.Error), "resources": point,
		"services": services, "processes": topProcesses(earlier, processes, elapsed, float64(ticks)),
		"container": container, "tailscale": tailscale, "directories": directories, "jobs": jobs,
		"databases":     s.databases(ctx, monitoring.Databases, rows(previous["databases"]), now, monitoring.Intervals.RemoteSeconds),
		"tunnels":       collectTunnels(ctx, tunnels),
		"software":      s.software(ctx, monitoring.Software, monitoring.Intervals.SoftwareSeconds, previous["software"], now),
		"backup_stores": collectBackupStores(monitoring.BackupStores, now),
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	after.HistoryCompactedAt, after.HistoryCapacity = before.HistoryCompactedAt, capacity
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
