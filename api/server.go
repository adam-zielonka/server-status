package main

import (
	"context"
	"net/http"

	"status/auth"
	"status/config"
	"status/mods"
	"status/respond"
	"status/web"
)

// source answers with a reading as a JSON envelope. Authentication and the
// module switch are applied by the caller.
func source[T any](read func(context.Context) (T, error)) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := read(r.Context())
		if err != nil {
			respond.Errors(w, http.StatusInternalServerError, err.Error())
			return
		}
		respond.Data(w, data)
	})
}

func plain[T any](read func() (T, error)) http.Handler {
	return source(func(context.Context) (T, error) { return read() })
}

func newHandler(store *config.Store, listen string, apiOnly bool) (http.Handler, error) {
	auth.Configure(store.Server())
	snapshots := mods.NewSnapshots(store.Collector())
	mux := http.NewServeMux()
	get := func(path string, handler http.Handler) {
		mux.Handle("/api/"+path, allow(handler, http.MethodGet))
	}
	get("auth", http.HandlerFunc(auth.Handler))
	get("ok", auth.Wrapper(func() (string, error) { return "ok", nil }))
	// The host name identifies the server in every view, so system
	// information has no switch of its own.
	get("system", auth.Wrapper(mods.System))
	get("memory", module(store, plain(mods.Memory), config.ModuleResources, config.ModuleSystem))
	get("load-average", module(store, plain(mods.LoadAvg), config.ModuleSystem))
	get("file-system", module(store, plain(mods.FileSystem), config.ModuleResources, config.ModuleFilesystems))
	get("net", module(store, plain(mods.Net), config.ModuleNetwork))
	get("services", module(store, source(func(ctx context.Context) ([]mods.Service, error) {
		return mods.PortChecks(ctx, store.Effective().Monitoring.Ports)
	}), config.ModulePorts))
	get("telemetry", auth.Require(http.HandlerFunc(snapshots.Telemetry)))
	get("history", module(store, http.HandlerFunc(snapshots.History), config.ModuleResources, config.ModuleDirectories))
	mux.Handle("/api/settings", allow(auth.Require(settingsHandler(store, listen)), http.MethodGet, http.MethodPatch, http.MethodDelete))

	// Unknown API paths must never return the dashboard HTML.
	mux.HandleFunc("/api", http.NotFound)
	mux.HandleFunc("/api/", http.NotFound)

	if !apiOnly {
		frontend, err := web.Handler()
		if err != nil {
			return nil, err
		}
		mux.Handle("/", frontend)
	}
	return mux, nil
}
