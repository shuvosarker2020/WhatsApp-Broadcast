# WhatsBroadcast Enterprise — Step-by-Step User & Admin Guide

Complete operating manual for **WhatsBroadcast Enterprise** (`v1.0.9`) on desktop and mobile browsers.

---

## Quick Role Summary

| Feature | Normal User (`user` / Dispatcher) | Administrator (`admin`) |
|---|---|---|
| **Sign In & Own Password** | Yes (Desktop & Mobile) | Yes (Desktop & Mobile) |
| **Templates & `.txt` / Images / Docs** | **Read-Only** — sees and sends **only templates mapped to their own account** | Creates/edits `.txt`, text, image, document, video & audio templates and assigns **Map to Users** |
| **WhatsApp Account (QR Scan)** | Links & uses **own** WhatsApp number privately | Links own WhatsApp + views **Live WhatsApp Sessions (All Users)** & force-disconnects sessions |
| **Groups & WhatsApp Contacts** | Syncs, views & sends to **own** WhatsApp groups, **synced WhatsApp contacts**, and/or **typed phone numbers** | Syncs, views & sends to own groups, **synced WhatsApp contacts**, and/or **typed phone numbers** |
| **Live Broadcast Progress** | Sees **only own** running broadcast | Sees **only own** running broadcast |
| **History & Reports / CSV Export** | Hidden (Admin Only) | Full access across all users & itemized CSV export |
| **Database Backup & User Admin** | Hidden (Admin Only) | Manual & daily backups, user accounts, security audit trail |

---

## Part 1 — Step-by-Step Guide for Normal Users (Dispatchers)

Use this workflow to connect your WhatsApp number, pick an Administrator-approved message template, choose your WhatsApp groups, and send.

### Step 1: Open the Dashboard & Sign In
1. Open the portal URL in Chrome, Edge, or your mobile browser (for example `http://localhost:4000` or your server address).
2. Enter your **Username** and **Password** (use the `👁️` or **Show / Hide** button to check your typing if needed).
3. Click **Sign In to Portal**.
   > Default sample operator login on fresh installs: `dispatcher` / `User@123456` (ask your Administrator to change initial passwords after first login).
4. **Navigation**:
   - **Desktop**: Use the left sidebar (**Broadcast Dispatcher**, **Templates Library**, **Groups & Contacts**, **Device Manager**).
   - **Mobile**: Use the bottom dock (**Dispatch**, **Templates**, **Groups**, **WhatsApp**) or tap the `☰` menu at the top-left.

---

### Step 2: Link Your WhatsApp Account (QR Code)
Each user sends messages from their **own** WhatsApp number. Your groups and session remain private from other users.

1. Click the status pill in the top-right header (`Link My WhatsApp (QR)` or `QR Ready (Click to scan)`), or click **Device Manager** / **`📱 WhatsApp`**.
2. Wait a few seconds for the **WhatsApp Multi-Device Gateway** QR code to appear (click **Refresh QR Code** if needed).
3. On your mobile phone:
   - Open **WhatsApp**
   - Go to **Linked Devices** -> **Link a Device**
   - Point your camera at the QR code on screen
4. Wait until the popup displays **Connected & Active** (`Your WhatsApp device is linked and ready to broadcast`) and the top-right header turns green (`My WhatsApp: Ready`).
5. Your WhatsApp groups and saved WhatsApp contacts automatically sync in the background. Close the QR popup (`✕`).

---

### Step 3: Load Your Assigned Message Template (Read-Only)
For message integrity and security, Normal Users **cannot edit or rewrite** official text, captions, or attachments. You can only see templates mapped to your account by an Administrator.

1. Make sure you are on **Broadcast Dispatcher** (`🚀 Dispatch`).
2. Under **Step 1: Compose Message & Attach Media**, choose your assigned template from the **`⚡ Load a Saved Template...`** dropdown.
   - Alternatively, open the **Templates Library** tab (`📋 Templates`) and click **`🚀 Load`** on any assigned template card.
3. Verify the **Real-Time WhatsApp Recipient View** bubble at the bottom of Step 1 to confirm the message text, formatting, and attached image/document look right.
   > If you see **"No templates mapped to your account yet."**, ask your Administrator to open **Templates Library** and check your username under **Map to Users**.

---

### Step 4: Select WhatsApp Groups, Synced Contacts &/or Enter Phone Numbers
Under **Step 2: Select WhatsApp Groups, Synced Contacts &/or Numbers**, you can target **Groups**, **Synced WhatsApp Contacts**, **Direct Individual Phone Numbers**, or **All Combined** in a single broadcast:

