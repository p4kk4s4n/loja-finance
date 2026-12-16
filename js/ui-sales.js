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
  normalizeUserRole,
  parseFlexibleNumber,
  round2,
  showLoadingScreen,
  showToast
} from './utils.js';
import { t } from './i18n.js';
import { analyzeMachineReceiptWithAI, analyzeZReportWithAI, canAutoScanReceipts } from './ai-ocr.js';
import { addPastComandaSummaryToDb, saveSubmissionToDb } from './db.js';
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

  document.getElementById('btn-open-past-comanda')?.addEventListener('click', () => {
    openPastComandaModal({
      store: storeSelect?.value || '',
      date: document.getElementById('entry-date')?.value || getTodayISO()
    });
  });

  const pastModal = document.getElementById('past-comanda-modal');
  document.getElementById('btn-close-past-comanda')?.addEventListener('click', () => pastModal?.close());
  document.getElementById('btn-cancel-past-comanda')?.addEventListener('click', () => pastModal?.close());
  pastModal?.addEventListener('click', (e) => {
    if (e.target === pastModal) pastModal.close();
  });
  ['past-comanda-store', 'past-comanda-date'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', updatePastComandaWarningAndTotal);
  });
  ['past-comanda-p22', 'past-comanda-p27', 'past-comanda-salgados', 'past-comanda-drinks', 'past-comanda-doces', 'past-comanda-other'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', updatePastComandaWarningAndTotal);
  });
  document.getElementById('past-comanda-form')?.addEventListener('submit', handlePastComandaSubmit);
  syncPastComandaButtonVisibility();
}

export function syncPastComandaButtonVisibility() {
  const btn = document.getElementById('btn-open-past-comanda');
  if (!btn) return;
  const roleKind = normalizeUserRole(state.currentUser?.role);
  btn.style.display = roleKind === 'admin' || roleKind === 'partner' ? 'inline-flex' : 'none';
}

function getPastComandaFormValues() {
  const p22 = Math.max(0, Math.round(Number(document.getElementById('past-comanda-p22')?.value) || 0));
  const p27 = Math.max(0, Math.round(Number(document.getElementById('past-comanda-p27')?.value) || 0));
  const salgados = round2(Math.max(0, parseFlexibleNumber(document.getElementById('past-comanda-salgados')?.value) || 0));
  const drinks = round2(Math.max(0, parseFlexibleNumber(document.getElementById('past-comanda-drinks')?.value) || 0));
  const doces = round2(Math.max(0, parseFlexibleNumber(document.getElementById('past-comanda-doces')?.value) || 0));
  const other = round2(Math.max(0, parseFlexibleNumber(document.getElementById('past-comanda-other')?.value) || 0));
  const total = round2(p22 * 22 + p27 * 27 + salgados + drinks + doces + other);
  return { p22, p27, salgados, drinks, doces, other, total };
}

