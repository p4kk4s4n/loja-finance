// Daily Sales Form, Dynamic Payment Streams & POS Z-Report AI Scanner
import { state } from './state.js';
import {
  compressImage,
  escapeHtml,
  formatCurrency,
  getEffectiveDaySales,
  getSignedSubmissionAmount,
  getTodayISO,
  hideLoadingScreen,
  makeTallyDayId,
  parseFlexibleNumber,
  round2,
  showLoadingScreen,
  showToast
} from './utils.js';
import { t } from './i18n.js';
import { analyzeMachineReceiptWithAI, analyzeZReportWithAI, canAutoScanReceipts } from './ai-ocr.js';
import { saveSubmissionToDb } from './db.js';
import { getUploadSourcePref } from './ui-settings.js';

export function bindSalesEvents(onSavedSwitchToDashboard) {
  const storeSelect = document.getElementById('store-select');
  const streamsContainer = document.getElementById('dynamic-streams-container');
  const form = document.getElementById('finance-form');
  const dailyFile = document.getElementById('daily-receipt-upload');
  const scanBtn = document.getElementById('btn-scan-daily-ai');

  storeSelect?.addEventListener('change', (e) => {
    renderDynamicStreams(e.target.value);
    updateSalesTallyHint();
  });
  document.getElementById('entry-date')?.addEventListener('change', updateSalesTallyHint);

  ['cash-in', 'pix-direct', 'cash-out', 'fees-taxes'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => calculateLiveTotal());
  });

  document.getElementById('pix-direct-file')?.addEventListener('change', async (e) => {
    const file = e.target?.files?.[0];
    if (!file) return;
    const pt = state.currentLanguage === 'pt';
    showLoadingScreen(pt ? 'Compactando foto...' : 'Compressing photo...');
    try {
      const compressed = await compressImage(file);
      state.pixDirectImage = {
        base64: compressed,
        mimeType: 'image/jpeg',
        name: `pix_direct_receipt_${Date.now()}.jpg`
      };
      const imgEl = document.getElementById('pix-direct-preview-img');
      const phEl = document.getElementById('pix-direct-placeholder');
      const wrapEl = document.getElementById('pix-direct-preview-wrapper');
      const boxEl = document.getElementById('pix-direct-box');
      if (imgEl) imgEl.src = compressed;
      if (phEl) phEl.style.display = 'none';
      if (wrapEl) wrapEl.style.display = 'flex';
      if (boxEl) boxEl.classList.add('has-image');
      hideLoadingScreen();
      if (canAutoScanReceipts()) {
        await scanPixDirectReceiptAI();
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      hideLoadingScreen();
    }
  });

  document.getElementById('btn-scan-pix-ai')?.addEventListener('click', (e) => {
    e.stopPropagation();
    scanPixDirectReceiptAI();
  });

  document.getElementById('btn-remove-pix-img')?.addEventListener('click', (e) => {
    e.stopPropagation();
    clearPixDirectImage();
  });

  streamsContainer?.addEventListener('input', (e) => {
    if (e.target.classList.contains('dynamic-stream-input')) calculateLiveTotal();
  });

  streamsContainer?.addEventListener('change', async (e) => {
    const input = e.target;
    if (input.type !== 'file' || !input.files?.[0]) return;
    const safeId = input.dataset.safeId;
    if (!safeId) return;

    showLoadingScreen(state.currentLanguage === 'pt' ? 'Compactando foto...' : 'Compressing photo...');
    try {
      const compressed = await compressImage(input.files[0]);
      state.uploadedImages[safeId] = {
        base64: compressed,
        mimeType: 'image/jpeg',
        name: `${safeId}_receipt_${Date.now()}.jpg`
      };
      document.getElementById(`stream-preview-img-${safeId}`).src = compressed;
      document.getElementById(`stream-placeholder-${safeId}`).style.display = 'none';
      document.getElementById(`stream-preview-wrapper-${safeId}`).style.display = 'flex';
      document.getElementById(`stream-box-${safeId}`).classList.add('has-image');
      hideLoadingScreen();
      if (canAutoScanReceipts()) {
        await scanMachineReceiptAI(safeId, input.dataset.streamName || '');
      }
    } catch (err) {
      showToast(err.message, true);
    } finally {
      hideLoadingScreen();
    }
  });

  streamsContainer?.addEventListener('click', (e) => {
    const scanStreamBtn = e.target.closest('.scan-stream-ai-btn');
    if (scanStreamBtn?.dataset.safeId) {
      e.stopPropagation();
      scanMachineReceiptAI(scanStreamBtn.dataset.safeId, scanStreamBtn.dataset.streamName || '');
      return;
    }
    const btn = e.target.closest('.remove-image-btn');
    if (btn?.dataset.safeId) {
      e.stopPropagation();
      clearDynamicImage(btn.dataset.safeId);
    }
  });

  dailyFile?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    document.getElementById('lbl-upload-daily').innerText = file.name;
    document.getElementById('btn-scan-daily-ai').style.display = 'inline-flex';
    state.currentDailyReceiptBase64 = await compressImage(file);
    if (canAutoScanReceipts()) {
      await scanDailyReceiptAI();
    }
  });

  scanBtn?.addEventListener('click', scanDailyReceiptAI);

  form?.addEventListener('submit', (e) => handleFormSubmit(e, onSavedSwitchToDashboard));
}

