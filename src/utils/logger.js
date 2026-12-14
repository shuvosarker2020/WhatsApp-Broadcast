const fs = require('fs');
const path = require('path');

const appRoot = path.resolve(__dirname, '..', '..');
const logDir = path.resolve(appRoot, process.env.LOG_DIR || './data/logs');
if (!fs.existsSync(logDir)) {
  fs.mkdirSync(logDir, { recursive: true });
}

const logFile = path.join(logDir, 'app.log');

function formatMessage(level, message, meta = '') {
  const timestamp = new Date().toISOString();
  const metaStr = meta ? (typeof meta === 'object' ? ` ${JSON.stringify(meta)}` : ` ${meta}`) : '';
  return `[${timestamp}] [${level.toUpperCase()}] ${message}${metaStr}`;
}

const logger = {
  info(message, meta) {
    const formatted = formatMessage('INFO', message, meta);
    console.log(formatted);
    fs.appendFileSync(logFile, formatted + '\n');
  },
  warn(message, meta) {
    const formatted = formatMessage('WARN', message, meta);
    console.warn(formatted);
    fs.appendFileSync(logFile, formatted + '\n');
  },
  error(message, meta) {
    const formatted = formatMessage('ERROR', message, meta);
    console.error(formatted);
    fs.appendFileSync(logFile, formatted + '\n');
  },
  debug(message, meta) {
    if (process.env.NODE_ENV !== 'production') {
      const formatted = formatMessage('DEBUG', message, meta);
      console.log(formatted);
    }
  }
};

module.exports = logger;
