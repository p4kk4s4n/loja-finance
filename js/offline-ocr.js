// Offline OCR engine (vendored Tesseract.js WASM + Portuguese fast model) & Brazilian receipt parsers
import { parseFlexibleNumber, round2 } from './utils.js';

export const OFFLINE_OCR_CACHE_NAME = 'loja-finance-ocr-v1';
export const OFFLINE_OCR_VENDOR_BASE = './js/vendor/tesseract/';
export const OFFLINE_OCR_FILES = [
  'tesseract.min.js',
  'worker.min.js',
  'tesseract-core-simd-lstm.wasm.js',
  'tesseract-core-lstm.wasm.js',
  'por.traineddata.gz'
];

let tesseractLoadPromise = null;
let reusableWorkerPromise = null;
let activeProgressCb = null;

function normalizeFold(str) {
  return (str ?? '')
    .toString()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function parseMoneyValuesInLine(line) {
  const cleaned = (line ?? '')
    .toString()
    // Strip dates, times, CNPJs, CPFs, percentages so digits aren't misread as R$
    .replace(/\b\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\b\d{2,3}\.\d{3}\.\d{3}[\/-]\d{2,4}(?:-\d{2})?\b/g, ' ')
    .replace(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ');

  const values = [];
  const regex = /(?:R\$\s*(-?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:[.,]\d{1,2})?))|(-?(?:\d{1,3}(?:\.\d{3})+|\d+)[.,]\d{2})(?!\d)/gi;
  let m;
  while ((m = regex.exec(cleaned)) !== null) {
    const token = m[1] ?? m[2];
    if (!token) continue;
    const num = parseFlexibleNumber(token);
    if (Number.isFinite(num) && Math.abs(num) > 0 && Math.abs(num) < 500000) {
      values.push(round2(num));
    }
  }
  return values;
}

function getLineOrLookaheadValues(lines, idx) {
  const own = parseMoneyValuesInLine(lines[idx]);
  if (own.length > 0) return own;
  if (idx + 1 < lines.length) {
    const nextTrim = lines[idx + 1].trim();
    // Only pull next line if it's essentially just a currency amount
    if (/^(?:R\$\s*)?-?[\d.,]+$/i.test(nextTrim)) {
      return parseMoneyValuesInLine(nextTrim);
    }
  }
  return [];
}

export function parseMachineReceiptText(rawText = '') {
  const lines = (rawText ?? '')
    .toString()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const strongRe =
    /(?:total\s*geral|valor\s*total|total\s*liquido|total\s*bruto|total\s*vendas|total\s*a\s*pagar|valor\s*pago|valor\s*recebido|recebido\s*pix|pix\s*recebido|valor\s*da\s*venda|gross\s*total)/i;
  const mediumRe = /\b(?:total|valor|liquido|bruto|subtotal)\b/i;
  const ignoreTotalRe = /\b(?:troco|parcela|nsu|autoriz|doc\b|coo\b|cnpj|cpf|tribut|imposto|desconto|taxa|tarifa|mdr)\b/i;
  const feeRe = /\b(?:taxa|tarifa|mdr|comissao|fee)\b/i;

  const strongVals = [];
  const mediumVals = [];
  const fallbackVals = [];
  const feeVals = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fold = normalizeFold(line);
    const vals = getLineOrLookaheadValues(lines, i).filter((v) => v > 0);
    if (vals.length === 0) continue;

    if (feeRe.test(fold) && !strongRe.test(fold)) {
      feeVals.push(vals[vals.length - 1]);
      continue;
    }

    if (ignoreTotalRe.test(fold)) continue;

    if (strongRe.test(fold)) {
      strongVals.push(Math.max(...vals));
    } else if (mediumRe.test(fold)) {
      mediumVals.push(Math.max(...vals));
    } else {
      fallbackVals.push(Math.max(...vals));
    }
  }

  let total = 0;
  if (strongVals.length > 0) {
    total = Math.max(...strongVals);
  } else if (mediumVals.length > 0) {
    total = Math.max(...mediumVals);
  } else if (fallbackVals.length > 0) {
    total = Math.max(...fallbackVals);
  }

  let fee = 0;
  if (feeVals.length > 0) {
    const validFees = total > 0 ? feeVals.filter((f) => f < total) : feeVals;
    if (validFees.length > 0) fee = round2(Math.max(...validFees));
  }

  return {
    total: round2(total),
    fee: round2(fee)
  };
}

