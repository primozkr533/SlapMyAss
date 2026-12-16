# Deployment

One Node 22 process serves the web app (static files), the HTTP API and the Socket.IO game
server on a single port. PostgreSQL is optional (without `DATABASE_URL` everything stays in
memory; rooms are always in memory, the database stores game history).

**Phones need HTTPS** for motion sensors (`DeviceMotionEvent` is only available in secure
contexts). Every public deployment must be served over HTTPS; WebSockets must be allowed.

Run a single instance: rooms live in process memory, so horizontal scaling would need sticky
sessions plus a shared room store (not implemented; one instance handled 10 full rooms at
~2 % CPU in the load test, see [TESTING.md](TESTING.md)).

## Configuration

See [`.env.example`](../.env.example). Important variables:

| Variable | Purpose |
| --- | --- |
| `PORT` | listen port (Railway sets it) |
| `PUBLIC_URL` | public https URL used in the QR code; defaults to the TV's own origin |
| `DATABASE_URL` | Postgres connection string (optional) |
| `MIGRATE_ON_START` | apply migrations at boot (default true) |
| `TRUST_PROXY` | honour `X-Forwarded-*` behind a proxy (default true) |
| `MAX_ROOMS`, `ROOM_IDLE_MINUTES`, `JOINS_PER_MINUTE`, `ROOMS_PER_MINUTE` | limits |

## Railway (recommended)

1. New project → *Deploy from GitHub repo* → `primozkr533/SlapMyAss`, branch of your choice.
   `railway.json` makes Railway build the `Dockerfile` and health-check `/api/health`.
2. Add a **PostgreSQL** service and set `DATABASE_URL=${{Postgres.DATABASE_URL}}` on the app.
3. *Settings → Networking → Generate domain* (HTTPS is automatic), or add a custom domain.
4. Set `PUBLIC_URL=https://<your-domain>`.
5. Open `https://<your-domain>/tv` on the TV.

### Cost estimate (Railway Hobby, prices as of Dec 2026)

Hobby is $5/month including $5 of usage; RAM $10/GB-month, CPU $20/vCPU-month, egress $0.05/GB
([Railway pricing](https://docs.railway.com/pricing/plans)).

| Item | Assumption | ≈ per month |
| --- | --- | --- |
| App | ~150 MB RAM average, ~0.03 vCPU average (idle most of the time) | $1.5 + $0.6 |
| Postgres | ~100 MB RAM, < 1 GB volume | $1 + $0.15 |
| Egress | TV session ≈ 14 MB (3 high-detail characters 11 MB, JS 1.3 MB, voices 1.2 MB), phone ≈ 0.5 MB; 200 parties/month | ≈ 4 GB → $0.20 |
| **Total** | light private/party use | **≈ $5 (covered by the Hobby subscription)** |

Heavier public use mostly grows egress and RAM; 1,000 parties/month is still roughly $6–8.
Nothing has been purchased; creating the Railway project and choosing a plan is your step.

## Docker / Docker Compose (any VPS)

```bash
docker compose up --build -d          # app on :3000 + postgres with a named volume
```

The image (`Dockerfile`, multi-stage, ~430 MB) runs as the unprivileged `node` user with a
health check. Put an HTTPS reverse proxy in front of it.

### HTTPS with Caddy (simplest)

```
slap.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Caddy obtains and renews Let's Encrypt certificates automatically and proxies WebSockets.

### HTTPS with Nginx

```nginx
server {
  listen 443 ssl http2;
  server_name slap.example.com;
  ssl_certificate     /etc/letsencrypt/live/slap.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/slap.example.com/privkey.pem;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 120s;
  }
}
```

Get certificates with `certbot --nginx -d slap.example.com`.

### Without Docker

```bash
pnpm install --frozen-lockfile && pnpm build
PORT=3000 DATABASE_URL=postgres://... PUBLIC_URL=https://slap.example.com node apps/server/dist/index.js
```

Run it under systemd or pm2. The server can also terminate TLS itself with
`HTTPS_KEY_FILE` / `HTTPS_CERT_FILE`.

## Testing on real phones on your LAN

Motion sensors need HTTPS even on a LAN:

```bash
# Create a locally trusted certificate for your computer's LAN IP (mkcert: https://github.com/FiloSottile/mkcert)
mkcert -install
mkdir -p .certs && mkcert -key-file .certs/dev-key.pem -cert-file .certs/dev-cert.pem 192.168.1.50 localhost
pnpm dev:https          # Vite serves https://192.168.1.50:5173 and proxies Socket.IO
```

Open `https://192.168.1.50:5173/tv` on the TV/laptop. Phones must trust the mkcert root CA
(install `rootCA.pem` from `mkcert -CAROOT` on the phone), or accept the certificate warning
once. Alternatively use a tunnel that provides HTTPS (e.g. Cloudflare Tunnel) to `:5173`.

## Operations

* `GET /api/health`: liveness + store kind.
* `GET /api/metrics`: rooms, sockets, memory, rolling latency percentiles.
* Logs: JSON (pino) to stdout; `LOG_LEVEL=warn` for quieter production logs.
* Graceful shutdown on SIGTERM (closes the HTTP/Socket.IO server and the database pool).
* Backups: standard Postgres backups (Railway provides them on paid plans; otherwise `pg_dump`).