#### Option A — Select Synced WhatsApp Groups & Saved Contacts
Use the switcher pills at the top of Step 2 (**`👥 WhatsApp Groups`** | **`👤 WhatsApp Contacts`** | **`🌐 All`**) alongside any method below:
- **Sync Live (`🔄 Sync Live`)**: Pulls both your active WhatsApp groups and your saved WhatsApp contacts (names & phone numbers) from your linked phone.
- **Search by Name, Phone, or List (`🔍 Find`)**: Filter by group name, contact name, or phone number (or comma-separated keywords), then click **`✓ Select Matching`** (or **`Unselect Matching`**).
- **Bulk Selection Tools**: **`☑️ Selected Only`**, **`Select All`**, **`Clear All`**. Your checked Groups and checked WhatsApp Contacts stay selected even when switching tabs.
- **Paste Group Names (`📋 Paste Group Text`)**, **Load `.txt` / `.csv` (`📥 Load .txt Groups`)**, or **Add Single Group (`➕ Add Group`)**.
- You can also browse all synced groups & contacts under **Groups & Contacts** in the sidebar.

#### Option B — Send Directly to Individual or Multiple WhatsApp Numbers (No Contact Saving Required)
Scroll to **📱 Or Send Directly to Individual / Multiple WhatsApp Numbers (Optional)** inside Step 2:
1. Type or paste phone numbers directly into the box in any format:
   - Single number: `+8801711223344`
   - Comma-separated multiple numbers: `+8801711000001, +8801711000002`
   - Line-by-line numbers or with optional names: `Alice, +8801711000003`
   - Or click **`📥 Load .txt / .csv`** to load a `.txt` or `.csv` file straight into the box.
2. *(Optional)* Enter **Country Code** (for example `880`) if your list uses local `017...` numbers starting with `0` — it auto-converts `01711223344` to `+8801711223344`.
3. Watch the **`0 Numbers`** badge update live with your valid number count (click **Clear** anytime to wipe the box).
4. During live delivery, the gateway verifies whether each phone number is registered on WhatsApp (`+... is not registered on WhatsApp` is logged cleanly if invalid).

Check the selected Groups badge and **`Numbers`** badge in Step 2 (and the Step 3 button count) before clicking Launch.

---

### Step 5: Choose Sending Speed & Launch Broadcast
Under **Step 3**:
1. **Simultaneous Recipients**: Choose how many groups or individual users to send at the same time (`1 at a time`, `5 at once`, `10 at once (Fast)`, `20 at once (Turbo)`, or `50 at once (Max)`).
2. **Delay (Seconds)**:
   - Set `0` for instant zero-wait dispatch across workers.
   - Or set a small delay (e.g., `1`–`5` seconds) between batches when sending to very large lists if you want slower anti-ban pacing.
3. Click **`🚀 Launch WhatsApp Broadcast (...)`**.
4. Review the summary popup (**Title**, **Type**, **Attachment**, **Targets**, **Simultaneous**, **Delay**) and click **Confirm & Proceed** (`Send to N Recipients`).

---

### Step 6: Monitor Live Progress
1. As soon as sending begins, the dark **Broadcast In Progress** monitor panel opens at the top of the screen:
   - Progress bar and count (`current / total (%)`)
   - Live **Success** and **Failed** counters
   - **Live Delivery Stream** showing each group (`Processed ✓` or `Failed ✕` with failure reason)
2. To abort a running job early, click **`Stop Broadcast`** and confirm.
3. Once all groups finish, the header changes automatically to **`Broadcast Completed`** (or **`Broadcast Finished (Failed)`**) and **Stop Broadcast** disappears.
   > Other users never see your live sending progress or your message content.

---

## Part 2 — Step-by-Step Guide for Administrators (`admin`)

Administrators control user accounts, upload and map confidential `.txt` / image / document templates per user, monitor all connected WhatsApp sessions, review full delivery history, and manage database backups.

### A. Create & Manage User Accounts (`🛡️ Security & Audit`)
1. Open **Security & Audit** (`🛡️` in the left sidebar **Admin Zone**).
2. Click **`➕ Add User`**.
3. Fill in:
   - **Display Name** (e.g., `Operations User 1`)
   - **Username** (e.g., `ops1`)
   - **Role**: Choose **`Normal User (Dispatcher)`** (restricted to assigned read-only templates) or **`Administrator (Full Access)`**.
   - **Password**: At least 8 characters.
4. Click **Create User**.
5. In the **System Accounts** table, click **Deactivate** / **Activate** anytime to suspend or re-enable a user without deleting audit history.

---

### B. Upload `.txt`, Images, or Documents & Map Them to Users (`📋 Templates Library`)
1. Open **Templates Library** (`📋`) and click **`➕ Create New Template`**.
   *(Shortcut: You can also compose a message directly in **Broadcast Dispatcher** and click **`💾 Save as Template`**.)*
2. Enter **Template Title**.
3. Choose **Message Type**:
   - **`📝 Text Only`**: Text message only.
   - **`🖼️ Image (with optional caption)`**: JPG, PNG, WebP, or GIF (up to 25 MB).
   - **`📄 Document Attachment`**: PDF, Word (`.doc`/`.docx`), Excel (`.xls`/`.xlsx`), PowerPoint, `.txt`, `.csv` (up to 25 MB).
   - **`🎥 Video`** / **`🎵 Audio`**: Video or audio media (up to 25 MB).
