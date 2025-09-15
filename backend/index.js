// backend/index.js
const express = require('express');
const cors = require('cors');
const chromeLauncher = require('chrome-launcher');
const { co2 } = require('@tgwf/co2');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
}));

const PORT = process.env.PORT || 3001;
const CONCURRENCY = Number(process.env.LH_CONCURRENCY || 1);
const URL_TIMEOUT_MS = Number(process.env.LH_TIMEOUT_MS || 90000);

async function runLighthouse(url, timeoutMs = URL_TIMEOUT_MS) {
  const lighthouse = await getLighthouse();
  // Launch Chrome in headless mode
  const chrome = await chromeLauncher.launch({
    chromeFlags: [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-breakpad',
      '--disable-features=TranslateUI,IsolateOrigins,site-per-process',
      '--disable-ipc-flooding-protection',
      '--disable-renderer-backgrounding',
      '--no-first-run',
      '--no-default-browser-check'
    ]
  });

  const options = {
    logLevel: 'silent',
    output: 'json',
    port: chrome.port,
    onlyCategories: ['performance','accessibility','best-practices','seo'],
    // emulatedFormFactor: 'desktop' // optional
  };

  const settings = {
    disableStorageReset: true,
    maxWaitForFcp: 15000,
    maxWaitForLoad: 45000,
    formFactor: 'desktop'
  };

  const lhPromise = lighthouse(url, { ...options, settings }).then(r => r.lhr);

  let timeoutId;
  try {
    if (timeoutMs && Number.isFinite(timeoutMs)) {
      const result = await Promise.race([
        lhPromise,
        new Promise((_, reject) => {
          timeoutId = setTimeout(async () => {
            try { await chrome.kill(); } catch {}
            reject(new Error('Lighthouse timeout'));
          }, timeoutMs);
        })
      ]);
      clearTimeout(timeoutId);
      try { await chrome.kill(); } catch {}
      return result;
    } else {
      const result = await lhPromise;
      try { await chrome.kill(); } catch {}
      return result;
    }
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

let cachedLighthouse = null;
async function getLighthouse() {
  if (cachedLighthouse) return cachedLighthouse;
  const mod = await import('lighthouse');
  cachedLighthouse = mod.default || mod;
  return cachedLighthouse;
}

async function fetchWithFallback(url, options) {
  if (typeof fetch === 'function') {
    return fetch(url, options);
  }
  const nodeFetch = (await import('node-fetch')).default;
  return nodeFetch(url, options);
}

function getHostnameFromUrl(inputUrl) {
  try {
    const { hostname } = new URL(inputUrl);
    return hostname;
  } catch {
    return null;
  }
}

function normalizeUrl(inputUrl) {
  try {
    const cleaned = String(inputUrl).trim().replace(/^@+/, '');
    const urlObj = new URL(cleaned);
    urlObj.hash = '';
    return urlObj.toString();
  } catch {
    return inputUrl;
  }
}

async function isGreenHost(inputUrl, hostnameCache) {
  const hostname = getHostnameFromUrl(inputUrl);
  if (!hostname) return false;
  if (hostnameCache.has(hostname)) return hostnameCache.get(hostname);
  try {
    const resp = await fetchWithFallback(
      `https://api.thegreenwebfoundation.org/api/v3/greencheck/${encodeURIComponent(hostname)}`
    );
    if (!resp.ok) throw new Error('greencheck http ' + resp.status);
    const data = await resp.json();
    const green = Boolean(data.green);
    hostnameCache.set(hostname, green);
    return green;
  } catch {
    hostnameCache.set(hostname, false);
    return false;
  }
}

app.post('/analyze', async (req, res) => {
  const schema = z.object({
    urls: z.array(z.string().url()).min(1).max(50)
  });
  const parse = schema.safeParse(req.body);
  if (!parse.success) {
    return res.status(400).json({ error: 'Invalid input', details: parse.error.issues });
  }
  const urls = parse.data.urls.map(u => u.trim());
  const co2Calc = new co2();
  const results = [];
  const hostnameCache = new Map();

  async function analyzeOne(url) {
    try {
      const lhr = await runWithRetries(() => runLighthouse(url, URL_TIMEOUT_MS), 2, 800);

      // total-byte-weight (bytes) — provided by Lighthouse
      const totalBytes = lhr.audits && lhr.audits['total-byte-weight']
        ? lhr.audits['total-byte-weight'].numericValue
        : null;

      // CO2 estimation with green hosting detection
      const green = await isGreenHost(url, hostnameCache);
      const co2g = totalBytes ? co2Calc.perByte(totalBytes, green) : null;

      return {
        url,
        performance: lhr.categories.performance.score ?? null,
        accessibility: lhr.categories.accessibility.score ?? null,
        bestPractices: lhr.categories['best-practices']?.score ?? null,
        seo: lhr.categories.seo?.score ?? null,
        pwa: lhr.categories.pwa?.score ?? null,
        totalBytes,
        co2g,
        green
      };
    } catch (err) {
      return { url, error: err.message };
    }
  }

  async function runWithRetries(fn, retries = 2, baseDelayMs = 800) {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        if (attempt === retries) break;
        const delay = baseDelayMs * Math.pow(2, attempt) + Math.floor(Math.random() * 200);
        await new Promise(r => setTimeout(r, delay));
      }
    }
    throw lastErr;
  }

  async function mapWithConcurrency(items, concurrency, iterator) {
    const resultsArr = new Array(items.length);
    let index = 0;
    const worker = async () => {
      while (true) {
        const currentIndex = index++;
        if (currentIndex >= items.length) break;
        const item = items[currentIndex];
        try {
          resultsArr[currentIndex] = await iterator(item, currentIndex);
        } catch (e) {
          resultsArr[currentIndex] = { url: item, error: e.message };
        }
      }
    };
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => worker());
    await Promise.all(workers);
    return resultsArr;
  }

  const normalized = urls.map(normalizeUrl);
  const out = await mapWithConcurrency(normalized, CONCURRENCY, analyzeOne);
  for (const r of out) results.push(r);
  res.json(results);
});

app.listen(PORT, () => console.log(`API listening on http://localhost:${PORT}`));


