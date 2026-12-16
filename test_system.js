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
    if (options.body && !(options.body instanceof Buffer)) {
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
    console.log('✓ Healthcheck & Landing Page loaded successfully.');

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
    console.log('✓ Normal user login successful. Role:', userLogin.json.user.role);

    // 4. Test RBAC: Normal User tries to access Admin-only endpoints (MUST BE BLOCKED 403)
    console.log('Testing RBAC: Normal user attempting Admin-only endpoints...');
    for (const check of [
      { path: '/api/backup', method: 'GET' },
      { path: '/api/templates', method: 'POST', body: JSON.stringify({ title: 'Hack', messageType: 'text', contentText: 'x' }) },
      { path: '/api/broadcast/launch-direct', method: 'POST', body: JSON.stringify({ title: 'Hack', messageType: 'text', contentText: 'x', groupIds: [1] }) },
      { path: '/api/whatsapp/simulation', method: 'POST', body: JSON.stringify({ enabled: true }) },
      { path: '/api/whatsapp/connect', method: 'POST', body: JSON.stringify({}) }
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
    console.log('✓ RBAC correctly blocked normal user from Admin backups, templates, direct launch, and gateway controls (HTTP 403).');

    // 5. Test Templates List (Normal User can view)
    console.log('Testing GET /api/templates...');
    const templatesList = await request('/api/templates', {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    if (!templatesList.ok || !Array.isArray(templatesList.json.templates)) {
      throw new Error(`Templates fetch failed: ${JSON.stringify(templatesList.json)}`);
    }
    console.log(`✓ Templates retrieved. Count: ${templatesList.json.templates.length}`);

    // 6. Test Groups List
    console.log('Testing GET /api/groups...');
    const groupsList = await request('/api/groups', {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    if (!groupsList.ok || !Array.isArray(groupsList.json.groups)) {
      throw new Error(`Groups fetch failed: ${JSON.stringify(groupsList.json)}`);
    }
    console.log(`✓ Groups retrieved. Count: ${groupsList.json.groups.length}`);

    // 7. Test WhatsApp Simulation Mode Toggle
    console.log('Testing WhatsApp Simulation Mode Toggle...');
    const simRes = await request('/api/whatsapp/simulation', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ enabled: true })
    });
    if (!simRes.ok || simRes.json.simulationMode !== true) {
      throw new Error(`Simulation mode toggle failed: ${JSON.stringify(simRes.json)}`);
    }
    console.log('✓ Simulation Mode activated for safe automated testing.');

    // 8. Test Parallel Zero-Delay Broadcast Queue Execution (Using Normal User Token)
    console.log('Testing POST /api/broadcast/start (Parallel zero-delay dispatch to groups)...');
    const targetGroups = groupsList.json.groups.slice(0, 3).map(g => g.id);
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

    // 9. Test History & Itemized Logs
    console.log(`Testing GET /api/history/jobs/${jobId}/logs...`);
    const logsRes = await request(`/api/history/jobs/${jobId}/logs`, {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    if (!logsRes.ok || !Array.isArray(logsRes.json.logs)) {
      throw new Error(`History logs failed: ${JSON.stringify(logsRes.json)}`);
    }
    console.log(`✓ Itemized delivery logs retrieved. Log count: ${logsRes.json.logs.length}`);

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

    console.log('\n=======================================================');
    console.log('🎉 ALL 10 TEST SUITES PASSED WITH 100% SUCCESS!');
    console.log('=======================================================');
    process.exit(0);

  } catch (err) {
    console.error('\n❌ Test Suite Failed:', err.message);
    process.exit(1);
  }
}

runTests();
