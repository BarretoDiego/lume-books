package kosync

import (
	"crypto/md5"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"time"
)

type WebConfig struct {
	Salt       string `json:"salt"`
	Digest     string `json:"digest"`
	SessionKey string `json:"sessionKey"`
}

type Config struct {
	Version   int        `json:"version"`
	Username  string     `json:"username"`
	Password  string     `json:"password"`
	CreatedAt string     `json:"createdAt"`
	WebAccess *WebConfig `json:"webAccess,omitempty"`
}

func ReadConfig(path string) (Config, error) {
	if data, err := os.ReadFile(path); err == nil {
		return parseConfig(data)
	} else if !errors.Is(err, os.ErrNotExist) {
		return Config{}, err
	}
	secret, err := randomURL(18)
	if err != nil {
		return Config{}, err
	}
	cfg := Config{Version: 1, Username: "biblioteca", Password: secret, CreatedAt: time.Now().UTC().Format("2006-01-02T15:04:05.000Z")}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return Config{}, err
	}
	stage, err := stageWrite(path, append(data, '\n'))
	if err != nil {
		return Config{}, err
	}
	defer os.Remove(stage)
	// Claim the final file without exposing a partial configuration to a
	// concurrent first startup or replacing credentials on disk.
	if err := os.Link(stage, path); errors.Is(err, os.ErrExist) {
		data, err := os.ReadFile(path)
		if err != nil {
			return Config{}, err
		}
		return parseConfig(data)
	} else if err != nil {
		return Config{}, err
	}
	return cfg, nil
}

func parseConfig(raw []byte) (Config, error) {
	var config Config
	err := json.Unmarshal(raw, &config)
	if err != nil {
		return Config{}, err
	}
	if config.Username == "" || config.Password == "" {
		return Config{}, errors.New("KOSync account has no username or password")
	}
	return config, nil
}

func digest(value string) string {
	sum := md5.Sum([]byte(value))
	return hex.EncodeToString(sum[:])
}

func randomURL(size int) (string, error) {
	input := make([]byte, size)
	if _, err := rand.Read(input); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(input), nil
}
