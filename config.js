/* ============================================================
 * 聚餐优惠分摊计算器 · 可编辑配置
 * ------------------------------------------------------------
 * 想加一种优惠券：在 coupons 里加一个对象；
 * 想加一种分摊方案：在 schemes 里加一个对象。
 * 只要遵守下面的字段约定，界面、切换、说明、复制都会自动生成。
 *
 * 优惠券对象：
 *   { id, label, columns, fields[], chips[], hint, evaluate(values, totalCents) }
 *   - fields：type 支持 number / textarea；required 为 true 时未填会提示
 *   - evaluate：返回 { status:'active', discountCents, coupon }
 *              或 { status:'inactive', coupon, shortfallCents, payAtThresholdCents, effectiveAtThreshold }
 *              或 { status:'error', title, message }
 *
 * 分摊方案对象：
 *   { id, letter, group, name, tagline, description, bestFor, recommended?, zeroTag?, settings?, allocate(ctx), describe(ctx, rows) }
 *   - allocate(ctx) 返回每个人理想实付（单位：分，可带小数）的数组，长度必须等于 ctx.n
 *   - describe(ctx, rows) 返回表格下方那句说明文字
 *   - settings：可选，支持
 *       { type:'perPerson', key, title, hint, resetLabel, input, defaultFor, normalize }
 *       { type:'slider', key, title, hint, resetLabel, min, max, step, default, lowLabel, highLabel, output }
 *
 * ctx 里可用的数据：active、amounts、n、totalCents、discountCents、payCents、
 *                   effectiveRate、coupon、options（state.options）。
 * ============================================================ */
