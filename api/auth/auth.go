package auth

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"slices"
	"status/config"
	"status/respond"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	sessionIssuer   = "server-status"
	sessionAudience = "server-status-api"
	sessionUse      = "session"
)

// sessionClaims deliberately rejects the legacy, nonexpiring name-only token.
type sessionClaims struct {
	Name     string `json:"name"`
	TokenUse string `json:"token_use"`
	jwt.RegisteredClaims
}

type Auth struct {
	Token string `json:"token"`
}

// RateLimiter is a fixed-window attempt counter per direct peer address.
type RateLimiter struct {
	mu          sync.Mutex
	attempts    map[string]*rateLimitEntry
	maxAttempts int
	window      time.Duration
}

type rateLimitEntry struct {
	count     int
	resetTime time.Time
}

var limiter = &RateLimiter{
	attempts:    make(map[string]*rateLimitEntry),
	maxAttempts: 5,
	window:      time.Minute,
}

func (rl *RateLimiter) Allow(ip string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	// Expired buckets are dropped as the table grows; no background task.
	if len(rl.attempts) >= 1024 {
		rl.removeExpired(now)
	}
	entry, exists := rl.attempts[ip]
	if !exists || now.After(entry.resetTime) {
		rl.attempts[ip] = &rateLimitEntry{count: 1, resetTime: now.Add(rl.window)}
		return true
	}
	if entry.count >= rl.maxAttempts {
		return false
	}
	entry.count++
	return true
}

func (rl *RateLimiter) Cleanup() {
	rl.mu.Lock()
	defer rl.mu.Unlock()
	rl.removeExpired(time.Now())
}

func (rl *RateLimiter) removeExpired(now time.Time) {
	for ip, entry := range rl.attempts {
		if now.After(entry.resetTime) {
			delete(rl.attempts, ip)
		}
	}
}

// configured holds the credentials read from the root-owned file at startup.
var configured atomic.Pointer[config.Server]

// Configure installs the sign-in settings used by all handlers.
func Configure(server config.Server) {
	server.Users = slices.Clone(server.Users)
	configured.Store(&server)
}

func current() config.Server {
	if server := configured.Load(); server != nil {
		return *server
	}
	return config.Server{}
}

// Require rejects requests without a valid session before calling next.
func Require(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || ValidateToken(token) != nil {
			respond.Errors(w, http.StatusUnauthorized, "Not authenticated")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func Wrapper[T any](f func() (T, error)) http.HandlerFunc {
	return WrapperContext(func(context.Context) (T, error) { return f() })
}

// WrapperContext serves an authenticated source as a JSON envelope.
func WrapperContext[T any](f func(context.Context) (T, error)) http.HandlerFunc {
	return Require(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := f(r.Context())
		if err != nil {
			respond.Errors(w, http.StatusInternalServerError, err.Error())
			return
		}
		respond.Data(w, data)
	})).ServeHTTP
}

// Handler exchanges HTTP Basic credentials for a session token.
func Handler(w http.ResponseWriter, r *http.Request) {
	if !limiter.Allow(clientAddress(r)) {
		respond.Errors(w, http.StatusTooManyRequests, "Too many authentication attempts. Please try again later.")
		return
	}
	user, pass, ok := r.BasicAuth()
	server := current()
	if !ok || server.CheckPassword(user, pass) != nil {
		respond.Errors(w, http.StatusUnauthorized, "Invalid credentials")
		return
	}
	token, err := issueSession(server, user, time.Now())
	if err != nil {
		respond.Errors(w, http.StatusInternalServerError, "Failed to generate authentication token")
		return
	}
	respond.Data(w, Auth{Token: token})
}

// Forwarding headers are supplied by the caller unless a trusted proxy strips
// them. Key the limiter by the direct peer, without its ephemeral source port.
func clientAddress(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// sessionSigningKey uses a domain-separated HMAC and a JSON array encoding so
// neither field boundaries nor a password change can reuse another user's key.
// Looking up the unverified identity selects a key only: callers must verify the
// signature and all claims before granting access.
func sessionSigningKey(settings config.Server, name string) ([]byte, error) {
	user, err := settings.FindUser(name)
	if err != nil || name == "" || settings.Secret == "" {
		return nil, fmt.Errorf("invalid session identity")
	}
	identity, err := json.Marshal([2]string{user.Name, user.Password})
	if err != nil {
		return nil, fmt.Errorf("invalid session identity")
	}
	mac := hmac.New(sha256.New, []byte(settings.Secret))
	mac.Write([]byte("server-status/session-signing-key/v1\x00"))
	mac.Write(identity)
	return mac.Sum(nil), nil
}

func issueSession(settings config.Server, name string, now time.Time) (string, error) {
	key, err := sessionSigningKey(settings, name)
	if err != nil || settings.SessionTTLSeconds < config.MinSessionTTLSeconds || settings.SessionTTLSeconds > config.MaxSessionTTLSeconds {
		return "", fmt.Errorf("invalid session settings")
	}
	claims := sessionClaims{
		Name:     name,
		TokenUse: sessionUse,
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    sessionIssuer,
			Subject:   name,
			Audience:  jwt.ClaimStrings{sessionAudience},
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Duration(settings.SessionTTLSeconds) * time.Second)),
		},
	}
	return jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString(key)
}

func ValidateToken(tokenString string) error {
	return validateTokenAt(tokenString, time.Now)
}

func validateTokenAt(tokenString string, now func() time.Time) error {
	settings := current()
	claims := &sessionClaims{}
	token, err := jwt.ParseWithClaims(tokenString, claims, func(token *jwt.Token) (any, error) {
		parsed, ok := token.Claims.(*sessionClaims)
		// An attacker controls these fields until signature verification. Use only
		// an existing, exact identity to choose the key; never authorize here.
		if !ok || parsed.Name == "" || parsed.Subject != parsed.Name || parsed.TokenUse != sessionUse {
			return nil, fmt.Errorf("invalid session identity")
		}
		return sessionSigningKey(settings, parsed.Subject)
	}, jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithExpirationRequired(), jwt.WithIssuer(sessionIssuer),
		jwt.WithAudience(sessionAudience), jwt.WithIssuedAt(), jwt.WithTimeFunc(now))
	// Do not return parser errors, which may embed attacker-controlled claims.
	if err != nil || token == nil || !token.Valid || claims.IssuedAt == nil || claims.ExpiresAt == nil {
		return fmt.Errorf("invalid session")
	}
	lifetime := claims.ExpiresAt.Sub(claims.IssuedAt.Time)
	if lifetime <= 0 || lifetime > time.Duration(config.MaxSessionTTLSeconds)*time.Second {
		return fmt.Errorf("invalid session")
	}
	return nil
}
