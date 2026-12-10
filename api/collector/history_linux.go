package collector

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"time"

	"golang.org/x/sys/unix"
)

// Resource history is one JSON object per line. A run normally appends a
// single line; the file is rewritten only to drop expired samples (hourly), to
// rescale CPU percentages after a capacity change, or to import 5.x history.
// Readers skip an incomplete final line, so appends need no temporary file.

func readHistory(path string) ([]row, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	result := []row{}
	scanner := bufio.NewScanner(f)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		var point row
		if json.Unmarshal(scanner.Bytes(), &point) == nil && point != nil {
			result = append(result, point)
		}
	}
	return result, scanner.Err()
}

func appendHistory(path string, point row) error {
	line, err := json.Marshal(point)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY|os.O_CREATE|unix.O_NOFOLLOW, 0640)
	if err != nil {
		return err
	}
	defer f.Close()
	// The unit's umask would otherwise hide a new file from the API's group.
	if err := f.Chmod(0640); err != nil {
		return err
	}
	if _, err := f.Write(append(line, '\n')); err != nil {
		return err
	}
	return f.Close()
}

// compactHistory rewrites the file with the retained window plus point.
// legacy supplies samples from a 5.x snapshot when no history file exists yet.
func compactHistory(path string, point row, legacy []row, legacyCapacity, capacity float64, now time.Time) error {
	history, err := readHistory(path)
	if errors.Is(err, os.ErrNotExist) {
		history = legacy
		for _, old := range history {
			delete(old, "cpu_usage_cores")
		}
	} else if err != nil {
		return err
	}
	history = retainHistory(normalizeCPUHistory(history, legacyCapacity, capacity), point, now)
	var body bytes.Buffer
	encoder := json.NewEncoder(&body)
	for _, item := range history {
		if err := encoder.Encode(item); err != nil {
			return err
		}
	}
	return atomicWrite(path, body.Bytes(), 0640, true)
}
