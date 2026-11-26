package kosync

import (
	"bytes"
	"context"
	"net/http"
	"strconv"
)

// InProcessUpstream forwards gateway requests to the application handler
// without a network hop, with the header rewriting of the former proxy:
// client credentials and Origin are dropped, an authenticated request gets
// the private upstream key, and anonymous personal reads are redacted.
func InProcessUpstream(cfg Config, app *App, appHost func() string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		options, _ := r.Context().Value(gatewayContext{}).(upstreamOptions)
		out := r.Clone(context.WithoutCancel(r.Context()))
		out = out.WithContext(r.Context())
		out.Host = appHost()
		out.Header.Del("Authorization")
		out.Header.Del("Origin")
		out.Header.Del(upstreamAuth)
		if options.authenticated && cfg.WebAccess != nil {
			out.Header.Set(upstreamAuth, cfg.WebAccess.SessionKey)
		}
		header := w.Header()
		header.Set("Content-Type", nativeMedia)
		header.Set("Cache-Control", "no-store")
		header.Set("X-Content-Type-Options", "nosniff")
		// The native catalog applies the same public projection before its
		// first JSON encoding. Other routes retain gateway redaction.
		if !options.redact || options.path == "/api/catalog" {
			app.ServeHTTP(&gatewayWriter{ResponseWriter: w}, out)
			return
		}
		out.Header.Set("Accept-Encoding", "identity")
		out.Header.Del("Range")
		buffer := &bufferedResponse{header: http.Header{}}
		for key, values := range header {
			buffer.header[key] = values
		}
		app.ServeHTTP(buffer, out)
		for key := range header {
			header.Del(key)
		}
		for key, values := range buffer.header {
			header[key] = values
		}
		addVary(header)
		status := buffer.status
		if status == 0 {
			status = 200
		}
		if status != 200 {
			w.WriteHeader(status)
			_, _ = w.Write(buffer.body.Bytes())
			return
		}
		if buffer.oversize {
			sendNative(w, 502, map[string]string{"error": "Resposta de leitura pública grande demais."})
			return
		}
		output, err := PublicPayload(options.path, buffer.body.Bytes())
		if err != nil {
			sendNative(w, 502, map[string]string{"error": "Não foi possível preparar a leitura pública."})
			return
		}
		header.Del("Content-Encoding")
		header.Del("Transfer-Encoding")
		header.Set("Content-Length", strconv.Itoa(len(output)))
		header.Set("Cache-Control", "no-store")
		w.WriteHeader(200)
		_, _ = w.Write(output)
	})
}

func addVary(header http.Header) {
	vary := header.Get("Vary")
	if vary != "" {
		vary += ", "
	}
	header.Set("Vary", vary+"Authorization, Cookie")
}

type gatewayWriter struct {
	http.ResponseWriter
	wrote bool
}

func (g *gatewayWriter) WriteHeader(status int) {
	if !g.wrote {
		g.wrote = true
		addVary(g.Header())
	}
	g.ResponseWriter.WriteHeader(status)
}

func (g *gatewayWriter) Write(data []byte) (int, error) {
	if !g.wrote {
		g.WriteHeader(200)
	}
	return g.ResponseWriter.Write(data)
}

type bufferedResponse struct {
	header   http.Header
	status   int
	body     bytes.Buffer
	oversize bool
}

func (b *bufferedResponse) Header() http.Header { return b.header }

func (b *bufferedResponse) WriteHeader(status int) {
	if b.status == 0 {
		b.status = status
	}
}

func (b *bufferedResponse) Write(data []byte) (int, error) {
	if b.status == 0 {
		b.status = 200
	}
	if b.body.Len()+len(data) > redactLimit {
		b.oversize = true
		return len(data), nil
	}
	return b.body.Write(data)
}