export function renderDynamicStreams(storeName) {
  const container = document.getElementById('dynamic-streams-container');
  if (!container) return;

  const biz = state.businesses.find((b) => b.name === storeName) || state.businesses[0];
  if (!biz || !biz.streams) {
    container.innerHTML = '';
    calculateLiveTotal();
    return;
  }

  const streams = biz.streams
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const salesSuffix = t('daily_stream_sales', state.currentLanguage === 'pt' ? 'Vendas Totais (R$)' : 'Total Sales (R$)');
  state.uploadedImages = {};
  container.innerHTML = streams
    .map((stream) => {
      const safeId = stream.replace(/[^a-zA-Z0-9]/g, '');
      state.uploadedImages[safeId] = null;
      return `
        <div class="form-group">
          <label>${escapeHtml(stream)} — <span data-i18n="daily_stream_sales">${escapeHtml(salesSuffix)}</span></label>
          <div class="currency-field">
            <span class="currency-prefix">R$</span>
            <input type="text" inputmode="decimal" class="dynamic-stream-input" placeholder="0,00" data-stream-name="${escapeHtml(stream)}">
          </div>
        </div>
        <div class="form-group">
          <label>${escapeHtml(stream)} Receipt Photo</label>
          <div class="photo-upload-container" id="stream-box-${safeId}">
            <input type="file" id="stream-file-${safeId}" class="dynamic-stream-file" data-safe-id="${safeId}" data-stream-name="${escapeHtml(stream)}" accept="image/*" ${getUploadSourcePref() === 'camera' ? 'capture="environment"' : ''}>
            <div class="upload-placeholder" id="stream-placeholder-${safeId}">
              <i class="fa-solid fa-camera upload-icon"></i>
              <div class="upload-text">Tap to Take Photo or Upload</div>
            </div>
            <div class="image-preview-wrapper" id="stream-preview-wrapper-${safeId}">
              <img id="stream-preview-img-${safeId}" class="image-preview" src="#" alt="${escapeHtml(stream)} receipt">
              <div style="display:flex; gap:0.4rem; flex-wrap:wrap; justify-content:center;">
                <button type="button" class="btn-secondary scan-stream-ai-btn" data-safe-id="${safeId}" data-stream-name="${escapeHtml(stream)}" style="padding:0.3rem 0.65rem; font-size:0.76rem;">
                  <i class="fa-solid fa-wand-magic-sparkles"></i> ${escapeHtml(state.currentLanguage === 'pt' ? 'Ler com IA' : 'Scan with AI')}
                </button>
                <button type="button" class="remove-image-btn" data-safe-id="${safeId}">Remove Image</button>
              </div>
            </div>
          </div>
        </div>
      `;
    })
    .join('');

  calculateLiveTotal();
}