export function parseZReportText(rawText = '', streamNames = []) {
  const lines = (rawText ?? '')
    .toString()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let card = 0;
  let pix = 0;
  let cash = 0;
  let fee = 0;
  const streams = {};

  const normalizedStreams = (streamNames || [])
    .map((name) => ({
      name,
      fold: normalizeFold(name),
      tokens: normalizeFold(name)
        .split(/\s+/)
        .filter((t) => t.length >= 2)
    }))
    .filter((s) => s.fold)
    .sort((a, b) => b.fold.length - a.fold.length);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fold = normalizeFold(line);
    const vals = getLineOrLookaheadValues(lines, i).filter((v) => v > 0);
    if (vals.length === 0) continue;
    const amt = vals[vals.length - 1];

    // Match explicit store payment streams
    let matchedStream = false;
    for (const s of normalizedStreams) {
      if (fold.includes(s.fold) || (s.tokens.length > 1 && s.tokens.every((tok) => fold.includes(tok)))) {
        streams[s.name] = round2((streams[s.name] || 0) + amt);
        matchedStream = true;
        break;
      }
    }

    if (matchedStream) continue;

    const isPix = /\bpix\b/i.test(fold);
    const isCard = /\b(?:cartao|credito|debito|credit|debit|voucher)\b/i.test(fold);
    const isCash = /\b(?:dinheiro|especie|cash)\b/i.test(fold);
    const isFee = /\b(?:taxas?|tarifas?|mdr|desconto\s*operadora|fees?)\b/i.test(fold);

    if (isFee) {
      fee = round2(fee + amt);
    } else if (isPix && !isCard) {
      pix = round2(pix + amt);
    } else if (isCard && !isPix) {
      card = round2(card + amt);
    } else if (isCash) {
      cash = round2(cash + amt);
    } else if (isPix && isCard && !matchedStream) {
      // Ambiguous line mentioning both -> prefer PIX only if explicit PIX subtotal missing
      card = round2(card + amt);
    }
  }

  return {
    card: round2(card),
    pix: round2(pix),
    cash: round2(cash),
    fee: round2(fee),
    streams
  };
}

function matchCategory(categories = [], candidates = []) {
  const list = Array.isArray(categories) && categories.length > 0
    ? categories
    : ['Supplies', 'Rent', 'Utilities', 'Salaries', 'Marketing', 'Other'];
  for (const cand of candidates) {
    const hit = list.find((c) => normalizeFold(c).includes(normalizeFold(cand)));
    if (hit) return hit;
  }
  return list.find((c) => /other|outro/i.test(c)) || list[list.length - 1] || 'Other';
}

function inferExpenseCategory(description, categories = []) {
  const f = normalizeFold(description);
  if (/\b(?:aluguel|condominio|iptu|locacao|rent)\b/.test(f)) {
    return matchCategory(categories, ['Rent', 'Aluguel']);
  }
  if (/\b(?:luz|energia|cemig|enel|agua|sabesp|copasa|internet|vivo|claro|tim|oi|gas|telefone|utilit)\b/.test(f)) {
    return matchCategory(categories, ['Utilities', 'Utilidades', 'Agua', 'Luz']);
  }
  if (/\b(?:salario|diaria|comissao|folha|adiantamento|vale\s*transporte|funcionario|pagamento\s*func)\b/.test(f)) {
    return matchCategory(categories, ['Salaries', 'Salarios', 'Salario']);
  }
  if (/\b(?:anuncio|instagram|facebook|meta\s*ads|google\s*ads|panfleto|banner|grafica|marketing|divulg)\b/.test(f)) {
    return matchCategory(categories, ['Marketing', 'Propaganda']);
  }
  return matchCategory(categories, ['Supplies', 'Suprimentos', 'Estoque', 'Insumos', 'Other']);
}

