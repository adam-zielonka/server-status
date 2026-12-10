//go:build !unix

package config

import (
	"errors"
	"os"
)

func openNoFollow(path string) (*os.File, error) {
	if info, err := os.Lstat(path); err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("not a regular file")
	}
	return os.Open(path)
}
