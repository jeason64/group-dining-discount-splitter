/* ============================================================
 * 聚餐优惠分摊计算器 · 通用引擎与界面
 * ------------------------------------------------------------
 * 这个文件不包含任何具体优惠券或分摊方案的业务规则：
 *   - 优惠券类型、字段、校验、计算都在 config.js 的 coupons 里；
 *   - 分摊方案、算法、说明、可调参数都在 config.js 的 schemes 里。
 * 新增一种券或一种方案，原则上只需要改 config.js。
 * ============================================================ */
(function () {
  'use strict';

  /* ============================================================
   * 通用工具（同时通过 BillSplitter.util 暴露给 config.js 使用）
   * ============================================================ */

  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

  function escapeHTML(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]);
  }

  function parseNumber(value) {
    if (value === null || value === undefined) return NaN;
    const text = String(value).trim();
    if (text === '') return NaN;
    const n = Number(text);
    return Number.isFinite(n) ? n : NaN;
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function money(cents) {
    const value = cents / 100;
    return '¥' + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function moneyParts(cents) {
    const text = (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const dot = text.lastIndexOf('.');
    return { whole: text.slice(0, dot), frac: text.slice(dot) };
  }

  function trimNum(value, digits) {
    const d = digits === undefined ? 2 : digits;
    const factor = Math.pow(10, d);
    return String(Math.round(value * factor) / factor);
  }

  function formatEffective(rate) {
    if (!Number.isFinite(rate)) return '';
    if (rate <= 1e-9) return '免单';
    if (rate >= 9.9995) return '无优惠';
    const oneDecimal = Math.round(rate * 10) / 10;
    if (oneDecimal < 10) return oneDecimal.toFixed(1) + ' 折';
    return Math.min(rate, 9.99).toFixed(2) + ' 折';
  }

  function approxEffective(rate) {
    const text = formatEffective(rate);
    return (text === '免单' || text === '无优惠') ? text : '约 ' + text;
  }

  function avatarChar(name) {
    const chars = Array.from(String(name || '').trim());
    if (!chars.length) return '友';
    // “小王 / 老李 / 阿强”这类称呼取后一个字，头像更好区分。
    if (chars.length >= 2 && ['小', '老', '阿'].indexOf(chars[0]) !== -1) return chars[1];
    return chars[0];
  }

  function joinNames(names) {
    if (names.length <= 3) return names.join('、');
    return names.slice(0, 3).join('、') + ' 等 ' + names.length + ' 人';
  }

  function sumArray(values) {
    let total = 0;
    for (let i = 0; i < values.length; i++) total += values[i];
    return total;
  }

  // 把 total（整数分）尽量平均地分成 count 份整数分，余数从前往后各多 1 分。
  function evenSplitCents(total, count) {
    const result = new Array(count).fill(0);
    if (count <= 0) return result;
    const base = Math.floor(total / count);
    const remainder = Math.round(total - base * count);
    for (let i = 0; i < count; i++) result[i] = base + (i < remainder ? 1 : 0);
    return result;
  }

  // 把 total 尽量平均地分给每个人，但每个人最多拿 capacities[i]；未封顶的人份额相同。
  function waterFill(capacities, total) {
    const n = capacities.length;
    const result = new Array(n).fill(0);
    if (!(total > 0)) return result;

    const order = capacities.map((_, i) => i).sort((a, b) => capacities[a] - capacities[b]);
    let remaining = total;
    let count = n;

    for (let pos = 0; pos < n; pos++) {
      const i = order[pos];
      const share = remaining / count;
      if (capacities[i] <= share + 1e-9) {
        result[i] = capacities[i];
        remaining -= capacities[i];
        count -= 1;
      } else {
        for (let j = pos; j < n; j++) result[order[j]] = share;
        return result;
      }
    }
    return result;
  }

  // 按权重把 total 分给每个人，同样受 capacities[i] 封顶；
  // 被前面的人让出来的额度会继续按剩余人的权重分配。
  function weightedWaterFill(capacities, weights, total) {
    const n = capacities.length;
    const result = new Array(n).fill(0);
    if (!(total > 0)) return result;

    const active = [];
    for (let i = 0; i < n; i++) active.push(i);

    let remaining = total;
    let guard = 0;

    while (remaining > 1e-9 && active.length > 0 && guard < n + 2) {
      guard += 1;

      let weightSum = 0;
      for (const i of active) weightSum += weights[i] > 0 ? weights[i] : 1;

      const toCap = [];
      for (const i of active) {
        const w = weights[i] > 0 ? weights[i] : 1;
        const share = remaining * w / weightSum;
        if (share >= capacities[i] - 1e-9) toCap.push(i);
      }

      if (toCap.length === 0) {
        for (const i of active) {
          const w = weights[i] > 0 ? weights[i] : 1;
          result[i] = remaining * w / weightSum;
        }
        remaining = 0;
        break;
      }

      for (const i of toCap) {
        result[i] = capacities[i];
        remaining -= capacities[i];
        const pos = active.indexOf(i);
        if (pos !== -1) active.splice(pos, 1);
      }
    }

    // 理论上不会走到这里；留一个兜底，避免浮点误差让优惠金额丢失。
    if (remaining > 1e-9 && active.length > 0) {
      const share = remaining / active.length;
      for (const i of active) result[i] = Math.min(capacities[i], result[i] + share);
    }

    return result;
  }

  // 把理想的实付金额（单位：分，可带小数）取整为整数分，
  // 用最大余数法把零头分给余数最大的人，保证总额精确等于 target。
  function roundPays(idealPays, amounts, target) {
    const n = idealPays.length;
    const pays = new Array(n);
    let used = 0;

    for (let i = 0; i < n; i++) {
      let c = Math.floor(idealPays[i]);
      if (!(c >= 0)) c = 0;
      if (c > amounts[i]) c = amounts[i];
      pays[i] = c;
      used += c;
    }

    let left = target - used;
    if (left <= 0) return pays;

    const order = idealPays
      .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
      .sort((a, b) => b.fraction - a.fraction || a.index - b.index);

    let guard = 0;
    while (left > 0 && guard < n + 2) {
      let progressed = false;
      for (const item of order) {
        if (left <= 0) break;
        if (pays[item.index] < amounts[item.index]) {
          pays[item.index] += 1;
          left -= 1;
          progressed = true;
        }
      }
      if (!progressed) break;
      guard += 1;
    }

    return pays;
  }

  const util = Object.freeze({
    escapeHTML,
    parseNumber,
    clamp,
    money,
    moneyParts,
    trimNum,
    formatEffective,
    approxEffective,
    avatarChar,
    joinNames,
    sumArray,
    evenSplitCents,
    waterFill,
    weightedWaterFill,
    roundPays
  });

  /* ============================================================
   * 应用
   * ============================================================ */

  const ICON_COPY = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
  const ICON_ARROW = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const ICON_RECEIPT = '<svg viewBox="0 0 48 48" fill="none"><path d="M14 9.5h20a3 3 0 0 1 3 3V39l-4.33-2.8L28.33 39 24 36.2 19.67 39l-4.34-2.8L11 39V12.5a3 3 0 0 1 3-3Z" fill="#fff8ec" stroke="#0f2f27" stroke-width="1.5" stroke-linejoin="round"/><path d="M18.5 17.5h11M18.5 23h11M18.5 28.5h6.5" stroke="#dd5f37" stroke-width="1.9" stroke-linecap="round"/></svg>';

  function boot(config) {
    if (!config || !Array.isArray(config.coupons) || !Array.isArray(config.schemes)) {
      throw new Error('配置缺失：BILL_SPLITTER_CONFIG 需要 coupons 和 schemes 两个数组。');
    }

    const coupons = config.coupons.slice();
    const schemes = config.schemes.slice();
    if (coupons.length === 0 || schemes.length === 0) {
      throw new Error('配置里至少要有一个优惠券类型和一个分摊方案。');
    }

    const couponById = new Map();
    coupons.forEach(coupon => couponById.set(coupon.id, coupon));
    const schemeById = new Map();
    schemes.forEach(scheme => schemeById.set(scheme.id, scheme));

    const defaultCoupon = coupons[0];
    const defaultScheme = schemes.find(scheme => scheme.recommended) || schemes[0];
    const groups = Array.isArray(config.groups) && config.groups.length ? config.groups.slice() : [];
    const examples = Array.isArray(config.examples) ? config.examples.slice() : [];

    const els = {
      couponTabs: document.getElementById('couponTabs'),
      couponFields: document.getElementById('couponFields'),
      peopleList: document.getElementById('peopleList'),
      peopleCount: document.getElementById('peopleCount'),
      addPersonBtn: document.getElementById('addPersonBtn'),
      pasteBtn: document.getElementById('pasteBtn'),
      pasteArea: document.getElementById('pasteArea'),
      pasteInput: document.getElementById('pasteInput'),
      pasteApply: document.getElementById('pasteApply'),
      pasteCancel: document.getElementById('pasteCancel'),
      pasteError: document.getElementById('pasteError'),
      exampleBtn: document.getElementById('exampleBtn'),
      ioBtn: document.getElementById('ioBtn'),
      clearBtn: document.getElementById('clearBtn'),
      resultContent: document.getElementById('resultContent'),
      couponCount: document.getElementById('couponCount'),
      schemeCount: document.getElementById('schemeCount'),
      ioModal: document.getElementById('ioModal'),
      ioExportPanel: document.getElementById('ioExportPanel'),
      ioImportPanel: document.getElementById('ioImportPanel'),
      ioExportText: document.getElementById('ioExportText'),
      ioImportText: document.getElementById('ioImportText'),
      ioCopyBtn: document.getElementById('ioCopyBtn'),
      ioCopyHint: document.getElementById('ioCopyHint'),
      ioImportBtn: document.getElementById('ioImportBtn'),
      ioImportError: document.getElementById('ioImportError'),
      toast: document.getElementById('toast')
    };

    let state = null;
    let lastResult = null;
    let uid = 0;

    /* ---------- 状态 ---------- */

    function newId() {
      uid += 1;
      return 'p' + uid;
    }

    function makePerson(name, amount) {
      return {
        id: newId(),
        name: name == null ? '' : String(name),
        amount: amount == null ? '' : String(amount)
      };
    }

    function blankState() {
      uid = 0;
      return {
        couponType: defaultCoupon.id,
        couponValues: {},
        people: [makePerson(), makePerson()],
        schemeId: defaultScheme.id,
        options: {}
      };
    }

    function currentCoupon() {
      return couponById.get(state.couponType) || defaultCoupon;
    }

    function currentScheme() {
      return schemeById.get(state.schemeId) || defaultScheme;
    }

    function couponValuesFor(typeId) {
      if (!state.couponValues[typeId]) state.couponValues[typeId] = {};
      return state.couponValues[typeId];
    }

    function couponReadValues(typeId) {
      return state.couponValues[typeId] || {};
    }

    function couponFieldValue(def, field) {
      const values = couponReadValues(def.id);
      if (values[field.key] !== undefined) return values[field.key];
      return field.default !== undefined ? field.default : '';
    }

    /* ---------- 优惠券：通用渲染 ---------- */

    function renderCouponTabs() {
      els.couponTabs.innerHTML = coupons.map(coupon => {
        const active = coupon.id === state.couponType;
        return `<button type="button" class="seg-btn${active ? ' active' : ''}" data-coupon-type="${escapeHTML(coupon.id)}" aria-pressed="${active ? 'true' : 'false'}">${escapeHTML(coupon.label)}</button>`;
      }).join('');
    }

    function syncCouponTabs() {
      els.couponTabs.querySelectorAll('[data-coupon-type]').forEach(button => {
        const active = button.dataset.couponType === state.couponType;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    function fieldHTML(def, field) {
      const id = 'cf-' + def.id + '-' + field.key;
      const value = couponFieldValue(def, field);
      const marker = field.optional ? '<em>可选</em>' : (field.note ? `<em>${escapeHTML(field.note)}</em>` : '');

      if (field.type === 'textarea') {
        return `
          <div class="field field-full">
            <label class="field-label" for="${escapeHTML(id)}">${escapeHTML(field.label)}${marker}</label>
            <textarea id="${escapeHTML(id)}" class="tier-input" rows="${Number(field.rows) || 4}" data-field-key="${escapeHTML(field.key)}" placeholder="${escapeHTML(field.placeholder || '')}" spellcheck="false" aria-label="${escapeHTML(field.ariaLabel || field.label)}">${escapeHTML(value)}</textarea>
          </div>`;
      }

      const attrs = [
        'type="number"',
        'inputmode="decimal"',
        `data-field-key="${escapeHTML(field.key)}"`,
        `value="${escapeHTML(value)}"`,
        `placeholder="${escapeHTML(field.placeholder || '')}"`,
        `aria-label="${escapeHTML(field.ariaLabel || field.label)}"`,
        'autocomplete="off"'
      ];
      if (field.min !== undefined) attrs.push(`min="${escapeHTML(field.min)}"`);
      if (field.max !== undefined) attrs.push(`max="${escapeHTML(field.max)}"`);
      if (field.step !== undefined) attrs.push(`step="${escapeHTML(field.step)}"`);

      const prefix = field.prefix ? `<span class="prefix">${escapeHTML(field.prefix)}</span>` : '';
      const suffix = field.suffix ? `<span class="suffix">${escapeHTML(field.suffix)}</span>` : '';

      return `
        <label class="field" for="${escapeHTML(id)}">
          <span class="field-label">${escapeHTML(field.label)}${marker}</span>
          <span class="input-wrap">${prefix}<input id="${escapeHTML(id)}" ${attrs.join(' ')}>${suffix}</span>
        </label>`;
    }

    function fieldsHTML(def) {
      const cols = clamp(Number(def.columns) || 1, 1, 3);
      const fields = Array.isArray(def.fields) ? def.fields : [];
      return `<div class="field-grid cols-${cols}">${fields.map(field => fieldHTML(def, field)).join('')}</div>`;
    }

    function chipsHTML(def) {
      if (!Array.isArray(def.chips) || def.chips.length === 0) return '';
      return `<div class="chips" aria-label="常用选项">${def.chips.map((chip, index) =>
        `<button type="button" class="chip" data-chip-index="${index}">${escapeHTML(chip.label)}</button>`).join('')}</div>`;
    }

    function renderCouponFields() {
      const def = currentCoupon();
      els.couponFields.innerHTML = fieldsHTML(def) + chipsHTML(def) +
        (def.hint ? `<p class="hint">${escapeHTML(def.hint)}</p>` : '');
      syncChips();
    }

    function chipMatches(def, chip) {
      if (!chip || !chip.set) return false;
      return Object.keys(chip.set).every(key => {
        const field = (def.fields || []).find(item => item.key === key);
        const current = field ? couponFieldValue(def, field) : (couponReadValues(def.id)[key] || '');
        const target = chip.set[key];
        if (field && field.type === 'number') {
          const a = parseNumber(current);
          const b = parseNumber(target);
          return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) < 1e-9;
        }
        return String(current).trim() === String(target).trim();
      });
    }

    function syncChips() {
      const def = currentCoupon();
      const chips = Array.isArray(def.chips) ? def.chips : [];
      els.couponFields.querySelectorAll('.chip').forEach(button => {
        const chip = chips[Number(button.dataset.chipIndex)];
        const active = chipMatches(def, chip);
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    /* ---------- 人员 ---------- */

    function renderPeople() {
      els.peopleList.innerHTML = state.people.map((person, index) => {
        const name = person.name == null ? '' : person.name;
        const amount = person.amount == null ? '' : person.amount;
        const fallbackName = '朋友 ' + (index + 1);
        const displayName = String(name).trim() || fallbackName;
        return `
          <div class="person-row" data-id="${person.id}">
            <input class="person-name" type="text" data-field="name" value="${escapeHTML(name)}" placeholder="${fallbackName}" aria-label="第 ${index + 1} 位朋友的称呼" maxlength="20" autocomplete="off">
            <div class="amount-wrap">
              <span class="yen" aria-hidden="true">¥</span>
              <input class="person-amount" type="number" data-field="amount" value="${escapeHTML(amount)}" placeholder="0.00" min="0" step="0.01" inputmode="decimal" aria-label="${escapeHTML(displayName)}的点单金额，单位元" autocomplete="off">
            </div>
            <button type="button" class="remove-btn" data-action="remove" aria-label="删除 ${escapeHTML(displayName)}" ${state.people.length <= 1 ? 'disabled' : ''}>
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
            </button>
          </div>`;
      }).join('');
    }

    function updatePeopleCount() {
      let count = 0;
      state.people.forEach(person => {
        const n = parseNumber(person.amount);
        if (Number.isFinite(n) && n > 0 && Math.round(n * 100) > 0) count += 1;
      });
      els.peopleCount.textContent = '参与 ' + count + ' 人';
    }

    /* ---------- 计算 ---------- */

    function tagFor(scheme, amountCents, discountCents, payCents) {
      if (payCents === 0 && amountCents > 0) return { text: '免单', tone: 'good' };
      if (discountCents === 0) {
        const zero = scheme.zeroTag;
        if (zero === null) return null;
        if (typeof zero === 'string') return { text: zero, tone: 'muted' };
        return { text: zero.text || '无优惠', tone: zero.tone || 'muted' };
      }
      return null;
    }

    function calculate() {
      const couponDef = currentCoupon();
      const active = [];
      let badAmount = false;

      state.people.forEach((person, index) => {
        const raw = String(person.amount == null ? '' : person.amount).trim();
        if (raw === '') return;
        const n = parseNumber(raw);
        if (!Number.isFinite(n) || n < 0) {
          badAmount = true;
          return;
        }
        const cents = Math.round(n * 100);
        if (cents > 0) {
          active.push({
            id: person.id,
            name: String(person.name || '').trim() || ('朋友 ' + (index + 1)),
            amountCents: cents
          });
        }
      });

      if (badAmount) {
        return { ok: false, kind: 'error', title: '金额格式好像不对', message: '点单金额不能是负数，请检查后重新输入。' };
      }
      if (active.length === 0) {
        return { ok: false, kind: 'empty' };
      }

      const values = couponReadValues(couponDef.id);
      const missing = (couponDef.fields || []).filter(field => {
        if (!field.required) return false;
        const value = values[field.key] !== undefined ? values[field.key] : (field.default !== undefined ? field.default : '');
        return String(value).trim() === '';
      });
      if (missing.length > 0) {
        return {
          ok: false,
          kind: 'incomplete',
          title: '优惠券信息还没填完整',
          message: '请先填写优惠券：' + missing.map(field => field.label).join('、') + '。填好后这里会自动出现分摊结果。'
        };
      }

      const totalCents = active.reduce((sum, person) => sum + person.amountCents, 0);
      const evaluation = couponDef.evaluate(values, totalCents);

      if (!evaluation || typeof evaluation.status !== 'string') {
        return { ok: false, kind: 'error', title: '优惠券计算出错', message: '请检查 config.js 里「' + (couponDef.label || couponDef.id) + '」的 evaluate() 返回值。' };
      }
      if (evaluation.status === 'error') {
        return { ok: false, kind: 'error', title: evaluation.title || '优惠券信息有误', message: evaluation.message || '请检查优惠券信息。' };
      }
      if (evaluation.status === 'inactive') {
        return {
          ok: false,
          kind: 'notApplicable',
          coupon: evaluation.coupon,
          totalCents: totalCents,
          shortfallCents: evaluation.shortfallCents,
          payAtThresholdCents: evaluation.payAtThresholdCents,
          effectiveAtThreshold: evaluation.effectiveAtThreshold
        };
      }
      if (!Number.isFinite(evaluation.discountCents)) {
        throw new Error('优惠券「' + (couponDef.label || couponDef.id) + '」的 evaluate() 需要返回有效的 discountCents。');
      }

      const discountCents = Math.max(0, Math.min(Math.round(evaluation.discountCents), totalCents));
      const payCents = totalCents - discountCents;
      const effectiveRate = totalCents > 0 ? (payCents / totalCents * 10) : 0;
      const amounts = active.map(person => person.amountCents);
      const ctx = {
        active: active,
        amounts: amounts,
        n: active.length,
        totalCents: totalCents,
        discountCents: discountCents,
        payCents: payCents,
        effectiveRate: effectiveRate,
        coupon: evaluation.coupon,
        options: state.options
      };

      const schemeResults = {};
      schemes.forEach(scheme => {
        if (typeof scheme.allocate !== 'function') {
          throw new Error('方案「' + (scheme.name || scheme.id) + '」缺少 allocate(ctx) 函数。');
        }
        const idealPays = scheme.allocate(ctx);
        if (!Array.isArray(idealPays) || idealPays.length !== ctx.n || idealPays.some(value => !Number.isFinite(value))) {
          throw new Error('方案「' + (scheme.name || scheme.id) + '」的 allocate(ctx) 需要返回与参与人数等长的数字数组。');
        }

        const pays = roundPays(idealPays, amounts, payCents);
        const rows = active.map((person, index) => {
          const rowPay = pays[index];
          const rowDiscount = person.amountCents - rowPay;
          return {
            name: person.name,
            amountCents: person.amountCents,
            discountCents: rowDiscount,
            payCents: rowPay,
            tag: tagFor(scheme, person.amountCents, rowDiscount, rowPay)
          };
        });

        let note = '';
        if (typeof scheme.describe === 'function') {
          try {
            note = scheme.describe(ctx, rows) || '';
          } catch (error) {
            note = '这个方案的说明文字生成失败了：' + (error && error.message ? error.message : error);
          }
        }

        schemeResults[scheme.id] = {
          id: scheme.id,
          letter: scheme.letter || '',
          name: scheme.name || scheme.id,
          tagline: scheme.tagline || '',
          description: scheme.description || '',
          recommended: !!scheme.recommended,
          settings: scheme.settings || null,
          rows: rows,
          note: note,
          totalCents: totalCents,
          totalDiscountCents: discountCents,
          totalPayCents: payCents
        };
      });

      if (!schemeResults[state.schemeId]) state.schemeId = defaultScheme.id;

      return {
        ok: true,
        kind: 'ok',
        coupon: evaluation.coupon,
        totalCents: totalCents,
        discountCents: discountCents,
        totalPayCents: payCents,
        effectiveRate: effectiveRate,
        activeCount: active.length,
        active: active,
        context: ctx,
        schemes: schemeResults,
        schemeOrder: schemes.map(scheme => scheme.id),
        selectedSchemeId: state.schemeId
      };
    }

    /* ---------- 渲染：结果 ---------- */

    function stateErrorHTML(result) {
      const isError = result.kind === 'error';
      return `
        <div class="state-card" role="status">
          <div class="state-icon${isError ? ' warn' : ''}" aria-hidden="true">${isError ? '!' : '券'}</div>
          <div class="state-body">
            <h3>${escapeHTML(result.title || '')}</h3>
            <p>${escapeHTML(result.message || '')}</p>
          </div>
        </div>`;
    }

    function notApplicableHTML(result) {
      const coupon = result.coupon;
      let afterText;
      if (result.payAtThresholdCents === 0) {
        afterText = '整单免单';
      } else {
        afterText = '整单实付约 ' + money(result.payAtThresholdCents) + '（' + approxEffective(result.effectiveAtThreshold) + '）';
      }
      return `
        <div class="state-card" role="status">
          <div class="state-icon warn" aria-hidden="true">券</div>
          <div class="state-body">
            <h3>还差 ${escapeHTML(money(result.shortfallCents))} 就能用这张券</h3>
            <p>当前原价合计 ${escapeHTML(money(result.totalCents))}，还没达到「${escapeHTML(coupon.label)}」的门槛 ${escapeHTML(money(coupon.thresholdCents))}。如果刚好凑到门槛，${escapeHTML(afterText)}。</p>
            <div class="state-pills">
              <span class="state-pill">当前原价 ${escapeHTML(money(result.totalCents))}</span>
              <span class="state-pill">券门槛 ${escapeHTML(money(coupon.thresholdCents))}</span>
              <span class="state-pill accent">还差 ${escapeHTML(money(result.shortfallCents))}</span>
            </div>
          </div>
        </div>`;
    }

    function emptyStateHTML() {
      const exampleButtons = examples.map(example =>
        `<button type="button" class="soft-btn" data-action="load-example" data-example-id="${escapeHTML(example.id)}">${escapeHTML(example.buttonLabel || ('看示例：' + example.label))}${ICON_ARROW}</button>`
      ).join('');

      return `
        <div class="empty-card">
          <div class="empty-art" aria-hidden="true">${ICON_RECEIPT}</div>
          <p class="empty-kicker">开始算账</p>
          <h2>这顿饭的优惠，<br>该怎么分？</h2>
          <p class="empty-desc">在左边选好优惠券、填上每个人的点单金额，这里会自动给出整单实付和 ${schemes.length} 种分摊方案。</p>
          <div class="empty-steps">
            <span class="empty-step"><b>1</b>选券并填优惠</span>
            <span class="empty-step"><b>2</b>填每人金额</span>
            <span class="empty-step"><b>3</b>对比并复制方案</span>
          </div>
          <div class="empty-actions">
            ${exampleButtons}
            <small>不想看示例？直接从左边开始填就行。</small>
          </div>
        </div>`;
    }

    function billHTML(r) {
      const parts = moneyParts(r.totalPayCents);
      let badge;
      if (r.totalPayCents === 0) badge = '整单免单';
      else if (r.discountCents === 0) badge = '无优惠';
      else badge = approxEffective(r.effectiveRate);

      const discountText = r.discountCents > 0 ? '−' + money(r.discountCents) : money(0);
      const avgPay = r.totalPayCents / r.activeCount;

      return `
        <section class="bill-card" aria-label="整单汇总">
          <div class="bill-main">
            <p class="bill-kicker">整单实付</p>
            <div class="bill-amount" aria-label="整单实付 ${escapeHTML(money(r.totalPayCents))}">
              <span class="currency" aria-hidden="true">¥</span><span aria-hidden="true">${escapeHTML(parts.whole)}</span><span class="cents" aria-hidden="true">${escapeHTML(parts.frac)}</span>
            </div>
            <div class="bill-tags">
              <span class="bill-tag accent">${escapeHTML(r.coupon.label)}</span>
              <span class="bill-tag">${escapeHTML(badge)}</span>
            </div>
          </div>
          <div class="bill-stats">
            <div class="stat"><span>原价合计</span><strong>${escapeHTML(money(r.totalCents))}</strong></div>
            <div class="stat"><span>优惠合计</span><strong class="save">${escapeHTML(discountText)}</strong></div>
            <div class="stat"><span>参与人数</span><strong>${r.activeCount} 人</strong></div>
            <div class="stat"><span>人均实付</span><strong>${escapeHTML(money(avgPay))}</strong></div>
          </div>
        </section>`;
    }

    function pickerGroups() {
      const result = [];
      const known = new Set();
      groups.forEach(group => {
        const list = schemes.filter(scheme => (scheme.group || null) === (group.id || null));
        known.add(group.id || null);
        if (list.length > 0) result.push({ label: group.label, schemes: list });
      });
      const ungrouped = schemes.filter(scheme => !known.has(scheme.group || null));
      if (ungrouped.length > 0) result.push({ label: groups.length ? '更多' : '', schemes: ungrouped });
      return result;
    }

    function pickerHTML(r) {
      const groupsHTML = pickerGroups().map(group => {
        const options = group.schemes.map(scheme => {
          const active = scheme.id === r.selectedSchemeId;
          return `
            <button type="button" class="scheme-option${active ? ' active' : ''}" data-scheme-id="${escapeHTML(scheme.id)}" aria-pressed="${active ? 'true' : 'false'}">
              <span class="scheme-option-letter" aria-hidden="true">${escapeHTML(scheme.letter || '')}</span>
              <span class="scheme-option-text">
                <span class="scheme-option-name">${escapeHTML(scheme.name || scheme.id)}${scheme.recommended ? '<span class="rec">推荐</span>' : ''}</span>
                <span class="scheme-option-tagline">${escapeHTML(scheme.tagline || '')}</span>
              </span>
              <span class="scheme-option-check" aria-hidden="true">✓</span>
            </button>`;
        }).join('');

        return `
          <div class="picker-group">
            ${group.label ? `<div class="picker-group-head"><span>${escapeHTML(group.label)}</span></div>` : ''}
            <div class="picker-row">${options}</div>
          </div>`;
      }).join('');

      return `
        <section class="picker-card" aria-label="分摊方案">
          <div class="picker-head">
            <h2>分摊方案</h2>
            <span>${schemes.length} 种算法，点一下切换</span>
          </div>
          ${groupsHTML}
        </section>`;
    }

    function settingValueFor(setting, ctx, person, index) {
      if (setting.type === 'slider') {
        const raw = state.options[setting.key];
        const value = parseNumber(raw);
        return Number.isFinite(value) ? clamp(value, setting.min, setting.max) : setting.default;
      }
      const map = state.options[setting.key];
      const raw = map && typeof map === 'object' ? map[person.id] : undefined;
      if (raw !== undefined) return String(raw);
      if (typeof setting.defaultFor === 'function') return String(setting.defaultFor(ctx, person, index));
      return setting.defaultFor !== undefined ? String(setting.defaultFor) : '';
    }

    function settingsHTML(scheme, ctx) {
      const setting = scheme.settings;
      if (!setting) return '';

      const resetButton = setting.resetLabel
        ? `<button type="button" class="text-btn" data-action="reset-setting" data-setting-key="${escapeHTML(setting.key)}">${escapeHTML(setting.resetLabel)}</button>`
        : '';

      const head = `
        <div class="tune-head">
          <div><strong>${escapeHTML(setting.title || '')}</strong>${setting.hint ? `<span>${escapeHTML(setting.hint)}</span>` : ''}</div>
          ${resetButton}
        </div>`;

      if (setting.type === 'perPerson') {
        const input = setting.input || {};
        const prefix = input.prefix ? `<span>${escapeHTML(input.prefix)}</span>` : '';
        const suffix = input.suffix ? `<span>${escapeHTML(input.suffix)}</span>` : '';
        const items = ctx.active.map((person, index) => {
          const value = settingValueFor(setting, ctx, person, index);
          const aria = (person.name || '') + '的' + (setting.itemLabel || setting.title || '数值');
          return `
            <label class="tune-item">
              <span class="tune-name">${escapeHTML(person.name)}<small>${escapeHTML(money(person.amountCents))}</small></span>
              <span class="tune-input">${prefix}<input type="text" inputmode="${escapeHTML(input.inputMode || 'decimal')}" autocomplete="off" spellcheck="false" value="${escapeHTML(value)}" data-setting-key="${escapeHTML(setting.key)}" data-person-id="${escapeHTML(person.id)}" aria-label="${escapeHTML(aria)}">${suffix}</span>
            </label>`;
        }).join('');
        return `<div class="tune-panel">${head}<div class="tune-grid">${items}</div></div>`;
      }

      if (setting.type === 'slider') {
        const value = settingValueFor(setting, ctx);
        const output = typeof setting.output === 'function' ? setting.output(value) : String(value) + (setting.unit || '');
        return `
          <div class="tune-panel">
            ${head}
            <div class="blend-control">
              <span class="blend-end">${escapeHTML(setting.lowLabel || '')}</span>
              <input type="range" min="${escapeHTML(setting.min)}" max="${escapeHTML(setting.max)}" step="${escapeHTML(setting.step === undefined ? 1 : setting.step)}" value="${escapeHTML(value)}" data-range-key="${escapeHTML(setting.key)}" aria-label="${escapeHTML(setting.title || '')}">
              <span class="blend-end">${escapeHTML(setting.highLabel || '')}</span>
            </div>
            <div class="blend-output" data-range-output="${escapeHTML(setting.key)}">${escapeHTML(output)}</div>
          </div>`;
      }

      return '';
    }

    function detailHTML(r) {
      const s = r.schemes[r.selectedSchemeId];

      const rowsHTML = s.rows.map((row, index) => {
        const tagHTML = row.tag ? `<span class="mini-tag ${escapeHTML(row.tag.tone || 'muted')}">${escapeHTML(row.tag.text)}</span>` : '';
        return `
          <tr>
            <td>
              <div class="person-cell">
                <span class="avatar a${index % 6}" aria-hidden="true">${escapeHTML(avatarChar(row.name))}</span>
                <span class="person-name-text">${escapeHTML(row.name)}</span>${tagHTML}
              </div>
            </td>
            <td class="money">${escapeHTML(money(row.amountCents))}</td>
            <td class="save">${row.discountCents > 0 ? '−' : ''}${escapeHTML(money(row.discountCents))}</td>
            <td class="pay">${escapeHTML(money(row.payCents))}</td>
          </tr>`;
      }).join('');

      const totalDiscountText = s.totalDiscountCents > 0 ? '−' + money(s.totalDiscountCents) : money(0);

      return `
        <article class="detail-card" aria-label="方案 ${escapeHTML(s.letter)} 详情">
          <div class="detail-head">
            <div>
              <p class="detail-kicker">方案 ${escapeHTML(s.letter)}${s.recommended ? ' · 推荐' : ''}</p>
              <h2 class="detail-title">${escapeHTML(s.name)}<small>${escapeHTML(s.tagline)}</small></h2>
            </div>
            <button type="button" class="copy-btn" data-action="copy" aria-label="复制方案 ${escapeHTML(s.letter)} 的结果">
              ${ICON_COPY}
              <span class="copy-label">复制本方案</span>
            </button>
          </div>
          <p class="detail-desc">${escapeHTML(s.description)}</p>
          ${settingsHTML(s, r.context)}
          <div class="table-wrap">
            <table>
              <thead>
                <tr><th scope="col">成员</th><th scope="col">原价</th><th scope="col">优惠</th><th scope="col">实付</th></tr>
              </thead>
              <tbody>${rowsHTML}</tbody>
              <tfoot>
                <tr>
                  <td>合计</td>
                  <td>${escapeHTML(money(s.totalCents))}</td>
                  <td>${escapeHTML(totalDiscountText)}</td>
                  <td>${escapeHTML(money(s.totalPayCents))}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div class="detail-note">
            <span class="note-mark" aria-hidden="true">i</span>
            <p>${escapeHTML(s.note)}</p>
          </div>
        </article>
        <p class="fine-print">金额已按分四舍五入，零头自动调配，各人实付相加与整单实付完全一致。</p>`;
    }

    function guideHTML() {
      const items = schemes.map(scheme => {
        const text = scheme.bestFor || scheme.tagline || '';
        if (!text) return '';
        return `<li><b>${escapeHTML((scheme.letter ? scheme.letter + ' · ' : '') + (scheme.name || scheme.id))}</b>：${escapeHTML(text)}</li>`;
      }).filter(Boolean).join('');
      if (!items) return '';
      return `
        <aside class="guide" aria-label="怎么选">
          <h3><span class="guide-mark" aria-hidden="true"></span>怎么选？</h3>
          <ul>${items}</ul>
        </aside>`;
    }

    function renderResult(result) {
      if (result.ok) {
        els.resultContent.innerHTML = billHTML(result) + pickerHTML(result) + detailHTML(result) + guideHTML();
        return;
      }
      if (result.kind === 'empty') {
        els.resultContent.innerHTML = emptyStateHTML();
        return;
      }
      if (result.kind === 'notApplicable') {
        els.resultContent.innerHTML = notApplicableHTML(result);
        return;
      }
      els.resultContent.innerHTML = stateErrorHTML(result);
    }

    function update() {
      updatePeopleCount();
      let result;
      try {
        result = calculate();
      } catch (error) {
        result = {
          ok: false,
          kind: 'error',
          title: '计算出错了',
          message: '请检查 config.js 里的配置：' + (error && error.message ? error.message : error)
        };
      }
      lastResult = result;
      renderResult(result);
    }

    function renderAll() {
      syncCouponTabs();
      renderCouponFields();
      renderPeople();
      update();
    }

    /* ---------- 复制 ---------- */

    function buildCopyText(result, scheme) {
      const lines = [];
      lines.push('【聚餐优惠分摊 · 方案' + scheme.letter + ' ' + scheme.name + '】');
      lines.push('整单原价：' + money(result.totalCents));
      lines.push('优惠金额：' + money(result.discountCents) + '（' + result.coupon.label + '）');

      let payLine = '整单实付：' + money(result.totalPayCents);
      if (result.totalPayCents === 0) payLine += '（免单）';
      else if (result.discountCents > 0) payLine += '（' + approxEffective(result.effectiveRate) + '）';
      lines.push(payLine);
      lines.push('');

      scheme.rows.forEach(row => {
        let line = row.name + '：原价 ' + money(row.amountCents) + '，优惠 ' + money(row.discountCents) + '，实付 ' + money(row.payCents);
        if (row.tag) line += '（' + row.tag.text + '）';
        lines.push(line);
      });

      lines.push('');
      lines.push('合计：原价 ' + money(scheme.totalCents) + '，优惠 ' + money(scheme.totalDiscountCents) + '，实付 ' + money(scheme.totalPayCents));
      return lines.join('\n');
    }

    async function copyToClipboard(text) {
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch (error) {
        // fall through to legacy copy
      }
      try {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.top = '0';
        helper.style.left = '-9999px';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.focus();
        helper.select();
        helper.setSelectionRange(0, helper.value.length);
        const ok = document.execCommand('copy');
        helper.remove();
        return ok;
      } catch (error) {
        return false;
      }
    }

    async function handleCopy(button) {
      if (!lastResult || !lastResult.ok) return;
      const scheme = lastResult.schemes[lastResult.selectedSchemeId];
      if (!scheme) return;
      const label = button.querySelector('.copy-label');
      const ok = await copyToClipboard(buildCopyText(lastResult, scheme));

      if (!button.isConnected) return;
      if (ok) {
        button.classList.add('copied');
        if (label) label.textContent = '已复制';
        clearTimeout(button._copyTimer);
        button._copyTimer = setTimeout(() => {
          if (!button.isConnected) return;
          button.classList.remove('copied');
          if (label) label.textContent = '复制本方案';
        }, 1600);
      } else {
        if (label) label.textContent = '复制失败';
        clearTimeout(button._copyTimer);
        button._copyTimer = setTimeout(() => {
          if (!button.isConnected) return;
          if (label) label.textContent = '复制本方案';
        }, 1800);
      }
    }

    /* ---------- 批量录入 ---------- */

    function parseBulk(text) {
      const result = [];
      const lines = String(text == null ? '' : text).split(/\r?\n/);

      for (const rawLine of lines) {
        let line = rawLine.trim();
        if (!line) continue;

        line = line.replace(/[，,、；;：:\t]+/g, ' ').replace(/\s+/g, ' ').trim();
        if (/[-−]\s*\d/.test(line)) continue; // 跳过负数金额
        const match = line.match(/^(.*?)\s*(\d+(?:\.\d+)?)\s*元?$/);
        if (!match) continue;

        const amount = Number(match[2]);
        if (!Number.isFinite(amount) || amount <= 0) continue;

        let name = match[1].replace(/^[\s\-–—]+|[\s\-–—]+$/g, '').trim();
        if (/^[¥￥]+$/.test(name)) name = '';
        if (/^[¥￥]\s*/.test(name)) name = name.replace(/^[¥￥]\s*/, '');

        result.push({ name: name.slice(0, 20), amount: String(amount) });
      }

      return result;
    }

    function closePasteArea() {
      els.pasteArea.hidden = true;
      els.pasteBtn.setAttribute('aria-expanded', 'false');
      els.pasteBtn.textContent = '批量录入';
      els.pasteError.hidden = true;
    }

    /* ---------- 示例 / 重置 / 载入状态 ---------- */

    function deepClone(value) {
      return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    }

    function loadExample(exampleId) {
      if (examples.length === 0) return;
      const example = examples.find(item => item.id === exampleId) || examples[0];
      const source = example.state || {};
      const people = Array.isArray(source.people) && source.people.length
        ? source.people.map(item => Array.isArray(item) ? makePerson(item[0], item[1]) : makePerson(item.name, item.amount))
        : [makePerson(), makePerson()];

      state = {
        couponType: couponById.has(source.couponType) ? source.couponType : defaultCoupon.id,
        couponValues: deepClone(source.couponValues || {}),
        people: people,
        schemeId: schemeById.has(source.schemeId) ? source.schemeId : defaultScheme.id,
        options: deepClone(source.options || {})
      };

      els.pasteInput.value = '';
      closePasteArea();
      renderAll();
    }

    function reset() {
      state = blankState();
      els.pasteInput.value = '';
      closePasteArea();
      renderAll();
    }

    /* ---------- 文本导入 / 导出 ---------- */

    const EXPORT_APP = 'bill-splitter';
    const EXPORT_VERSION = 1;

    function buildExportPayload() {
      return {
        app: EXPORT_APP,
        version: EXPORT_VERSION,
        state: {
          couponType: state.couponType,
          couponValues: deepClone(state.couponValues),
          people: state.people.map(person => ({ id: person.id, name: person.name, amount: person.amount })),
          schemeId: state.schemeId,
          options: deepClone(state.options)
        }
      };
    }

    function exportStateText() {
      return JSON.stringify(buildExportPayload(), null, 2);
    }

    // 从文本恢复状态；返回 { ok:true } 或 { ok:false, message }。
    // 只接受当前 config 中存在的券 / 方案 / 字段，并且保留成员的 id，好让按人的参数（权重、固定减免）也能对上。
    function importStateFromText(text) {
      const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '').trim();
      if (raw === '') return { ok: false, message: '请先粘贴配置文本。' };
      if (raw.length > 200000) return { ok: false, message: '配置文本太长了，请确认粘贴的是本工具导出的内容。' };

      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch (error) {
        return { ok: false, message: '解析失败：这不是有效的 JSON 文本，请检查是否复制完整。' };
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, message: '配置格式不对：最外层应该是一个对象。' };
      }
      if (parsed.app !== undefined && parsed.app !== EXPORT_APP) {
        return { ok: false, message: '这看起来不是本工具导出的配置文本。' };
      }
      if (parsed.version !== undefined && Number(parsed.version) > EXPORT_VERSION) {
        return { ok: false, message: '这份配置来自更新版本的页面，当前页面暂时无法导入。' };
      }

      const source = (parsed.state && typeof parsed.state === 'object' && !Array.isArray(parsed.state)) ? parsed.state : parsed;

      const couponType = couponById.has(source.couponType) ? source.couponType : '';
      if (!couponType) {
        return { ok: false, message: '配置里的优惠券类型缺失或当前页面不支持，请确认双方页面版本一致。' };
      }
      const schemeId = schemeById.has(source.schemeId) ? source.schemeId : '';
      if (!schemeId) {
        return { ok: false, message: '配置里的分摊方案缺失或当前页面不支持，请确认双方页面版本一致。' };
      }
      if (!Array.isArray(source.people) || source.people.length === 0) {
        return { ok: false, message: '配置里至少需要一位成员。' };
      }
      if (source.people.length > 100) {
        return { ok: false, message: '成员数量超过 100 人，暂不支持导入。' };
      }

      // 优惠券字段：只保留当前 config 里定义过的类型和字段。
      const sourceCouponValues = (source.couponValues && typeof source.couponValues === 'object' && !Array.isArray(source.couponValues)) ? source.couponValues : {};
      const couponValues = {};
      coupons.forEach(def => {
        const rawValues = sourceCouponValues[def.id];
        if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) return;
        const clean = {};
        (def.fields || []).forEach(field => {
          if (!Object.prototype.hasOwnProperty.call(rawValues, field.key)) return;
          const value = rawValues[field.key];
          if (typeof value === 'string' || typeof value === 'number') clean[field.key] = String(value).slice(0, 2000);
        });
        if (Object.keys(clean).length > 0) couponValues[def.id] = clean;
      });
      const rawCurrentValues = sourceCouponValues[couponType];
      if (rawCurrentValues && typeof rawCurrentValues === 'object' && !Array.isArray(rawCurrentValues) &&
        Object.keys(rawCurrentValues).length > 0 && !couponValues[couponType]) {
        return { ok: false, message: '配置里的优惠券字段和当前页面不一致，请确认双方页面版本相同。' };
      }

      // 成员：尽量保留原 id；缺失或冲突时重新生成。先生成新的 id，避免和后面保留的 id 撞号。
      let maxNumeric = 0;
      source.people.forEach(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return;
        const match = /^p(\d{1,9})$/.exec(String(item.id == null ? '' : item.id));
        if (match) maxNumeric = Math.max(maxNumeric, Number(match[1]));
      });
      uid = Math.max(uid, maxNumeric);

      const usedIds = new Set();
      const people = [];
      for (let index = 0; index < source.people.length; index++) {
        const item = source.people[index];
        const isObject = !!item && typeof item === 'object' && !Array.isArray(item);
        const rawName = isObject ? item.name : (Array.isArray(item) ? item[0] : '');
        const rawAmount = isObject ? item.amount : (Array.isArray(item) ? item[1] : '');

        let id = isObject ? String(item.id == null ? '' : item.id) : '';
        if (!/^p\d{1,9}$/.test(id) || usedIds.has(id)) id = newId();
        usedIds.add(id);

        let name = rawName == null ? '' : String(rawName);
        if (name.length > 40) name = name.slice(0, 40);

        let amountText;
        if (rawAmount === null || rawAmount === undefined || rawAmount === '') {
          amountText = '';
        } else if (typeof rawAmount === 'number') {
          if (!Number.isFinite(rawAmount) || rawAmount < 0) {
            return { ok: false, message: '第 ' + (index + 1) + ' 位成员的金额无效。' };
          }
          amountText = String(rawAmount);
        } else if (typeof rawAmount === 'string') {
          const trimmed = rawAmount.trim();
          if (trimmed !== '') {
            const n = parseNumber(trimmed);
            if (!Number.isFinite(n) || n < 0) {
              return { ok: false, message: '第 ' + (index + 1) + ' 位成员的金额无效。' };
            }
          }
          amountText = trimmed;
        } else {
          return { ok: false, message: '第 ' + (index + 1) + ' 位成员的金额无效。' };
        }

        people.push({ id: id, name: name, amount: amountText });
      }

      let options = {};
      if (source.options && typeof source.options === 'object' && !Array.isArray(source.options)) {
        options = JSON.parse(JSON.stringify(source.options));
      }

      state = {
        couponType: couponType,
        couponValues: couponValues,
        people: people,
        schemeId: schemeId,
        options: options
      };

      els.pasteInput.value = '';
      closePasteArea();
      renderAll();
      return { ok: true };
    }

    let toastTimer = null;

    function showToast(message) {
      if (!els.toast) return;
      els.toast.textContent = message;
      els.toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        els.toast.hidden = true;
      }, 2600);
    }

    function switchIOTab(tab, shouldFocus) {
      const isImport = tab === 'import';
      els.ioExportPanel.hidden = isImport;
      els.ioImportPanel.hidden = !isImport;
      els.ioModal.querySelectorAll('[data-io-tab]').forEach(button => {
        const active = button.dataset.ioTab === (isImport ? 'import' : 'export');
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (isImport) {
        if (shouldFocus) els.ioImportText.focus();
      } else {
        els.ioCopyHint.textContent = '';
        els.ioExportText.value = exportStateText();
        els.ioExportText.scrollTop = 0;
        // 不聚焦文本框，避免刚打开就被滚到 JSON 末尾；把焦点放在“复制”按钮上更自然。
        if (shouldFocus && els.ioCopyBtn) els.ioCopyBtn.focus();
      }
    }

    function openIO(tab) {
      els.ioImportError.hidden = true;
      els.ioImportError.textContent = '';
      els.ioImportText.value = '';
      els.ioCopyHint.textContent = '';
      els.ioModal.hidden = false;
      document.body.classList.add('modal-open');
      switchIOTab(tab === 'import' ? 'import' : 'export', true);
    }

    function closeIO() {
      if (els.ioModal.hidden) return;
      els.ioModal.hidden = true;
      document.body.classList.remove('modal-open');
      if (els.ioBtn) els.ioBtn.focus({ preventScroll: true });
    }

    /* ---------- 方案参数输入 ---------- */

    function findSetting(key) {
      const scheme = currentScheme();
      return scheme && scheme.settings && scheme.settings.key === key ? scheme.settings : null;
    }

    function focusSettingInput(selector) {
      const input = els.resultContent.querySelector(selector);
      if (!input) return;
      input.focus({ preventScroll: true });
      const end = input.value.length;
      try {
        input.setSelectionRange(end, end);
      } catch (error) {
        // 极少数浏览器不支持在数字类输入框上设置光标，忽略即可。
      }
    }

    /* ============================================================
     * 事件
     * ============================================================ */

    els.couponTabs.addEventListener('click', event => {
      const button = event.target.closest('[data-coupon-type]');
      if (!button || !couponById.has(button.dataset.couponType)) return;
      if (state.couponType === button.dataset.couponType) return;
      state.couponType = button.dataset.couponType;
      syncCouponTabs();
      renderCouponFields();
      update();
    });

    els.couponFields.addEventListener('input', event => {
      const input = event.target.closest('[data-field-key]');
      if (!input) return;
      const def = currentCoupon();
      const values = couponValuesFor(def.id);
      values[input.dataset.fieldKey] = input.value;
      syncChips();
      update();
    });

    els.couponFields.addEventListener('click', event => {
      const button = event.target.closest('.chip[data-chip-index]');
      if (!button) return;
      const def = currentCoupon();
      const chips = Array.isArray(def.chips) ? def.chips : [];
      const chip = chips[Number(button.dataset.chipIndex)];
      if (!chip || !chip.set) return;

      Object.assign(couponValuesFor(def.id), chip.set);
      els.couponFields.querySelectorAll('[data-field-key]').forEach(input => {
        if (Object.prototype.hasOwnProperty.call(chip.set, input.dataset.fieldKey)) {
          input.value = chip.set[input.dataset.fieldKey];
        }
      });
      syncChips();
      update();
    });

    els.peopleList.addEventListener('input', event => {
      const row = event.target.closest('.person-row');
      if (!row) return;
      const person = state.people.find(item => item.id === row.dataset.id);
      if (!person) return;

      if (event.target.matches('[data-field="name"]')) person.name = event.target.value;
      else if (event.target.matches('[data-field="amount"]')) person.amount = event.target.value;
      else return;

      update();
    });

    els.peopleList.addEventListener('click', event => {
      const button = event.target.closest('[data-action="remove"]');
      if (!button) return;
      if (state.people.length <= 1) return;

      const row = button.closest('.person-row');
      if (!row) return;

      const removedId = row.dataset.id;
      state.people = state.people.filter(person => person.id !== removedId);

      // 清理这个人的自定义参数（权重、固定减免等），其他参数（如混合比例）不动。
      Object.keys(state.options).forEach(key => {
        const option = state.options[key];
        if (option && typeof option === 'object') delete option[removedId];
      });

      renderPeople();
      update();
    });

    els.addPersonBtn.addEventListener('click', () => {
      state.people.push(makePerson());
      renderPeople();
      update();

      const rows = els.peopleList.querySelectorAll('.person-row');
      const lastRow = rows[rows.length - 1];
      if (lastRow) {
        lastRow.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        const amountInput = lastRow.querySelector('[data-field="amount"]');
        if (amountInput) amountInput.focus({ preventScroll: true });
      }
    });

    els.pasteBtn.addEventListener('click', () => {
      const opening = els.pasteArea.hidden;
      els.pasteArea.hidden = !opening;
      els.pasteBtn.setAttribute('aria-expanded', opening ? 'true' : 'false');
      els.pasteBtn.textContent = opening ? '收起批量录入' : '批量录入';
      if (opening) {
        els.pasteError.hidden = true;
        els.pasteInput.focus();
      }
    });

    els.pasteCancel.addEventListener('click', closePasteArea);

    els.pasteApply.addEventListener('click', () => {
      const parsed = parseBulk(els.pasteInput.value);
      if (parsed.length === 0) {
        els.pasteError.hidden = false;
        els.pasteInput.focus();
        return;
      }

      state.people = parsed.map(item => makePerson(item.name, item.amount));
      state.options = {}; // 名单整体换了，旧的按人参数不再适用
      els.pasteInput.value = '';
      closePasteArea();
      renderPeople();
      update();
    });

    els.exampleBtn.addEventListener('click', () => loadExample(examples[0] && examples[0].id));
    els.clearBtn.addEventListener('click', reset);

    if (els.ioBtn) els.ioBtn.addEventListener('click', () => openIO('export'));

    if (els.ioModal) {
      els.ioModal.addEventListener('click', event => {
        if (event.target.closest('[data-action="close-io"]')) {
          closeIO();
          return;
        }
        const tabButton = event.target.closest('[data-io-tab]');
        if (tabButton) switchIOTab(tabButton.dataset.ioTab, true);
      });
    }

    if (els.ioCopyBtn) {
      els.ioCopyBtn.addEventListener('click', async () => {
        const ok = await copyToClipboard(els.ioExportText.value);
        els.ioCopyHint.textContent = ok ? '已复制，直接发给朋友就行。' : '复制失败，请手动全选复制。';
      });
    }

    if (els.ioImportBtn) {
      els.ioImportBtn.addEventListener('click', () => {
        const outcome = importStateFromText(els.ioImportText.value);
        if (!outcome.ok) {
          els.ioImportError.textContent = outcome.message;
          els.ioImportError.hidden = false;
          els.ioImportText.focus();
          return;
        }
        els.ioImportError.hidden = true;
        closeIO();
        showToast('配置已导入，可以继续切换方案对比了');
      });
    }

    if (els.ioImportText) {
      els.ioImportText.addEventListener('input', () => {
        els.ioImportError.hidden = true;
      });
    }

    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && els.ioModal && !els.ioModal.hidden) closeIO();
    });

    els.resultContent.addEventListener('click', event => {
      const option = event.target.closest('.scheme-option[data-scheme-id]');
      if (option) {
        if (state.schemeId === option.dataset.schemeId) return;
        state.schemeId = option.dataset.schemeId;
        update();
        const freshOption = els.resultContent.querySelector('.scheme-option[data-scheme-id="' + state.schemeId + '"]');
        if (freshOption) freshOption.focus({ preventScroll: true });
        return;
      }

      const exampleButton = event.target.closest('[data-action="load-example"]');
      if (exampleButton) {
        loadExample(exampleButton.dataset.exampleId || (examples[0] && examples[0].id));
        return;
      }

      const actionButton = event.target.closest('[data-action]');
      if (!actionButton) return;
      const action = actionButton.dataset.action;

      if (action === 'copy') {
        handleCopy(actionButton);
      } else if (action === 'reset-setting') {
        delete state.options[actionButton.dataset.settingKey];
        update();
      }
    });

    // 权重、固定减免：输入时立即重算，并把焦点和光标还给原来的输入框（整块结果会重绘）。
    // 用文本输入框 + inputmode="decimal"，这样“0.”“1.5”这类中间状态不会被打断。
    els.resultContent.addEventListener('input', event => {
      const settingInput = event.target.closest('[data-setting-key][data-person-id]');
      if (settingInput) {
        const key = settingInput.dataset.settingKey;
        if (!state.options[key] || typeof state.options[key] !== 'object') state.options[key] = {};
        state.options[key][settingInput.dataset.personId] = settingInput.value;
        update();
        focusSettingInput('[data-setting-key="' + key + '"][data-person-id="' + settingInput.dataset.personId + '"]');
        return;
      }

      const range = event.target.closest('[data-range-key]');
      if (range) {
        const key = range.dataset.rangeKey;
        const setting = findSetting(key);
        const output = els.resultContent.querySelector('[data-range-output="' + key + '"]');
        if (setting && output) {
          const value = Number(range.value);
          output.textContent = typeof setting.output === 'function' ? setting.output(value) : String(value) + (setting.unit || '');
        }
      }
    });

    // 失焦时只做数值规范化，正常输入时不会重复重绘，避免打断“点方案卡片”的点击。
    els.resultContent.addEventListener('change', event => {
      const settingInput = event.target.closest('[data-setting-key][data-person-id]');
      if (settingInput) {
        const key = settingInput.dataset.settingKey;
        const setting = findSetting(key);
        if (!setting) return;
        if (!state.options[key] || typeof state.options[key] !== 'object') state.options[key] = {};
        const id = settingInput.dataset.personId;
        const normalized = typeof setting.normalize === 'function' ? String(setting.normalize(settingInput.value)) : settingInput.value;
        if (state.options[key][id] !== normalized) {
          state.options[key][id] = normalized;
          update();
        }
        return;
      }

      const range = event.target.closest('[data-range-key]');
      if (range) {
        const key = range.dataset.rangeKey;
        const value = Number(range.value);
        if (state.options[key] !== value) {
          state.options[key] = value;
          update();
        }
      }
    });

    /* ============================================================
     * 初始化
     * ============================================================ */

    if (els.couponCount) els.couponCount.textContent = String(coupons.length);
    if (els.schemeCount) els.schemeCount.textContent = String(schemes.length);
    if (els.exampleBtn) els.exampleBtn.hidden = examples.length === 0;

    state = blankState();
    renderCouponTabs();
    renderCouponFields();
    renderPeople();
    update();

    return {
      getState: () => deepClone(state),
      getResult: () => lastResult,
      calculate: calculate,
      loadExample: loadExample,
      reset: reset,
      exportText: exportStateText,
      importText: importStateFromText,
      copyText: () => (lastResult && lastResult.ok ? buildCopyText(lastResult, lastResult.schemes[lastResult.selectedSchemeId]) : ''),
      openIO: openIO,
      closeIO: closeIO,
      selectScheme: schemeId => {
        if (!schemeById.has(schemeId)) return;
        state.schemeId = schemeId;
        update();
      }
    };
  }

  window.BillSplitter = Object.freeze({ util, boot });
})();
