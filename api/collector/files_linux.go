package collector

import (
	"encoding/json"
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

func atomicJSON(path string, data any, mode os.FileMode, sync bool) error {
	// Marshal first: invalid values must not replace an existing file.
	body, err := json.Marshal(data)
	if err != nil {
		return err
	}
	return atomicWrite(path, append(body, '\n'), mode, sync)
}

// atomicWrite replaces path through a fixed temporary name. The collector lock
// guarantees a single writer, so an interrupted run leaves at most one stale
// file, which the next run removes. Exclusive creation never writes through a
// link planted in a data directory that someone else can modify.
func atomicWrite(path string, body []byte, mode os.FileMode, sync bool) error {
	temporary := path + ".tmp"
	if err := os.Remove(temporary); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	f, err := os.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL|unix.O_NOFOLLOW, mode)
	if err != nil {
		return err
	}
	defer os.Remove(temporary)
	defer f.Close()
	if err := f.Chmod(mode); err != nil {
		return err
	}
	if _, err := f.Write(body); err != nil {
		return err
	}
	if sync {
		if err := f.Sync(); err != nil {
			return err
		}
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(temporary, path)
}