(function () {
  'use strict';

  const U = window.BillSplitter.util;
  const {
    parseNumber, clamp, money, trimNum, approxEffective, joinNames, sumArray,
    evenSplitCents, waterFill, weightedWaterFill
  } = U;

  /* ============================================================
   * 配置内部的小工具
   * ============================================================ */

  function couponError(title, message) {
    return { status: 'error', title: title, message: message };
  }

  function activeCoupon(discountCents, coupon) {
    return { status: 'active', discountCents: discountCents, coupon: coupon };
  }

  function inactiveCoupon(coupon, thresholdCents, payAtThresholdCents, totalCents) {
    return {
      status: 'inactive',
      coupon: coupon,
      shortfallCents: thresholdCents - totalCents,
      payAtThresholdCents: payAtThresholdCents,
      effectiveAtThreshold: thresholdCents > 0 ? (payAtThresholdCents / thresholdCents * 10) : 0
    };
  }

  function parseCapValue(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (text === '') return { capCents: null };
    const n = parseNumber(text);
    if (!Number.isFinite(n) || n < 0) {
      return {
        error: couponError('优惠上限填得不对', '优惠上限可以留空或填 0 表示不限；如果填写，请填不小于 0 的数字。')
      };
    }
    return { capCents: n > 0 ? Math.round(n * 100) : null };
  }

  function parseTiers(text) {
    const tiers = [];
    String(text == null ? '' : text).split(/\r?\n/).forEach(rawLine => {
      const line = rawLine.trim();
      if (!line) return;
      const nums = line.replace(/元/g, '').match(/\d+(?:\.\d+)?/g);
      if (!nums || nums.length < 2) return;
      const threshold = Number(nums[0]);
      const reduction = Number(nums[1]);
      if (!Number.isFinite(threshold) || !Number.isFinite(reduction)) return;

      const thresholdCents = Math.round(threshold * 100);
      const reductionCents = Math.round(reduction * 100);
      if (thresholdCents <= 0 || reductionCents <= 0 || reductionCents > thresholdCents) return;

      tiers.push({
        thresholdCents: thresholdCents,
        reductionCents: reductionCents,
        label: '满' + trimNum(thresholdCents / 100) + '减' + trimNum(reductionCents / 100)
      });
    });
    return tiers;
  }

  // “满 X 减 Y”类券的通用判断：未达门槛 -> inactive，否则直接减 Y（不超过整单原价）。
  function evaluateThresholdReduction(coupon, thresholdCents, reductionCents, totalCents) {
    if (thresholdCents > 0 && totalCents < thresholdCents) {
      const payAtThreshold = Math.max(0, thresholdCents - reductionCents);
      return inactiveCoupon(coupon, thresholdCents, payAtThreshold, totalCents);
    }
    return activeCoupon(Math.min(reductionCents, totalCents), coupon);
  }

  const NOTE_NO_DISCOUNT = '本单没有产生优惠，各人按原价支付。';
  const NOTE_ALL_FREE = '优惠后整单实付为 0，所有人都免单。';

  // 处理“没有优惠 / 全部免单”两种公共情况，其余交给各方案自己的描述函数。
  function describeWithEarly(ctx, build) {
    if (ctx.payCents === 0) return NOTE_ALL_FREE;
    if (ctx.discountCents === 0) return NOTE_NO_DISCOUNT;
    return build();
  }

  function readWeights(ctx) {
    const map = ctx.options.weights && typeof ctx.options.weights === 'object' ? ctx.options.weights : {};
    return ctx.active.map(person => {
      const value = parseNumber(map[person.id]);
      return Number.isFinite(value) && value > 0 ? Math.min(value, 1000) : 1;
    });
  }

  function weightsAreEqual(weights) {
    return weights.every(weight => Math.abs(weight - weights[0]) < 1e-9);
  }

  function readFixed(ctx) {
    const map = ctx.options.fixed && typeof ctx.options.fixed === 'object' ? ctx.options.fixed : {};
    const defaultShares = evenSplitCents(ctx.discountCents, ctx.n);

    const entries = ctx.active.map((person, index) => {
      const raw = map[person.id];
      const custom = raw !== undefined;
      let fixedCents;
      if (custom) {
        const value = parseNumber(raw);
        fixedCents = Number.isFinite(value) && value > 0 ? Math.round(value * 100) : 0;
      } else {
        fixedCents = defaultShares[index];
      }
      return { fixedCents: fixedCents, custom: custom };
    });

    const capped = entries.map((entry, index) => Math.min(entry.fixedCents, ctx.amounts[index]));
    const cappedSum = sumArray(capped);
    const inputTotal = sumArray(entries.map(entry => entry.fixedCents));
    const customCount = entries.filter(entry => entry.custom).length;

    let idealDiscounts;
    if (cappedSum > ctx.discountCents + 1e-9) {
      // 固定减免合计超过券优惠：超出部分由大家按固定减免比例自己承担。
      idealDiscounts = capped.map(value => value * ctx.discountCents / cappedSum);
    } else if (cappedSum < ctx.discountCents - 1e-9) {
      // 固定减免合计少于券优惠：剩余优惠按各自剩余餐费比例补分。
      const leftover = ctx.discountCents - cappedSum;
      const remainingCaps = ctx.amounts.map((amount, index) => amount - capped[index]);
      const remainingTotal = sumArray(remainingCaps);
      idealDiscounts = capped.map((value, index) =>
        value + (remainingTotal > 0 ? leftover * remainingCaps[index] / remainingTotal : 0));
    } else {
      idealDiscounts = capped.slice();
    }

    return {
      entries: entries,
      capped: capped,
      cappedSum: cappedSum,
      inputTotal: inputTotal,
      customCount: customCount,
      idealDiscounts: idealDiscounts
    };
  }

  const BLEND_DEFAULT = 50;

  function readBlend(ctx) {
    const value = parseNumber(ctx.options.blend);
    return Number.isFinite(value) ? clamp(value, 0, 100) : BLEND_DEFAULT;
  }

  /* ============================================================
   * 优惠券类型（加新券改这里）
   * ============================================================ */

  const coupons = [
    {
      id: 'discount',
      label: '折扣券',
      columns: 2,
      fields: [
        { key: 'discount', label: '折扣', type: 'number', suffix: '折', placeholder: '8.5', min: 0.1, max: 9.9, step: 0.1, required: true, ariaLabel: '折扣，几折' },
        { key: 'cap', label: '优惠上限', optional: true, type: 'number', prefix: '¥', suffix: '元', placeholder: '不限', min: 0, step: 0.01, ariaLabel: '优惠上限，单位元，可留空' }
      ],
      chips: [9, 8.5, 8, 7, 6].map(value => ({ label: trimNum(value, 1) + ' 折', set: { discount: String(value) } })),
      hint: '8.5 折就是支付原价的 85%。优惠上限用来模拟“最多减多少”，留空或填 0 表示不限。',
      evaluate(values, totalCents) {
        const discount = parseNumber(values.discount);
        if (!Number.isFinite(discount) || discount <= 0 || discount >= 10) {
          return couponError('折扣券的折扣填得不对', '折扣请填大于 0 且小于 10 的数字，例如 8.5 表示 8.5 折。');
        }
        const cap = parseCapValue(values.cap);
        if (cap.error) return cap.error;

        const theoreticalCents = Math.min(totalCents, Math.round(totalCents * (1 - discount / 10)));
        const discountCents = cap.capCents !== null ? Math.min(theoreticalCents, cap.capCents) : theoreticalCents;

        return activeCoupon(discountCents, {
          mode: 'discount',
          label: trimNum(discount, 3) + ' 折',
          d: discount,
          capApplied: cap.capCents !== null && theoreticalCents > cap.capCents,
          theoreticalCents: theoreticalCents
        });
      }
    },

    {
      id: 'full',
      label: '满减券',
      columns: 2,
      fields: [
        { key: 'threshold', label: '满', type: 'number', prefix: '¥', suffix: '元', placeholder: '200', min: 0, step: 0.01, required: true, ariaLabel: '满减门槛，单位元' },
        { key: 'reduction', label: '减', type: 'number', prefix: '¥', suffix: '元', placeholder: '100', min: 0, step: 0.01, required: true, ariaLabel: '减免金额，单位元' }
      ],
      chips: [
        { label: '满100减30', set: { threshold: '100', reduction: '30' } },
        { label: '满200减100', set: { threshold: '200', reduction: '100' } },
        { label: '满300减150', set: { threshold: '300', reduction: '150' } },
        { label: '无门槛减20', set: { threshold: '0', reduction: '20' } }
      ],
      hint: '整单原价达到门槛就能用。满减门槛填 0 表示无门槛立减；优惠按整单计算，不限制每个人点多少。',
      evaluate(values, totalCents) {
        const threshold = parseNumber(values.threshold);
        if (!Number.isFinite(threshold) || threshold < 0) {
          return couponError('满减门槛填得不对', '满减门槛请填不小于 0 的数字；填 0 表示无门槛立减。');
        }
        const reduction = parseNumber(values.reduction);
        if (!Number.isFinite(reduction) || reduction <= 0) {
          return couponError('减免金额填得不对', '减免金额请填大于 0 的数字。');
        }

        const thresholdCents = Math.round(threshold * 100);
        const reductionCents = Math.round(reduction * 100);
        if (reductionCents <= 0) {
          return couponError('减免金额填得不对', '减免金额请填大于 0 的数字。');
        }
        if (thresholdCents > 0 && reductionCents > thresholdCents) {
          return couponError('减免金额不能高于满减门槛', '例如“满 100 减 150”是无法成立的。如果想做无门槛立减，可以把门槛改成 0。');
        }

        const label = thresholdCents > 0
          ? '满' + trimNum(thresholdCents / 100) + '减' + trimNum(reductionCents / 100)
          : '无门槛减' + trimNum(reductionCents / 100);

        return evaluateThresholdReduction(
          { mode: 'full', label: label, thresholdCents: thresholdCents, reductionCents: reductionCents },
          thresholdCents, reductionCents, totalCents
        );
      }
    },

    {
      id: 'instant',
      label: '立减券',
      columns: 1,
      fields: [
        { key: 'instant', label: '立减金额', type: 'number', prefix: '¥', suffix: '元', placeholder: '20', min: 0, step: 0.01, required: true, ariaLabel: '立减金额，单位元' }
      ],
      chips: [5, 10, 20, 30, 50].map(value => ({ label: '减 ' + value, set: { instant: String(value) } })),
      hint: '无门槛立减：整单直接减掉这个金额；如果券额超过整单原价，实付按 0 计算。',
      evaluate(values, totalCents) {
        const reduction = parseNumber(values.instant);
        if (!Number.isFinite(reduction) || reduction <= 0) {
          return couponError('立减金额填得不对', '立减金额请填大于 0 的数字。');
        }
        const reductionCents = Math.round(reduction * 100);
        if (reductionCents <= 0) {
          return couponError('立减金额填得不对', '立减金额请填大于 0 的数字。');
        }

        return activeCoupon(Math.min(reductionCents, totalCents), {
          mode: 'instant',
          label: '立减' + trimNum(reductionCents / 100),
          reductionCents: reductionCents
        });
      }
    },

    {
      id: 'thresholdDiscount',
      label: '满折券',
      columns: 3,
      fields: [
        { key: 'tdThreshold', label: '满', type: 'number', prefix: '¥', suffix: '元', placeholder: '200', min: 0, step: 0.01, required: true, ariaLabel: '满折门槛，单位元' },
        { key: 'tdDiscount', label: '打', type: 'number', suffix: '折', placeholder: '8.5', min: 0.1, max: 9.9, step: 0.1, required: true, ariaLabel: '满折券折扣，几折' },
        { key: 'tdCap', label: '上限', optional: true, type: 'number', prefix: '¥', placeholder: '不限', min: 0, step: 0.01, ariaLabel: '满折券优惠上限，单位元，可留空' }
      ],
      chips: [
        { label: '满100打9折', set: { tdThreshold: '100', tdDiscount: '9' } },
        { label: '满200打8折', set: { tdThreshold: '200', tdDiscount: '8' } },
        { label: '满300打7折', set: { tdThreshold: '300', tdDiscount: '7' } },
        { label: '满500打6折', set: { tdThreshold: '500', tdDiscount: '6' } }
      ],
      hint: '整单原价达到门槛后，整单按折扣计价。优惠上限用来模拟“最多减多少”，留空或填 0 表示不限。',
      evaluate(values, totalCents) {
        const threshold = parseNumber(values.tdThreshold);
        if (!Number.isFinite(threshold) || threshold < 0) {
          return couponError('满折券的门槛填得不对', '门槛请填不小于 0 的数字；填 0 表示无门槛打折。');
        }
        const discount = parseNumber(values.tdDiscount);
        if (!Number.isFinite(discount) || discount <= 0 || discount >= 10) {
          return couponError('满折券的折扣填得不对', '折扣请填大于 0 且小于 10 的数字，例如 8.5 表示 8.5 折。');
        }
        const cap = parseCapValue(values.tdCap);
        if (cap.error) return cap.error;

        const thresholdCents = Math.round(threshold * 100);
        const label = thresholdCents > 0
          ? '满' + trimNum(thresholdCents / 100) + '打' + trimNum(discount, 3) + '折'
          : '无门槛打' + trimNum(discount, 3) + '折';

        const discountAt = baseCents => {
          const theoretical = Math.min(baseCents, Math.round(baseCents * (1 - discount / 10)));
          return cap.capCents !== null ? Math.min(theoretical, cap.capCents) : theoretical;
        };

        if (thresholdCents > 0 && totalCents < thresholdCents) {
          return inactiveCoupon(
            { mode: 'thresholdDiscount', label: label, d: discount, thresholdCents: thresholdCents },
            thresholdCents,
            thresholdCents - discountAt(thresholdCents),
            totalCents
          );
        }

        const theoreticalCents = Math.min(totalCents, Math.round(totalCents * (1 - discount / 10)));
        const discountCents = cap.capCents !== null ? Math.min(theoreticalCents, cap.capCents) : theoreticalCents;

        return activeCoupon(discountCents, {
          mode: 'thresholdDiscount',
          label: label,
          d: discount,
          thresholdCents: thresholdCents,
          capApplied: cap.capCents !== null && theoreticalCents > cap.capCents,
          theoreticalCents: theoreticalCents
        });
      }
    },

    {
      id: 'tiers',
      label: '阶梯满减',
      columns: 1,
      fields: [
        {
          key: 'tiers',
          label: '档位',
          note: '每行一档',
          type: 'textarea',
          rows: 4,
          placeholder: '满100减20\n满200减50\n满300减100',
          required: true,
          ariaLabel: '阶梯满减档位，每行一档'
        }
      ],
      chips: [
        { label: '100减20 / 200减50 / 300减100', set: { tiers: '满100减20\n满200减50\n满300减100' } },
        { label: '100减50 / 200减100', set: { tiers: '满100减50\n满200减100' } }
      ],
      hint: '每行一档，格式如「满100减20」或「100-20」；达到多档时自动选优惠金额最大的一档。',
      evaluate(values, totalCents) {
        const tiers = parseTiers(values.tiers);
        if (tiers.length === 0) {
          return couponError('阶梯满减的档位填得不对', '请至少填写一档，每行一档，格式如「满100减20」或「100-20」。');
        }

        const applicable = tiers.filter(tier => totalCents >= tier.thresholdCents);
        if (applicable.length === 0) {
          let lowest = tiers[0];
          tiers.forEach(tier => {
            if (tier.thresholdCents < lowest.thresholdCents ||
              (tier.thresholdCents === lowest.thresholdCents && tier.reductionCents > lowest.reductionCents)) {
              lowest = tier;
            }
          });
          return inactiveCoupon(
            { mode: 'tiers', label: lowest.label, thresholdCents: lowest.thresholdCents, reductionCents: lowest.reductionCents, tierCount: tiers.length },
            lowest.thresholdCents,
            Math.max(0, lowest.thresholdCents - lowest.reductionCents),
            totalCents
          );
        }

        let best = applicable[0];
        applicable.forEach(tier => {
          if (tier.reductionCents > best.reductionCents ||
            (tier.reductionCents === best.reductionCents && tier.thresholdCents > best.thresholdCents)) {
            best = tier;
          }
        });

        return activeCoupon(Math.min(best.reductionCents, totalCents), {
          mode: 'tiers',
          label: best.label,
          thresholdCents: best.thresholdCents,
          reductionCents: best.reductionCents,
          tierCount: tiers.length
        });
      }
    }
  ];

  /* ============================================================
   * 分摊方案（加新方案改这里）
   * ============================================================ */

  const schemes = [
    {
      id: 'proportional',
      letter: 'A',
      group: 'basic',
      name: '按原价比例',
      tagline: '同享折扣',
      recommended: true,
      bestFor: '最公平省心：点得多的人多付，但每个人都享受同样的折扣率。',
      description: '优惠按每个人原价的比例分摊：点得多，省得也多，但每个人享受的实际折扣率完全一样。',
      allocate(ctx) {
        return ctx.amounts.map(amount => amount * ctx.payCents / ctx.totalCents);
      },
      describe(ctx) {
        return describeWithEarly(ctx, () => {
          if (ctx.coupon.capApplied) {
            return '已触发优惠上限：按 ' + trimNum(ctx.coupon.d, 3) + ' 折本可优惠 ' + money(ctx.coupon.theoreticalCents) +
              '，实际按上限优惠 ' + money(ctx.discountCents) + '。优惠按原价比例分摊后，每个人享受的折扣率仍然相同。';
          }
          return '优惠 ' + money(ctx.discountCents) + ' 按每人的原价占比分摊，所以每个人享受的实际折扣率都一样（' +
            approxEffective(ctx.effectiveRate) + '）。';
        });
      }
    },

    {
      id: 'equalDiscount',
      letter: 'B',
      group: 'basic',
      name: '优惠均摊',
      tagline: '人人减一样多',
      bestFor: '希望每个人减的钱一样多，点得少的人可能直接免单。',
      description: '把总优惠平均分给每个人。如果均摊到的优惠超过某人的餐费，TA 直接免单，剩余优惠继续由其他人均摊。',
      allocate(ctx) {
        const discounts = waterFill(ctx.amounts, ctx.discountCents);
        return ctx.amounts.map((amount, index) => amount - discounts[index]);
      },
      describe(ctx, rows) {
        return describeWithEarly(ctx, () => {
          const freeRows = rows.filter(row => row.payCents === 0 && row.amountCents > 0);
          const freeNames = freeRows.map(row => row.name);
          const idealShare = ctx.discountCents > 0 ? Math.max.apply(null, waterFill(ctx.amounts, ctx.discountCents)) : 0;

          if (freeRows.length === ctx.n) return '优惠足够覆盖所有人的餐费，所以全员免单。';
          if (freeRows.length > 0) {
            return '把总优惠 ' + money(ctx.discountCents) + ' 平均分给 ' + ctx.n + ' 个人时，' + joinNames(freeNames) +
              ' 的餐费不够抵掉均摊优惠，所以按免单处理；剩余优惠由其他 ' + (ctx.n - freeRows.length) +
              ' 人继续均摊，人均约减 ' + money(idealShare) + '。';
          }
          return '把总优惠 ' + money(ctx.discountCents) + ' 平均分成 ' + ctx.n + ' 份，每人减约 ' + money(ctx.discountCents / ctx.n) +
            '；没有人的餐费低于这个数，所以大家减得一样多。';
        });
      }
    },

    {
      id: 'equalPay',
      letter: 'C',
      group: 'basic',
      name: '实付均摊',
      tagline: '人人付一样多',
      zeroTag: '按原价',
      bestFor: '想直接平摊最终账单，点得少的人按原价兜底。',
      description: '把整单实付平均分给每个人。如果均摊后的实付超过某人的原价，TA 只付原价，剩余实付继续由其他人均摊。',
      allocate(ctx) {
        return waterFill(ctx.amounts, ctx.payCents);
      },
      describe(ctx, rows) {
        return describeWithEarly(ctx, () => {
          const idealPays = waterFill(ctx.amounts, ctx.payCents);
          const idealShare = ctx.payCents > 0 ? Math.max.apply(null, idealPays) : 0;
          const lowRows = rows.filter((row, index) => ctx.amounts[index] < idealShare - 1e-7);
          const lowNames = lowRows.map(row => row.name);

          if (lowRows.length === 0) {
            return '把整单实付 ' + money(ctx.payCents) + ' 平均分成 ' + ctx.n + ' 份，每人约付 ' + money(ctx.payCents / ctx.n) +
              '；没有人的原价低于这个数，相当于直接平摊最终账单。';
          }
          return '把整单实付 ' + money(ctx.payCents) + ' 平均分给 ' + ctx.n + ' 个人时，' + joinNames(lowNames) +
            ' 的原价不够付均摊额，所以只付原价；剩余实付由其他 ' + (ctx.n - lowRows.length) +
            ' 人继续均摊，人均约付 ' + money(idealShare) + '。';
        });
      }
    },

    {
      id: 'weighted',
      letter: 'D',
      group: 'flexible',
      name: '权重分摊',
      tagline: '分权计算',
      bestFor: '想按“分权”或贡献度来分：给每个人设权重，权重越高分到的优惠越多。',
      description: '先给每个人设一个权重，优惠按权重比例分；分到超过本人餐费的，超出部分自动转给其他人继续按权重分。默认权重都是 1，相当于方案 B。',
      settings: {
        type: 'perPerson',
        key: 'weights',
        title: '每人权重',
        hint: '权重越高，分到的优惠越多；留空或填 0 按 1 计算。',
        resetLabel: '恢复等权',
        itemLabel: '权重',
        input: { prefix: '', suffix: '份', inputMode: 'decimal' },
        defaultFor: () => '1',
        normalize(raw) {
          const value = parseNumber(raw);
          return trimNum(Number.isFinite(value) && value > 0 ? Math.min(Math.max(value, 0.01), 1000) : 1, 2);
        }
      },
      allocate(ctx) {
        const weights = readWeights(ctx);
        const discounts = weightsAreEqual(weights)
          ? waterFill(ctx.amounts, ctx.discountCents)
          : weightedWaterFill(ctx.amounts, weights, ctx.discountCents);
        return ctx.amounts.map((amount, index) => amount - discounts[index]);
      },
      describe(ctx, rows) {
        return describeWithEarly(ctx, () => {
          const weights = readWeights(ctx);
          if (weightsAreEqual(weights)) {
            return '当前每个人的权重相同，所以优惠按人头均分，结果与方案 B 一致。把某个人的权重调高，TA 就会分到更多优惠；权重留空或填 0 按 1 计算。';
          }

          const freeRows = rows.filter(row => row.payCents === 0 && row.amountCents > 0);
          const freeNames = freeRows.map(row => row.name);
          const weightText = ctx.active.map((person, index) => person.name + ' ' + trimNum(weights[index], 2)).join('、');

          return '优惠 ' + money(ctx.discountCents) + ' 按权重分配（' + weightText + '），权重越高分到的优惠越多。' +
            (freeRows.length > 0
              ? joinNames(freeNames) + ' 分到的优惠超过了自己的餐费，超出部分已自动转给其他人继续按权重分。'
              : '暂时没有人分到的优惠超过自己的餐费。');
        });
      }
    },

    {
      id: 'fixed',
      letter: 'E',
      group: 'flexible',
      name: '固定减免',
      tagline: '每人自己定',
      bestFor: '想自己指定每人减多少：定额减免，超出券优惠的部分自己承担，不足的自动补分。',
      description: '每个人填一个固定减免金额，按这个金额减；超出本人餐费的部分不产生优惠。固定减免合计与券优惠不一致时，多出的按比例自己承担，少了的按剩余餐费比例补分。',
      settings: {
        type: 'perPerson',
        key: 'fixed',
        title: '每人固定减多少',
        hint: '默认填的是券优惠的均分额，可逐人修改；超出本人餐费的部分不产生优惠。',
        resetLabel: '恢复均分',
        itemLabel: '固定减免金额',
        input: { prefix: '¥', suffix: '', inputMode: 'decimal' },
        defaultFor(ctx, person, index) {
          const shares = evenSplitCents(ctx.discountCents, ctx.n);
          return trimNum(shares[index] / 100, 2);
        },
        normalize(raw) {
          const value = parseNumber(raw);
          return trimNum(Number.isFinite(value) && value > 0 ? Math.min(value, 1000000) : 0, 2);
        }
      },
      allocate(ctx) {
        const fixed = readFixed(ctx);
        return ctx.amounts.map((amount, index) => amount - fixed.idealDiscounts[index]);
      },
      describe(ctx, rows) {
        return describeWithEarly(ctx, () => {
          const fixed = readFixed(ctx);

          let text = fixed.customCount === 0
            ? '当前没有自定义金额，默认把券优惠尽量均分给每个人作为固定减免（每人约 ' + money(ctx.discountCents / ctx.n) + '）。'
            : '按每人填写的固定金额减免。';

          const overCapNames = rows
            .filter((row, index) => fixed.entries[index].fixedCents > ctx.amounts[index] + 1e-9)
            .map(row => row.name);
          if (overCapNames.length > 0) {
            text += joinNames(overCapNames) + ' 的固定减免超过了本人餐费，超出部分不产生优惠。';
          }

          const diff = ctx.discountCents - fixed.cappedSum;
          if (diff < -1e-7) {
            text += '可抵扣的固定减免合计 ' + money(fixed.cappedSum) + '，超过券优惠 ' + money(fixed.cappedSum - ctx.discountCents) +
              '；超出部分由大家按各自固定减免比例自己承担，实际优惠已同比例缩减。';
          } else if (diff > 1e-7) {
            text += '可抵扣的固定减免合计 ' + money(fixed.cappedSum) + '，少于券优惠 ' + money(ctx.discountCents) +
              '；剩余 ' + money(diff) + ' 已按各自剩余餐费比例补分，券优惠全部用完。';
          } else {
            text += '可抵扣的固定减免合计正好等于券优惠，不需要再调配。';
          }

          return text;
        });
      }
    },

    {
      id: 'blend',
      letter: 'F',
      group: 'flexible',
      name: '混合分摊',
      tagline: '比例 + 人均',
      bestFor: '觉得纯按比例太计较、纯均摊又不够公平，想在两者之间找折中。',
      description: '把“按原价比例”和“按人头均摊”混在一起，用滑杆决定各占多少：越靠右越接近方案 A，越靠左越接近方案 B。分到超过本人餐费的优惠会自动转给其他人。',
      settings: {
        type: 'slider',
        key: 'blend',
        title: '混合比例',
        hint: '往左更接近按人头均摊，往右更接近按原价比例；拖动后松手生效。',
        resetLabel: '恢复 50%',
        min: 0,
        max: 100,
        step: 5,
        default: BLEND_DEFAULT,
        lowLabel: '按人头均摊',
        highLabel: '按原价比例',
        output: value => value + '% 按原价'
      },
      allocate(ctx) {
        const percent = readBlend(ctx);

        // 两端点直接走 A / B 的原始公式，保证 0% 与方案 B、100% 与方案 A 完全一致。
        if (percent <= 0) {
          const discounts = waterFill(ctx.amounts, ctx.discountCents);
          return ctx.amounts.map((amount, index) => amount - discounts[index]);
        }
        if (percent >= 100) {
          return ctx.amounts.map(amount => amount * ctx.payCents / ctx.totalCents);
        }

        const alpha = percent / 100;
        const average = ctx.totalCents / ctx.n;
        // 权重 = α×原价 + (1-α)×人均原价；这样加权分摊出来的优惠正好是 A 与 B 的线性混合。
        const weights = ctx.amounts.map(amount => alpha * amount + (1 - alpha) * average);
        const discounts = weightedWaterFill(ctx.amounts, weights, ctx.discountCents);
        return ctx.amounts.map((amount, index) => amount - discounts[index]);
      },
      describe(ctx) {
        return describeWithEarly(ctx, () => {
          const percent = readBlend(ctx);
          if (percent === 0) {
            return '当前是 0% 按原价、100% 按人头，等同于方案 B：优惠尽量平均分给每个人，超过餐费的优惠继续转给其他人。';
          }
          if (percent === 100) {
            return '当前是 100% 按原价，等同于方案 A：优惠按每人原价占比分摊，每个人享受的折扣率相同。';
          }
          return '优惠按“' + trimNum(percent, 2) + '% 按原价比例 + ' + trimNum(100 - percent, 2) + '% 按人头均分”混合分配：越靠右越接近方案 A，越靠左越接近方案 B。有人分到的优惠超过餐费时，超出部分会按其他人的混合权重继续分。';
        });
      }
    }
  ];

  /* ============================================================
   * 方案分组（只影响方案选择区的顺序和分组标题）
   * ============================================================ */

  const groups = [
    { id: 'basic', label: '常用' },
    { id: 'flexible', label: '灵活' }
  ];

  /* ============================================================
   * 示例（默认不会载入，只有点“看示例”才会用）
   * ============================================================ */

  const examples = [
    {
      id: 'dinner',
      label: '6 人聚餐（满200减100）',
      buttonLabel: '看示例：6 人聚餐',
      state: {
        couponType: 'full',
        couponValues: {
          full: { threshold: '200', reduction: '100' }
        },
        people: [
          ['小王', '20'],
          ['小李', '40'],
          ['小张', '68'],
          ['小陈', '52'],
          ['小周', '36'],
          ['小吴', '44']
        ],
        schemeId: 'proportional'
      }
    }
  ];

  window.BILL_SPLITTER_CONFIG = {
    groups: groups,
    coupons: coupons,
    schemes: schemes,
    examples: examples
  };
})();
