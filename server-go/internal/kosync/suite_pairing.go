package kosync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"time"

	pairing "github.com/barretodiego/biblioteca/server-go/internal/pairingv2"
	"github.com/skip2/go-qrcode"
)

const (
	suitePairScheme = "lume-books"
	suiteReadScope  = "library:read"
	suitePairCookie = "lume_device"
)

var suiteCapabilities = []string{"catalog", "epub-reader", "audiobooks", "kosync", "opds", "offline-sync"}

type suitePairing struct {
	devices *pairing.Server
	invite  pairing.QRPayload
	claims  *pairing.SlidingWindowRateLimiter
	polls   *pairing.SlidingWindowRateLimiter
}

func newSuitePairing(cfg AppConfig) (*suitePairing, error) {
	addresses := cfg.PairingURLs
	if len(addresses) == 0 && strings.HasPrefix(cfg.PublicURL, "https://") {
		addresses = []string{cfg.PublicURL}
	}
	invite := pairing.QRPayload{Scheme: suitePairScheme, Name: "Lume Books", URLs: addresses, FP: cfg.PairingFingerprint}
	if len(addresses) != 0 {
		for _, address := range addresses {
			u, err := url.Parse(address)
			if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil ||
				u.Path != "" && u.Path != "/" || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" {
				return nil, errors.New("BIBLIOTECA_PAIR_URLS deve conter origens HTTPS")
			}
		}
		check := invite
		check.Pair = pairing.TestVector.Secret
		if _, err := pairing.BuildPairingURI(check); err != nil {
			return nil, fmt.Errorf("configuração de pareamento TLS: %w", err)
		}
	}
	devices, err := pairing.NewServer(pairing.ServerOptions{DevicesFile: filepath.Join(filepath.Dir(cfg.SyncConfigFile), "devices.json")})
	if err != nil {
		return nil, fmt.Errorf("load Lume Books paired devices: %w", err)
	}
	return &suitePairing{
		devices: devices, invite: invite,
		claims: pairing.NewSlidingWindowRateLimiter(pairing.DefaultClaimRateLimit, time.Minute, nil),
		polls:  pairing.NewSlidingWindowRateLimiter(pairing.DefaultPollRateLimit, time.Minute, nil),
	}, nil
}

