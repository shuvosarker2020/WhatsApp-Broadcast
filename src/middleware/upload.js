const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('crypto');
const config = require('../config/config');

// Ensure upload directory exists
if (!fs.existsSync(config.uploadDir)) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
}

// Storage configuration with random collision-free names
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, config.uploadDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeBase = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 40);
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, `${safeBase}-${uniqueSuffix}${ext}`);
  }
});

// Whitelist of allowed MIME types and extensions
const ALLOWED_MIME_TYPES = new Set([
  // Images
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'image/x-png',
  'image/webp',
  'image/gif',
  // Videos
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-matroska',
  // Audios
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/mp4',
  'audio/aac',
  'audio/x-m4a',
  // Documents
  'application/pdf',
  'text/plain',
  'text/x-plain',
  'text/csv',
  'text/x-csv',
  'application/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
]);

const ALLOWED_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif',
  '.mp4', '.webm', '.mov', '.mkv',
  '.mp3', '.ogg', '.wav', '.m4a', '.aac',
  '.pdf', '.txt', '.csv', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'
]);

function fileFilter(req, file, cb) {
  const ext = path.extname(file.originalname).toLowerCase();
  
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return cb(new Error(`File type ${ext} is not allowed. Allowed types: Images, Videos, Audio, PDF, Word, Excel, PowerPoint, Text/CSV.`));
  }

  if (file.mimetype && !ALLOWED_MIME_TYPES.has(file.mimetype)) {
    // Allow fallback octet-stream or valid media prefixes when extension is strictly whitelisted
    if (
      file.mimetype !== 'application/octet-stream' &&
      !file.mimetype.startsWith('image/') &&
      !file.mimetype.startsWith('video/') &&
      !file.mimetype.startsWith('audio/')
    ) {
      return cb(new Error(`MIME type ${file.mimetype} is invalid for upload.`));
    }
  }

  cb(null, true);
}

const upload = multer({
  storage: storage,
  limits: {
    fileSize: config.maxUploadSizeBytes // 25 MB
  },
  fileFilter: fileFilter
});

module.exports = upload;
