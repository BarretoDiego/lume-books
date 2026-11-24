# Alinhamento da Biblioteca com a Barreto Personal Suite

Este documento descreve o estado atual e os passos seguros para integrar a **Biblioteca** (`books.example.com`) aos contratos da **Barreto Personal Suite** sem quebrar o portal público, o túnel Cloudflare nem o KOSync existente.

## 1. Já alinhado nesta etapa

- **Licença AGPL-3.0-or-later**: `LICENSE` adicionado na raiz com atribuição a **Diego Barreto**.
- **Descoberta da Suite**: `GET /.well-known/suite-service.json` e `GET /healthz` implementados em `server/suite-discovery.mjs` e cobertos por `server/suite-discovery.test.mjs`.
  - Como ambas as rotas não começam com `/api/`, o proxy público (`server/sync.mjs`, porta `4318`) e o servidor interno (`server/index.mjs`, porta `4317`) já permitem leitura `GET`/`HEAD` sem expor segredos nem alterar o comportamento de `books.example.com`.
- **CI padrão**: `.github/workflows/ci.yml` validando licença, higiene de segredos/tailnet, typecheck, build Vite, testes unitários do servidor e o vetor `625877`.

## 2. Exposição na Tailnet (sem alterar `books.example.com`)

O portal público continua operando normalmente atrás do `cloudflared` apontando para `127.0.0.1:4318` (`server/sync.mjs`). Para disponibilizar a mesma instância na tailnet na porta canônica `8500` (`docs/ports-and-routes.md`):

```bash
tailscale serve --bg --https=8500 http://127.0.0.1:4318
```

Verificação:

```bash
curl -fsS https://<seu-host>.<sua-tailnet>.ts.net:8500/healthz
curl -fsS https://<seu-host>.<sua-tailnet>.ts.net:8500/.well-known/suite-service.json
```

> **Importante:** mantenha `BIBLIOTECA_PUBLIC_URL=https://books.example.com` no systemd do homelab; o endpoint `/.well-known/suite-service.json` só inclui `links.web` a partir dessa variável de ambiente (nunca hardcoded no código).

## 3. Plano seguro para Pareamento v2 (próxima etapa)

A Biblioteca hoje autentica via:
- `PasswordSessions` (cookie `biblioteca_session` para `/admin` e mutações no navegador), e
- `x-auth-user` / `x-auth-key` (MD5) no protocolo nativo KOReader KOSync (`server/sync.mjs`).

Para adotar o **Pareamento v2** (`packages/suite-kit/pairing-v2/`) preservando 100% de retrocompatibilidade:

1. **Armazenamento separado**: persistir dispositivos pareados em `data/devices.json` (permissão `0600`, gravação atômica, somente hash SHA-256 dos tokens).
2. **Montar as rotas v2 no servidor interno (`server/index.mjs`) e liberar no proxy (`server/sync.mjs`)**:
   - Públicas (rate limited por IP usando o último salto de `X-Forwarded-For`):
     - `POST /v1/pair/claim`
     - `GET /v1/pair/claim/:requestId` (`X-Pair-Secret`)
     - `POST /v1/pair/claim/:requestId/ack` (`X-Pair-Secret`)
   - Autenticada por Bearer de dispositivo:
     - `GET /v1/pair` → devolve `{ name, app: "biblioteca", version, deviceId, role, capabilities }`
   - Administrativas (somente `127.0.0.1`, sessão `PasswordSessions` autenticada ou token Bearer com `role: "owner"`):
     - `POST /v1/admin/pair/secret`
     - `GET /v1/admin/pair/pending`
     - `POST /v1/admin/pair/approve/:requestId`
     - `POST /v1/admin/pair/deny/:requestId`
     - `GET /v1/admin/devices`
     - `DELETE /v1/admin/devices/:id`
3. **Coexistência de autenticação**:
   - Aceitar `Authorization: Bearer <device_token>` em `/api/*` como alternativa equivalente à sessão web:
     - `role: "owner"`: leitura + escrita completa (status, notas, progresso, leitor, backup).
     - `role: "friend"`: leitura do catálogo e leitor com isolamento (sem sobrescrever o acompanhamento global do dono).
   - Manter intactos `PasswordSessions`, Basic Auth em `/admin` e KOSync (`/syncs/progress`).
4. **Higiene para apps cliente / lojas**:
   - Adicionar `PRIVACY.md` (a partir de `suite-kit/legal/PRIVACY_POLICY_TEMPLATE.md`) e `THIRD-PARTY-NOTICES.md`.
   - Ao empacotar PWA/mobile para lojas (`dev.barreto.biblioteca`), expor **Parear com QR Code** em primeiro plano e manter URL manual / credenciais KOSync sob **Avançado**.
