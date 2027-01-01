# WhatsBroadcast — Quick Step-by-Step User Guide

A simple, everyday guide for **Staff (Users)** and **Admins** (`v1.0.15`). Works on computer and mobile browsers.

---

## Who Can Do What

| What You Want to Do | Normal User | Admin |
|---|:---:|:---:|
| Link own WhatsApp number & send messages | Yes | Yes |
| Edit message text or upload `.txt`, photos, docs | No *(picks Admin-approved message only)* | Yes |
| Sync & message own Groups, WhatsApp Contacts, or Numbers | Yes | Yes |
| See other users' messages, live sends, or WhatsApp numbers | No *(private)* | Yes |
| Manage users, reports (`CSV`), and database backups | No | Yes |

---

## Part 1 — For Staff (Normal Users): Send Messages in 6 Steps

### Step 1: Log In
1. Open the portal link in Chrome, Edge, or your mobile browser.
2. Type your **Username** and **Password** (click the eye icon to check your typing).
3. Click **Sign In to Portal**.
   - *Tip:* On mobile, use the bottom bar (**Dispatch**, **Templates**, **Groups**, **WhatsApp**) or tap the `☰` menu at the top-left.

---

### Step 2: Connect Your WhatsApp (One-Time Setup)
> Each user connects their **own** WhatsApp phone. Other users cannot see your phone number or chats.

1. Click the top-right status button (`Link My WhatsApp (QR)` or **Device Manager** / **WhatsApp**).
2. On your phone, open **WhatsApp** -> **Linked Devices** -> **Link a Device**.
3. Scan the QR code on the screen.
4. Wait a few seconds until the top-right button turns green (**My WhatsApp: Ready**).
5. Close the popup (`✕`). Your WhatsApp groups and saved WhatsApp contacts sync automatically.

---

### Step 3: Pick Your Approved Message
1. Make sure you are on **Broadcast Dispatcher** (**Dispatch** on mobile).
2. Under **STEP 1**, open the **`⚡ Load a Saved Template...`** dropdown and pick the message assigned to you.
   - Or open **Templates** tab and click **`🚀 Load`** on any card.
3. Check the preview box at the bottom of Step 1 to verify the text, photo, or document.
   - *If empty:* Ask your Admin to assign a template to your username.

---

### Step 4: Choose Who Receives the Message
Under **STEP 2**, you can pick **Groups**, **Synced WhatsApp Contacts**, **Typed Numbers**, or mix all three together:

**A. Pick from WhatsApp Groups or Synced Contacts**
1. Click the button for what you want to browse:
   - **WhatsApp Groups** — all groups your phone is in
   - **WhatsApp Contacts** — all saved contact names & phone numbers from your phone
   - **All** — groups + contacts together
2. Can't see a new group or contact? Click **`🔄 Sync Live`** once.
3. Type a name or phone number in the search box -> click **Find**.
4. Tick checkboxes one by one, or click **`✓ Select Matching`** to check everything you searched.
   - Your checked Groups and checked Contacts stay saved even when you switch tabs.
   - Click **`☑️ Selected Only`** to double-check what you picked, or **Clear All** to reset.

**B. Send to Extra / Unsaved Phone Numbers (Optional)**
1. Scroll to the **Or Send Directly to Individual / Multiple WhatsApp Numbers** box.
2. Type or paste phone numbers in any easy way:
   - One number: `+8801711223344`
   - Many on one line: `+8801711000001, +8801711000002`
   - With names (one per line): `Rahim, +8801711000003`
   - Or click **`📥 Load .txt / .csv`** to upload a list from Notepad or Excel.
3. If your numbers start with `0` (example `01711223344`), type your **Country Code** (example `880`) in the small box on the right so it adds `+880` automatically.

---

### Step 5: Pick Speed & Send
1. Under **STEP 3**:
   - **Simultaneous Recipients**: Pick how many to send at once (`10 at once` is fast and balanced; `1`–`50` available).
   - **Delay (Seconds)**: Keep `0` for instant send (no waiting), or enter `1`–`3` seconds if you want slower pacing.
