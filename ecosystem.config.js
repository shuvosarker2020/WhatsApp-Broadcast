module.exports = {
  apps: [
    {
      name: 'whatsbroadcast-enterprise',
      cwd: __dirname,
      script: 'server.js',
      // Keep instances at 1: WhatsApp Multi-Device Baileys session state and SQLite queue
      // must run in a single stateful Node.js process to avoid 440 session conflicts.
      instances: 1,
      exec_mode: 'fork',
      autorestart: true,
      watch: false,
      max_memory_restart: '512M',
      kill_timeout: 10000,
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};
