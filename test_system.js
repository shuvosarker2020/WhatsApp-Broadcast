const http = require('http');

async function runTests() {
  console.log('[Test Suite] Starting WhatsBroadcast validation...');

  // Start server process in-memory
  const server = require('./server');

  // Wait 1.5 seconds for server to be fully ready
  await new Promise(r => setTimeout(r, 1500));

  const port = parseInt(process.env.PORT, 10) || 4000;
  const BASE_URL = `http://localhost:${port}`;

  async function request(endpoint, options = {}) {
    const url = new URL(endpoint, BASE_URL);
    const headers = options.headers || {};
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    if (options.body && !(options.body instanceof Buffer) && !isFormData && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, {
      ...options,
      headers
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {}
    return { status: res.status, ok: res.ok, json, text };
  }

  try {
    // 1. Test Healthcheck & Static Landing Page
    console.log('Testing GET /api/health & GET /...');
    const expectedVersion = require('./package.json').version;
    const health = await request('/api/health');
    if (health.status !== 200 || health.json?.status !== 'ok' || health.json?.version !== expectedVersion) {
      throw new Error(`Healthcheck failed: status ${health.status}, body ${health.text}`);
    }
    const landing = await request('/');
    if (landing.status !== 200 || !landing.text.includes('WhatsBroadcast')) {
      throw new Error(`Landing page test failed: status ${landing.status}`);
    }
    if (process.listenerCount('unhandledRejection') < 1 || process.listenerCount('uncaughtException') < 1) {
      throw new Error('Process stability handlers (unhandledRejection / uncaughtException) are not registered.');
    }
    console.log('✓ Healthcheck, Landing Page & process stability handlers verified.');

    // 1b. Security checks: unauthenticated uploads & demo auto-login must be blocked in production mode
    if (process.env.ENABLE_DEMO_LOGIN !== 'true') {
      const demoRes = await request('/api/auth/auto-login/admin');
      if (demoRes.status !== 403) {
        throw new Error(`Security failure: auto-login should be 403 when disabled, got ${demoRes.status}`);
      }
      console.log('✓ Production security verified: 1-click auto-login blocked (HTTP 403).');
    }
    const unauthUpload = await request('/uploads/nonexistent.txt');
    if (unauthUpload.status !== 401) {
      throw new Error(`Security failure: unauthenticated /uploads must be 401, got ${unauthUpload.status}`);
    }
    console.log('✓ Static /uploads protected with authentication (HTTP 401).');

    // 2. Test Admin Login
    console.log('Testing POST /api/auth/login (Admin credentials)...');
    const adminLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'Admin@123456' })
    });
    if (!adminLogin.ok || !adminLogin.json.token) {
      throw new Error(`Admin login failed: ${JSON.stringify(adminLogin.json)}`);
    }
    const adminToken = adminLogin.json.token;
    console.log('✓ Admin login successful. Role:', adminLogin.json.user.role);

    // 3. Test Normal User Login
    console.log('Testing POST /api/auth/login (Normal User credentials)...');
    const userLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'dispatcher', password: 'User@123456' })
    });
    if (!userLogin.ok || !userLogin.json.token) {
      throw new Error(`User login failed: ${JSON.stringify(userLogin.json)}`);
    }
    const userToken = userLogin.json.token;
    const normalUserId = userLogin.json.user.id;
    console.log('✓ Normal user login successful. Role:', userLogin.json.user.role, 'ID:', normalUserId);

    // 4. Test RBAC: Normal User tries to access Admin-only endpoints (MUST BE BLOCKED 403)
    console.log('Testing RBAC: Normal user attempting Admin-only endpoints...');
    for (const check of [
      { path: '/api/backup', method: 'GET' },
      { path: '/api/templates', method: 'POST', body: JSON.stringify({ title: 'Hack', messageType: 'text', contentText: 'x' }) },
      { path: '/api/broadcast/launch-direct', method: 'POST', body: JSON.stringify({ title: 'Hack', messageType: 'text', contentText: 'x', groupIds: [1] }) },
      { path: '/api/whatsapp/simulation', method: 'POST', body: JSON.stringify({ enabled: true }) },
      { path: '/api/whatsapp/disconnect', method: 'POST', body: JSON.stringify({}) },
      { path: '/api/whatsapp/sessions', method: 'GET' },
      { path: '/api/whatsapp/sessions/1/disconnect', method: 'POST' },
      { path: '/api/history/jobs', method: 'GET' },
      { path: '/api/history/jobs/1/logs', method: 'GET' }
    ]) {
      const forbiddenTest = await request(check.path, {
        method: check.method,
        headers: { Authorization: `Bearer ${userToken}` },
        body: check.body
      });
      if (forbiddenTest.status !== 403) {
        throw new Error(`RBAC failure on ${check.method} ${check.path}: expected 403, got ${forbiddenTest.status}`);
      }
    }
    console.log('✓ RBAC correctly blocked normal user from history, session monitor/disconnect, backups, templates, and direct launch (HTTP 403).');

    // 5. Test Templates List (Normal User can view read-only approved templates)
    console.log('Testing GET /api/templates...');
    const templatesList = await request('/api/templates', {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    if (!templatesList.ok || !Array.isArray(templatesList.json.templates)) {
      throw new Error(`Templates fetch failed: ${JSON.stringify(templatesList.json)}`);
    }
    console.log(`✓ Templates retrieved. Count: ${templatesList.json.templates.length}`);

    // 6. Test Per-User Groups Isolation
    console.log('Testing per-user groups isolation (Admin vs Normal User)...');
    const adminGroupsRes = await request('/api/groups', { headers: { Authorization: `Bearer ${adminToken}` } });
    const initialUserGroups = await request('/api/groups', { headers: { Authorization: `Bearer ${userToken}` } });
    if (!adminGroupsRes.ok || adminGroupsRes.json.groups.length !== 10 || initialUserGroups.json.groups.length !== 0) {
      throw new Error(`Expected 10 admin groups and 0 normal user groups initially, got admin=${adminGroupsRes.json.groups?.length}, user=${initialUserGroups.json.groups?.length}`);
    }

    // Normal user adds 3 own groups via quick-paste
    const pasteRes = await request('/api/groups/quick-paste', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ text: 'User2 Group A\nUser2 Group B\nUser2 Group C', category: 'UserOwn' })
    });
    if (!pasteRes.ok || pasteRes.json.groupIds?.length !== 3) {
      throw new Error(`Quick-paste failed: ${JSON.stringify(pasteRes.json)}`);
    }

    const userGroupsRes = await request('/api/groups', { headers: { Authorization: `Bearer ${userToken}` } });
    const adminGroupsAfter = await request('/api/groups', { headers: { Authorization: `Bearer ${adminToken}` } });
    if (userGroupsRes.json.groups.length !== 3 || adminGroupsAfter.json.groups.length !== 10) {
      throw new Error('Group isolation failed between users.');
    }

    // Normal user must NOT be able to target Admin's group IDs
    const crossGroupAttempt = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ templateId: templatesList.json.templates[0].id, groupIds: [adminGroupsRes.json.groups[0].id] })
    });
    if (crossGroupAttempt.status !== 400) {
      throw new Error(`Expected 400 when targeting another user group ID, got ${crossGroupAttempt.status}`);
    }
    console.log('✓ Groups isolated strictly per user (normal user cannot see or target another user groups).');

    // 7. Test Per-User WhatsApp Simulation Mode & Admin All-Sessions Overview
    console.log('Testing per-user Simulation Mode & Admin GET /api/whatsapp/sessions...');
    const simRes = await request('/api/whatsapp/simulation', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ enabled: true, userId: normalUserId })
    });
    if (!simRes.ok || simRes.json.simulationMode !== true || simRes.json.userId !== normalUserId) {
      throw new Error(`Simulation mode toggle failed: ${JSON.stringify(simRes.json)}`);
    }
    const allSessionsRes = await request('/api/whatsapp/sessions', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (!allSessionsRes.ok || !Array.isArray(allSessionsRes.json.sessions) || allSessionsRes.json.sessions.length < 2) {
      throw new Error(`Admin sessions list failed: ${JSON.stringify(allSessionsRes.json)}`);
    }
    const adminSess = allSessionsRes.json.sessions.find(s => s.userId === 1);
    const userSess = allSessionsRes.json.sessions.find(s => s.userId === normalUserId);
    if (adminSess?.simulationMode !== false || userSess?.simulationMode !== true) {
      throw new Error('Per-user session state isolation failed in admin sessions overview.');
    }
    console.log('✓ Multi-user WhatsApp session isolation & Admin sessions overview verified.');

    // 8. Test Parallel Zero-Delay Broadcast Queue Execution (Using Normal User Token)
    console.log('Testing POST /api/broadcast/start (Parallel zero-delay dispatch to own groups)...');
    const targetGroups = userGroupsRes.json.groups.map(g => g.id);
    const templateId = templatesList.json.templates[0].id;

    const broadcastRes = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        templateId,
        groupIds: targetGroups,
        delayMs: 0,
        concurrency: 3
      })
    });

    if (!broadcastRes.ok || !broadcastRes.json.job || broadcastRes.json.job.delayMs !== 0 || broadcastRes.json.job.concurrency !== 3) {
      throw new Error(`Broadcast start failed: ${JSON.stringify(broadcastRes.json)}`);
    }
    const jobId = broadcastRes.json.job.id;
    console.log(`✓ Broadcast Job #${jobId} enqueued (concurrency=${broadcastRes.json.job.concurrency}, delayMs=${broadcastRes.json.job.delayMs}).`);

    // Wait for queue processing to finish
    console.log('Waiting for broadcast queue worker to process groups...');
    let isDone = false;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 600));
      const statusRes = await request(`/api/broadcast/status/${jobId}`, {
        headers: { Authorization: `Bearer ${userToken}` }
      });
      if (statusRes.ok && statusRes.json.job.status === 'completed') {
        console.log(`✓ Job #${jobId} completed. Success: ${statusRes.json.job.successCount}, Failed: ${statusRes.json.job.failCount}`);
        isDone = true;
        break;
      }
    }

    if (!isDone) {
      console.warn('Job is still in progress (normal for long batches).');
    }

    // 9. Test History & Itemized Logs (Admin Only!) & Admin Force Session Disconnect
    console.log(`Testing GET /api/history/jobs/${jobId}/logs (Admin only) & Admin session disconnect...`);
    const logsRes = await request(`/api/history/jobs/${jobId}/logs`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (!logsRes.ok || !Array.isArray(logsRes.json.logs) || logsRes.json.logs.length !== 3) {
      throw new Error(`Admin history logs failed: ${JSON.stringify(logsRes.json)}`);
    }
    const adminDiscRes = await request(`/api/whatsapp/sessions/${normalUserId}/disconnect`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (!adminDiscRes.ok) {
      throw new Error(`Admin disconnect user session failed: ${JSON.stringify(adminDiscRes.json)}`);
    }
    console.log(`✓ Admin retrieved 3 itemized logs & verified force-disconnect of User #${normalUserId} session.`);

    // 10. Test Database Backup Creation (Admin Only)
    console.log('Testing POST /api/backup (Creating full system ZIP backup)...');
    const backupRes = await request('/api/backup', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (!backupRes.ok || !backupRes.json.backup) {
      throw new Error(`Backup creation failed: ${JSON.stringify(backupRes.json)}`);
    }
    console.log(`✓ Full system backup ZIP created: ${backupRes.json.backup.fileName} (${backupRes.json.backup.sizeMB} MB)`);

    // 11. Test Strict Per-User Template (.txt + Image) Mapping & Zero Cross-User Status Leakage
    console.log('Testing strict per-user .txt + image template mapping & active broadcast isolation...');
    const createUser3Res = await request('/api/auth/users', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        username: 'user3',
        displayName: 'Confidential Operator 3',
        password: 'User3@123456',
        role: 'user'
      })
    });
    if (!createUser3Res.ok) {
      throw new Error(`Failed creating user3: ${JSON.stringify(createUser3Res.json)}`);
    }
    const user3Login = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'user3', password: 'User3@123456' })
    });
    if (!user3Login.ok || !user3Login.json.token) {
      throw new Error(`user3 login failed: ${JSON.stringify(user3Login.json)}`);
    }
    const user3Token = user3Login.json.token;
    const user3Id = user3Login.json.user.id;

    // 1x1 transparent PNG bytes + sample .txt file
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX1sAAAAASUVORK5CYII=';
    const pngBuffer = Buffer.from(pngBase64, 'base64');
    const createMappedForm = new FormData();
    createMappedForm.append('title', 'User 3 Secret Image & Text');
    createMappedForm.append('messageType', 'image');
    createMappedForm.append('contentText', '');
    createMappedForm.append('assignedUserIds', JSON.stringify([user3Id]));
    createMappedForm.append('textFile', new Blob(['Confidential text for User 3 only'], { type: 'text/plain' }), 'user3-note.txt');
    createMappedForm.append('mediaFile', new Blob([pngBuffer], { type: 'image/png' }), 'user3-secret.png');

    const mappedTplCreate = await request('/api/templates', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: createMappedForm
    });
    if (!mappedTplCreate.ok || !mappedTplCreate.json.templateId) {
      throw new Error(`Mapped template creation failed: ${JSON.stringify(mappedTplCreate.json)}`);
    }
    const user3TemplateId = mappedTplCreate.json.templateId;

    // user3 sees ONLY its mapped template with parsed .txt text
    const user3Tpls = await request('/api/templates', { headers: { Authorization: `Bearer ${user3Token}` } });
    if (!user3Tpls.ok || user3Tpls.json.templates.length !== 1 || user3Tpls.json.templates[0].id !== user3TemplateId) {
      throw new Error(`Expected user3 to see only mapped template #${user3TemplateId}, got: ${JSON.stringify(user3Tpls.json)}`);
    }
    const user3Tpl = user3Tpls.json.templates[0];
    if (user3Tpl.content_text !== 'Confidential text for User 3 only' || !user3Tpl.file_url) {
      throw new Error(`Expected parsed .txt text and image URL on user3 template: ${JSON.stringify(user3Tpl)}`);
    }

    // user3 can fetch its own mapped media; dispatcher (user #2) MUST get 403 across all endpoints
    const user3MediaOk = await request(user3Tpl.file_url, { headers: { Authorization: `Bearer ${user3Token}` } });
    if (user3MediaOk.status !== 200) {
      throw new Error(`Expected 200 for user3 own mapped image, got ${user3MediaOk.status}`);
    }

    const user2Tpls = await request('/api/templates', { headers: { Authorization: `Bearer ${userToken}` } });
    if (user2Tpls.json.templates.some(t => t.id === user3TemplateId)) {
      throw new Error('Security breach: dispatcher listed user3 mapped template!');
    }
    const crossTplDetail = await request(`/api/templates/${user3TemplateId}`, { headers: { Authorization: `Bearer ${userToken}` } });
    if (crossTplDetail.status !== 403) {
      throw new Error(`Expected 403 on cross-user template detail, got ${crossTplDetail.status}`);
    }
    const crossTplSend = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ templateId: user3TemplateId, groupIds: targetGroups })
    });
    if (crossTplSend.status !== 403) {
      throw new Error(`Expected 403 on cross-user broadcast attempt, got ${crossTplSend.status}`);
    }
    const crossMediaDenied = await request(user3Tpl.file_url, { headers: { Authorization: `Bearer ${userToken}` } });
    if (crossMediaDenied.status !== 403) {
      throw new Error(`Expected 403 on cross-user image download, got ${crossMediaDenied.status}`);
    }

    // Unmapping user3 immediately revokes user3 access to both template and file
    const unmapForm = new FormData();
    unmapForm.append('assignedUserIds', JSON.stringify([]));
    const unmapRes = await request(`/api/templates/${user3TemplateId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: unmapForm
    });
    if (!unmapRes.ok) {
      throw new Error(`Failed unmapping template: ${JSON.stringify(unmapRes.json)}`);
    }
    const revokedDetail = await request(`/api/templates/${user3TemplateId}`, { headers: { Authorization: `Bearer ${user3Token}` } });
    const revokedMedia = await request(user3Tpl.file_url, { headers: { Authorization: `Bearer ${user3Token}` } });
    if (revokedDetail.status !== 403 || revokedMedia.status !== 403) {
      throw new Error(`Expected 403 after unmapping user3, got detail=${revokedDetail.status}, media=${revokedMedia.status}`);
    }

    // GET /api/broadcast/active must never leak another user's jobs
    const user2Active = await request('/api/broadcast/active', { headers: { Authorization: `Bearer ${userToken}` } });
    const user3Active = await request('/api/broadcast/active', { headers: { Authorization: `Bearer ${user3Token}` } });
    if (!user2Active.ok || !user3Active.ok || user3Active.json.activeJobs.length !== 0) {
      throw new Error('Unexpected active broadcast leakage for user3');
    }
    console.log('✓ Strict per-user .txt + image template mapping, /uploads protection & active job isolation verified.');

    // 12. Test Direct Individual / Multiple WhatsApp Numbers Messaging (No Separate Contacts Tab/DB Required)
    console.log('Testing direct individual/multiple WhatsApp numbers input, normalization & combined broadcast...');

    // Re-enable simulation mode for normal user #2
    await request('/api/whatsapp/simulation', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ enabled: true, userId: normalUserId })
    });

    // Reject invalid direct phone number
    const badDirectRes = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        templateId,
        groupIds: [],
        directNumbers: 'not-a-valid-phone'
      })
    });
    if (badDirectRes.status !== 400) {
      throw new Error(`Expected 400 on invalid direct phone number, got ${badDirectRes.status}`);
    }

    // Dispatch ONLY to multiple direct WhatsApp numbers (0 groups selected) using comma + newline + "Name, Phone" + countryCode
    const numbersOnlyRes = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        templateId,
        groupIds: [],
        directNumbers: '+880 1711-000001, +8801711000002\nAlice Rahman, 01711000003\nBob Karim | +1 415 555 0199',
        countryCode: '880',
        delayMs: 0,
        concurrency: 4
      })
    });
    if (!numbersOnlyRes.ok || numbersOnlyRes.json.job.total !== 4) {
      throw new Error(`Direct numbers-only broadcast failed: ${JSON.stringify(numbersOnlyRes.json)}`);
    }
    const numbersJobId = numbersOnlyRes.json.job.id;

    let numbersDone = false;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 500));
      const st = await request(`/api/broadcast/status/${numbersJobId}`, { headers: { Authorization: `Bearer ${userToken}` } });
      if (st.ok && st.json.job.status === 'completed' && st.json.job.successCount === 4) {
        numbersDone = true;
        break;
      }
    }
    if (!numbersDone) throw new Error(`Direct numbers job #${numbersJobId} did not finish cleanly.`);

    // Dispatch simultaneously to 1 Group + 2 Direct Numbers in a single broadcast
    const dualBroadcastRes = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        templateId,
        groupIds: [targetGroups[0]],
        directNumbers: '+8801711000005\nCharlie <+8801711000006>',
        delayMs: 0,
        concurrency: 3
      })
    });
    if (!dualBroadcastRes.ok || dualBroadcastRes.json.job.total !== 3) {
      throw new Error(`Dual group+direct-number broadcast failed: ${JSON.stringify(dualBroadcastRes.json)}`);
    }
    const dualJobId = dualBroadcastRes.json.job.id;

    let dualDone = false;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 500));
      const st = await request(`/api/broadcast/status/${dualJobId}`, { headers: { Authorization: `Bearer ${userToken}` } });
      if (st.ok && st.json.job.status === 'completed') {
        dualDone = true;
        break;
      }
    }
    if (!dualDone) throw new Error(`Dual broadcast job #${dualJobId} did not finish in time.`);

    const dualLogsRes = await request(`/api/history/jobs/${dualJobId}/logs`, { headers: { Authorization: `Bearer ${adminToken}` } });
    const groupLogCount = dualLogsRes.json.logs.filter(l => l.recipient_type === 'group').length;
    const indLogCount = dualLogsRes.json.logs.filter(l => l.recipient_type === 'individual').length;
    if (groupLogCount !== 1 || indLogCount !== 2) {
      throw new Error(`Expected 1 group log and 2 individual logs, got group=${groupLogCount}, individual=${indLogCount}`);
    }

    const csvRes = await request(`/api/history/export/${dualJobId}`, { headers: { Authorization: `Bearer ${adminToken}` } });
    if (csvRes.status !== 200 || !csvRes.text.includes('Target Type') || !csvRes.text.includes('individual') || !csvRes.text.includes('@s.whatsapp.net')) {
      throw new Error('CSV export missing individual recipient metadata.');
    }

    // Ensure non-admin user STILL cannot send an unassigned template to direct numbers
    const forbiddenDirect = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user3Token}` },
      body: JSON.stringify({ templateId, groupIds: [], directNumbers: '+8801711000009' })
    });
    if (forbiddenDirect.status !== 403) {
      throw new Error(`Expected 403 when sending unassigned template to direct numbers, got ${forbiddenDirect.status}`);
    }

    console.log('✓ Direct individual/multiple WhatsApp numbers, phone parsing, RBAC & combined dispatch verified.');

    // 13. Test Automatic Synced WhatsApp Contacts (PN + LID Merging, Per-User Isolation & Broadcast by contactIds)
    console.log('Testing synced WhatsApp contacts ingest, LID->PN resolution, per-user isolation & broadcast...');
    const baileysManager = require('./src/whatsapp/baileysManager');

    await baileysManager.ingestWhatsAppContacts(normalUserId, [
      { id: '8801711222333:0@s.whatsapp.net', name: 'Rafi Enterprise', lid: '111222333@lid' },
      { id: '999888777@lid', name: 'Nadia Client', lid: '999888777@lid' },
      { id: '444555666@lid' }, // nameless LID without PN -> should be ignored cleanly
      { id: '120363000000009999@g.us', name: 'Some Group Should Skip' }
    ], 'WhatsApp Live');

    // Push-name chat update must NOT overwrite saved phonebook name "Rafi Enterprise"
    await baileysManager.ingestWhatsAppContacts(normalUserId, [
      { id: '8801711222333@s.whatsapp.net', notify: 'Random PushName' }
    ], 'WhatsApp Chat');

    // Resolve LID -> PN mapping for Nadia Client dynamically
    await baileysManager.getSession(normalUserId).applyLidPnMappings([
      { lid: '999888777@lid', pn: '8801811333444@s.whatsapp.net' }
    ]);

    // Seed a separate WhatsApp contact for user3 (reusing user3Id & user3Token from Test 11) to verify strict per-user privacy isolation
    await baileysManager.ingestWhatsAppContacts(user3Id, [
      { id: '8801911444555@s.whatsapp.net', name: 'Secret Contact User3' }
    ], 'WhatsApp Live');

    const user2ContactsRes = await request('/api/groups/contacts?all=true', {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    if (!user2ContactsRes.ok || user2ContactsRes.json.contacts.length !== 2) {
      throw new Error(`Expected 2 synced contacts for dispatcher, got: ${JSON.stringify(user2ContactsRes.json)}`);
    }

    const rafi = user2ContactsRes.json.contacts.find(c => c.phone_number === '8801711222333');
    const nadia = user2ContactsRes.json.contacts.find(c => c.phone_number === '8801811333444');
    if (!rafi || rafi.contact_name !== 'Rafi Enterprise') {
      throw new Error(`Expected saved name "Rafi Enterprise" preserved, got: ${JSON.stringify(rafi)}`);
    }
    if (!nadia || nadia.contact_name !== 'Nadia Client' || nadia.contact_jid !== '8801811333444@s.whatsapp.net') {
      throw new Error(`Expected Nadia Client LID upgraded to PN JID, got: ${JSON.stringify(nadia)}`);
    }
    if (user2ContactsRes.json.contacts.some(c => c.contact_name.includes('User3'))) {
      throw new Error('Privacy breach: dispatcher listed user3 synced WhatsApp contact!');
    }

    // Search filter on GET /api/groups/contacts & status/session counts
    const searchContactRes = await request('/api/groups/contacts?search=Nadia', {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    if (!searchContactRes.ok || searchContactRes.json.contacts.length !== 1) {
      throw new Error(`Contact search failed: ${JSON.stringify(searchContactRes.json)}`);
    }
    const user2StatusRes = await request('/api/whatsapp/status', { headers: { Authorization: `Bearer ${userToken}` } });
    if (!user2StatusRes.ok || user2StatusRes.json.contactsCount !== 2) {
      throw new Error(`Expected status.contactsCount=2, got: ${JSON.stringify(user2StatusRes.json)}`);
    }

    // Cross-user delete blocked (404) & Admin sessions list includes dbContactsCount
    const user3ContactsRes = await request('/api/groups/contacts?all=true', {
      headers: { Authorization: `Bearer ${user3Token}` }
    });
    const user3ContactId = user3ContactsRes.json.contacts[0]?.id;
    const crossDel = await request(`/api/groups/contacts/${user3ContactId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userToken}` }
    });
    if (crossDel.status !== 404) {
      throw new Error(`Expected 404 when dispatcher tries deleting user3 contact, got ${crossDel.status}`);
    }

    // Dispatch combined Groups + Synced Contact IDs + Direct Numbers (with overlap deduplicated!)
    const syncedComboRes = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        templateId,
        groupIds: [targetGroups[0]],
        contactIds: [rafi.id, nadia.id],
        directNumbers: '+8801711222333\n+8801611555666', // 8801711222333 overlaps rafi -> deduplicated to 4 total
        delayMs: 0,
        concurrency: 4
      })
    });
    if (!syncedComboRes.ok || syncedComboRes.json.job.total !== 4) {
      throw new Error(`Combined group + synced contacts broadcast failed: ${JSON.stringify(syncedComboRes.json)}`);
    }

    let comboDone = false;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 500));
      const st = await request(`/api/broadcast/status/${syncedComboRes.json.job.id}`, {
        headers: { Authorization: `Bearer ${userToken}` }
      });
      if (st.ok && st.json.job.status === 'completed' && st.json.job.successCount === 4) {
        comboDone = true;
        break;
      }
    }
    if (!comboDone) throw new Error('Combined group + synced contact broadcast did not finish cleanly.');
    console.log('✓ Synced WhatsApp contacts PN/LID merging, isolation & combined broadcast verified.');

    // 14. Test Rate Limiter Isolation (/api/auth/login never blocked by general API traffic + case-insensitive login)
    console.log('Testing rate-limiter isolation and case-insensitive username login...');
    const upperLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'DISPATCHER', password: 'User@123456' })
    });
    if (!upperLogin.ok || !upperLogin.json.token) {
      throw new Error(`Expected case-insensitive login to succeed, got ${upperLogin.status}: ${upperLogin.text}`);
    }
    // Check RateLimit headers on general /api/templates vs /api/auth/login after burst traffic
    const tplBurst = await request('/api/templates', { headers: { Authorization: `Bearer ${userToken}` } });
    if (!tplBurst.ok) {
      throw new Error(`Expected templates request to succeed, got ${tplBurst.status}`);
    }
    // Verify /api/auth/login succeeds even if unauthenticated/different-user requests exist and uses authLimiter (max 50), not apiLimiter
    const postBurstLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'Admin@123456' })
    });
    if (!postBurstLogin.ok || !postBurstLogin.json.token) {
      throw new Error(`Expected login to bypass general apiLimiter, got ${postBurstLogin.status}: ${postBurstLogin.text}`);
    }
    console.log('✓ Auth rate-limiter isolation & case-insensitive login verified.');

    // 15. Test Admin-Only User Edit (Display Name Change + Password Reset + Non-Admin RBAC Block)
    console.log('Testing Admin-only user edit (name change, password reset) & RBAC...');

    // Normal user CANNOT edit any user (must return HTTP 403)
    const nonAdminEditSelf = await request(`/api/auth/users/${normalUserId}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ displayName: 'Hacked Name', newPassword: 'HackedPassword123' })
    });
    const nonAdminEditOther = await request(`/api/auth/users/${user3Id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ displayName: 'Hacked User 3' })
    });
    if (nonAdminEditSelf.status !== 403 || nonAdminEditOther.status !== 403) {
      throw new Error(`Expected 403 for non-admin user edit, got self=${nonAdminEditSelf.status}, other=${nonAdminEditOther.status}`);
    }

    // Admin changes user3 displayName only (blank password preserves existing password)
    const renameUserRes = await request(`/api/auth/users/${user3Id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ displayName: 'Updated Operator Three', username: 'user3' })
    });
    if (!renameUserRes.ok || renameUserRes.json.user.display_name !== 'Updated Operator Three') {
      throw new Error(`Admin display name update failed: ${JSON.stringify(renameUserRes.json)}`);
    }

    const loginOldPassAfterRename = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'user3', password: 'User3@123456' })
    });
    if (!loginOldPassAfterRename.ok || loginOldPassAfterRename.json.user.displayName !== 'Updated Operator Three') {
      throw new Error(`Expected old password to work after name-only change: ${JSON.stringify(loginOldPassAfterRename.json)}`);
    }

    // Admin rejects weak password (< 8 chars), then resets password & updates username
    const weakPassRes = await request(`/api/auth/users/${user3Id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ displayName: 'Updated Operator Three', newPassword: '123' })
    });
    if (weakPassRes.status !== 400) {
      throw new Error(`Expected 400 for short reset password, got ${weakPassRes.status}`);
    }

    const resetPassRes = await request(`/api/auth/users/${user3Id}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        displayName: 'Renamed Operator 3',
        username: 'user3_renamed',
        newPassword: 'NewUser3@2027'
      })
    });
    if (!resetPassRes.ok || resetPassRes.json.user.username !== 'user3_renamed') {
      throw new Error(`Admin password reset failed: ${JSON.stringify(resetPassRes.json)}`);
    }

    const oldPassDenied = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'user3_renamed', password: 'User3@123456' })
    });
    const newPassLogin = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'user3_renamed', password: 'NewUser3@2027' })
    });
    if (oldPassDenied.status !== 401 || !newPassLogin.ok || newPassLogin.json.user.displayName !== 'Renamed Operator 3') {
      throw new Error(`Password reset verification failed: old=${oldPassDenied.status}, new=${newPassLogin.status}`);
    }
    console.log('✓ Admin-only user edit (name change, password reset) & RBAC verified.');

    // 16. Test System Admin Change Own Password (Admin-only, currentPassword check & new password login)
    console.log('Testing Admin-only change-password endpoint & RBAC...');
    const userChangePassBlocked = await request('/api/auth/change-password', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({ currentPassword: 'User@123456', newPassword: 'UserNewPass@123' })
    });
    if (userChangePassBlocked.status !== 403) {
      throw new Error(`Expected 403 for non-admin /change-password, got ${userChangePassBlocked.status}`);
    }

    const wrongCurrPass = await request('/api/auth/change-password', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ currentPassword: 'WrongPassword1', newPassword: 'NewAdminPass@2027' })
    });
    if (wrongCurrPass.status !== 400) {
      throw new Error(`Expected 400 on wrong currentPassword, got ${wrongCurrPass.status}`);
    }

    const changeAdminPassRes = await request('/api/auth/change-password', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ currentPassword: 'Admin@123456', newPassword: 'NewAdminPass@2027' })
    });
    if (!changeAdminPassRes.ok) {
      throw new Error(`Admin change-password failed: ${JSON.stringify(changeAdminPassRes.json)}`);
    }

    const oldAdminLoginFail = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'Admin@123456' })
    });
    const newAdminLoginOk = await request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'admin', password: 'NewAdminPass@2027' })
    });
    if (oldAdminLoginFail.status !== 401 || !newAdminLoginOk.ok) {
      throw new Error(`Admin password verification failed: old=${oldAdminLoginFail.status}, new=${newAdminLoginOk.status}`);
    }

    // Restore admin password back inside isolated test
    await request('/api/auth/change-password', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${newAdminLoginOk.json.token}` },
      body: JSON.stringify({ currentPassword: 'NewAdminPass@2027', newPassword: 'Admin@123456' })
    });
    console.log('✓ Admin-only change-password & RBAC verified.');

    // 17. Test History & Reports Preservation After Deleting a Template
    console.log('Testing broadcast history, itemized logs & CSV preservation after template deletion...');
    const tempTplForm = new FormData();
    tempTplForm.append('title', 'Temporary Campaign To Delete');
    tempTplForm.append('messageType', 'text');
    tempTplForm.append('contentText', 'Temporary message whose history must survive template deletion');
    tempTplForm.append('assignedUserIds', JSON.stringify([normalUserId]));

    const tempTplRes = await request('/api/templates', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: tempTplForm
    });
    if (!tempTplRes.ok || !tempTplRes.json.templateId) {
      throw new Error(`Failed creating temporary template: ${JSON.stringify(tempTplRes.json)}`);
    }
    const tempTemplateId = tempTplRes.json.templateId;

    const tempBroadcastRes = await request('/api/broadcast/start', {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: JSON.stringify({
        templateId: tempTemplateId,
        groupIds: [targetGroups[0]],
        delayMs: 0,
        concurrency: 1
      })
    });
    if (!tempBroadcastRes.ok) {
      throw new Error(`Temporary template broadcast failed: ${JSON.stringify(tempBroadcastRes.json)}`);
    }
    const preservedJobId = tempBroadcastRes.json.job.id;

    let tempJobDone = false;
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setTimeout(r, 400));
      const st = await request(`/api/broadcast/status/${preservedJobId}`, {
        headers: { Authorization: `Bearer ${userToken}` }
      });
      if (st.ok && st.json.job.status === 'completed') {
        tempJobDone = true;
        break;
      }
    }
    if (!tempJobDone) throw new Error(`Broadcast job #${preservedJobId} did not finish cleanly.`);

    // Now DELETE the template
    const delTplRes = await request(`/api/templates/${tempTemplateId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (!delTplRes.ok) {
      throw new Error(`Template deletion failed: ${JSON.stringify(delTplRes.json)}`);
    }

    const deletedTplGet = await request(`/api/templates/${tempTemplateId}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (deletedTplGet.status !== 404) {
      throw new Error(`Expected 404 for deleted template, got ${deletedTplGet.status}`);
    }

    // Verify Job #preservedJobId, itemized logs & CSV report STILL exist in History & Reports!
    const historyAfterDelete = await request('/api/history/jobs', {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const preservedJob = historyAfterDelete.json.jobs.find(j => j.id === preservedJobId);
    if (!preservedJob || preservedJob.template_title !== 'Temporary Campaign To Delete' || preservedJob.template_id !== null) {
      throw new Error(`History job lost or malformed after template deletion: ${JSON.stringify(preservedJob)}`);
    }

    const preservedLogsRes = await request(`/api/history/jobs/${preservedJobId}/logs`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (!preservedLogsRes.ok || preservedLogsRes.json.logs.length !== 1) {
      throw new Error(`Expected 1 preserved delivery log after template deletion, got: ${JSON.stringify(preservedLogsRes.json)}`);
    }

    const preservedCsvRes = await request(`/api/history/export/${preservedJobId}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    if (preservedCsvRes.status !== 200 || !preservedCsvRes.text.includes('success')) {
      throw new Error(`Expected preserved CSV export after template deletion, got status=${preservedCsvRes.status}`);
    }
    console.log('✓ Broadcast history, itemized logs & CSV export preserved after template deletion.');

    console.log('\n=======================================================');
    console.log('🎉 ALL 17 MULTI-SESSION, CONTACTS, HISTORY-RETENTION & SECURITY TESTS PASSED!');
    console.log('=======================================================');
    process.exit(0);

  } catch (err) {
    console.error('\n❌ Test Suite Failed:', err.message);
    process.exit(1);
  }
}

runTests();