function updatePastComandaWarningAndTotal() {
  const vals = getPastComandaFormValues();
  const totalEl = document.getElementById('past-comanda-live-total');
  if (totalEl) totalEl.textContent = formatCurrency(vals.total);

  const warnEl = document.getElementById('past-comanda-existing-warn');
  const store = (document.getElementById('past-comanda-store')?.value || '').trim();
  const date = (document.getElementById('past-comanda-date')?.value || '').trim();
  if (!warnEl || !store || !date) {
    warnEl?.classList.add('hidden');
    return;
  }

  const dayId = makeTallyDayId(store, date);
  const existingDay = (state.tallyDays || []).find(
    (d) => d.id === dayId || ((d.storeId || d.store || '').trim() === store && d.date === date)
  );
  const itemizedExisting = existingDay
    ? Number(existingDay.itemizedTotal ?? (existingDay.effectiveSource === 'summary' ? 0 : existingDay.total)) || 0
    : 0;
  const pt = state.currentLanguage === 'pt';

  if (itemizedExisting > 0) {
    warnEl.classList.remove('hidden');
    warnEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${escapeHtml(
      pt
        ? `Atenção: já existem ${formatCurrency(itemizedExisting)} lançados na Comanda itemizada deste dia. Este resumo só substituirá o total no Painel e Google Sheets se for maior que ${formatCurrency(itemizedExisting)}; caso contrário será salvo apenas como histórico de referência.`
        : `Heads up: ${formatCurrency(itemizedExisting)} is already recorded in itemized Comanda for this date. This summary will only replace Painel/Sheets totals if it exceeds ${formatCurrency(itemizedExisting)}; otherwise it is kept in History for visibility only.`
    )}`;
  } else {
    warnEl.classList.add('hidden');
    warnEl.textContent = '';
  }
}

export function openPastComandaModal({ store = '', date = '' } = {}) {
  const roleKind = normalizeUserRole(state.currentUser?.role);
  if (roleKind !== 'admin' && roleKind !== 'partner') {
    showToast('Partner or Admin access required.', true);
    return;
  }
  const modal = document.getElementById('past-comanda-modal');
  const storeEl = document.getElementById('past-comanda-store');
  const dateEl = document.getElementById('past-comanda-date');
  const pt = state.currentLanguage === 'pt';

  if (storeEl && store && Array.from(storeEl.options).some((o) => o.value === store)) {
    storeEl.value = store;
  } else if (storeEl && storeEl.options.length > 0 && !storeEl.value) {
    storeEl.selectedIndex = 0;
  }
  if (dateEl) dateEl.value = date || document.getElementById('entry-date')?.value || getTodayISO();

  ['past-comanda-p22', 'past-comanda-p27'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '0';
  });
  ['past-comanda-salgados', 'past-comanda-drinks', 'past-comanda-doces', 'past-comanda-other', 'past-comanda-notes'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });

  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setText('lbl-past-p22', pt ? 'Pratos R$22 (Qtd)' : 'R$22 Plates (Qty)');
  setText('lbl-past-p27', pt ? 'Pratos R$27 (Qtd)' : 'R$27 Plates (Qty)');
  setText('lbl-past-salgados', 'Salgados (R$)');
  setText('lbl-past-drinks', pt ? 'Bebidas / Cervejas / Pingas (R$)' : 'Drinks / Beer / Spirits (R$)');
  setText('lbl-past-doces', pt ? 'Doces (R$)' : 'Sweets (R$)');
  setText('lbl-past-other', pt ? 'Outros (R$)' : 'Other (R$)');
  setText('lbl-past-notes', pt ? 'Observações (Opcional)' : 'Notes (Optional)');
  setText('lbl-past-total', pt ? 'Total do Resumo:' : 'Summary Total:');

  updatePastComandaWarningAndTotal();
  if (modal && !modal.open) modal.showModal();
}

async function handlePastComandaSubmit(e) {
  e.preventDefault();
  const pt = state.currentLanguage === 'pt';
  const storeId = (document.getElementById('past-comanda-store')?.value || '').trim();
  const date = (document.getElementById('past-comanda-date')?.value || '').trim();
  const notes = (document.getElementById('past-comanda-notes')?.value || '').trim();
  const vals = getPastComandaFormValues();

  if (!storeId || !date) {
    showToast(pt ? 'Selecione a loja e a data.' : 'Please select a store and date.', true);
    return;
  }
  if (vals.total <= 0) {
    showToast(pt ? 'Informe ao menos um prato ou valor maior que zero.' : 'Enter at least one plate count or amount above zero.', true);
    return;
  }

  showLoadingScreen(pt ? 'Salvando resumo da Comanda...' : 'Saving Comanda day summary...');
  try {
    const res = await addPastComandaSummaryToDb({
      storeId,
      date,
      plates22Qty: vals.p22,
      plates27Qty: vals.p27,
      salgadosTotal: vals.salgados,
      drinksTotal: vals.drinks,
      docesTotal: vals.doces,
      otherTotal: vals.other,
      notes,
      userId: state.currentUser?.id || '',
      userName: state.currentUser?.name || ''
    });

    document.getElementById('past-comanda-modal')?.close();
    const dayId = makeTallyDayId(storeId, date);
    if (res?.metrics) {
      const idx = (state.tallyDays || []).findIndex((d) => d.id === dayId);
      const updatedDoc = { id: dayId, storeId, date, ...res.metrics, breakdownVersion: 2 };
      if (idx >= 0) state.tallyDays[idx] = { ...state.tallyDays[idx], ...updatedDoc };
      else state.tallyDays.push(updatedDoc);
    }
    updateSalesTallyHint();

    const refOnly = res?.metrics?.effectiveSource === 'itemized';
    showToast(
      refOnly
        ? pt
          ? `Resumo salvo no Histórico apenas como referência (${formatCurrency(vals.total)} <= itemizado ${formatCurrency(res.metrics.itemizedTotal)}).`
          : `Saved in History as reference only (${formatCurrency(vals.total)} <= itemized ${formatCurrency(res.metrics.itemizedTotal)}).`
        : pt
          ? `Resumo da Comanda salvo para ${date}: ${formatCurrency(vals.total)}!`
          : `Comanda summary saved for ${date}: ${formatCurrency(vals.total)}!`
    );
  } catch (err) {
    showToast('Error saving past summary: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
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
