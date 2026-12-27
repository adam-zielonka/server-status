package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"runtime"
	"status/collector"
	"status/config"
	"strings"
	"syscall"
	"time"
)

// Set with go build -ldflags '-X main.version=...'.
var version = "dev"

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Stdout, os.Stderr); err != nil {
		fmt.Fprintln(os.Stderr, "server-status:", err)
		os.Exit(1)
	}
}

const usage = `Usage: server-status <command> [options]

Commands:
  serve         Serve the embedded dashboard and authenticated API
  collect         Collect one Linux telemetry snapshot (no HTTP listener)
  config check    Validate the configuration file without starting work
  config migrate  Convert 5.x or 6.x configuration files to the current format
  version         Print the application and Go versions
  help            Show this help

Run "server-status <command> --help" for options. Both serve and collect read
the same configuration file; the collector runs separately with its own
permissions, using the same binary.
`

func run(ctx context.Context, args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 {
		_, err := io.WriteString(stdout, usage)
		return err
	}
	switch args[0] {
	case "help", "--help", "-h":
		if len(args) != 1 {
			return fmt.Errorf("help does not accept arguments")
		}
		_, err := io.WriteString(stdout, usage)
		return err
	case "version":
		if len(args) != 1 {
			return fmt.Errorf("version does not accept arguments")
		}
		_, err := fmt.Fprintf(stdout, "server-status %s (%s, %s/%s)\n", version, runtime.Version(), runtime.GOOS, runtime.GOARCH)
		return err
	case "serve":
		return serve(ctx, args[1:], stdout, stderr)
	case "collect":
		flags := flag.NewFlagSet("collect", flag.ContinueOnError)
		flags.SetOutput(stderr)
		// The collector usually runs as root: it never guesses a file from the
		// working directory.
		path := flags.String("config", "", "configuration path (required)")
		if err := parseFlags(flags, args[1:]); err != nil {
			return helpResult(err)
		}
		if *path == "" {
			return fmt.Errorf("collect requires --config with an explicit configuration path")
		}
		settings, err := config.Load(*path)
		if err != nil {
			return err
		}
		return collector.Run(ctx, settings)
	case "config":
		if len(args) < 2 || args[1] != "check" && args[1] != "migrate" {
			return fmt.Errorf("usage: server-status config check|migrate [options]")
		}
		if args[1] == "migrate" {
			return migrate(args[2:], stdout, stderr)
		}
		flags := flag.NewFlagSet("config check", flag.ContinueOnError)
		flags.SetOutput(stderr)
		path := flags.String("config", "", "configuration path (default: config.json in the working directory)")
		if err := parseFlags(flags, args[2:]); err != nil {
			return helpResult(err)
		}
		settings, err := config.Load(*path)
		if err != nil {
			return err
		}
		// Saved settings are reported, not fatal: the collector falls back to
		// the file's monitoring section when they are rejected.
		if effective := settings.EffectiveMonitoring(); effective.Error != "" {
			fmt.Fprintln(stdout, "Note:", effective.Error+"; the file's monitoring section is in use.")
		} else if count := len(effective.Overrides); count > 0 {
			fmt.Fprintf(stdout, "Note: %d settings changed on the dashboard override this file: %s.\n", count, strings.Join(effective.Overrides, ", "))
		}
		_, err = fmt.Fprintln(stdout, "Configuration is valid.")
		return err
	default:
		return fmt.Errorf("unknown command %q; run server-status --help", args[0])
	}
}

func parseFlags(flags *flag.FlagSet, args []string) error {
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected arguments; run server-status %s --help", flags.Name())
	}
	return nil
}

func helpResult(err error) error {
	if errors.Is(err, flag.ErrHelp) {
		return nil
	}
	return err
}

func serve(ctx context.Context, args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("serve", flag.ContinueOnError)
	flags.SetOutput(stderr)
	path := flags.String("config", "", "configuration path (default: config.json in the working directory)")
	listen := flags.String("listen", "", "override listen address, e.g. 127.0.0.1:4000 or [::1]:4000")
	apiOnly := flags.Bool("api-only", false, "serve only /api endpoints (for frontend development or external static hosting)")
	if err := parseFlags(flags, args); err != nil {
		return helpResult(err)
	}
	settings, err := config.Load(*path)
	if err != nil {
		return err
	}
	address := settings.Server.Listen
	if *listen != "" {
		if err := config.ValidateListen(*listen); err != nil {
			return fmt.Errorf("listen %w", err)
		}
		address = *listen
	}
	handler, err := newHandler(config.NewStore(settings), address, *apiOnly)
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp", address)
	if err != nil {
		return fmt.Errorf("listen: %w", err)
	}
	defer listener.Close()
	fmt.Fprintf(stdout, "http://%s/\n", listener.Addr())
	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	served := make(chan error, 1)
	go func() {
		served <- server.Serve(listener)
	}()
	select {
	case err := <-served:
		return serveResult(err)
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdownCtx); err != nil {
			server.Close()
			return fmt.Errorf("HTTP shutdown: %w", err)
		}
		return serveResult(<-served)
	}
}

func serveResult(err error) error {
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("serve: %w", err)
	}
	return nil
}

// migrate prints the converted configuration to stdout and follow-up notes to
// stderr, so the result can be redirected into a new private file.
func migrate(args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("config migrate", flag.ContinueOnError)
	flags.SetOutput(stderr)
	api := flags.String("config", "", "6.x configuration or 5.x API configuration path (required)")
	collectorPath := flags.String("collector", "", "5.x collector configuration path (optional)")
	if err := parseFlags(flags, args); err != nil {
		return helpResult(err)
	}
	if *api == "" {
		return fmt.Errorf("config migrate requires --config with the configuration to convert")
	}
	converted, notes, err := config.Migrate(*api, *collectorPath)
	if err != nil {
		return err
	}
	body, err := json.MarshalIndent(converted, "", "  ")
	if err != nil {
		return err
	}
	for _, note := range notes {
		fmt.Fprintln(stderr, "Note:", note)
	}
	_, err = fmt.Fprintf(stdout, "%s\n", body)
	return err
}
