package main

import (
	"context"
	"net/http"

	"status/auth"
	"status/config"
	"status/mods"
	"status/web"
)

func newHandler(store *config.Store, listen string, apiOnly bool) (http.Handler, error) {
	auth.Configure(store.Server())
	snapshots := mods.NewSnapshots(store.Collector())
	mux := http.NewServeMux()
	get := func(path string, handler http.Handler) {
		mux.Handle("/api/"+path, allow(handler, http.MethodGet))
	}
	get("auth", http.HandlerFunc(auth.Handler))
	get("ok", auth.Wrapper(func() (string, error) { return "ok", nil }))
	get("system", auth.Wrapper(mods.System))
	get("memory", auth.Wrapper(mods.Memory))
	get("load-average", auth.Wrapper(mods.LoadAvg))
	get("file-system", auth.Wrapper(mods.FileSystem))
	get("net", auth.Wrapper(mods.Net))
	get("services", auth.WrapperContext(func(ctx context.Context) ([]mods.Service, error) {
		return mods.PortChecks(ctx, store.Effective().Monitoring.Ports)
	}))
	get("telemetry", auth.Require(http.HandlerFunc(snapshots.Telemetry)))
	get("history", auth.Require(http.HandlerFunc(snapshots.History)))
	mux.Handle("/api/config", allow(auth.Require(settingsHandler(store, listen)), http.MethodGet, http.MethodPut, http.MethodDelete))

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
