# Al-Trashal AI

A small, black, minimal AI chat page for a Linux VPS.
It sends messages to Obscurify.ai guest chat and to Falcon Chat anonymous mode, and streams the reply back as typing text.
Visitors need no account. Use the model name in the top-left corner to pick a model.

- Obscurify.ai: DeepSeek V4 Flash (free, 30 messages per hour per IP address).
- Falcon Chat (TII): Falcon 7B, Falcon Reasoning 7B, Falcon Intelligent QA, Falcon Emirati 7B, Falcon 3 Vision 7B and Falcon Arabic 3B, 7B and 34B. The server creates a free guest session for Falcon Chat.

## Files

- `index.html` — the chat page
- `styles.css` — the page styles
- `script.js` — the chat logic in the browser
- `server.mjs` — a small Node.js server that serves the page and forwards chat messages to Obscurify.ai
- `package.json` — project information and the start command

## Requirements

- A Linux VPS (Ubuntu 22.04 or newer and Debian 12 or newer work well)
- Node.js 18 or newer
- Outbound HTTPS access to `obscurify.ai`
- No API key, no database and no build step

## 1. Install Node.js 18 or newer

On Ubuntu or Debian:

```bash
sudo apt update
sudo apt install -y curl ca-certificates
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
node -v
```

`node -v` must show `v18` or a newer version.

## 2. Put the folder on the VPS

With git:

```bash
git clone <your-repository-url> al-trashal
cd al-trashal
```

Or copy the folder from your computer:

```bash
scp -r al-trashal root@YOUR_SERVER_IP:/opt/
ssh root@YOUR_SERVER_IP
cd /opt/al-trashal
```

## 3. Start the server

```bash
node server.mjs
```

Default address: `http://YOUR_SERVER_IP:3000`.
Open that address in a browser and send a message.

Change the port or the listen address with environment variables:

```bash
PORT=8080 HOST=127.0.0.1 node server.mjs
```

- `PORT` — TCP port. Default: `3000`.
- `HOST` — listen address. Default: `0.0.0.0` (all interfaces). Use `127.0.0.1` when a reverse proxy sits in front.

Test the server from inside the VPS:

```bash
curl http://127.0.0.1:3000/api/health
```

Expected answer: `{"ok":true}`.

If you use the port directly, open it in the firewall:

```bash
sudo ufw allow 3000/tcp
```

If you use a reverse proxy with HTTPS (section 5), open only HTTP and HTTPS:

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

## 4. Keep the server running

### Option A: systemd (recommended)

Create the service file:

```bash
sudo tee /etc/systemd/system/al-trashal.service > /dev/null <<'EOF'
[Unit]
Description=Al-Trashal AI chat
After=network.target

[Service]
WorkingDirectory=/opt/al-trashal
ExecStart=/usr/bin/node /opt/al-trashal/server.mjs
Environment=PORT=3000
Environment=HOST=0.0.0.0
Restart=always
RestartSec=2
User=www-data

[Install]
WantedBy=multi-user.target
EOF
```

Start the service:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now al-trashal
sudo systemctl status al-trashal
```

Notes:

- If the folder is not in `/opt/al-trashal`, change `WorkingDirectory` and `ExecStart` in the service file.
- `www-data` needs read access to the folder: `sudo chmod -R a+rX /opt/al-trashal`.
- Logs: `sudo journalctl -u al-trashal -f`.
- Restart after changes: `sudo systemctl restart al-trashal`.
- If you use a reverse proxy, set `Environment=HOST=127.0.0.1` in the service file, then run `sudo systemctl daemon-reload` and `sudo systemctl restart al-trashal`.

### Option B: PM2

```bash
sudo npm install -g pm2
cd /opt/al-trashal
pm2 start server.mjs --name al-trashal
pm2 save
pm2 startup
```

Run the command that `pm2 startup` prints. Then:

- Logs: `pm2 logs al-trashal`.
- Restart after changes: `pm2 restart al-trashal`.
- With a reverse proxy: `HOST=127.0.0.1 pm2 restart al-trashal --update-env`.

## 5. Optional: HTTPS with Caddy

Point a domain name to your VPS IP address. Then install Caddy on Ubuntu or Debian:

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

Edit `/etc/caddy/Caddyfile` so it contains:

```caddyfile
chat.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Replace `chat.example.com` with your domain. Then reload Caddy:

```bash
sudo systemctl reload caddy
```

Set `HOST=127.0.0.1` for the Node server so only Caddy can reach it.
Caddy gets a free HTTPS certificate for your domain automatically.
Open `https://chat.example.com` in a browser.

## Limits and notes

- Obscurify.ai guest chat allows 30 messages per hour per IP address. All visitors to your page share this limit because the requests come from your server IP address.
- Falcon Chat models use a free guest session that the server creates and reuses. All visitors of your page share this guest session.
- Replies come from the selected model and are limited to about 2048 tokens each.
- Chat history is saved only in each visitor's browser. The server does not store chats.
- The server needs no API key and has no npm dependencies, so `npm install` is not needed.
- When the guest limit is reached, the page shows: `Obscurify guest limit reached (30 messages per hour). Wait a few minutes and try again.`
- If the page shows `Could not reach Obscurify.ai`, check that the VPS can reach the internet: `curl -I https://obscurify.ai`.

## Update the app

```bash
cd /opt/al-trashal
git pull
sudo systemctl restart al-trashal
```

With PM2, use `pm2 restart al-trashal` instead of the systemctl command.

## Troubleshooting

- `EADDRINUSE` (address already in use): change `PORT`, or find the process that uses the port: `ss -ltnp | grep 3000`.
- The page does not open: check the firewall (`sudo ufw status`) and the service (`sudo systemctl status al-trashal`).
- The page shows old content: hard refresh the browser with `Ctrl+Shift+R`.
- Check the server: `curl http://127.0.0.1:3000/api/health` must return `{"ok":true}`.
- Node is too old: `node -v` must show `v18` or newer.
