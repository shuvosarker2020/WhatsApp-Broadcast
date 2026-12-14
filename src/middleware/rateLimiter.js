const rateLimit = require('express-rate-limit');
const config = require('../config/config');

// Login rate limiter to prevent credential stuffing and brute-force attacks
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 failed login attempts per windowMs
  skipSuccessfulRequests: true, // Successful logins never count against the rate limit
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many failed login attempts from this IP, please try again after 15 minutes.'
  }
});

// General API rate limiter to protect against denial of service
const apiLimiter = rateLimit({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMax,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many requests. Please slow down.'
  }
});

// Broadcast action rate limiter to prevent spamming job queues
const broadcastLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: 30, // Max 30 broadcasts per minute per IP
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Broadcast queue rate limit exceeded. Please wait a moment.'
  }
});

module.exports = {
  authLimiter,
  apiLimiter,
  broadcastLimiter
};
