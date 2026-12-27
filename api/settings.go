package main

import (
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"status/auth"
	"status/config"
	"status/respond"
)

// settingsView is what the dashboard's settings pages may see. It never
// includes passwords or the signing secret.
type settingsView struct {
	Editable bool `json:"editable"`
	// Values are the settings in force. Defaults are the configuration file's
	// values, which a setting returns to when reset; Overrides names the
	// settings that currently differ from them.
	Values    config.Monitoring `json:"values"`
	Defaults  config.Monitoring `json:"defaults"`
	Overrides []string          `json:"overrides"`
	UpdatedAt *string           `json:"updated_at"`
	Error     *string           `json:"error"`
	Server    struct {
		Listen            string   `json:"listen"`
		SessionTTLSeconds int      `json:"session_ttl_seconds"`
		Users             []string `json:"users"`
	} `json:"server"`
	Collector struct {
		Enabled               bool              `json:"enabled"`
		DataDir               string            `json:"data_dir"`
		SampleIntervalSeconds int               `json:"sample_interval_seconds"`
		Commands              map[string]string `json:"commands"`
		GitHubConfigDir       string            `json:"github_config_dir"`
	} `json:"collector"`
}

func newSettingsView(store *config.Store, listen string) settingsView {
	effective := store.Effective()
	view := settingsView{Editable: store.Editable(), Values: effective.Monitoring, Defaults: effective.Defaults, Overrides: effective.Overrides}
	if !effective.UpdatedAt.IsZero() {
		at := effective.UpdatedAt.UTC().Format(time.RFC3339)
		view.UpdatedAt = &at
	}
	if effective.Error != "" {
		view.Error = &effective.Error
	}
	server, collector := store.Server(), store.Collector()
	view.Server.Listen, view.Server.SessionTTLSeconds = listen, server.SessionTTLSeconds
	view.Server.Users = []string{}
	for _, user := range server.Users {
		view.Server.Users = append(view.Server.Users, user.Name)
	}
	view.Collector.Enabled, view.Collector.DataDir = collector.Enabled(), collector.DataDir
	view.Collector.SampleIntervalSeconds = collector.SampleIntervalSeconds
	view.Collector.Commands, view.Collector.GitHubConfigDir = collector.CommandRegistry(), collector.GitHubConfigDir
	return view
}

// settingsHandler reads settings, changes single ones (PATCH) or restores all
// of them (DELETE). Requests carry a bearer token rather than a cookie, so a
// cross-site page cannot submit them on the operator's behalf.
func settingsHandler(store *config.Store, listen string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
		case http.MethodPatch:
			if !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
				respond.Errors(w, http.StatusUnsupportedMediaType, "Settings must be sent as JSON")
				return
			}
			body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, config.MaxPanelBytes))
			if err != nil {
				respond.Errors(w, http.StatusRequestEntityTooLarge, "Settings are too large")
				return
			}
			patch, err := config.ParsePatch(body)
			if err != nil {
				respond.Errors(w, http.StatusBadRequest, err.Error())
				return
			}
			problems, err := store.Apply(patch)
			if len(problems) > 0 {
				respond.Errors(w, http.StatusBadRequest, problems[:min(len(problems), 20)]...)
				return
			}
			if !saved(w, err) {
				return
			}
		case http.MethodDelete:
			if !saved(w, store.Reset()) {
				return
			}
		}
		respond.Data(w, newSettingsView(store, listen))
	})
}

func saved(w http.ResponseWriter, err error) bool {
	switch {
	case err == nil:
		return true
	case errors.Is(err, config.ErrNotEditable):
		respond.Errors(w, http.StatusConflict, "Settings cannot be changed on this server")
	default:
		// The underlying error can name private paths.
		respond.Errors(w, http.StatusInternalServerError, "Settings could not be saved")
	}
	return false
}

// module serves a source only to signed-in clients and only while one of the
// named modules is turned on. A module that is off answers 404: the dashboard
// does not request it, and nothing is measured for anyone else.
func module(store *config.Store, handler http.Handler, ids ...string) http.Handler {
	return auth.Require(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !store.Modules().On(ids...) {
			respond.Errors(w, http.StatusNotFound, "This module is turned off in settings")
			return
		}
		handler.ServeHTTP(w, r)
	}))
}

// allow restricts a route to the listed methods, answering others with 405.
func allow(handler http.Handler, methods ...string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !slices.Contains(methods, r.Method) {
			w.Header().Set("Allow", strings.Join(methods, ", "))
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		handler.ServeHTTP(w, r)
	})
}
