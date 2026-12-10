package mods

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"status/config"
	"status/respond"
)

const maxSnapshotBytes = 8 * 1024 * 1024

// Snapshots serves the collector's output files. The HTTP service only reads
// prepared files: it never executes commands or accepts paths, unit names or
// process IDs from requests.
type Snapshots struct {
	collector          config.Collector
	telemetry, history cachedFile
}

func NewSnapshots(collector config.Collector) *Snapshots {
	return &Snapshots{collector: collector}
}

// cachedFile keeps the prepared response for one version of a file, so a
// dashboard polling more often than the collector runs costs one stat call.
type cachedFile struct {
	mu      sync.Mutex
	size    int64
	modTime time.Time
	body    []byte // complete response envelope
	packed  []byte // gzip of body
	etag    string
	err     error
}

// load returns the response for the file's current version, rebuilding it only
// when size or modification time changed. A missing file is passed to build as
// nil so each endpoint decides what absence means.
func (c *cachedFile) load(path string, build func([]byte) ([]byte, error)) (*cachedFile, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	var size int64 = -1
	var modTime time.Time
	if info, err := os.Stat(path); err == nil {
		size, modTime = info.Size(), info.ModTime()
	}
	if c.etag == "" && c.err == nil || size != c.size || !modTime.Equal(c.modTime) {
		c.size, c.modTime = size, modTime
		c.body, c.packed, c.etag, c.err = nil, nil, "", nil
		var raw []byte
		if size >= 0 {
			if raw, c.err = readBounded(path); c.err != nil {
				return nil, c.err
			}
		}
		data, err := build(raw)
		if err != nil {
			c.err = err
			return nil, err
		}
		c.body = append(append([]byte(`{"data":`), data...), '}')
		digest := sha256.Sum256(c.body)
		c.etag = `"` + hex.EncodeToString(digest[:12]) + `"`
		var packed bytes.Buffer
		writer := gzip.NewWriter(&packed)
		writer.Write(c.body)
		writer.Close()
		c.packed = packed.Bytes()
	}
	if c.err != nil {
		return nil, c.err
	}
	return &cachedFile{body: c.body, packed: c.packed, etag: c.etag}, nil
}

func readBounded(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, errors.New("monitoring snapshot is unavailable")
	}
	defer f.Close()
	body, err := io.ReadAll(io.LimitReader(f, maxSnapshotBytes+1))
	if err != nil || len(body) > maxSnapshotBytes {
		return nil, errors.New("monitoring snapshot could not be read")
	}
	return body, nil
}

func (c *cachedFile) serve(w http.ResponseWriter, r *http.Request, path string, build func([]byte) ([]byte, error)) {
	current, err := c.load(path, build)
	if err != nil {
		// Generic messages only: errors must not expose filesystem paths.
		respond.Errors(w, http.StatusInternalServerError, err.Error())
		return
	}
	header := w.Header()
	header.Set("Content-Type", "application/json")
	header.Set("Cache-Control", "no-store")
	header.Set("Vary", "Accept-Encoding")
	header.Set("ETag", current.etag)
	if r.Header.Get("If-None-Match") == current.etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		header.Set("Content-Encoding", "gzip")
		w.Write(current.packed)
		return
	}
	w.Write(current.body)
}

// Telemetry returns the current snapshot, or {"enabled":false} when no
// collector is configured. A configured but missing or invalid snapshot is an
// error, never a disabled response.
func (s *Snapshots) Telemetry(w http.ResponseWriter, r *http.Request) {
	if !s.collector.Enabled() {
		respond.Data(w, json.RawMessage(`{"enabled":false}`))
		return
	}
	s.telemetry.serve(w, r, s.collector.SnapshotFile(), func(body []byte) ([]byte, error) {
		if body == nil {
			return nil, errors.New("monitoring snapshot is unavailable")
		}
		var envelope struct {
			SchemaVersion int    `json:"schema_version"`
			CollectedAt   string `json:"collected_at"`
			Enabled       bool   `json:"enabled"`
		}
		if json.Unmarshal(body, &envelope) != nil || envelope.SchemaVersion != 2 || !envelope.Enabled || envelope.CollectedAt == "" {
			return nil, errors.New("monitoring snapshot has an unsupported format")
		}
		return bytes.TrimSpace(body), nil
	})
}

// History returns recorded resource samples as a JSON array. The collector
// appends one object per line; an incomplete final line is skipped.
func (s *Snapshots) History(w http.ResponseWriter, r *http.Request) {
	if !s.collector.Enabled() {
		respond.Data(w, json.RawMessage(`[]`))
		return
	}
	s.history.serve(w, r, s.collector.HistoryFile(), func(body []byte) ([]byte, error) {
		result := []byte{'['}
		for _, line := range bytes.Split(body, []byte{'\n'}) {
			line = bytes.TrimSpace(line)
			if len(line) > 0 && line[0] == '{' && json.Valid(line) {
				if len(result) > 1 {
					result = append(result, ',')
				}
				result = append(result, line...)
			}
		}
		return append(result, ']'), nil
	})
}