2. Check the green button text (example: `Launch WhatsApp Broadcast (3 Groups + 5 Contacts)`) and click it.
3. Review the summary popup and click **Confirm** (**Send to ...**).

---

### Step 6: Watch Live Progress
- The **Broadcast In Progress** bar shows live **Success**, **Failed**, and each group/contact result as it finishes.
- Need to stop early? Click **Stop Broadcast**.
- When done, it says **Broadcast Completed**.

---

## Part 2 — For Administrators: Quick Daily Tasks

### 1. Upload `.txt`, Photos, or Docs & Assign to Specific Users
> Only Admins can write messages or attach files. Each user only sees the templates checked for their name.

1. Go to **Templates Library** -> click **`➕ Create New Template`**.
2. Enter a **Title** and pick **Message Type** (**Text Only**, **Image**, **Document**, **Video**, or **Audio**).
3. Attach your file (up to 25 MB) if needed.
4. Type the text or click **`📄 Load .txt`** to load text from a `.txt` file.
   - *Helpful tags:* `*bold*`, `_italic_`, `{name}`, `{phone}`, `{group_name}`, `{date}`, `{time}`.
5. Under **Map to Users**, tick ONLY the staff user(s) who should use this message -> click **Save Template**.
6. *(Quick send without saving)*: On **Broadcast Dispatcher**, Admins can also type text, load `.txt`, drop files, or press `Ctrl+V` to paste a screenshot and send right away.

---

### 2. Create, Edit, Reset Password, or Disable Staff Logins
1. Open **Security & Audit** -> click **`➕ Add User`**.
2. Enter **Display Name**, **Username**, **Role** (`Normal User` or `Admin`), and **Password** (8+ characters) -> **Create User**.
3. To **change a created user's name or reset their password** *(Sys Admin only)*: click **`✏️ Edit / Reset`** next to the created user at the top of **Security & Audit** under **System Accounts** -> update **Display Name** / **Username** / **Role** and/or type a new password (leave password blank to keep their old password) -> click **Save Changes**.
4. To **change the System Admin's own password**: open **Security & Audit** -> click **`🔑 Change Admin Password`** (or **`🔑 Change Password`** on the Admin row) -> enter **Current Password**, **New Password**, and **Confirm New Password** -> click **Update Password**.
5. Click **Deactivate** / **Activate** anytime in **System Accounts** to block or allow access.

---

### 3. Check or Disconnect Users' WhatsApp Phones
1. Open **Security & Audit** -> look at **Live WhatsApp Sessions (All Users)**.
2. See who is connected, their WhatsApp number, and how many groups/contacts they synced.
3. Click **Disconnect** next to any user to log out their WhatsApp session immediately.
4. *(For safe testing)* Open your own **Device Manager** -> turn on **Simulation Mode** to test sending without sending real WhatsApp messages.

---

### 4. View History Reports & Download Excel/CSV
1. Open **History & Reports** (Admin only).
2. Click **Details** on any job to check every group/contact delivery receipt (`Sent` or failure reason).
3. Click **CSV Export** to download the report for Excel.

---

### 5. Database Backup
- Automatic backups run daily.
- To take a backup anytime: Open **Database Backup** -> click **`💾 Create Manual Backup Now`** -> click **Download** to save a copy safely.

---

## Quick Fixes (If Something Doesn't Work)

| Problem | Easy Fix |
|---|---|
| **"Your WhatsApp is not connected"** | Click top-right status button -> scan QR code -> wait until green (**Ready / Online**). |
| **User sees "No templates mapped"** | Admin: open **Templates Library** -> click **Edit** on a template -> check the user's box under **Map to Users** -> Save. |
| **Missing a new group or contact** | Click **`🔄 Sync Live`** in Step 2 (make sure your phone is linked and online). |
| **Phone number fails to send** | Include full country code (example `+88017...`), or fill in the **Country Code** box (`880`). |
| **WhatsApp slows down / warns** | Lower **Simultaneous Recipients** (`10` or `5`) and change **Delay** from `0` to `2` seconds. |
| **File upload fails** | Keep single image, PDF, or video files under **25 MB**. |
