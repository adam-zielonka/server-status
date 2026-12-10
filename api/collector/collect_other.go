//go:build !linux

package collector

import (
	"context"
	"errors"

	"status/config"
)

func Run(context.Context, *config.Config) error {
	return errors.New("collect requires Linux with /proc and cgroup v2")
}