4. If sending an image/document/video/audio, choose the file under **Attach Media File**.
5. Under **Message Content / Caption**:
   - Type/paste your text, **or** click **`📄 Load .txt`** to upload a `.txt` file directly into the template message.
   - Optional formatting & personalization tags: `*bold*`, `_italic_`, `~strikethrough~`, `{group_name}`, `{date}`, `{time}`.
6. Under **Map to Users (Who Can View & Send)**:
   - Check ONLY the user(s) who are permitted to view and send this template, text, and attachment (use **Select All** or **Clear** as needed).
   - Leave unchecked if the template should stay Admin-only (`Unmapped (Admin Only)`).
   - Other non-admin users cannot see the template in their list, cannot open `/uploads/...` images/documents directly, and get `HTTP 403` if they attempt cross-user access.
7. Click **Save Template**. Each card in **Templates Library** displays **Mapped Users** badges so you can verify permissions at a glance.
8. To add/remove user access or update the `.txt` text or image later, click **Edit** on any template card -> adjust checkboxes under **Map to Users** -> click **Save Changes**.

---

### C. Direct Ad-Hoc Admin Broadcast (`🚀 Broadcast Dispatcher`)
Unlike Normal Users, Administrators can send one-off broadcasts directly without creating a saved template first:
1. Click a message-type pill (`Text Only`, `Image + Caption`, `Document`, `Video`, `Audio`).
2. Load a `.txt` file (`📄 Load .txt File`), type in the box, drag & drop an image/document, or press `Ctrl+V` to paste a screenshot.
3. Select target groups in **Step 2** and click **`🚀 Launch WhatsApp Broadcast`** in **Step 3**.

---

### D. Monitor & Disconnect All User WhatsApp Sessions (`🛡️ Security & Audit`)
1. Open **Security & Audit** -> scroll to **Live WhatsApp Sessions (All Users)**.
2. View every user's **Session Status**, linked **WhatsApp Number**, and **Groups Synced** count.
3. Click **🔄 Refresh Sessions** for manual refresh (live updates also stream automatically).
4. Click **Disconnect** next to any user session if you need to force-unlink that phone number.
5. In your own **Device Manager** (`📱 WhatsApp`), Admins also have **Disconnect Device** and **Simulation / Testing Mode** (for testing 1,000-group dispatch without sending real WhatsApp messages).

---

### E. Delivery History & CSV Reports (`📊 History & Reports`)
1. Open **History & Reports** (`📊` — visible to Administrators only).
2. Review every job's **Job ID**, **Template**, **Sender** (username & phone), **Delivery Count**, **Status**, and **Date**.
3. Click **Details** to inspect every individual group's `Sent ✓` or `Failed ✕` receipt.
4. Click **CSV Export ⬇** to download a spreadsheet report of that job's delivery receipts.

---

### F. Database Backups & Audit Trail (`💾 Database Backup` / `🛡️ Security & Audit`)
- **Automated Daily Backups**: The server automatically checkpoints the SQLite WAL database and creates compressed `.zip` snapshots of `data/` and uploads.
- **Manual Backup**: Open **Database Backup** (`💾`) -> click **`💾 Create Manual Backup Now`** -> click **Download ⬇** next to any archive to store an off-server copy.
- **Security Audit Trail**: Under **Security & Audit**, inspect logged security events (`LOGIN_SUCCESS`, `LOGIN_FAILED`, `USER_CREATED`, `TEMPLATE_CREATED`, `BROADCAST_STARTED`, `DATABASE_BACKUP_CREATED`, IP addresses).

---

## Part 3 — Common Troubleshooting

| Issue / Message | Cause & Fix |
|---|---|
| `WhatsApp is not connected!` | Click the top-right status pill (`Link My WhatsApp (QR)`), scan the QR code in WhatsApp **Linked Devices**, and wait until it turns green (`My WhatsApp: Ready` or `Online`). |
| `No templates mapped to your account yet.` | Normal users only see templates assigned to them. Ask the Admin to open **Templates Library** -> **Edit** -> check your account under **Map to Users**. |
| `Could not find group JID for "..."` | Click **`🔄 Sync Live`** in Step 2 so your synced WhatsApp group names match their live `@g.us` IDs, and ensure the linked WhatsApp account is a member of that group. |
| Large file upload fails | Keep single media attachments under **25 MB** (configured `MAX_UPLOAD_SIZE_MB`, or Nginx `client_max_body_size` on reverse proxies). |
| Slow or rate-limited delivery | Lower **Simultaneous Groups** (e.g., from `50` to `10` or `5`) and increase **Delay (Seconds)** (e.g., `1`–`3` seconds). |
