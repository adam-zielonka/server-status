//go:build unix

package config

import (
	"os"
	"syscall"
)

// O_NONBLOCK keeps a planted FIFO from blocking before the regular-file check.
func openNoFollow(path string) (*os.File, error) {
	return os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}