export function parseExpenseReceiptText(rawText = '', categories = []) {
  const lines = (rawText ?? '')
    .toString()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const nonItemLineRe =
    /\b(?:sub\s*total|total\b|troco|desconto|acrescimo|cnpj|cpf|inscricao|cupom\s*fiscal|sat\b|nfc-?e|chave\s*de\s*acesso|tributo|imposto|ibpt|forma\s*(?:de\s*)?pagamento|dinheiro|cartao|credito|debito|pix|valor\s*pago|valor\s*recebido|taxa|tarifa|data\b|hora\b|operador|pdv\b|ecf\b|coo\b|valor\s*aprox)\b/i;

  const items = [];
  for (const line of lines) {
    const fold = normalizeFold(line);
    if (nonItemLineRe.test(fold)) continue;

    const vals = parseMoneyValuesInLine(line).filter((v) => v > 0);
    if (vals.length === 0) continue;

    const amount = round2(vals[vals.length - 1]);
    // Strip trailing price / qty multiplication & leading sequential item code
    let desc = line
      .replace(/R\$\s*[\d.,]+/gi, ' ')
      .replace(/\b\d+\s*(?:un|und|pc|pç|kg|g|l|ml|cx|pct)?\s*[x*]\s*[\d.,]+/gi, ' ')
      .replace(/\s+-?(?:\d{1,3}(?:\.\d{3})+|\d+)[.,]\d{2}\s*$/, '')
      .replace(/^\d{1,5}\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!/[a-zA-ZÀ-ÿ]{2,}/.test(desc)) continue;
    if (desc.length > 52) desc = desc.slice(0, 52).trim();

    items.push({
      description: desc,
      category: inferExpenseCategory(desc, categories),
      amount
    });
  }

  if (items.length === 0) {
    const fallback = parseMachineReceiptText(rawText);
    if (fallback.total > 0) {
      items.push({
        description: 'Recibo (OCR Offline)',
        category: inferExpenseCategory('Supplies', categories),
        amount: fallback.total
      });
    }
  }

  return items;
}

export async function preprocessReceiptImage(base64Image) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return base64Image;
  }

  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Failed to decode image for offline OCR.'));
    el.src = base64Image;
  });

  const srcW = img.naturalWidth || img.width || 800;
  const srcH = img.naturalHeight || img.height || 600;
  let scale = 1;
  if (srcW < 1100) scale = Math.min(2.2, 1200 / srcW);
  const maxDim = 1800;
  const w = Math.min(maxDim, Math.round(srcW * scale));
  const h = Math.min(maxDim, Math.round((w / srcW) * srcH));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  // Convert to high-contrast grayscale (auto-inverted if dark-mode banking screenshot)
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const len = data.length;
  let lumSum = 0;
  let minLum = 255;
  let maxLum = 0;
  const lum = new Uint8Array(w * h);

  for (let i = 0, p = 0; i < len; i += 4, p++) {
    const y = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    lum[p] = y;
    lumSum += y;
    if (y < minLum) minLum = y;
    if (y > maxLum) maxLum = y;
  }

  const avgLum = lumSum / (w * h);
  const invert = avgLum < 105; // Dark-mode mobile screenshots become black text on white paper
  const range = Math.max(20, maxLum - minLum);

  for (let i = 0, p = 0; i < len; i += 4, p++) {
    let v = Math.round(((lum[p] - minLum) / range) * 255);
    if (invert) v = 255 - v;
    // Soft S-curve contrast boost without destroying thin dot-matrix glyphs
    v = v < 95 ? Math.max(0, v - 25) : v > 175 ? Math.min(255, v + 30) : v;
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }

  ctx.putImageData(imgData, 0, 0);
  return canvas.toDataURL('image/png');
}

