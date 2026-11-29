# Brivoson (`brivoson.com`)

Node.js/Express website and server-side AI chat proxy for **Brivoson** — AI Automation & Custom Web Systems for Dallas–Fort Worth (DFW) local businesses, founded by Phil Breedlove in Midlothian, TX.

## Architecture

- `server.js` — Express server serving `public/`, clean routes (`/`, `/services`, `/about`, `/contact`), `POST /api/contact` (saves leads to `data/inquiries.jsonl` and optionally emails via SMTP), and `POST /api/chat/message` + `POST /api/chat/reset` (server-side proxy to Chat Hub `/api/external/*` keeping `CHAT_BOT_TOKEN` private and binding visitor threads with an HMAC-signed `httpOnly` cookie).
- `public/` — Frontend HTML, CSS (`styles.css`), and browser JS (`script.js`).
- `brivoson.service` — systemd unit for Hetzner VPS deployment (`/home/apps/brivoson-website`).

## Local Development

```bash
npm install
cp .env.example .env   # set CHAT_BOT_TOKEN (from a Client Website Bot in Chat Hub) & COOKIE_SECRET
npm start              # http://127.0.0.1:3014
```

## VPS Cutover (One-Time Setup for Express Backend)

Because `brivoson.com` was previously served as a static folder, run these once on `root@89.167.5.84` after pulling:

```bash
cd /home/apps/brivoson-website
npm install --omit=dev
cp .env.example .env
# Edit .env and set CHAT_BOT_TOKEN (from Chat Hub's Client Website Bot) and a random COOKIE_SECRET (`openssl rand -hex 32`)
cp brivoson.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now brivoson
```

Then update `/etc/nginx/sites-available/brivoson.com` (inside the `443` server block) to proxy to Express instead of serving the directory statically:

```nginx
location / {
    proxy_pass http://127.0.0.1:3014;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Then verify and reload nginx:

```bash
nginx -t && systemctl reload nginx
```
