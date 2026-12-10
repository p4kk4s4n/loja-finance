// Operational Expenses Form, Master Category Toggle, Flex Rows & Receipt OCR
import { state } from './state.js';
import {
  compressImage,
  escapeHtml,
  formatCurrency,
  getTodayISO,
  hideLoadingScreen,
  parseFlexibleNumber,
  showLoadingScreen,
  showToast,
  stripRoleSuffix
} from './utils.js';
import { getCategoryTranslation, t } from './i18n.js';
import { analyzeReceiptWithAI, canAutoScanReceipts } from './ai-ocr.js';
import { saveExpenseToDb } from './db.js';

export function bindExpenseEvents(onSavedSwitchToDashboard) {
  const masterCat = document.getElementById('expense-master-category');
  const addRowBtn = document.getElementById('btn-add-expense-row');
  const linesContainer = document.getElementById('expense-lines-container');
  const receiptInput = document.getElementById('expense-receipt-upload');
  const scanBtn = document.getElementById('btn-scan-ai');
  const form = document.getElementById('expense-form');

  masterCat?.addEventListener('change', toggleItemizedMode);
  addRowBtn?.addEventListener('click', () => addExpenseLine());

  linesContainer?.addEventListener('input', (e) => {
    if (e.target.classList.contains('exp-line-amt')) calculateExpenseTotal();
  });

  linesContainer?.addEventListener('change', (e) => {
    if (e.target.classList.contains('exp-line-cat')) {
      syncSalaryRowVisibility(e.target.closest('.expense-line'));
    }
  });

  linesContainer?.addEventListener('click', (e) => {
    const delBtn = e.target.closest('.exp-line-del');
    if (delBtn) {
      delBtn.closest('.expense-line')?.remove();
      calculateExpenseTotal();
    }
  });

  receiptInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    document.getElementById('lbl-upload-receipt').innerText = file.name;
    document.getElementById('btn-scan-ai').style.display = 'inline-flex';
    showLoadingScreen(state.currentLanguage === 'pt' ? 'Compactando comprovante...' : 'Compressing receipt...');
    try {
      state.currentReceiptBase64 = await compressImage(file);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      hideLoadingScreen();
    }
    if (state.currentReceiptBase64 && canAutoScanReceipts()) {
      await scanReceiptAI();
    }
  });

  scanBtn?.addEventListener('click', scanReceiptAI);
  form?.addEventListener('submit', (e) => handleExpenseSubmit(e, onSavedSwitchToDashboard));
}

function isSalaryCategory(cat) {
  return /salar/i.test((cat || '').toString().trim());
}

export function refreshExpenseEmployeeSuggestions() {
  const dl = document.getElementById('expense-employee-suggestions');
  if (!dl) return;
  const names = Array.from(
    new Set((state.teamRoster || []).map((m) => stripRoleSuffix(m?.name)).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));
  dl.innerHTML = names.map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
}

function syncSalaryRowVisibility(row) {
  if (!row) return;
  const masterVal = document.getElementById('expense-master-category')?.value || 'Itemized';
  const effCat = masterVal === 'Itemized' ? row.querySelector('.exp-line-cat')?.value || '' : masterVal;
  const empEl = row.querySelector('.exp-line-employee');
  if (!empEl) return;
  if (isSalaryCategory(effCat)) {
    empEl.style.display = 'inline-block';
    empEl.setAttribute('required', 'true');
  } else {
    empEl.style.display = 'none';
    empEl.removeAttribute('required');
  }
}

export function populateMasterCategoryDropdown() {
  refreshExpenseEmployeeSuggestions();
  const masterSelect = document.getElementById('expense-master-category');
  if (!masterSelect) return;

  const currentVal = masterSelect.value;
  const cats = state.globalExpenseCategories;
  const itemizedLabel = t('exp_cat_itemized', 'Itemized (Multiple Categories)');

  let optionsHTML = `<option value="Itemized">${escapeHtml(itemizedLabel)}</option>`;
  for (const cat of cats) {
    optionsHTML += `<option value="${escapeHtml(cat)}">${escapeHtml(getCategoryTranslation(cat))}</option>`;
  }
  masterSelect.innerHTML = optionsHTML;
  masterSelect.value = currentVal && (currentVal === 'Itemized' || cats.includes(currentVal)) ? currentVal : 'Itemized';
  toggleItemizedMode();
}