export function clearDynamicImage(safeId) {
  state.uploadedImages[safeId] = null;
  const fileEl = document.getElementById(`stream-file-${safeId}`);
  const imgEl = document.getElementById(`stream-preview-img-${safeId}`);
  const phEl = document.getElementById(`stream-placeholder-${safeId}`);
  const wrapEl = document.getElementById(`stream-preview-wrapper-${safeId}`);
  const boxEl = document.getElementById(`stream-box-${safeId}`);
  if (fileEl) fileEl.value = '';
  if (imgEl) imgEl.src = '#';
  if (phEl) phEl.style.display = 'flex';
  if (wrapEl) wrapEl.style.display = 'none';
  if (boxEl) boxEl.classList.remove('has-image');
}

export function clearPixDirectImage() {
  state.pixDirectImage = null;
  const fileEl = document.getElementById('pix-direct-file');
  const imgEl = document.getElementById('pix-direct-preview-img');
  const phEl = document.getElementById('pix-direct-placeholder');
  const wrapEl = document.getElementById('pix-direct-preview-wrapper');
  const boxEl = document.getElementById('pix-direct-box');
  if (fileEl) fileEl.value = '';
  if (imgEl) imgEl.src = '#';
  if (phEl) phEl.style.display = 'flex';
  if (wrapEl) wrapEl.style.display = 'none';
  if (boxEl) boxEl.classList.remove('has-image');
}

export function calculateLiveTotal() {
  let total = 0;
  document.querySelectorAll('.dynamic-stream-input').forEach((input) => {
    total += parseFlexibleNumber(input.value) || 0;
  });
  const cashIn = parseFlexibleNumber(document.getElementById('cash-in')?.value) || 0;
  const pixDirect = parseFlexibleNumber(document.getElementById('pix-direct')?.value) || 0;
  const cashOut = parseFlexibleNumber(document.getElementById('cash-out')?.value) || 0;
  total += cashIn + pixDirect - cashOut;

  const liveEl = document.getElementById('live-total');
  if (liveEl) liveEl.innerText = formatCurrency(total);
  updateSalesTallyHint(total);
}

export function updateSalesTallyHint(precomputedManual = null) {
  const box = document.getElementById('sales-tally-hint');
  if (!box) return;

  const store = document.getElementById('store-select')?.value || '';
  const date = document.getElementById('entry-date')?.value || '';
  if (!store || !date) {
    box.style.display = 'none';
    return;
  }

  const dayId = makeTallyDayId(store, date);
  const tallyDoc = (state.tallyDays || []).find(
    (d) => d.id === dayId || ((d.storeId || '').trim() === store && d.date === date)
  );
  const tallyTotal = Number(tallyDoc?.total) || 0;

  const existingSubs = (state.rawSubmissions || []).filter(
    (s) => (s.store || '').trim() === store && s.date === date
  );
  const existingManual = round2(existingSubs.reduce((acc, s) => acc + getSignedSubmissionAmount(s), 0));

  if (tallyTotal <= 0 && existingSubs.length === 0) {
    box.style.display = 'none';
    return;
  }

  let formManual = precomputedManual;
  if (formManual === null || typeof formManual !== 'number') {
    formManual = 0;
    document.querySelectorAll('.dynamic-stream-input').forEach((input) => {
      formManual += parseFlexibleNumber(input.value) || 0;
    });
    formManual += (parseFlexibleNumber(document.getElementById('cash-in')?.value) || 0) +
      (parseFlexibleNumber(document.getElementById('pix-direct')?.value) || 0) -
      (parseFlexibleNumber(document.getElementById('cash-out')?.value) || 0);
  }
  const fees = parseFlexibleNumber(document.getElementById('fees-taxes')?.value) || 0;
  const netManualForm = round2(formManual - fees);
  const combinedManual = round2(existingManual + netManualForm);

  const pt = state.currentLanguage === 'pt';
  const eff = getEffectiveDaySales(combinedManual, tallyTotal);

  const parts = [];
  if (existingSubs.length > 0) {
    parts.push(
      pt
        ? `Já lançado hoje (${existingSubs.length} reg.): ${formatCurrency(existingManual)}`
        : `Already logged (${existingSubs.length} entries): ${formatCurrency(existingManual)}`
    );
  }
  if (tallyTotal > 0) {
    parts.push(
      pt
        ? `Comanda: ${formatCurrency(tallyTotal)}`
        : `Tally: ${formatCurrency(tallyTotal)}`
    );
  }
  const summaryLine = `${store} (${date}) — ${parts.join(' · ')}`;

  let detailText = '';
  if (eff.unitemized > 0) {
    detailText = pt
      ? `Total no gráfico (sobreposto): ${formatCurrency(eff.reported)} (+${formatCurrency(eff.unitemized)} acima da Comanda)`
      : `Graph total (overlay): ${formatCurrency(eff.reported)} (+${formatCurrency(eff.unitemized)} above Tally)`;
  } else if (tallyTotal > 0) {
    detailText = pt
      ? `Total no gráfico (sobreposto pela Comanda): ${formatCurrency(eff.reported)}`
      : `Graph total (Tally overlay): ${formatCurrency(eff.reported)}`;
  } else {
    detailText = pt
      ? `Novo total integrado no Caixa: ${formatCurrency(combinedManual)}`
      : `New integrated Caixa total: ${formatCurrency(combinedManual)}`;
  }

  box.innerHTML = `
    <i class="fa-solid fa-layer-group" style="color:var(--primary); font-size:1.1rem;"></i>
    <div style="display:flex; flex-direction:column; gap:0.15rem;">
      <strong>${escapeHtml(summaryLine)}</strong>
      <span style="font-size:0.8rem; color:var(--text-secondary);">${escapeHtml(detailText)}</span>
    </div>
  `;
  box.style.display = 'flex';
}

