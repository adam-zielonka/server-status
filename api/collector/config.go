// Package collector produces allowlisted Linux telemetry snapshots.
// It is invoked only by the collect CLI command.
package collector

import "status/config"

// The collector observes exactly what the shared configuration describes.
type (
	Unit         = config.Unit
	Directory    = config.Directory
	Job          = config.Job
	Database     = config.Database
	Tunnel       = config.Tunnel
	BackupStore  = config.BackupStore
	Software     = config.Software
	SoftwareTool = config.SoftwareTool
)
