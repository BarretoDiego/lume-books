package kosync

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/png"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	pairing "github.com/barretodiego/biblioteca/server-go/internal/pairingv2"
	"github.com/skip2/go-qrcode"
)

func TestSuitePairingAcrossListeners(t *testing.T) {
	ti := newTestInstall(t, "https://books.example.org", "https://books-fallback.example.org")
	writeTestFile(t, ti.state, map[string]any{"version": 1, "updatedAt": "2026-01-01T00:00:00.000Z", "books": map[string]any{"v1-1": map[string]any{"status": "reading", "notes": "private fixture note"}}})
	owner := map[string]string{"Cookie": ti.cookie}
	basic := "Basic " + base64.StdEncoding.EncodeToString([]byte(ti.config.Username+":"+ti.config.Password))
	call := func(want int, method, base, path, body string, headers map[string]string) string {
		t.Helper()
		status, result := ti.do(t, method, base+path, body, headers)
		if status != want {
			t.Fatalf("%s %s: expected %d, got %d: %s", method, path, want, status, result)
		}
		return result
	}
	for _, base := range []string{ti.appURL, ti.gateway} {
		call(403, http.MethodPost, base, "/v1/admin/pair/secret", "", nil)
		call(403, http.MethodGet, base, "/v1/admin/devices", "", nil)
		call(401, http.MethodGet, base, "/v1/pair", "", nil)
		var manifest struct {
			Pairing struct{ Scheme, ClaimPath string }
		}
		data := call(200, http.MethodGet, base, "/.well-known/suite-service.json", "", nil)
		if err := json.Unmarshal([]byte(data), &manifest); err != nil || manifest.Pairing.Scheme != "lume-books://pair" ||
			manifest.Pairing.ClaimPath != "/v1/pair/claim" {
			t.Fatalf("unexpected discovery: %s", data)
		}
	}
	if got, err := pairing.ComputeVerificationCode(pairing.TestVector.Secret, pairing.TestVector.Nonce); err != nil || got != "625877" {
		t.Fatalf("unexpected Suite vector %s (%v)", got, err)
	}

	var invitation struct {
		pairing.SecretResponse
		BrowserURL string
		QR         string
	}
	data := call(201, http.MethodPost, ti.appURL, "/v1/admin/pair/secret", "", owner)
	if err := json.Unmarshal([]byte(data), &invitation); err != nil {
		t.Fatal(err)
	}
	invite, err := pairing.ParsePairingURI(invitation.URI)
	if err != nil || invite.Pair != invitation.Secret || len(invite.URLs) != 2 {
		t.Fatalf("unexpected QR payload: %v", err)
	}
	qrURL, err := url.Parse(invitation.BrowserURL)
	if err != nil || qrURL.Scheme != "https" || qrURL.RawQuery != "" {
		t.Fatal("invite must include an HTTPS link with the protocol payload in the fragment")
	}
	fragment, err := url.ParseQuery(qrURL.EscapedFragment())
	if err != nil || fragment.Get("suite-pair") != invitation.URI {
		t.Fatal("browser invite does not preserve the native pairing URI")
	}
	encoded := strings.TrimPrefix(invitation.QR, "data:image/png;base64,")
	image, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil {
		t.Fatal(err)
	}
	expectedQR, err := qrcode.Encode(invitation.BrowserURL, qrcode.Medium, 256)
	if err != nil || !bytes.Equal(expectedQR, image) {
		t.Fatal("QR does not encode the browser invite")
	}
	if config, err := png.DecodeConfig(bytes.NewReader(image)); err != nil || config.Width != 256 {
		t.Fatalf("invalid QR image: %v", err)
	}

	nonce := pairing.TestVector.Nonce
	expected, _ := pairing.ComputeVerificationCode(invitation.Secret, nonce)
	claimJSON, _ := json.Marshal(pairing.ClaimInput{Secret: invitation.Secret, Device: "Leitor de teste", Nonce: nonce, Platform: "web"})
	data = call(202, http.MethodPost, ti.gateway, "/v1/pair/claim", string(claimJSON), nil)
	var claim pairing.ClaimResponse
	if err := json.Unmarshal([]byte(data), &claim); err != nil || claim.Code != expected || claim.ExpiresInSec != 120 {
		t.Fatalf("unexpected claim: %+v (%v)", claim, err)
	}
	secret := map[string]string{"X-Pair-Secret": invitation.Secret}
	poll := "/v1/pair/claim/" + claim.RequestID
	call(200, http.MethodGet, ti.gateway, poll, "", secret)
	pending := call(200, http.MethodGet, ti.appURL, "/v1/admin/pair/pending", "", owner)
	if !strings.Contains(pending, claim.Code) {
		t.Fatal("owner has no verification code")
	}
	call(403, http.MethodPost, ti.gateway, "/v1/admin/pair/approve/"+claim.RequestID, "", nil)
	call(200, http.MethodPost, ti.gateway, "/v1/admin/pair/approve/"+claim.RequestID, `{"role":"owner"}`,
		map[string]string{"Authorization": basic})
	call(410, http.MethodPost, ti.gateway, "/v1/pair/claim", string(claimJSON), nil)

	var approved pairing.PollResponse
	data = call(200, http.MethodGet, ti.gateway, poll, "", secret)
	if err := json.Unmarshal([]byte(data), &approved); err != nil || approved.Status != pairing.ClaimApproved ||
		approved.Role != pairing.RoleFriend || approved.Token == "" || approved.User == nil ||
		len(approved.User.Scopes) != 1 || approved.User.Scopes[0] != suiteReadScope {
		t.Fatalf("expected a scoped, approved reader (%v)", err)
	}
	bearer := map[string]string{"Authorization": "Bearer " + approved.Token}
	call(200, http.MethodGet, ti.gateway, "/v1/pair", "", bearer)
	call(403, http.MethodGet, ti.gateway, "/v1/admin/devices", "", bearer)
	call(403, http.MethodGet, ti.gateway, "/api/sync/config", "", bearer)
	if catalog := call(200, http.MethodGet, ti.gateway, "/api/catalog", "", owner); !strings.Contains(catalog, "private fixture note") {
		t.Fatal("the owner must keep access to the private note")
	}
	catalog := call(200, http.MethodGet, ti.gateway, "/v1/library/catalog", "", bearer)
	if strings.Contains(catalog, "private fixture note") || !strings.Contains(catalog, "Livro v1-1") {
		t.Fatal("paired catalog did not provide scoped library data")
	}

	request, err := http.NewRequest(http.MethodPost, ti.gateway+"/v1/pair/session", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Authorization", bearer["Authorization"])
	request.Header.Set("X-Forwarded-Proto", "https")
	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	cookies := response.Cookies()
	if response.StatusCode != 200 || len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure ||
		cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Path != "/v1/" {
		t.Fatal("browser cookie does not preserve the scoped secure session")
	}
	browser := map[string]string{"Cookie": cookies[0].Name + "=" + cookies[0].Value}
	call(200, http.MethodGet, ti.gateway, "/v1/pair", "", browser)
	call(200, http.MethodPost, ti.gateway, poll+"/ack", "", secret)
	data = call(200, http.MethodGet, ti.gateway, poll, "", secret)
	if strings.Contains(data, approved.Token) {
		t.Fatal("token remained available after acknowledgment")
	}

	devicesPath := filepath.Join(filepath.Dir(ti.state), "devices.json")
	raw, err := os.ReadFile(devicesPath)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(devicesPath)
	if err != nil || info.Mode().Perm() != 0o600 || bytes.Contains(raw, []byte(approved.Token)) ||
		!bytes.Contains(raw, []byte(pairing.SHA256Hex(approved.Token))) {
		t.Fatal("device store must persist only the hash with mode 0600")
	}
	reopened, err := pairing.NewServer(pairing.ServerOptions{DevicesFile: devicesPath})
	if err != nil || reopened.AuthenticateToken(approved.Token) == nil {
		t.Fatal("scope did not persist after reopening the store")
	}

	call(200, http.MethodDelete, ti.appURL, "/v1/admin/devices/"+approved.DeviceID, "", owner)
	call(401, http.MethodGet, ti.gateway, "/v1/pair", "", bearer)
	call(401, http.MethodGet, ti.gateway, "/v1/library/catalog", "", browser)
	call(200, http.MethodGet, ti.gateway, "/users/auth", "", map[string]string{
		"X-Auth-User": ti.config.Username, "X-Auth-Key": digest(ti.config.Password),
	})
}
