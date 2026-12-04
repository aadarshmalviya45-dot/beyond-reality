/**
 * BEYOND REALITY backend
 * - Serves index.html
 * - POST /api/analyze-image : validates the upload, asks Sightengine, returns only the scores
 * API keys stay here, in environment variables. They never reach the browser.
 */
require('dotenv').config();
const path = require('path');
const express = require('express');
const multer = require('multer');
const cors = require('cors');

const PORT = process.env.PORT || 3000;
const API_USER = process.env.SIGHTENGINE_API_USER;
const API_SECRET = process.env.SIGHTENGINE_API_SECRET;
const MAX_BYTES = 12 * 1024 * 1024;

const app = express();
app.disable('x-powered-by');

/* Restricted CORS: only needed when the frontend lives on another domain. */
if (process.env.ALLOWED_ORIGIN) {
  app.use('/api', cors({ origin: process.env.ALLOWED_ORIGIN, methods: ['POST'] }));
}

/* Keep uploads in memory only; nothing is written to disk. */
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1 } });

/* Check the real file signature, not just the name or the browser-reported type. */
function detectImageType(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

/* Small in-memory rate limit (per IP) to protect your Sightengine quota. */
const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now(), windowMs = 60000, max = 10;
  const recent = (hits.get(req.ip) || []).filter(t => now - t < windowMs);
  if (recent.length >= max) return res.status(429).json({ error: 'Too many requests. Please wait a minute and try again.' });
  recent.push(now); hits.set(req.ip, recent);
  next();
}

app.post('/api/analyze-image', rateLimit, upload.single('image'), async (req, res) => {
  if (!API_USER || !API_SECRET) {
    return res.status(500).json({ error: 'The server is missing its Sightengine credentials. Add them to the .env file.' });
  }
  if (!req.file) return res.status(400).json({ error: 'No image was received.' });

  const mime = detectImageType(req.file.buffer);
  if (!mime) return res.status(400).json({ error: 'Unsupported file. Please upload a real JPG, PNG or WEBP image.' });

  try {
    const form = new FormData();
    form.append('media', new Blob([req.file.buffer], { type: mime }), 'upload');
    form.append('models', 'genai,deepfake');   /* deepfake only returns a score when a face is found */
    form.append('api_user', API_USER);
    form.append('api_secret', API_SECRET);

    const response = await fetch('https://api.sightengine.com/1.0/check.json', {
      method: 'POST', body: form, signal: AbortSignal.timeout(25000)
    });
    const data = await response.json().catch(() => null);

    if (!response.ok || !data || data.status !== 'success') {
      console.error('Sightengine error:', response.status, data && data.error);
      return res.status(502).json({ error: 'The detection service could not analyze this image right now. Please try again later.' });
    }

    const num = v => (typeof v === 'number' ? v : null);
    /* Return only what the frontend needs. */
    res.json({
      aiGenerated: num(data.type && data.type.ai_generated),
      deepfake: num(data.type && data.type.deepfake),
      provider: 'Sightengine',
      requestId: data.request && data.request.id
    });
  } catch (err) {
    console.error('Analysis failed:', err.name);
    res.status(504).json({ error: 'The detection service did not respond in time. Please try again.' });
  }
});

/* Upload errors (for example, file too large) become clear JSON messages. */
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'This file is larger than 12 MB.' : 'The upload could not be read.';
    return res.status(400).json({ error: msg });
  }
  console.error(err);
  res.status(500).json({ error: 'Unexpected server error.' });
});

app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.listen(PORT, () => console.log('BEYOND REALITY running at http://localhost:' + PORT));