function updateSalesOcrRawBox(result) {
  const box = document.getElementById('sales-ocr-raw-box');
  const pre = document.getElementById('sales-ocr-raw-text');
  if (!box || !pre) return;
  if (result?._ocrEngine === 'offline' && result?._rawText) {
    pre.textContent = result._rawText;
    box.style.display = 'block';
    box.open = false;
  } else {
    pre.textContent = '';
    box.style.display = 'none';
  }
}

function getOcrEngineBadge(result, pt) {
  return result?._ocrEngine === 'offline' ? (pt ? 'OCR Offline' : 'Offline OCR') : 'Gemini IA';
}

function makeScanProgressHandler(baseLabel) {
  return (info) => {
    const raw = typeof info === 'number' ? info : Number(info?.progress);
    const pct = Number.isFinite(raw) ? Math.round(raw <= 1 ? raw * 100 : raw) : null;
    showLoadingScreen(pct !== null ? `${baseLabel} (OCR Offline ${pct}%)` : baseLabel);
  };
}

async function scanPixDirectReceiptAI() {
  const imgObj = state.pixDirectImage;
  if (!imgObj?.base64) return;
  const pt = state.currentLanguage === 'pt';
  const baseMsg = pt ? 'Lendo comprovante PIX...' : 'Reading PIX receipt...';
  showLoadingScreen(baseMsg);
  try {
    const data = await analyzeMachineReceiptWithAI(imgObj.base64, 'PIX Direct', {
      onProgress: makeScanProgressHandler(baseMsg)
    });
    updateSalesOcrRawBox(data);
    const totalVal = Number(data?.total);
    const pixInput = document.getElementById('pix-direct');
    if (pixInput && Number.isFinite(totalVal) && totalVal >= 0) {
      pixInput.value = totalVal;
    }
    calculateLiveTotal();
    const engine = getOcrEngineBadge(data, pt);
    showToast(
      pt
        ? `PIX Direto (${engine}): ${formatCurrency(Number.isFinite(totalVal) ? totalVal : 0)}`
        : `Direct PIX (${engine}): ${formatCurrency(Number.isFinite(totalVal) ? totalVal : 0)}`
    );
  } catch (err) {
    showToast('OCR Error: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
}

async function scanMachineReceiptAI(safeId, streamName = '') {
  const imgObj = state.uploadedImages?.[safeId];
  if (!imgObj?.base64) return;
  const pt = state.currentLanguage === 'pt';
  const baseMsg = pt ? `Lendo ${streamName || 'recibo'}...` : `Reading ${streamName || 'receipt'}...`;
  showLoadingScreen(baseMsg);
  try {
    const data = await analyzeMachineReceiptWithAI(imgObj.base64, streamName, {
      onProgress: makeScanProgressHandler(baseMsg)
    });
    updateSalesOcrRawBox(data);
    const totalVal = Number(data?.total);
    const feeVal = Number(data?.fee);
    const inputs = Array.from(document.querySelectorAll('.dynamic-stream-input'));
    const targetInput =
      inputs.find((el) => el.getAttribute('data-stream-name') === streamName) ||
      inputs.find((el) => (el.getAttribute('data-stream-name') || '').replace(/[^a-zA-Z0-9]/g, '') === safeId);

    if (targetInput && Number.isFinite(totalVal) && totalVal >= 0) {
      targetInput.value = totalVal;
    }
    const feeEl = document.getElementById('fees-taxes');
    if (feeEl && !feeEl.value.trim() && Number.isFinite(feeVal) && feeVal > 0) {
      feeEl.value = feeVal;
    }
    calculateLiveTotal();
    const engine = getOcrEngineBadge(data, pt);
    showToast(
      pt
        ? `${streamName || 'Recibo'} (${engine}): ${formatCurrency(Number.isFinite(totalVal) ? totalVal : 0)}`
        : `${streamName || 'Receipt'} (${engine}): ${formatCurrency(Number.isFinite(totalVal) ? totalVal : 0)}`
    );
  } catch (err) {
    showToast('OCR Error: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
}

async function scanDailyReceiptAI() {
  if (!state.currentDailyReceiptBase64) return;
  const pt = state.currentLanguage === 'pt';
  const baseMsg = pt ? 'Analisando Z-Report...' : 'Scanning Z-Report...';
  showLoadingScreen(baseMsg);
  try {
    const inputs = Array.from(document.querySelectorAll('.dynamic-stream-input'));
    const streamNames = inputs.map((el) => el.getAttribute('data-stream-name')).filter(Boolean);
    const data = await analyzeZReportWithAI(state.currentDailyReceiptBase64, streamNames, {
      onProgress: makeScanProgressHandler(baseMsg)
    });
    updateSalesOcrRawBox(data);

    let populatedStreams = 0;
    if (data?.streams && typeof data.streams === 'object') {
      for (const [k, v] of Object.entries(data.streams)) {
        const num = Number(v);
        if (!Number.isFinite(num) || num < 0) continue;
        const normKey = k.trim().toLowerCase();
        const matchEl = inputs.find(
          (el) => (el.getAttribute('data-stream-name') || '').trim().toLowerCase() === normKey
        );
        if (matchEl && (num > 0 || !matchEl.value.trim())) {
          matchEl.value = num;
          populatedStreams++;
        }
      }
    }

    if (populatedStreams === 0) {
      const cardInput =
        document.querySelector('.dynamic-stream-input[data-stream-name*="Machine 1 Card"]') ||
        document.querySelector('.dynamic-stream-input[data-stream-name*="Card"]') ||
        document.querySelector('.dynamic-stream-input');
      if (cardInput && Number.isFinite(Number(data?.card)) && Number(data.card) > 0) {
        cardInput.value = Number(data.card);
      }

      const pixInput =
        document.querySelector('.dynamic-stream-input[data-stream-name*="Machine 1 PIX"]') ||
        document.querySelector('.dynamic-stream-input[data-stream-name*="PIX"]');
      if (pixInput && Number.isFinite(Number(data?.pix)) && Number(data.pix) > 0) {
        pixInput.value = Number(data.pix);
      }
    }

    if (Number.isFinite(Number(data?.cash)) && Number(data.cash) > 0) {
      document.getElementById('cash-in').value = Number(data.cash);
    }
    if (Number.isFinite(Number(data?.fee)) && Number(data.fee) > 0) {
      document.getElementById('fees-taxes').value = Number(data.fee);
    }

    calculateLiveTotal();
    const engine = getOcrEngineBadge(data, pt);
    showToast(pt ? `Z-Report lido (${engine})!` : `Z-Report parsed (${engine})!`);
  } catch (err) {
    showToast('OCR Error: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
}

async function handleFormSubmit(e, onSaved) {
  e.preventDefault();
  const submitter = state.currentUser?.name;
  const store = document.getElementById('store-select').value;
  const date = document.getElementById('entry-date').value;

  if (!submitter || !date) {
    showToast(
      state.currentLanguage === 'pt' ? 'Selecione o responsável e a data.' : 'Please select a submitter and date.',
      true
    );
    return;
  }

  const streams = [];
  document.querySelectorAll('.dynamic-stream-input').forEach((input) => {
    const streamName = input.getAttribute('data-stream-name');
    const safeId = streamName.replace(/[^a-zA-Z0-9]/g, '');
    const raw = (input.value || '').trim();
    const amt = parseFlexibleNumber(raw) || 0;
    if ((raw !== '' && amt >= 0) || state.uploadedImages[safeId]) {
      streams.push({ name: streamName, amount: amt, photo: state.uploadedImages[safeId] || null });
    }
  });

  const cashInRaw = (document.getElementById('cash-in')?.value || '').trim();
  const cin = parseFlexibleNumber(cashInRaw) || 0;
  if (cashInRaw !== '' && cin >= 0) streams.push({ name: 'Cash In', amount: cin, photo: null });

  const pixDirectRaw = (document.getElementById('pix-direct')?.value || '').trim();
  const pixDirectAmt = parseFlexibleNumber(pixDirectRaw) || 0;
  if ((pixDirectRaw !== '' && pixDirectAmt >= 0) || state.pixDirectImage) {
    streams.push({ name: 'PIX Direct', amount: pixDirectAmt, photo: state.pixDirectImage || null });
  }

  const cashOutRaw = (document.getElementById('cash-out')?.value || '').trim();
  const cout = parseFlexibleNumber(cashOutRaw) || 0;
  if (cashOutRaw !== '' && cout >= 0) streams.push({ name: 'Cash Out', amount: cout, photo: null });

  const feesRaw = (document.getElementById('fees-taxes')?.value || '').trim();
  const fees = parseFlexibleNumber(feesRaw) || 0;
  if (feesRaw !== '' && fees >= 0) streams.push({ name: 'Fee', amount: fees, photo: null });

  const notes = (document.getElementById('notes')?.value || '').trim();
  if (streams.length === 0 && !notes) {
    showToast(
      state.currentLanguage === 'pt'
        ? 'Insira ao menos um valor (mesmo 0) ou observação.'
        : 'Please enter at least one value (even 0) or note before submitting.',
      true
    );
    return;
  }
  if (streams.length === 0 && notes) {
    streams.push({ name: 'Cash In', amount: 0, photo: null });
  }

  showLoadingScreen(
    state.currentLanguage === 'pt' ? 'Salvando fechamento na nuvem...' : 'Saving daily submission to Firebase...'
  );
  try {
    await saveSubmissionToDb({ date, submitter, store, streams, notes });
    showToast(t('toast_success'));
    resetSubmitForm();
    onSaved?.();
  } catch (err) {
    showToast('Error saving submission: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
}

export function resetSubmitForm() {
  document.getElementById('finance-form')?.reset();
  Object.keys(state.uploadedImages).forEach((k) => {
    if (state.uploadedImages[k]) clearDynamicImage(k);
  });
  state.uploadedImages = {};
  clearPixDirectImage();
  state.currentDailyReceiptBase64 = null;
  updateSalesOcrRawBox(null);
  const lbl = document.getElementById('lbl-upload-daily');
  if (lbl) lbl.innerText = 'Upload Z-Report';
  const btn = document.getElementById('btn-scan-daily-ai');
  if (btn) btn.style.display = 'none';
  const entryDate = document.getElementById('entry-date');
  if (entryDate) entryDate.value = getTodayISO();
  if (state.currentUser?.storeAssignment && state.currentUser.storeAssignment !== 'All Stores') {
    document.getElementById('store-select').value = state.currentUser.storeAssignment;
  }
  calculateLiveTotal();
}
