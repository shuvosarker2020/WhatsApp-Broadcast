# WhatsBroadcast Enterprise

> High-Concurrency, Mobile-Responsive WhatsApp Broadcast Management Platform for 1,000+ Groups with Role-Based Access Control (RBAC), Disaster Recovery Backups, and Hardened Anti-Attack Defenses.

---

## 🌟 Overview & Root Cause Analysis of Previous Code

### Why the Previous Selenium / PyAutoGUI Script Failed:
1. **PyAutoGUI Screen Pixel Scanning (`click_green_send_button_by_color`)**:
   - The original code took physical screenshots of the computer screen and searched for "green pixels".
   - If another window gained focus, if resolution differed, if dark mode was enabled, or if running in headless server mode, PyAutoGUI completely failed to find or click the send button.
2. **Brittle DOM XPath Selectors**:
   - WhatsApp Web constantly obfuscates and modifies CSS class names, test IDs, and SVGs. Hardcoded XPaths like `//div[@role="button"][@aria-label="Send"]` frequently break on image previews.
3. **No Support for Document Attachments**:
   - The previous Tkinter script only had inputs for text and image files, lacking document upload (PDF, Word, Excel, CSV) capabilities.
4. **Desktop GUI Blocking & Zero Scalability**:
   - A desktop Tkinter script can only run locally for a single user, taking over the mouse. It could not serve **100 concurrent users** or process **1,000+ groups** without freezing or triggering WhatsApp anti-spam bans.

---

## 🚀 The New Solution: WhatsBroadcast Enterprise

WhatsBroadcast Enterprise replaces the fragile browser automation with a native WebSocket multi-device protocol engine (`@whiskeysockets/baileys`), coupled with an asynchronous worker queue, mobile-responsive dashboard, and enterprise security.

### Key Capabilities:
- **Direct Multi-Device WebSocket Engine**:
  - Communicates directly with WhatsApp's multi-device protocol using protobufs.
  - No bloated browser instances or pixel-clicking hacks.
  - Consumes ~30MB RAM (compared to 1GB per Selenium instance).
- **Supports All Message Types**:
  - Text Announcements (preserving line breaks and bold formatting)
  - Images (JPEG, PNG, WebP with custom captions)
  - Documents (PDF, DOCX, XLSX, PPTX, TXT, CSV with original filenames)
- **Role-Based Access Control (RBAC)**:
  - **Administrator (`admin`)**: Uploads official message templates, configures security, manages users, initiates database backups, links WhatsApp devices.
  - **Normal User / Dispatcher (`dispatcher`)**: **Strictly Read-Only Messages**. Users can select an official approved template and target WhatsApp groups, but **cannot modify, tamper with, or rewrite any message text**.
- **1,000+ Groups Capability with Anti-Ban Pacing**:
  - Asynchronous worker queue handles 1,000+ groups seamlessly.
  - Randomized delay jitter (e.g. 2s - 4s) prevents triggering WhatsApp spam filters.
  - Live real-time WebSocket progress bar and streaming delivery receipt log.
- **Attacker Defense & Security Hardening**:
  - **Password Hashing**: `bcrypt` (12 salt rounds).
  - **Brute-Force Protection**: `express-rate-limit` prevents credential stuffing and DoS attacks.
  - **SQL Injection Prevention**: Parameterized queries using SQLite WAL (`better-sqlite3`).
  - **Stored XSS Prevention**: HTML stripping and sanitization via `sanitize-html`.
  - **Path Traversal & Malicious Upload Defense**: File extension and MIME type whitelisting with unique UUID renaming.
  - **Security Headers**: Helmet with customized Content Security Policy (CSP).
- **Historical Data Storage & Disaster Recovery Backups**:
  - Itemized history logging of every group attempt with timestamps, WhatsApp JIDs, and status codes.
  - One-click CSV export of delivery receipts.
  - Automated daily backups + on-demand Administrator snapshot generator creating compressed `.zip` archives of SQLite database and media assets.
- **Mobile-First Responsive Dashboard**:
  - Works seamlessly on mobile phones, tablets, and desktop browsers.
  - QR Code scanner directly in the web UI for one-click device pairing.
  - Includes a built-in **Simulation / Testing Mode** to test broadcasting without requiring a physical phone.

