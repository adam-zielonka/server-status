package collector

import (
	"context"
	"encoding/json"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var metricPattern = regexp.MustCompile(`^(cloudflared_tunnel_[a-z_]+)(\{[^\n]*\})?\s+(\S+)$`)
var ingressHostPattern = regexp.MustCompile(`^(?:\*\.)?[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$`)
var locationPattern = regexp.MustCompile(`(?:\{|,)edge_location="([A-Za-z0-9_-]{1,32})"(?:,|\})`)

func tunnelMetrics(body string) (row, error) {
	counters := map[string]string{"cloudflared_tunnel_ha_connections": "connections", "cloudflared_tunnel_total_requests": "requests", "cloudflared_tunnel_request_errors": "request_errors"}
	result := row{}
	locations := map[string]bool{}
	for _, line := range strings.Split(body, "\n") {
		match := metricPattern.FindStringSubmatch(line)
		if match == nil {
			continue
		}
		name, labels, raw := match[1], match[2], match[3]
		key, known := counters[name]
		if !known && name != "cloudflared_tunnel_server_locations" {
			continue
		}
		value, err := strconv.ParseFloat(raw, 64)
		if err != nil || math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value != math.Trunc(value) || value >= math.MaxInt64 {
			return nil, errQuery
		}
		if known && labels == "" {
			result[key] = int64(value)
		} else if name == "cloudflared_tunnel_server_locations" && value > 0 {
			if location := locationPattern.FindStringSubmatch(labels); location != nil {
				locations[location[1]] = true
			}
		}
	}
	if _, ok := result["connections"]; !ok {
		return nil, errQuery
	}
	codes := make([]string, 0, len(locations))
	for code := range locations {
		codes = append(codes, code)
	}
	sort.Strings(codes)
	result["locations"] = codes
	return result, nil
}
func tunnelHTTP(ctx context.Context, client *http.Client, port int, path string) (int, string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:"+strconv.Itoa(port)+path, nil)
	if err != nil {
		return 0, "", errQuery
	}
	response, err := client.Do(req)
	if err != nil {
		return 0, "", errQuery
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, 262145))
	if err != nil || len(body) > 262144 || !utf8.Valid(body) {
		return 0, "", errQuery
	}
	return response.StatusCode, string(body), nil
}
func collectTunnels(ctx context.Context, items []Tunnel) []row {
	// A literal IPv4 loopback destination, no proxies, redirects, or credentials.
	transport := &http.Transport{Proxy: nil, DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	client := &http.Client{Timeout: 2 * time.Second, Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	result := []row{}
	for _, item := range items {
		hosts := item.Hostnames
		if hosts == nil {
			hosts = []string{}
		}
		entry := row{"name": item.Name, "hostnames": hosts, "status": "unknown", "checked_at": iso(time.Now()), "expected_connections": item.ExpectedConnections}
		status, body, err := tunnelHTTP(ctx, client, item.MetricsPort, "/metrics")
		metrics, parseErr := tunnelMetrics(body)
		if err != nil || status != 200 || parseErr != nil {
			entry["error"] = "Local connector metrics are unavailable"
			result = append(result, entry)
			continue
		}
		if len(hosts) == 0 {
			// Remotely managed tunnels keep their routes in the connector's
			// /config; only the public hostnames are taken from it.
			if status, body, err := tunnelHTTP(ctx, client, item.MetricsPort, "/config"); err == nil && status == 200 {
				entry["hostnames"] = tunnelHostnames(body)
			}
		}
		ready, _, err := tunnelHTTP(ctx, client, item.MetricsPort, "/ready")
		connections := numeric(metrics["connections"])
		if err != nil || ready != 200 && ready != 503 || ready == 200 && connections == 0 {
			entry["error"] = "Local connector metrics are unavailable"
		} else {
			for key, value := range metrics {
				entry[key] = value
			}
			status := "degraded"
			if ready == 503 || connections == 0 {
				status = "failure"
			} else if connections >= float64(item.ExpectedConnections) {
				status = "healthy"
			}
			entry["status"] = status
		}
		result = append(result, entry)
	}
	return result
}

// tunnelHostnames lists the public hostnames of a connector's ingress rules.
func tunnelHostnames(body string) []string {
	var parsed struct {
		Config struct {
			Ingress []struct {
				Hostname string `json:"hostname"`
			} `json:"ingress"`
		} `json:"config"`
	}
	hosts := []string{}
	if json.Unmarshal([]byte(body), &parsed) != nil {
		return hosts
	}
	seen := map[string]bool{}
	for _, rule := range parsed.Config.Ingress {
		host := strings.ToLower(rule.Hostname)
		if seen[host] || !ingressHostPattern.MatchString(host) {
			continue
		}
		seen[host] = true
		if hosts = append(hosts, host); len(hosts) == 32 {
			break
		}
	}
	return hosts
}

const connector = "cloudflared"

// discoverTunnels finds running cloudflared connectors with an explicit
// loopback metrics listener. Configured tunnels keep precedence by port.
//
// A connector usually runs under its own account, and a collector confined by
// its unit cannot read the executable of another account's process. Such a
// process is recognized by its name together with the program it was started
// as, which stay readable.
func discoverTunnels(root string, processes map[int]process, configured []Tunnel) []Tunnel {
	result := slices.Clone(configured)
	taken := map[int]bool{}
	for _, item := range configured {
		taken[item.MetricsPort] = true
	}
	pids := make([]int, 0)
	for pid, p := range processes {
		if p.Executable == connector || p.Executable == "" && p.Name == connector {
			pids = append(pids, pid)
		}
	}
	sort.Ints(pids)
	for _, pid := range pids {
		body, err := os.ReadFile(filepath.Join(root, strconv.Itoa(pid), "cmdline"))
		if err != nil {
			continue
		}
		args := strings.Split(strings.TrimRight(string(body), "\x00"), "\x00")
		if processes[pid].Executable == "" && filepath.Base(args[0]) != connector {
			continue
		}
		item, ok := tunnelFromArgs(args, processes[pid].Service)
		if ok && !taken[item.MetricsPort] && len(result) < 64 {
			taken[item.MetricsPort] = true
			result = append(result, item)
		}
	}
	return result
}

func tunnelFromArgs(args []string, service string) (Tunnel, bool) {
	flag := func(name string) (string, bool) {
		for i, arg := range args {
			for _, prefix := range []string{"--" + name, "-" + name} {
				if arg == prefix && i+1 < len(args) {
					return args[i+1], true
				}
				if value, ok := strings.CutPrefix(arg, prefix+"="); ok {
					return value, true
				}
			}
		}
		return "", false
	}
	if !slices.Contains(args, "tunnel") {
		return Tunnel{}, false
	}
	address, ok := flag("metrics")
	if !ok {
		return Tunnel{}, false
	}
	host, rawPort, err := net.SplitHostPort(address)
	port, portErr := strconv.Atoi(rawPort)
	if err != nil || portErr != nil || port < 1 || port > 65535 || host != "127.0.0.1" && host != "localhost" {
		return Tunnel{}, false
	}
	expected := 4
	if raw, ok := flag("ha-connections"); ok {
		if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= 100 {
			expected = n
		}
	}
	name := strings.TrimSuffix(service, ".service")
	for _, prefix := range []string{"cloudflared-", "cloudflared@"} {
		name = strings.TrimPrefix(name, prefix)
	}
	if name == "" || !utf8.ValidString(name) || strings.ContainsFunc(name, func(r rune) bool { return r < 0x20 || r == 0x7f }) {
		name = "cloudflared :" + strconv.Itoa(port)
	}
	return Tunnel{Name: truncate(name, 64), Hostnames: []string{}, MetricsPort: port, ExpectedConnections: expected}, true
}