export function toggleItemizedMode() {
  const masterVal = document.getElementById('expense-master-category')?.value || 'Itemized';
  const isItemized = masterVal === 'Itemized';
  document.querySelectorAll('.exp-line-cat').forEach((select) => {
    if (isItemized) {
      select.style.display = 'inline-block';
      select.setAttribute('required', 'true');
    } else {
      select.style.display = 'none';
      select.removeAttribute('required');
      select.value = masterVal;
    }
    syncSalaryRowVisibility(select.closest('.expense-line'));
  });
}

export function renderExpenseLines() {
  refreshExpenseEmployeeSuggestions();
  const container = document.getElementById('expense-lines-container');
  if (container && container.children.length === 0) addExpenseLine();
  calculateExpenseTotal();
}

export function addExpenseLine(category = '', amount = '', description = '', employeeName = '') {
  refreshExpenseEmployeeSuggestions();
  const container = document.getElementById('expense-lines-container');
  if (!container) return;

  const div = document.createElement('div');
  div.className = 'expense-line';
  const cats = state.globalExpenseCategories;
  const placeholderText = t('exp_category_placeholder', 'Category');
  const pt = state.currentLanguage === 'pt';

  let catOptions = `<option value="" disabled ${!category ? 'selected' : ''}>${escapeHtml(placeholderText)}</option>`;
  for (const cat of cats) {
    const selected = category === cat ? 'selected' : '';
    catOptions += `<option value="${escapeHtml(cat)}" ${selected}>${escapeHtml(getCategoryTranslation(cat))}</option>`;
  }

  div.innerHTML = `
    <select class="exp-line-cat" required>${catOptions}</select>
    <input type="text" class="exp-line-employee" list="expense-employee-suggestions" placeholder="${escapeHtml(
      pt ? 'Funcionário...' : 'Employee...'
    )}" value="${escapeHtml(employeeName)}" style="display:none;">
    <div class="currency-field exp-line-amt-wrap">
      <span class="currency-prefix">R$</span>
      <input type="text" inputmode="decimal" class="exp-line-amt" placeholder="0,00" value="${escapeHtml(amount)}" required>
    </div>
    <input type="text" class="exp-line-desc" placeholder="${escapeHtml(
      pt ? 'Observações / Notas (opcional)' : 'Notes / Description (optional)'
    )}" value="${escapeHtml(description)}">
    <button type="button" class="exp-line-del" title="Remove row"><i class="fa-solid fa-trash"></i></button>
  `;

  container.appendChild(div);
  toggleItemizedMode();
}

export function calculateExpenseTotal() {
  let tot = 0;
  document.querySelectorAll('.exp-line-amt').forEach((a) => {
    tot += parseFlexibleNumber(a.value) || 0;
  });
  const el = document.getElementById('expense-total-calc');
  if (el) el.innerText = formatCurrency(tot);
}

