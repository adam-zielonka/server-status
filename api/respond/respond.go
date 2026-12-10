// Package respond writes the API's JSON envelope: {"data": ...} on success and
// {"errors": [...]} with an HTTP error status on failure.
package respond

import (
	"encoding/json"
	"net/http"
)

type envelope struct {
	Data   any      `json:"data,omitempty"`
	Errors []string `json:"errors,omitempty"`
}

func write(w http.ResponseWriter, status int, body envelope) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	encoded, err := json.Marshal(body)
	if err != nil {
		status, encoded = http.StatusInternalServerError, []byte(`{"errors":["Response could not be encoded"]}`)
	}
	w.WriteHeader(status)
	w.Write(encoded)
}

func Data(w http.ResponseWriter, data any) { write(w, http.StatusOK, envelope{Data: data}) }

func Errors(w http.ResponseWriter, status int, messages ...string) {
	write(w, status, envelope{Errors: messages})
}