---

## 📋 Default Credentials (Change Immediately on Live Server!)

> **Security Note**: On initial database setup, default accounts are seeded below. Log in immediately after deployment and update passwords (`Admin` -> Security & Audit / Change Password), and keep `ENABLE_DEMO_LOGIN=false` in `.env` for public servers.

| Role | Username | Password | Privileges |
|---|---|---|---|
| **Administrator** | `admin` | `Admin@123456` | Full Control, Template Management, Gateway QR, Backups, User Admin |
| **Normal User** | `dispatcher` | `User@123456` | Read-Only Approved Templates, Group Selection, Broadcast Dispatch |

---

## 🛠️ Local Quick Start

### 1. Requirements
- Node.js v20+ (tested on Node.js v24)
- npm v9+

### 2. Install & Configure
```bash
npm ci --omit=dev
cp .env.example .env
# Edit .env and set a strong JWT_SECRET (>= 32 random chars)
```

### 3. Start the Server
```bash
npm start
```
The server listens on `HOST:PORT` (default `0.0.0.0:4000`):
- **Web Dashboard**: `http://localhost:4000`
- **Healthcheck**: `http://localhost:4000/api/health`

### 4. Run Automated Security & System Test Suite
```bash
npm test
```

---

## 🌐 Live Server Deployment Guide (No Docker Required)

You can run this application **directly on your existing server alongside apps on ports `3000`, `8080`, etc. without Docker** by assigning any unused port in `.env`.

### Option A: VPS / Linux Server with PM2 & Nginx (HTTPS)
1. **Pick a free port on your server** (avoid `3000`, `8080`, etc.):
   ```bash
   ss -tulpn | grep LISTEN
   ```
   Choose an unused port (for example `4000`, `4001`, or `5000`).
2. **Install dependencies & configure `.env`**:
   ```bash
   git clone https://github.com/shuvosarker2020/WhatsApp-Broadcast.git
   cd WhatsApp-Broadcast
   npm ci --omit=dev
   cp .env.example .env
   # Set PORT=4000 (or your chosen free port), a strong JWT_SECRET, ENABLE_DEMO_LOGIN=false, TRUST_PROXY=1
   ```
3. **Start with PM2 (`instances: 1`)**:
   > **Important**: Always run **1 process instance** (`instances: 1` in `ecosystem.config.js`). WhatsApp Multi-Device allows only one WebSocket connection per linked session; clustering multiple workers causes `440 connectionReplaced` disconnects. `ecosystem.config.js` reads `PORT` and other settings directly from your `.env` file.
   ```bash
   npx pm2 start ecosystem.config.js
   npx pm2 save
   ```
4. **Nginx Reverse Proxy (WebSocket + 25MB Upload Support)**:
   Route a subdomain (e.g. `wa.yourdomain.com`) to `http://127.0.0.1:4000` (replace `4000` with your `.env` `PORT`) without disturbing apps on `3000` or `8080`:
   ```nginx
   server {
       listen 80;
       server_name wa.yourdomain.com;

       client_max_body_size 30M;

       location / {
           proxy_pass http://127.0.0.1:4000;
           proxy_http_version 1.1;
           proxy_set_header Upgrade $http_upgrade;
           proxy_set_header Connection "upgrade";
           proxy_set_header Host $host;
           proxy_set_header X-Real-IP $remote_addr;
           proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
           proxy_set_header X-Forwarded-Proto $scheme;
           proxy_read_timeout 120s;
       }
   }
   ```
   Enable HTTPS via Certbot (`sudo certbot --nginx -d wa.yourdomain.com`). The server automatically enables `Secure` cookies when `X-Forwarded-Proto: https` is present.

### Option B: Docker (Optional)
```bash
docker build -t whatsbroadcast .
docker run -d \
  --name whatsbroadcast \
  -p 127.0.0.1:4000:4000 \
  -e JWT_SECRET="your_long_random_secret_here" \
  -e ENABLE_DEMO_LOGIN="false" \
  -v $(pwd)/data:/app/data \
  --restart unless-stopped \
  whatsbroadcast
```
Mount `/app/data` as a persistent volume so SQLite (`whatsapp_broadcast.db`), WhatsApp linked credentials (`wa_session/`), uploaded media (`uploads/`), and backups (`backups/`) persist across restarts.