function updateExpenseOcrRawBox(result) {
  const box = document.getElementById('expense-ocr-raw-box');
  const pre = document.getElementById('expense-ocr-raw-text');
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

async function scanReceiptAI() {
  if (!state.currentReceiptBase64) return;
  const pt = state.currentLanguage === 'pt';
  const baseMsg = pt ? 'Lendo nota fiscal...' : 'Scanning receipt...';
  showLoadingScreen(baseMsg);
  try {
    const items = await analyzeReceiptWithAI(state.currentReceiptBase64, {
      onProgress: (info) => {
        const raw = typeof info === 'number' ? info : Number(info?.progress);
        const pct = Number.isFinite(raw) ? Math.round(raw <= 1 ? raw * 100 : raw) : null;
        showLoadingScreen(pct !== null ? `${baseMsg} (OCR Offline ${pct}%)` : baseMsg);
      }
    });
    updateExpenseOcrRawBox(items);
    const engine = items?._ocrEngine === 'offline' ? (pt ? 'OCR Offline' : 'Offline OCR') : 'Gemini IA';
    const container = document.getElementById('expense-lines-container');
    container.innerHTML = '';
    if (Array.isArray(items) && items.length > 0) {
      document.getElementById('expense-master-category').value = 'Itemized';
      items.forEach((item) => addExpenseLine(item.category, item.amount, item.description));
      calculateExpenseTotal();
      showToast(pt ? `Nota fiscal lida (${engine})!` : `Receipt parsed (${engine})!`);
    } else {
      addExpenseLine();
      showToast(pt ? 'Nenhum item detectado no comprovante.' : 'No items detected in receipt.', true);
    }
  } catch (err) {
    showToast('OCR Error: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
}

async function handleExpenseSubmit(e, onSaved) {
  e.preventDefault();
  const submitter = state.currentUser?.name;
  const store = document.getElementById('expense-store').value;
  const date = document.getElementById('expense-date').value;
  const method = document.getElementById('expense-method').value;
  const masterCategory = document.getElementById('expense-master-category').value;
  const isItemized = masterCategory === 'Itemized';

  const rows = document.getElementById('expense-lines-container').children;
  const items = [];
  for (const row of rows) {
    const cat = isItemized ? row.querySelector('.exp-line-cat').value : masterCategory;
    const amt = parseFlexibleNumber(row.querySelector('.exp-line-amt').value) || 0;
    const empName = (row.querySelector('.exp-line-employee')?.value || '').trim();
    const notes = (row.querySelector('.exp-line-desc')?.value || '').trim();
    if (!cat || amt <= 0) {
      showToast(
        state.currentLanguage === 'pt' ? 'Preencha todos os itens da despesa.' : 'Please complete all line items.',
        true
      );
      return;
    }
    if (isSalaryCategory(cat) && !empName) {
      showToast(
        state.currentLanguage === 'pt' ? 'Informe o nome do funcionário na linha de Salário.' : 'Enter the employee name for Salary line items.',
        true
      );
      return;
    }
    const description = isSalaryCategory(cat) ? (notes ? `${empName} — ${notes}` : empName) : notes;
    items.push({
      category: cat,
      amount: amt,
      description,
      employeeName: isSalaryCategory(cat) ? empName : ''
    });
  }

  if (!items.length || !submitter || !date || !method) {
    showToast(
      state.currentLanguage === 'pt' ? 'Preencha todos os campos obrigatórios.' : 'Please fill all required fields.',
      true
    );
    return;
  }

  showLoadingScreen(state.currentLanguage === 'pt' ? 'Registrando despesa...' : 'Logging business expense...');
  try {
    await saveExpenseToDb({
      date,
      submitter,
      store,
      paymentMethod: method,
      items,
      receiptPhoto: state.currentReceiptBase64 ? { base64: state.currentReceiptBase64 } : null
    });
    showToast(t('toast_exp_success'));

    document.getElementById('expense-form').reset();
    document.getElementById('expense-lines-container').innerHTML = '';
    addExpenseLine();
    calculateExpenseTotal();
    state.currentReceiptBase64 = null;
    updateExpenseOcrRawBox(null);
    document.getElementById('lbl-upload-receipt').innerText = 'Upload Receipt';
    document.getElementById('btn-scan-ai').style.display = 'none';
    document.getElementById('expense-date').value = getTodayISO();
    if (state.currentUser?.storeAssignment && state.currentUser.storeAssignment !== 'All Stores') {
      document.getElementById('expense-store').value = state.currentUser.storeAssignment;
    }
    onSaved?.();
  } catch (err) {
    showToast('Error saving expense: ' + err.message, true);
  } finally {
    hideLoadingScreen();
  }
}
