package kosync

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"golang.org/x/crypto/scrypt"
)

const sessionCookie = "biblioteca_session"
const sessionLifetime = 365 * 24 * time.Hour
const webMedia = "application/json; charset=utf-8"

type PasswordSessions struct {
	config   *WebConfig
	failures attemptLedger
	work     chan struct{}
}

func NewPasswordSessions(cfg *WebConfig) *PasswordSessions {
	return &PasswordSessions{config: cfg, failures: attemptLedger{hits: map[string]failedAttempt{}}, work: make(chan struct{}, 4)}
}

func PasswordConfiguration(password string) (WebConfig, error) {
	if jsLen(password) < 8 || jsLen(password) > 256 {
		return WebConfig{}, errors.New("Use uma senha de 8 a 256 caracteres.")
	}
	saltBytes := make([]byte, 16)
	if _, err := rand.Read(saltBytes); err != nil {
		return WebConfig{}, err
	}
	salt := hex.EncodeToString(saltBytes)
	digest, err := derivePassword(password, salt)
	if err != nil {
		return WebConfig{}, err
	}
	key, err := randomURL(32)
	return WebConfig{Salt: salt, Digest: hex.EncodeToString(digest), SessionKey: key}, err
}

func derivePassword(password, salt string) ([]byte, error) {
	return scrypt.Key([]byte(password), []byte(salt), 1<<14, 8, 1, 64)
}

func (p *PasswordSessions) sign(value string) string {
	mac := hmac.New(sha256.New, []byte(p.config.SessionKey))
	_, _ = io.WriteString(mac, value)
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (p *PasswordSessions) valid(token string) bool {
	if p.config == nil || len(token) > 1024 {
		return false
	}
	payload, signature, found := strings.Cut(token, ".")
	if !found || strings.Contains(signature, ".") || !same(signature, p.sign(payload)) {
		return false
	}
	body, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil {
		return false
	}
	var claims struct{ Expires int64 }
	return json.Unmarshal(body, &claims) == nil && claims.Expires > time.Now().UnixMilli()
}

func (p *PasswordSessions) Request(r *http.Request) bool {
	cookie, err := r.Cookie(sessionCookie)
	return err == nil && p.valid(cookie.Value)
}

func (p *PasswordSessions) login(password string) (string, error) {
	if p.config == nil || jsLen(password) > 256 {
		return "", nil
	}
	expected, err := hex.DecodeString(p.config.Digest)
	if err != nil {
		return "", nil
	}
	value, err := derivePassword(password, p.config.Salt)
	if err != nil {
		return "", err
	}
	if subtle.ConstantTimeCompare(value, expected) != 1 {
		return "", nil
	}
	nonce, err := randomURL(18)
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(map[string]any{"expires": time.Now().Add(sessionLifetime).UnixMilli(), "nonce": nonce})
	if err != nil {
		return "", err
	}
	raw := base64.RawURLEncoding.EncodeToString(payload)
	return raw + "." + p.sign(raw), nil
}

func originAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	return origin == "" || origin == "http://"+r.Host || origin == "https://"+r.Host
}

var localHost = regexp.MustCompile(`^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$`)

func sessionHeader(r *http.Request, token string) *http.Cookie {
	maxAge := -1
	if token != "" {
		maxAge = int(sessionLifetime.Seconds())
	}
	return &http.Cookie{Name: sessionCookie, Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode,
		MaxAge: maxAge, Secure: r.Header.Get("X-Forwarded-Proto") == "https" || !localHost.MatchString(r.Host)}
}

func (p *PasswordSessions) Handle(w http.ResponseWriter, r *http.Request, authenticated bool) bool {
	path := r.URL.EscapedPath()
	if path == "/api/access" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
		result := map[string]bool{"canWrite": authenticated}
		if p.config != nil {
			result["canAuthenticate"] = true
		}
		sendJSON(w, 200, webMedia, result)
		return true
	}
	if path != "/api/session" {
		return false
	}
	send := func(status int, message string) {
		sendJSON(w, status, webMedia, map[string]string{"error": message})
	}
	if !originAllowed(r) {
		send(403, "Origem não autorizada.")
		return true
	}
	if r.Method == http.MethodDelete {
		http.SetCookie(w, sessionHeader(r, ""))
		sendJSON(w, 200, webMedia, map[string]bool{"canWrite": false})
		return true
	}
	if r.Method != http.MethodPost {
		send(405, "Método não permitido.")
		return true
	}
	if p.config == nil {
		send(503, "A senha do portal ainda não foi configurada.")
		return true
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 4096))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			send(413, "Pedido grande demais.")
		} else {
			send(400, "Pedido inválido.")
		}
		return true
	}
	var payload struct{ Password *string }
	if err := json.Unmarshal(raw, &payload); err != nil {
		// The payload may be valid JSON with a non-string password. It
		// still counts as a denied authentication, like the legacy hub.
		if !json.Valid(raw) {
			send(400, "Pedido inválido.")
			return true
		}
	}
	ip := socketAddress(r)
	if p.failures.record(ip, 10, false) == throttled {
		send(429, "Muitas tentativas. Aguarde um minuto.")
		return true
	}
	if payload.Password == nil {
		send(401, "Senha incorreta.")
		return true
	}
	select {
	case p.work <- struct{}{}:
		defer func() { <-p.work }()
	case <-r.Context().Done():
		return true
	}
	token, err := p.login(*payload.Password)
	if token == "" || err != nil {
		send(401, "Senha incorreta.")
		return true
	}
	p.failures.clear(ip)
	http.SetCookie(w, sessionHeader(r, token))
	sendJSON(w, 200, webMedia, map[string]bool{"canWrite": true})
	return true
}