// WithSuitePairing mounts one pairing service in front of each normal listener,
// preserving KOSync's separate account protocol and existing web sessions.
func (a *App) WithSuitePairing(next http.Handler) http.Handler {
	p := a.pairing
	if p == nil {
		return next
	}
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/admin/pair/secret", p.createInvite)
	mux.HandleFunc("GET /v1/admin/pair/pending", func(w http.ResponseWriter, _ *http.Request) {
		sendJSON(w, 200, webMedia, map[string]any{"pending": p.devices.Pending()})
	})
	mux.HandleFunc("POST /v1/admin/pair/approve/{id}", p.approve)
	mux.HandleFunc("POST /v1/admin/pair/deny/{id}", func(w http.ResponseWriter, r *http.Request) {
		suiteResult(w, 200, map[string]bool{"ok": true}, p.devices.Deny(r.PathValue("id")))
	})
	mux.HandleFunc("GET /v1/admin/devices", func(w http.ResponseWriter, _ *http.Request) {
		sendJSON(w, 200, webMedia, map[string]any{"devices": p.devices.Devices(), "pairingAvailable": len(p.invite.URLs) != 0})
	})
	mux.HandleFunc("DELETE /v1/admin/devices/{id}", p.revoke)
	mux.HandleFunc("POST /v1/pair/claim", p.claim)
	mux.HandleFunc("GET /v1/pair/claim/{id}", p.poll)
	mux.HandleFunc("POST /v1/pair/claim/{id}/ack", p.ack)
	mux.HandleFunc("GET /v1/pair", func(w http.ResponseWriter, r *http.Request) {
		device := p.libraryDevice(r)
		if device == nil {
			suiteError(w, 401, "unauthorized", "Aparelho sem autorização.")
			return
		}
		sendJSON(w, 200, webMedia, map[string]any{
			"name": p.invite.Name, "app": "biblioteca", "version": readAppVersion(a.cfg.AppRoot),
			"deviceId": device.ID, "role": device.Role, "capabilities": suiteCapabilities,
		})
	})
	mux.HandleFunc("POST /v1/pair/session", p.startSession)
	mux.HandleFunc("DELETE /v1/pair/session", func(w http.ResponseWriter, r *http.Request) {
		p.setCookie(w, r, "", -1)
		sendJSON(w, 200, webMedia, map[string]bool{"ok": true})
	})
	mux.HandleFunc("GET /v1/library/catalog", func(w http.ResponseWriter, r *http.Request) {
		if p.libraryDevice(r) == nil {
			suiteError(w, 401, "unauthorized", "Aparelho sem autorização.")
			return
		}
		// Treat a device as a public reader even when it also has an owner
		// session in this browser, or the host has no owner web password.
		ctx := context.WithValue(r.Context(), requestKey{}, &requestState{publicRead: true})
		r = r.WithContext(ctx)
		if err := a.serveCatalog(w, r); err != nil {
			a.sendError(w, r, err)
		}
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := appRoute(r)
		if path != "/v1/pair" && path != "/v1/admin/devices" && path != "/v1/library/catalog" &&
			!strings.HasPrefix(path, "/v1/pair/") && !strings.HasPrefix(path, "/v1/admin/pair/") &&
			!strings.HasPrefix(path, "/v1/admin/devices/") {
			next.ServeHTTP(w, r)
			return
		}
		if !originAllowed(r) {
			suiteError(w, 403, "forbidden", "Origem não autorizada.")
			return
		}
		if strings.HasPrefix(path, "/v1/admin/") && !a.suiteOwner(r) {
			suiteError(w, 403, "forbidden", "Entre na administração da biblioteca.")
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (a *App) suiteOwner(r *http.Request) bool {
	if a.sessions != nil && a.sessions.Request(r) {
		return true
	}
	user, password, ok := r.BasicAuth()
	return ok && same(user, a.config.Username) && same(password, a.config.Password)
}

func (p *suitePairing) createInvite(w http.ResponseWriter, r *http.Request) {
	if len(p.invite.URLs) == 0 {
		suiteError(w, 503, "pair_url_unavailable", "Configure uma origem HTTPS para gerar convites.")
		return
	}
	secret, err := p.devices.CreateSecret()
	if err != nil {
		suiteResult(w, 201, secret, err)
		return
	}
	payload := p.invite
	payload.Pair = secret.Secret
	secret.URI, err = pairing.BuildPairingURI(payload)
	if err != nil {
		suiteResult(w, 201, nil, err)
		return
	}
	browserOrigin := p.invite.URLs[0]
	for _, address := range p.invite.URLs {
		origin, _ := url.Parse(address) // The configured origin was validated at startup.
		if strings.EqualFold(origin.Host, r.Host) {
			browserOrigin = address
			break
		}
	}
	browserURL := strings.TrimRight(browserOrigin, "/") + "/#suite-pair=" + url.QueryEscape(secret.URI)
	png, err := qrcode.Encode(browserURL, qrcode.Medium, 256)
	suiteResult(w, 201, struct {
		pairing.SecretResponse
		BrowserURL string `json:"browserUrl"`
		QR         string `json:"qr"`
	}{secret, browserURL, "data:image/png;base64," + base64.StdEncoding.EncodeToString(png)}, err)
}

func (p *suitePairing) approve(w http.ResponseWriter, r *http.Request) {
	device, err := p.devices.Approve(r.PathValue("id"), pairing.ApproveOptions{
		Role: pairing.RoleFriend, User: &pairing.PairedUserInfo{Scopes: []string{suiteReadScope}},
	})
	suiteResult(w, 200, map[string]any{"device": device}, err)
}

func (p *suitePairing) revoke(w http.ResponseWriter, r *http.Request) {
	revoked, err := p.devices.Revoke(r.PathValue("id"))
	status := http.StatusNotFound
	if revoked {
		status = http.StatusOK
	}
	suiteResult(w, status, map[string]bool{"ok": revoked}, err)
}

func (p *suitePairing) claim(w http.ResponseWriter, r *http.Request) {
	if !pairRateAllowed(w, r, p.claims) {
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
	var input pairing.ClaimInput
	var tooLarge *http.MaxBytesError
	switch {
	case errors.As(err, &tooLarge):
		suiteError(w, 413, "payload_too_large", "Pedido grande demais.")
	case err != nil || json.Unmarshal(raw, &input) != nil:
		suiteError(w, 400, "invalid_json", "Pedido inválido.")
	default:
		claim, err := p.devices.Claim(input)
		suiteResult(w, 202, claim, err)
	}
}

func (p *suitePairing) poll(w http.ResponseWriter, r *http.Request) {
	if pairRateAllowed(w, r, p.polls) {
		result, err := p.devices.Poll(r.PathValue("id"), r.Header.Get("X-Pair-Secret"))
		suiteResult(w, 200, result, err)
	}
}

func (p *suitePairing) ack(w http.ResponseWriter, r *http.Request) {
	if pairRateAllowed(w, r, p.polls) {
		suiteResult(w, 200, map[string]bool{"ok": true}, p.devices.Ack(r.PathValue("id"), r.Header.Get("X-Pair-Secret")))
	}
}

func pairRateAllowed(w http.ResponseWriter, r *http.Request, limiter *pairing.SlidingWindowRateLimiter) bool {
	address := socketAddress(r)
	if local := net.ParseIP(address); local != nil && local.IsLoopback() {
		forwarded := r.Header.Get("X-Forwarded-For")
		if i := strings.LastIndexByte(forwarded, ','); i >= 0 {
			forwarded = forwarded[i+1:]
		}
		if ip := net.ParseIP(strings.TrimSpace(forwarded)); ip != nil {
			address = ip.String()
		}
	}
	if !limiter.Allow(address) {
		suiteError(w, 429, "rate_limited", "Muitas tentativas. Aguarde um minuto.")
		return false
	}
	return true
}

func bearerToken(r *http.Request) string {
	parts := strings.Fields(r.Header.Get("Authorization"))
	if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		return parts[1]
	}
	return ""
}

func (p *suitePairing) libraryDevice(r *http.Request) *pairing.PairedDevice {
	token := bearerToken(r)
	if r.Header.Get("Authorization") == "" {
		if cookie, err := r.Cookie(suitePairCookie); err == nil {
			token = cookie.Value
		}
	}
	device := p.devices.AuthenticateToken(token)
	if device != nil && device.User != nil && slices.Contains(device.User.Scopes, suiteReadScope) {
		return device
	}
	return nil
}

func (p *suitePairing) startSession(w http.ResponseWriter, r *http.Request) {
	token := bearerToken(r)
	if token == "" || p.libraryDevice(r) == nil {
		suiteError(w, 401, "unauthorized", "Aparelho sem autorização.")
		return
	}
	p.setCookie(w, r, token, int(sessionLifetime.Seconds()))
	sendJSON(w, 200, webMedia, map[string]bool{"ok": true})
}

func (p *suitePairing) setCookie(w http.ResponseWriter, r *http.Request, token string, maxAge int) {
	secure := r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https" || !localHost.MatchString(r.Host)
	http.SetCookie(w, &http.Cookie{Name: suitePairCookie, Value: token, Path: "/v1/", MaxAge: maxAge,
		HttpOnly: true, Secure: secure, SameSite: http.SameSiteStrictMode})
}

func suiteError(w http.ResponseWriter, status int, code, message string) {
	sendJSON(w, status, webMedia, map[string]string{"error": code, "message": message})
}

func suiteResult(w http.ResponseWriter, status int, value any, err error) {
	var problem *pairing.Error
	switch {
	case err == nil:
		sendJSON(w, status, webMedia, value)
	case errors.As(err, &problem) && problem.Status < 500:
		suiteError(w, problem.Status, problem.Code, problem.Message)
	default:
		suiteError(w, 500, "internal_error", "Não foi possível concluir o pareamento.")
	}
}