export function loadTesseractLibrary() {
  if (typeof window !== 'undefined' && window.Tesseract) {
    return Promise.resolve(window.Tesseract);
  }
  if (tesseractLoadPromise) return tesseractLoadPromise;

  tesseractLoadPromise = new Promise((resolve, reject) => {
    if (typeof document === 'undefined') {
      reject(new Error('Tesseract browser runtime requires a DOM.'));
      return;
    }
    const script = document.createElement('script');
    script.src = `${OFFLINE_OCR_VENDOR_BASE}tesseract.min.js`;
    script.onload = () => {
      if (window.Tesseract) resolve(window.Tesseract);
      else reject(new Error('Tesseract failed to initialize.'));
    };
    script.onerror = () => {
      tesseractLoadPromise = null;
      reject(new Error('Failed to load offline OCR runtime.'));
    };
    document.head.appendChild(script);
  });

  return tesseractLoadPromise;
}

async function getOcrWorker() {
  if (reusableWorkerPromise) return reusableWorkerPromise;

  reusableWorkerPromise = (async () => {
    const Tesseract = await loadTesseractLibrary();
    const baseHref = new URL(OFFLINE_OCR_VENDOR_BASE, window.location.href).href.replace(/\/$/, '');
    const worker = await Tesseract.createWorker('por', 1, {
      workerPath: `${baseHref}/worker.min.js`,
      corePath: baseHref,
      langPath: baseHref,
      gzip: true,
      workerBlobURL: false,
      logger: (msg) => {
        if (activeProgressCb && typeof msg?.progress === 'number') {
          activeProgressCb({
            status: msg.status || 'recognizing text',
            progress: Math.min(1, Math.max(0, msg.progress))
          });
        }
      }
    });
    return worker;
  })().catch((err) => {
    reusableWorkerPromise = null;
    throw err;
  });

  return reusableWorkerPromise;
}

export async function recognizeReceiptTextOffline(base64Image, onProgress = null) {
  activeProgressCb = onProgress;
  try {
    onProgress?.({ status: 'preprocessing', progress: 0.05 });
    const prepared = await preprocessReceiptImage(base64Image);
    const worker = await getOcrWorker();
    const result = await worker.recognize(prepared);
    return {
      text: (result?.data?.text || '').trim(),
      confidence: Number(result?.data?.confidence) || 0
    };
  } finally {
    activeProgressCb = null;
  }
}

export async function isOfflineOcrCached() {
  if (typeof caches === 'undefined') return false;
  try {
    const cache = await caches.open(OFFLINE_OCR_CACHE_NAME);
    const checks = await Promise.all(
      OFFLINE_OCR_FILES.map((name) => cache.match(new URL(`${OFFLINE_OCR_VENDOR_BASE}${name}`, window.location.href).href))
    );
    return checks.every(Boolean);
  } catch (_) {
    return false;
  }
}

export async function preloadOfflineOcrAssets(onProgress = null) {
  if (typeof caches !== 'undefined') {
    const cache = await caches.open(OFFLINE_OCR_CACHE_NAME);
    for (let i = 0; i < OFFLINE_OCR_FILES.length; i++) {
      const fileUrl = new URL(`${OFFLINE_OCR_VENDOR_BASE}${OFFLINE_OCR_FILES[i]}`, window.location.href).href;
      onProgress?.({ file: OFFLINE_OCR_FILES[i], progress: (i + 1) / (OFFLINE_OCR_FILES.length + 1) });
      const existing = await cache.match(fileUrl);
      if (!existing) {
        const res = await fetch(fileUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${OFFLINE_OCR_FILES[i]}`);
        await cache.put(fileUrl, res.clone());
      }
    }
  }
  await getOcrWorker();
  onProgress?.({ file: 'ready', progress: 1 });
  return true;
}
