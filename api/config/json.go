package config

import (
	"bytes"
	"encoding/json"
	"io"
	"regexp"
)

var keyPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]*$`)

// strictJSON accepts exactly one JSON object whose keys, at every depth, are
// unique and lowercase. Combined with DisallowUnknownFields this makes field
// matching exact, where encoding/json alone is case-insensitive and keeps the
// last duplicate.
func strictJSON(body []byte) bool {
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.UseNumber()
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') || !strictObject(decoder) {
		return false
	}
	_, err = decoder.Token()
	return err == io.EOF
}

func strictObject(decoder *json.Decoder) bool {
	seen := map[string]bool{}
	for decoder.More() {
		token, err := decoder.Token()
		key, ok := token.(string)
		if err != nil || !ok || seen[key] || !keyPattern.MatchString(key) || !strictValue(decoder) {
			return false
		}
		seen[key] = true
	}
	end, err := decoder.Token()
	return err == nil && end == json.Delim('}')
}

func strictValue(decoder *json.Decoder) bool {
	token, err := decoder.Token()
	if err != nil {
		return false
	}
	switch token {
	case json.Delim('{'):
		return strictObject(decoder)
	case json.Delim('['):
		for decoder.More() {
			if !strictValue(decoder) {
				return false
			}
		}
		end, err := decoder.Token()
		return err == nil && end == json.Delim(']')
	}
	return true
}