---

## 🔖 GitHub Versioning & Server Update Workflow

Track every change and release cleanly in GitHub:
1. **Commit changes locally**:
   ```bash
   git add .
   git commit -m "Describe your change"
   ```
2. **Bump & tag the new version (`package.json` + Git tag)**:
   ```bash
   npm version patch   # bumps 1.0.1 -> 1.0.2 and creates git tag v1.0.2
   ```
3. **Push code and version tags to GitHub**:
   ```bash
   git push origin main --tags
   ```
4. **Update the live server without downtime to WhatsApp session/DB**:
   ```bash
   cd /var/www/whatsbroadcast
   git pull origin main
   npm ci --omit=dev
   pm2 restart whatsbroadcast-enterprise
   ```

---

## 📱 How to Use

> 📖 **Full Step-by-Step Operating Manual**: See **[USER_GUIDE.md](./USER_GUIDE.md)** for detailed desktop & mobile instructions covering Normal Users, Admin `.txt`/image/document user mapping, multi-session QR pairing, history CSV exports, and backups.

### Linking WhatsApp:
1. Log in to the dashboard as `admin`.
2. Click the **WhatsApp Status Pill** in the top navigation bar.
3. Open WhatsApp on your mobile phone:
   - Go to **Linked Devices** > **Link a Device**.
   - Point your camera at the QR code displayed on the screen.
4. Once linked, participating groups will automatically sync to your dashboard!
*(Note: You can also enable **Simulation Mode** in the device modal to test broadcasting without a phone).*

### Admin: Creating an Official Template
1. Navigate to **Official Templates**.
2. Click **Create Official Template**.
3. Choose the message type:
   - **Text Only**: Enter announcement text.
   - **Image**: Upload image and optional caption.
   - **Document**: Upload PDF, Word, or Excel file and optional message.
4. Save the template. Normal users will now see this template as a locked option.

### User: Dispatching a Broadcast
1. Log in as `dispatcher` (or `admin`).
2. Go to **Broadcast Dispatcher**:
   - **Step 1**: Select an approved template from the grid (read-only preview).
   - **Step 2**: Select target WhatsApp groups (use Search, Category filter, or "Select All").
   - **Step 3**: Click **Launch WhatsApp Broadcast**.
3. Watch the live real-time progress monitor with delivery counters and streaming logs!

### Downloading Delivery Reports:
1. Navigate to **History & Reports**.
2. Click **Details** to view itemized delivery logs per group.
3. Click **Export CSV** to download a spreadsheet report for auditing.

### Database Backups (Admin Only):
1. Navigate to **Database Backup**.
2. Click **Create Full System Backup**.
3. Download the timestamped `.zip` archive containing the SQLite database and all media assets.

---

## 🛡️ Security Architecture

```
[Client / Mobile Browser]
        │
        ▼ (HTTPS / Secure WebSocket)
[Express 5 Server]
   ├── Helmet CSP Headers (XSS & Clickjacking Prevention)
   ├── Rate Limiters (Brute-Force & DoS Defense)
   ├── Auth Middleware (JWT Token & Active Session Verification)
   ├── Input Sanitizer (HTML Tag Stripping)
   └── Multer Safe Storage (MIME/Extension Whitelist + UUIDs)
        │
        ├── [SQLite WAL Engine (better-sqlite3)] ◄── Parameterized Queries (No SQLi)
        │     ├── Users Table (bcrypt hashes)
        │     ├── Templates Table (Admin defined)
        │     ├── Group Contacts Table
        │     ├── Broadcast Jobs & Delivery Logs
        │     └── Audit Logs Table (IP & Action tracking)
        │
        ├── [Broadcast Queue Worker] ◄── Anti-Ban Jitter Delay (2s-4s)
        │
        └── [Baileys Multi-Device Gateway] ◄── Direct WhatsApp WebSocket Protocol
```
