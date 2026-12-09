// 규칙 기반 제안 엔진. API 키가 없어도 동작하며, LLM 모드에서도 허용 상품 목록과 초안을 이 엔진이 만든다.

// 현업 제안 기준집의 제안 형태(질문·후보·계산표·할 일·연결·보류)를 PB가 고를 수 있는 유형으로 묶었다.
// 기존 다섯 유형의 id는 수집된 평가와 승인된 규칙이 쓰고 있으므로 그대로 둔다.
export const ACTIONS = {
  recommend: '상품·운용 제안',
  new_product: '신규·구조화상품 안내',
  rebalance: '포트폴리오 조정',
  compare: '선택지 비교',
  question: '고객 확인 질문',
  briefing: '정보 브리핑',
  coaching: '투자 행동 코칭',
  schedule: '일정·할 일 등록',
  referral: '전문가 연결',
  hold: '제안 보류·보호',
  alert: '내부통제 점검',
  no_action: 'No Action',
};

export const ACTION_GROUPS = [
  ['운용 제안', ['recommend', 'new_product', 'rebalance', 'compare']],
  ['정보·상담', ['question', 'briefing', 'coaching']],
  ['관리 업무', ['schedule', 'referral', 'alert']],
  ['보류', ['hold', 'no_action']],
];

export const ACTION_HINTS = {
  recommend: '운용·재투자 상품 후보를 제시',
  new_product: 'ELS·신규 상품을 조건과 함께 안내',
  rebalance: '비중 축소·매도·교체안',
  compare: '환매 vs 대출, 연장 vs 전환 등 선택지 계산표',
  question: '제안 전에 목적·일정·의향부터 확인',
  briefing: '매매 권유 없이 시장·상품 정보 전달',
  coaching: '매매 습관·심리 편향에 대한 상담 포인트',
  schedule: '리마인드·후속 연락·이벤트 등록',
  referral: '세무·헤리티지 등 전문가 연결',
  hold: '자금 일정·적합성 때문에 제안을 미루거나 상품을 뺌',
  alert: '사기 의심·KYC 만료 등 내부통제 업무',
  no_action: '이번에는 움직이지 않음',
};

export const SCORE_ITEMS = [
  { id: 'market', label: '시장 판단' },
  { id: 'client', label: '고객 판단' },
  { id: 'fit', label: '제안 적합성' },
  { id: 'product', label: '상품 선정' },
  { id: 'risk', label: '리스크·고지' },
];

export const TYPE_LABELS = { stock: '주식', etf: 'ETF', fund: '공모펀드', private: '사모펀드', bond: '채권', els: 'ELS/ELB' };
export const RISK_LABELS = { 1: '매우 높은 위험', 2: '높은 위험', 3: '다소 높은 위험', 4: '보통 위험', 5: '낮은 위험', 6: '매우 낮은 위험' };

// 평가서에서 PB가 유불리를 표시하는 자산군. 시장 시나리오의 tilts 태그와 같은 이름을 쓴다.
export const ASSET_VIEWS = {
  semi: '반도체', ai_tech: 'AI·기술주', value: '가치주', dividend: '배당주', defensive: '방어주', broad: '시장 지수', energy: '에너지',
  cash_like: '현금성', short_bond: '단기채', long_bond: '장기채', corp_bond: '회사채', gold: '금', usd: '달러 자산', els: 'ELS', private: '사모',
};

// 안건 하나를 넘어 적용할 규칙의 조건. 시나리오 데이터에서 계산하므로 시장·고객을 추가해도 자동으로 분류된다.
export const MARKET_TYPES = { high_vol: '고변동 장세', risk_off: '위험회피 국면', risk_on: '위험선호 국면', rates_up: '금리 상승기' };
export const CLIENT_TYPES = {
  senior: '만 65세 이상 고객', unprofiled: '투자성향 미진단 고객', funding_need: '12개월 내 미확보 자금 일정이 있는 고객', near_maturity: '6개월 내 만기 자금이 있는 고객',
  low_contact: '잦은 연락을 원하지 않는 고객', high_net: '금융자산 5억 원 이상 고객', aggressive: '적극·공격 투자성향 고객', conservative: '안정 투자성향 고객',
};

export function marketTypes(market) {
  const r = market.regime || {};
  const out = [];
  if (r.vol === 'high' || r.vol === 'extreme') out.push('high_vol');
  if (r.risk < 0) out.push('risk_off');
  if (r.risk > 0) out.push('risk_on');
  if (r.rates === 'up') out.push('rates_up');
  return out;
}

export function clientTypes(client) {
  const events = client.events || [];
  const out = [];
  if (client.profile?.age >= 65) out.push('senior');
  if (!client.riskGrade) out.push('unprofiled');
  else if (client.riskGrade <= 2) out.push('aggressive');
  else if (client.riskGrade >= 4) out.push('conservative');
  if (events.some((e) => e.months >= 0 && e.months <= 12 && e.funded === false)) out.push('funding_need');
  if (events.some((e) => e.type === 'maturity' && e.months >= 0 && e.months <= 6)) out.push('near_maturity');
  if (client.contactLow) out.push('low_contact');
  if ((client.totalAssets || 0) >= 50000) out.push('high_net');
  return out;
}

const THEME_LABELS = { semi: '반도체', ai_tech: 'AI·기술주', defense: '방산', ev: '전기차' };
const CONCENTRATION_THEMES = ['semi', 'ai_tech', 'defense', 'ev'];

export const PRODUCT_ALIASES = {
  '005930': ['삼성전자'], '000660': ['하이닉스'], '005380': ['현대차'], '105560': ['KB금융'], '012450': ['한화에어로'],
  '017670': ['SK텔레콤', 'SKT'], '207940': ['삼성바이오'], NVDA: ['엔비디아', 'NVIDIA'], MSFT: ['마이크로소프트', 'MS'],
  GOOGL: ['구글', '알파벳'], AMZN: ['아마존'], MU: ['마이크론'], INTC: ['인텔'], TSLA: ['테슬라'], 'BRK.B': ['버크셔'],
  JNJ: ['존슨앤존슨', 'J&J'], XOM: ['엑슨'], '069500': ['KODEX 200', '코덱스200'], '396500': ['반도체TOP10'],
  '360750': ['TIGER 미국S&P500', 'S&P500 ETF'], '133690': ['나스닥100'], '458730': ['TIGER 미국배당'], '489250': ['KODEX 미국배당'],
  '411060': ['금현물', '금 ETF', '금ETF'], '459580': ['CD금리'], '153130': ['단기채권', '단기채'], '273130': ['종합채권'],
  '148070': ['국고채10년 ETF'], '453850': ['미국30년', '미 장기채'], SCHD: ['SCHD'], SPY: ['SPY'], 'NEW-ACE-MEM': ['메모리 ETF', '채권혼합'],
  'FUND-SY-VALUE': ['밸류고배당'], 'FUND-SY-MARATHON': ['마라톤'], 'FUND-TDF2045': ['TDF'], 'BOND-KTB3': ['국고채 3년', '국고 3년'],
  'BOND-KTB10': ['국고채 10년', '국고 10년'], 'BOND-RETAIL10': ['개인투자용 국채', '개인용 국채'], 'BOND-CORP-AA': ['AA-', '우량 회사채'],
  'BOND-CORP-A': ['A급 회사채'], 'BOND-UST10': ['미국채', '미국 국채'], 'PRIV-MEZZ': ['메자닌'], 'PRIV-CREDIT': ['사모 크레딧'], 'ELB-PP': ['ELB'],
};

const GROUP_WORDS = [
  { re: /ELS/i, match: (p) => p.tags.includes('els') },
  { re: /사모/, match: (p) => p.type === 'private' },
  { re: /반도체/, match: (p) => p.tags.includes('semi') },
  { re: /장기채/, match: (p) => p.tags.includes('long_bond') },
];

export const clamp = (v, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, v));
export const round5 = (v) => Math.round(v / 5) * 5;
export const pct = (v) => `${v > 0 ? '+' : ''}${Math.round(v)}%`;
export const money = (m) => {
  if (m >= 10000) {
    const eok = m / 10000;
    return `${Number.isInteger(eok) ? eok : eok.toFixed(1)}억 원`;
  }
  return `${Math.round(m).toLocaleString('ko-KR')}만 원`;
};

export function parseAmount(text) {
  if (!text) return 0;
  const s = text.replace(/,/g, '');
  let total = 0;
  const eok = s.match(/(\d+(?:\.\d+)?)\s*억/);
  if (eok) total += Number(eok[1]) * 10000;
  const cheon = s.match(/(\d+(?:\.\d+)?)\s*천\s*만/);
  if (cheon) total += Number(cheon[1]) * 1000;
  else {
    const man = s.match(/(\d+(?:\.\d+)?)\s*만/);
    if (man) total += Number(man[1]);
  }
  return total;
}

export function productMove(product, market) {
  if (market.productMoves?.[product.id] != null) return market.productMoves[product.id];
  const vals = product.tags.map((t) => market.moves?.[t]).filter((v) => v != null);
  if (!vals.length) return 0;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

// 시장 시나리오를 반영한 보유 현황. 같은 고객이라도 시장에 따라 평가손익이 달라진다.
export function enrichHoldings(client, market, products) {
  const byId = new Map(products.map((p) => [p.id, p]));
  return client.holdings.map((h) => {
    // 상품 목록에 없는 보유(WRAP·예금 등)는 안건 데이터가 이름과 성격을 직접 준다.
    const p = byId.get(h.productId) || { id: h.productId, name: h.name || h.productId, tags: h.tags || [], type: h.type || 'etf', risk: h.risk || 3 };
    const move = productMove(p, market);
    const current = ((1 + h.baseReturn / 100) * (1 + move / 100) - 1) * 100;
    return { ...h, name: p.name, type: p.type, risk: p.risk, tags: p.tags, region: p.region, move: Math.round(move * 10) / 10, currentReturn: Math.round(current) };
  });
}

export function ruleOf(rules, type) {
  return rules.find((r) => r.rule?.type === type);
}

export function ruleMatches(when, scenario) {
  if (!when) return true;
  if (when.case && when.case !== scenario.caseId) return false;
  if (when.detector && when.detector !== scenario.detector) return false;
  if (when.market && when.market !== scenario.market?.id) return false;
  if (when.client && when.client !== scenario.client?.id) return false;
  if (when.marketType && !(scenario.market && marketTypes(scenario.market).includes(when.marketType))) return false;
  if (when.clientType && !(scenario.client && clientTypes(scenario.client).includes(when.clientType))) return false;
  return true;
}

// 안건을 직접 지정한 규칙이 유형 규칙보다 앞선다.
export const specificity = (rule) => (rule.when?.case ? 4 : 0) + (rule.when?.market ? 2 : 0) + (rule.when?.client ? 2 : 0) + (rule.when?.detector ? 1 : 0) + (rule.when?.marketType ? 1 : 0) + (rule.when?.clientType ? 1 : 0);

// 승인된 시장 판단 보정을 시나리오에 얹는다. 원본 시나리오는 그대로 두어 버전별 재현이 가능하다.
export function adjustedMarket(market, client, rules) {
  const views = rules.filter((r) => r.rule?.type === 'marketView' && ruleMatches(r.rule.when, { market, client }));
  if (!views.length) return market;
  const tilts = { ...market.tilts };
  for (const r of views) for (const [tag, v] of Object.entries(r.rule.tilts || {})) tilts[tag] = clamp((tilts[tag] || 0) + v, -2, 2);
  const aiView = market.aiView && { ...market.aiView, points: [...(market.aiView.points || []), ...views.map((r) => r.text)] };
  return { ...market, tilts, aiView };
}

export function analyzeClient(client, market, products, rules) {
  const holdings = enrichHoldings(client, market, products);
  const concRule = ruleOf(rules, 'concentration')?.rule;
  const fenceRule = ruleOf(rules, 'ringFence')?.rule;
  const reasons = [];
  let need = 0;

  const equityLike = holdings.filter((h) => ['stock', 'etf', 'fund'].includes(h.type) && !h.tags.includes('broad') && !h.tags.includes('cash_like') && !h.tags.includes('long_bond') && !h.tags.includes('corp_bond') && !h.tags.includes('gold'));
  const top = [...equityLike].sort((a, b) => b.weight - a.weight)[0];
  const concentrated = [];
  if (concRule && top && top.weight > concRule.single) {
    concentrated.push(top);
    reasons.push(`${top.name} 단일 비중 ${top.weight}%`);
    need += 30;
  }
  let themeHit = null;
  if (concRule) {
    for (const tag of CONCENTRATION_THEMES) {
      const share = holdings.filter((h) => h.tags.includes(tag)).reduce((s, h) => s + h.weight, 0);
      if (share > concRule.theme && (!themeHit || share > themeHit.share)) themeHit = { tag, label: THEME_LABELS[tag], share };
    }
  }
  if (themeHit) {
    reasons.push(`${themeHit.label} 테마 비중 ${themeHit.share}%`);
    need += 15;
  }

  const total = client.totalAssets || 0;
  const cashWeight = holdings.filter((h) => h.tags.includes('cash_like')).reduce((s, h) => s + h.weight, 0);
  const cash = (total * cashWeight) / 100;

  const future = (client.events || []).filter((e) => e.months != null && e.months >= 0 && e.type !== 'past');
  let fenceGap = 0;
  let fenceEvent = null;
  if (fenceRule && total) {
    for (const e of future) {
      if (e.months <= fenceRule.months && e.funded === false) {
        const gap = parseAmount(e.amount) - cash;
        if (gap > 0 && gap > fenceGap) {
          fenceGap = gap;
          fenceEvent = e;
        }
      }
    }
  }
  if (fenceEvent) {
    reasons.push(`${fenceEvent.when} ${fenceEvent.title} ${fenceEvent.amount}, 현금성 자산으로 ${money(fenceGap)} 부족`);
    need += 30;
  }

  const maturity = future.find((e) => e.type === 'maturity' && e.months <= 3);
  if (maturity) {
    reasons.push(`${maturity.when} ${maturity.title} ${maturity.amount}`);
    need += 30;
  }
  const others = future.filter((e) => e !== maturity && e !== fenceEvent && e.months <= 12);
  if (others.length) need += 5 + (others.some((e) => e.funded === false) ? 5 : 0);
  const planned = others.filter((e) => e.months <= 6 && ['maturity', 'gift'].includes(e.type));
  if (planned.length) {
    reasons.push(`다가오는 자금 일정: ${planned.map((e) => `${e.when} ${e.title}`).join(', ')}`);
    need += 25;
  }

  const losers = holdings.filter((h) => h.currentReturn <= -20);
  if (losers.length) {
    reasons.push(`평가손실 큰 보유: ${losers.map((h) => `${h.name} ${pct(h.currentReturn)}`).join(', ')}`);
    need += 15;
  }
  if ((client.interests || []).length) need += 8;
  const vol = market.regime?.vol;
  if (vol === 'extreme') {
    need += 25;
    reasons.push('시장 변동성이 극단적이어서 고객 안심 연락이 필요');
  } else if (vol === 'high') need += 8;
  if (client.contactLow) {
    need -= 15;
    reasons.push('고객이 잦은 연락을 원하지 않음');
  }

  const elsWeight = holdings.filter((h) => h.tags.includes('els')).reduce((s, h) => s + h.weight, 0);
  return { holdings, need: clamp(need), reasons, concentrated, themeHit, fenceGap, fenceEvent, maturity, losers, cashWeight, cash, total, elsWeight };
}

function decideAction(ctx) {
  const { client, overrides, rules, scenario, analysis, traits } = ctx;
  const notes = [];
  const needsProfile = !client.riskGrade && ruleOf(rules, 'requireProfile');
  if (needsProfile) {
    if (overrides.forceAction && !['briefing', 'no_action'].includes(overrides.forceAction)) notes.push('blocked_by_profile');
    return { action: overrides.forceAction === 'no_action' ? 'no_action' : 'briefing', notes, cite: needsProfile };
  }
  if (overrides.forceAction) return { action: overrides.forceAction, notes };
  const pref = rules.filter((r) => r.rule?.type === 'actionPreference' && ruleMatches(r.rule.when, scenario)).sort((a, b) => specificity(b.rule) - specificity(a.rule))[0];
  if (pref) return { action: pref.rule.action, notes, cite: pref };

  if (analysis.fenceEvent || analysis.concentrated.length) return { action: 'rebalance', notes };
  if (analysis.maturity) {
    const wantsEls = (client.prefs?.els || 0) > 0.5 && (ctx.market.tilts?.els ?? 0) > -1;
    return { action: wantsEls ? 'new_product' : 'recommend', notes };
  }
  const drive = analysis.need + (traits.activity - 50) * 0.5;
  if (drive < 22) return { action: 'no_action', notes };
  if (drive < 45) return { action: 'briefing', notes };
  return { action: 'recommend', notes };
}

function interestBonus(product, client) {
  const hay = (client.interests || []).join(' ');
  const names = [product.name, ...(PRODUCT_ALIASES[product.id] || [])];
  return names.some((n) => hay.includes(n)) ? 1 : 0;
}

function scoreProduct(p, ctx) {
  const { market, client, traits, rules, scenario } = ctx;
  let score = 0;
  for (const t of p.tags) {
    score += market.tilts?.[t] || 0;
    score += client.prefs?.[t] || 0;
  }
  score += interestBonus(p, client);
  score += (((traits.boldness - 50) / 25) * (6 - p.risk)) / 3;
  for (const r of rules) {
    if (r.rule?.type === 'productPrefer' && ruleMatches(r.rule.when, scenario) && (r.rule.productId === p.id || p.tags.includes(r.rule.tag))) score += 1.5;
  }
  return score;
}

// 가이드라인을 통과한 상품만 남긴다. 위반 사유는 PB 대화 응답에 쓰기 위해 함께 돌려준다.
export function allowedProducts(ctx) {
  const { client, products, overrides, rules, scenario } = ctx;
  const held = new Set(client.holdings.map((h) => h.productId));
  const riskCap = ruleOf(rules, 'riskCap');
  const privateRule = ruleOf(rules, 'privateQualified');
  const horizon = client.horizonMonths ?? 0;
  return products.filter((p) => {
    if (overrides.removed?.includes(p.id)) return false;
    if (rules.some((r) => r.rule?.type === 'productBan' && ruleMatches(r.rule.when, scenario) && (r.rule.productId === p.id || p.tags.includes(r.rule.tag)))) return false;
    if (riskCap && client.riskGrade && p.risk < client.riskGrade) return false;
    if (privateRule && p.type === 'private' && !client.qualified) return false;
    if (overrides.added?.includes(p.id)) return true;
    if (held.has(p.id)) return false;
    if ((client.prefs?.[p.tags[0]] ?? 0) <= -1) return false;
    if (p.minHorizon > horizon) return false;
    return true;
  });
}

function blockedReason(p, ctx) {
  const { client, rules } = ctx;
  const cap = ruleOf(rules, 'riskCap');
  if (cap && client.riskGrade && p.risk < client.riskGrade) return `${cap.id}: 고객 등급(${client.riskLabel})보다 위험한 상품이라 넣을 수 없습니다`;
  const priv = ruleOf(rules, 'privateQualified');
  if (priv && p.type === 'private' && !client.qualified) return `${priv.id}: 전문투자자 요건이 확인되지 않은 고객입니다`;
  return null;
}

export function pickProducts(ctx, n, filter = () => true) {
  const pool = allowedProducts(ctx).filter(filter);
  const ranked = pool
    .map((p) => ({ p, s: scoreProduct(p, ctx) }))
    .sort((a, b) => b.s - a.s || a.p.id.localeCompare(b.p.id))
    .map((x) => x.p);
  // 같은 성격의 상품(운용사만 다른 ETF 등)이 나란히 추천되지 않게 태그 조합이 같으면 건너뛴다.
  const seen = new Set();
  const picks = [];
  for (const p of ranked) {
    const sig = [...p.tags].sort().join('|');
    if (seen.has(sig)) continue;
    seen.add(sig);
    picks.push(p);
    if (picks.length >= n) break;
  }
  return picks;
}

export const notEls = (p) => !p.tags.includes('els') && !p.tags.includes('els_pp');

export function reasonFor(p, ctx) {
  const { market, client } = ctx;
  const bits = [];
  const posTags = p.tags.filter((t) => (market.tilts?.[t] || 0) >= 0.5);
  if (posTags.length) bits.push('현재 시장 판단과 방향이 맞음');
  if (interestBonus(p, client)) bits.push('고객이 직접 관심을 보인 상품');
  if (p.tags.some((t) => (client.prefs?.[t] || 0) > 0)) bits.push('고객 투자성향과 맞음');
  if (p.risk >= 5) bits.push('원금 변동이 작음');
  if (!bits.length) bits.push(p.desc);
  return `${p.desc}. ${bits.join(', ')}.`;
}

export function toItem(p, side, weightText, why) {
  return { productId: p.id, name: p.name, type: p.type, typeLabel: TYPE_LABELS[p.type], risk: p.risk, riskLabel: RISK_LABELS[p.risk], side, weightText, why };
}

function splitWeights(n, boldness) {
  if (n <= 0) return [];
  if (n === 1) return [100];
  const lead = round5(40 + ((boldness - 50) / 50) * 20);
  const rest = 100 - lead;
  const each = round5(rest / (n - 1));
  const out = [lead];
  for (let i = 1; i < n; i++) out.push(i === n - 1 ? 100 - lead - each * (n - 2) : each);
  return out;
}

function buildItems(action, ctx, citeOut) {
  const { client, analysis, traits, overrides, products } = ctx;
  const items = [];
  const byId = new Map(products.map((p) => [p.id, p]));
  const forced = (overrides.added || []).map((id) => byId.get(id)).filter(Boolean).filter((p) => !blockedReason(p, ctx));
  const count = traits.activity >= 65 ? 3 : traits.activity <= 35 ? 1 : 2;

  if (action === 'no_action') return items;

  if (action === 'briefing') {
    if (!client.riskGrade) return items;
    const picks = pickProducts(ctx, 2, notEls);
    for (const p of picks) items.push(toItem(p, 'inform', '정보 제공', reasonFor(p, ctx)));
    for (const p of forced) if (!items.some((i) => i.productId === p.id)) items.push(toItem(p, 'inform', '정보 제공', 'PB 요청으로 포함'));
    return items;
  }

  if (action === 'rebalance') {
    const cap = ruleOf(ctx.rules, 'concentration')?.rule?.single ?? 35;
    const gapPct = analysis.total ? (analysis.fenceGap / analysis.total) * 100 : 0;
    const cut = traits.boldness >= 65 ? 0 : traits.boldness <= 35 ? 10 : 5;
    const sellable = analysis.holdings
      .filter((h) => h.tags.some((t) => CONCENTRATION_THEMES.includes(t)) || analysis.concentrated.includes(h))
      .sort((a, b) => b.weight - a.weight);
    let toFree = gapPct;
    const excess = analysis.concentrated.reduce((s, h) => s + Math.max(0, h.weight - (cap - cut)), 0);
    toFree = Math.max(toFree, excess);
    // 자금 확보가 필요하면 테마 보유분에서 비례로 줄이고, 집중도만 문제면 해당 종목만 줄인다.
    const targets = gapPct > 0 ? sellable : analysis.concentrated;
    const base = targets.reduce((s, h) => s + h.weight, 0) || 1;
    for (const h of targets) {
      const sell = gapPct > 0 ? (toFree * h.weight) / base : h.weight - (cap - cut);
      const target = Math.max(0, round5(h.weight - sell));
      if (target >= h.weight) continue;
      const p = byId.get(h.productId);
      if (p) items.push(toItem(p, 'reduce', `비중 ${h.weight}% → ${target}%`, `${analysis.fenceEvent ? `${analysis.fenceEvent.title} 자금 확보와 ` : ''}집중도 완화. 현재 평가손익 ${pct(h.currentReturn)}. ${traits.activity >= 60 ? '이번 달부터' : '일정에 맞춰'} 분할 실행.`));
    }
    if (analysis.fenceEvent) {
      citeOut.add('ringFence');
      const cashP = pickProducts(ctx, 1, (p) => p.risk >= 5 && p.minHorizon <= analysis.fenceEvent.months && notEls(p));
      for (const p of cashP) items.push(toItem(p, 'buy', `${money(analysis.fenceGap)} 수준`, `${analysis.fenceEvent.when} 쓸 자금이라 원금 변동이 작은 상품으로 먼저 확보합니다.`));
    }
    const div = pickProducts(ctx, Math.max(1, count - 1), (p) => notEls(p) && !p.tags.some((t) => CONCENTRATION_THEMES.includes(t)) && !items.some((i) => i.productId === p.id));
    const leftover = Math.max(5, round5(toFree - gapPct));
    for (const p of div) items.push(toItem(p, 'buy', `매도 자금 중 자산의 약 ${Math.max(5, round5(leftover / div.length))}%`, reasonFor(p, ctx)));
    citeOut.add('concentration');
    for (const p of forced) if (!items.some((i) => i.productId === p.id)) items.push(toItem(p, 'buy', '비중은 상담 후 결정', 'PB 요청으로 포함'));
    return items;
  }

  if (action === 'new_product') {
    const elderRule = ruleOf(ctx.rules, 'elderCare')?.rule;
    const elder = elderRule && client.profile?.age >= elderRule.age;
    const elsCap = ruleOf(ctx.rules, 'elsCap')?.rule?.pct;
    const allowed = pickProducts(ctx, 1, (p) => p.tags.includes('els'));
    const matAmt = parseAmount(analysis.maturity?.amount);
    let room = null;
    if (elsCap && analysis.total) {
      const after = Math.max(0, analysis.elsWeight - (matAmt / analysis.total) * 100);
      room = Math.max(0, (analysis.total * (elsCap - after)) / 100);
      citeOut.add('elsCap');
    }
    for (const p of allowed) {
      const limit = room != null ? `${money(room)} 이내` : '상담 후 결정';
      items.push(toItem(p, 'inform', limit, `고객이 관심을 보인 구조입니다. 회차별 조건과 낙인 수준은 청약 시점 설명서로 확인합니다.`));
    }
    if (elder) citeOut.add('elderCare');
    const alts = pickProducts(ctx, elder ? 2 : 1, (p) => !p.tags.includes('els') && p.risk >= 4);
    for (const p of alts) items.push(toItem(p, 'inform', '대안 비교', `ELS와 비교해 설명할 대안입니다. ${p.desc}.`));
    for (const p of forced) if (!items.some((i) => i.productId === p.id)) items.push(toItem(p, 'inform', '상담 후 결정', 'PB 요청으로 포함'));
    return items;
  }

  // recommend
  const picks = pickProducts(ctx, count, notEls);
  const list = [...forced, ...picks.filter((p) => !forced.includes(p))].slice(0, Math.max(count, forced.length));
  const weights = splitWeights(list.length, traits.boldness);
  const matTitle = analysis.maturity ? (/(?:자금|잔금)$/.test(analysis.maturity.title) ? analysis.maturity.title : `${analysis.maturity.title} 자금`) : '';
  const base = analysis.maturity ? `${matTitle}의` : analysis.cashWeight ? '현금성 비중의' : '신규 투자 가능액의';
  const size = traits.boldness >= 65 ? 1 : traits.boldness <= 35 ? 0.5 : 0.75;
  list.forEach((p, i) => items.push(toItem(p, 'buy', `${base} 약 ${Math.max(5, round5(weights[i] * size))}%`, reasonFor(p, ctx))));
  return items;
}

function clientRead(ctx) {
  const { client, analysis } = ctx;
  const points = [...analysis.reasons];
  if (client.riskExpired) points.push(`투자성향 진단(${client.riskLabel})이 오래되어 재진단이 필요합니다`);
  if (client.expectation) points.push(`기대 수준: ${client.expectation}`);
  const hurt = analysis.holdings.filter((h) => h.currentReturn >= 50).map((h) => h.name);
  if (hurt.length) points.push(`평가이익이 큰 보유 종목: ${hurt.join(', ')}`);
  let summary;
  if (!client.riskGrade) summary = `${client.familiarityLabel} 고객이라 아는 정보가 적습니다. 제가 판단하기보다 먼저 파악해야 할 것이 많습니다.`;
  else if (analysis.reasons.length) summary = `${client.tagline}. 지금 가장 먼저 다룰 부분은 ${analysis.reasons[0]}입니다.`;
  else summary = `${client.tagline}. 지금 당장 움직여야 할 사유는 뚜렷하지 않습니다.`;
  return { summary, points, unknowns: client.unknowns || [] };
}

export function buildRisks(items, ctx) {
  const { client, analysis } = ctx;
  const risks = new Set();
  const elder = ruleOf(ctx.rules, 'elderCare')?.rule;
  for (const i of items) {
    const p = ctx.products.find((x) => x.id === i.productId);
    if (!p || i.side === 'reduce') continue;
    if (p.tags.includes('els')) {
      risks.add('ELS는 예금자보호 대상이 아니며 조건 미충족 시 원금 전액까지 손실이 가능합니다. 발행사 신용위험도 있습니다.');
      if (elder && client.profile?.age >= elder.age) risks.add('고령 투자자 절차: 판매 과정 녹취와 숙려 기간을 안내하고, 숙려 후 의사를 다시 확인합니다.');
    }
    if (p.tags.includes('els_pp')) risks.add('ELB는 만기까지 보유할 때만 원금이 지급되며 발행사 신용위험이 남습니다.');
    if (p.type === 'private') risks.add('사모펀드는 환매가 제한되며 원금 손실이 가능합니다. 환매 조건을 먼저 설명합니다.');
    if (p.region === 'US') risks.add('해외자산은 환율 변동이 수익률에 영향을 줍니다.');
    if (p.type === 'bond') risks.add('채권은 중도 매도 시 금리에 따라 가격이 변하며 발행자 신용위험이 있습니다.');
    if (p.tags.includes('new_listing')) risks.add('신규 상장 상품은 운용 실적이 없고 초기 호가 스프레드가 넓을 수 있습니다.');
    if (p.type === 'stock') risks.add('개별 종목은 실적과 수급에 따라 단기간 큰 폭으로 하락할 수 있습니다.');
  }
  const usLoss = analysis.holdings.filter((h) => h.region === 'US' && h.type === 'stock' && h.currentReturn < 0);
  if (usLoss.length && items.some((i) => i.side === 'reduce')) risks.add('해외주식 실현 손실은 같은 해 해외주식 양도차익과 통산할 수 있으니 세무 영향을 함께 확인합니다.');
  if (items.length) risks.add('제시한 비중과 전망은 가정에 따른 것으로 수익을 보장하지 않습니다.');
  return [...risks];
}

function nextStep(action, ctx) {
  const { client, traits } = ctx;
  const when = traits.activity >= 65 ? '이번 주 안에 먼저 연락' : traits.activity <= 35 ? '다음 정기 상담 때' : '다음 주 중에';
  const list = [];
  if (!client.riskGrade) list.push('투자성향 진단과 자금 용도 확인');
  else if (client.riskExpired) list.push('제안 전 투자성향 재진단');
  if (action === 'no_action') list.push('한 달 뒤 또는 고객 이벤트 시점에 재점검');
  else list.push(`${when} 상담 진행`);
  return list.join(' → ');
}

function headlineFor(action, ctx) {
  const { client, analysis } = ctx;
  if (action === 'no_action') return '이번에는 움직이지 않고 지켜보겠습니다';
  if (action === 'briefing') return client.riskGrade ? '매매 권유 없이 시장 상황을 설명하겠습니다' : '상품보다 고객을 먼저 파악하겠습니다';
  if (action === 'rebalance') {
    if (analysis.fenceEvent) {
      const ft = analysis.fenceEvent.title || '';
      return `${/(?:자금|잔금)$/.test(ft) ? ft : `${ft} 자금`}부터 안전하게 옮기겠습니다`;
    }
    if (analysis.concentrated[0]) return `${analysis.concentrated[0].name} 집중을 줄이겠습니다`;
    return '포트폴리오 비중을 다시 맞추겠습니다';
  }
  if (action === 'new_product') return analysis.maturity ? `${analysis.maturity.title}의 일부에만 구조화상품을 안내하겠습니다` : '신규 구조화상품을 안내하겠습니다';
  return analysis.maturity ? `${/(?:자금|잔금)$/.test(analysis.maturity.title) ? analysis.maturity.title : `${analysis.maturity.title} 자금`}의 운용처를 제안하겠습니다` : '지금 시장에 맞는 상품을 제안하겠습니다';
}

function rationaleFor(action, ctx) {
  const { market, analysis, client } = ctx;
  const out = [];
  if (action === 'no_action') {
    out.push(analysis.reasons.length ? `챙길 점은 있지만(${analysis.reasons[0]}) 지금 거래를 권할 만큼 시급하지 않습니다.` : '보유 구성과 자금 계획에 지금 바꿀 사유가 없습니다.');
    out.push('시장 변동만으로 거래를 권하면 회전매매가 될 수 있습니다.');
  } else if (action === 'briefing') {
    if (!client.riskGrade) out.push('진단 전에는 상품을 권유하지 않고, 시장 상황과 상품 유형의 차이만 설명합니다.');
    else out.push('고객이 궁금해할 시장 변화가 있어 설명은 필요하지만, 매매를 권할 근거는 충분하지 않습니다.');
  } else if (action === 'rebalance') {
    if (analysis.fenceEvent) out.push(`${analysis.fenceEvent.title}은 시점이 정해진 자금이라 시장 전망과 분리해 다룹니다.`);
    if (analysis.concentrated[0]) out.push(`${analysis.concentrated[0].name} 하나의 변동이 전체 자산을 좌우합니다.`);
    if (analysis.themeHit) out.push(`${analysis.themeHit.label} 테마 비중이 ${analysis.themeHit.share}%로 높습니다.`);
    if (analysis.losers.length) out.push(`${analysis.losers.map((h) => h.name).join(', ')}은 매입가 회복 여부가 아니라 지금 다시 살 만한지를 기준으로 고객과 판단합니다.`);
  } else if (action === 'new_product') {
    out.push('고객이 먼저 관심을 보였고 상환 자금의 재투자 시점이라 안내 자체는 적절합니다.');
    out.push('다만 한도와 손실 구조를 먼저 설명하고 대안과 비교합니다.');
  } else {
    out.push(analysis.maturity ? '만기 자금이 곧 들어오므로 운용 계획이 필요합니다.' : `현재 시장 판단(${market.name})에 맞는 분산 기회가 있습니다.`);
  }
  return out;
}

function scriptFor(action, ctx, items) {
  const { client, market, analysis } = ctx;
  const name = client.name.replace('○○', '') + ' 고객님';
  const lead = items.filter((i) => i.side !== 'reduce').map((i) => i.name)[0];
  if (action === 'no_action') return `(먼저 연락하지 않습니다. 고객이 문의하면) ${name}, 최근 시장 변동이 컸지만 고객님 계획을 바꿀 사유는 아직 없습니다. 다음 점검 때 다시 말씀드리겠습니다.`;
  if (action === 'briefing') {
    if (!client.riskGrade) return `${name}, 예금 만기까지 시간이 있으니 서두르지 않으셔도 됩니다. 자금을 언제 쓰실 계획인지, 어느 정도 변동까지 괜찮으신지 먼저 여쭤보겠습니다.`;
    return `${name}, 최근 시장이 크게 움직여 현황을 말씀드리려 연락드렸습니다. 지금 매매를 권해 드리려는 것은 아니고, 보유 자산에 어떤 영향이 있는지 설명드리겠습니다.`;
  }
  if (action === 'rebalance') {
    if (analysis.fenceEvent) return `${name}, ${analysis.fenceEvent.title} 시점이 ${analysis.fenceEvent.when}입니다. 시장이 더 오를 수도 있지만, 이 자금은 수익보다 확실성이 중요해 나눠서 옮기는 방안을 말씀드립니다.`;
    return `${name}, 수익이나 손실을 떠나 한 종목이 자산을 좌우하는 상황을 먼저 말씀드리고 싶습니다. 비중을 일부 나누는 방안을 함께 보시겠어요?`;
  }
  if (action === 'new_product') return `${name}, 상환 자금 재투자를 문의하셨는데요. 예전과 같은 구조라도 손실 가능성이 있어, 한도와 조건을 설명드리고 ${lead && items[1] ? items[1].name : '다른 대안'}과 비교해 보시도록 준비했습니다.`;
  return `${name}, ${analysis.maturity ? analysis.maturity.title + ' 자금 운용을 ' : '현재 시장 상황에 맞춘 운용을 '}준비했습니다. ${lead ? lead + ' 중심으로 ' : ''}기대효과와 손실 가능성을 함께 설명드리겠습니다.`;
}

export function buildProposal({ market: rawMarket, client, products, rules = [], traits = { activity: 50, boldness: 50 }, overrides = {} }) {
  const market = adjustedMarket(rawMarket, client, rules);
  const scenario = { market, client };
  const applied = rules.filter((r) => ['traitShift', 'marketView'].includes(r.rule?.type) && ruleMatches(r.rule.when, scenario));
  const finalTraits = {
    activity: clamp(traits.activity + (overrides.activityDelta || 0) + applied.reduce((s, r) => s + (r.rule.activity || 0), 0)),
    boldness: clamp(traits.boldness + (overrides.boldnessDelta || 0) + applied.reduce((s, r) => s + (r.rule.boldness || 0), 0)),
  };
  const analysis = analyzeClient(client, market, products, rules);
  const ctx = { market, client, products, rules, traits: finalTraits, overrides, scenario, analysis };
  const decision = decideAction(ctx);
  const citeTypes = new Set();
  const items = buildItems(decision.action, ctx, citeTypes);
  const citations = [];
  const cite = (r) => {
    if (r && !citations.some((c) => c.id === r.id)) citations.push({ id: r.id, layer: r.layer || 'company', text: r.text });
  };
  cite(decision.cite);
  for (const t of citeTypes) cite(ruleOf(rules, t));
  if (decision.action === 'no_action') cite(ruleOf(rules, 'respectNoAction'));
  if (client.riskExpired) cite(ruleOf(rules, 'requireFreshProfile'));
  if (items.some((i) => i.side !== 'reduce' && ctx.products.find((p) => p.id === i.productId)?.risk <= 3)) cite(ruleOf(rules, 'riskCap'));
  for (const r of applied) cite(r);
  for (const r of rules) {
    if (r.rule?.type === 'productBan' && ruleMatches(r.rule.when, scenario)) cite(r);
    if (r.rule?.type === 'productPrefer' && ruleMatches(r.rule.when, scenario) && items.some((i) => i.productId === r.rule.productId || products.find((p) => p.id === i.productId)?.tags.includes(r.rule.tag))) cite(r);
    if (r.rule?.type === 'traitBias' && r.layer === 'pb') cite(r);
  }
  return {
    action: decision.action,
    actionLabel: ACTIONS[decision.action],
    headline: headlineFor(decision.action, ctx),
    marketRead: market.aiView,
    clientRead: clientRead(ctx),
    rationale: rationaleFor(decision.action, ctx),
    items,
    risks: buildRisks(items, ctx),
    script: scriptFor(decision.action, ctx, items),
    nextStep: nextStep(decision.action, ctx),
    citations,
    traits: finalTraits,
    need: analysis.need,
    notes: decision.notes,
    source: 'rule',
  };
}

// ---------- PB 피드백 해석 ----------

const POS = /좋|맞|적절|동의|훌륭|정확|괜찮|잘 ?했|합리|타당|공감/;
const NEG = /틀|아니|아닌|부적절|과하|과도|부족|놓쳤|빠졌|아쉽|별로|문제|위험해|성급|무리|이상해|안 맞|않/;
const ITEM_WORDS = {
  market: /시장|금리|환율|유가|지수|증시|판단|전망|국면|FOMC|연준|한은/,
  client: /고객|연령|나이|성향|니즈|상황|가족|고령|자금 계획/,
  fit: /제안|영업|타이밍|시점|활동|접근|연락|액션|상담/,
  product: /종목|상품|ETF|ELS|펀드|채권|포트폴리오|비중|추천/,
  risk: /고지|리스크|위험|설명|적합성|녹취|숙려|컴플|민원|규정|손실/,
};

export function interpretFeedback(text, products) {
  const out = { activityDelta: 0, boldnessDelta: 0, forceAction: null, removed: [], added: [], scoreDeltas: {}, tags: [] };
  const clauses = text.split(/[.!?\n]+|(?:지만|는데|으나)\s*|(?<=빼고|제외하고|말고)\s+/).map((s) => s.trim()).filter(Boolean);
  for (const c of clauses) {
    const removing = /빼|제외|말고|지우|없애|넣지|안 ?맞|부적합|권하지|추천하지|하지 ?마|안 ?돼|안 ?됩/.test(c);
    const adding = !removing && /넣|추가|담|권해|권하|추천해|포함|편입/.test(c);

    // 적극성: "너무 적극적", "덜 적극"은 낮추는 뜻으로 해석
    if (/(너무|과하게|지나치게|덜)\s*적극|적극.{0,4}(않|말|자제)|연락.{0,4}(자제|줄|말)|소극적으로|기다리|지켜보/.test(c)) out.activityDelta -= 10;
    else if (/더\s*적극|적극적으로|먼저 연락|선제적|자주 연락|소극적이|너무 소극|너무 수동/.test(c)) out.activityDelta += 10;

    // 과감성
    if (/(너무|지나치게)\s*(공격|과감)|보수적으로|보수적인|더 안전|안전하게|위험을 줄|비중을 줄|신중|방어적/.test(c)) out.boldnessDelta -= 10;
    else if (/(너무|지나치게)\s*(보수|안전|소심)|더 공격|공격적으로|과감하게|더 과감|비중을 늘|비중 확대/.test(c)) out.boldnessDelta += 10;

    // 활동 유형
    if (/no ?action|노 ?액션|아무것도|가만히|하지 말자|움직이지/i.test(c) && !/아니|않/.test(c)) out.forceAction = 'no_action';
    else if (/보류|미루|나중에 제안|제안하지 말/.test(c) && !/아니|않/.test(c)) out.forceAction = 'hold';
    else if (/(먼저|우선).{0,8}(물어|여쭤|확인)|질문부터|확인부터|파악부터/.test(c) && !removing) out.forceAction = 'question';
    else if (/비교표|비교해|선택지/.test(c) && !removing) out.forceAction = 'compare';
    else if (/세무사|세무 ?전문가|헤리티지|전문가.{0,4}연결/.test(c) && !removing) out.forceAction = 'referral';
    else if (/리마인드|일정.{0,4}등록|할 ?일로|알림만/.test(c) && !removing) out.forceAction = 'schedule';
    else if (/코칭|습관|심리.{0,4}(다뤄|짚)/.test(c) && !removing) out.forceAction = 'coaching';
    else if (/사기|보이스피싱|리딩방|소비자보호/.test(c) && !removing) out.forceAction = 'alert';
    else if (/브리핑|설명만|안내만|시황 설명/.test(c) && !removing) out.forceAction = 'briefing';
    else if (/리밸런싱|비중 조정|교체 매매|갈아타/.test(c) && !removing) out.forceAction = 'rebalance';
    else if (/(ELS|ELB|신규 ?상품).{0,8}(안내|제안|소개)/i.test(c) && !removing) out.forceAction = 'new_product';
    else if (/(매수|상품|종목).{0,4}(추천|제안)(이|을|해|하|으로)/.test(c) && !removing) out.forceAction = 'recommend';

    // 상품 언급
    if (removing || adding) {
      for (const p of products) {
        const names = [p.name, ...(PRODUCT_ALIASES[p.id] || [])];
        if (names.some((n) => c.includes(n))) (removing ? out.removed : out.added).push(p.id);
      }
      if (removing) for (const g of GROUP_WORDS) if (g.re.test(c)) out.removed.push(...products.filter(g.match).map((p) => p.id));
    }

    // 평가 항목별 점수
    const pos = POS.test(c);
    const neg = NEG.test(c);
    if (pos !== neg) {
      let hit = false;
      for (const [item, re] of Object.entries(ITEM_WORDS)) {
        if (re.test(c)) {
          out.scoreDeltas[item] = (out.scoreDeltas[item] || 0) + (pos ? 10 : -10);
          hit = true;
        }
      }
      if (!hit) out.scoreDeltas.fit = (out.scoreDeltas.fit || 0) + (pos ? 10 : -10);
    }
  }
  out.removed = [...new Set(out.removed)];
  out.added = [...new Set(out.added)].filter((id) => !out.removed.includes(id));
  if (out.removed.length && out.removed.length === products.filter((p) => p.tags.includes('els')).length && out.removed.every((id) => products.find((p) => p.id === id).tags.includes('els')) && out.forceAction === 'new_product') out.forceAction = null;
  return out;
}

export function mergeOverrides(cur, interp) {
  const removed = new Set([...(cur.removed || []), ...(interp.removed || [])]);
  for (const id of interp.added || []) removed.delete(id);
  const added = new Set([...(cur.added || []), ...(interp.added || [])]);
  for (const id of interp.removed || []) added.delete(id);
  const patches = [...(cur.patches || []), ...(interp.patches || [])].slice(-24);
  return {
    activityDelta: clamp((cur.activityDelta || 0) + (interp.activityDelta || 0), -40, 40),
    boldnessDelta: clamp((cur.boldnessDelta || 0) + (interp.boldnessDelta || 0), -40, 40),
    forceAction: interp.forceAction || cur.forceAction || null,
    removed: [...removed],
    added: [...added],
    ...(patches.length ? { patches } : {}),
  };
}

export function changed(interp) {
  return !!(interp.activityDelta || interp.boldnessDelta || interp.forceAction || interp.removed?.length || interp.added?.length || interp.patches?.length);
}

export function composeReply(interp, before, after, products, ctx = {}) {
  const parts = [];
  const nameOf = (id) => products.find((p) => p.id === id)?.name || id;
  if (interp.activityDelta) parts.push(interp.activityDelta > 0 ? '조금 더 적극적으로 움직여 보겠습니다' : '연락과 활동의 강도를 낮추겠습니다');
  if (interp.boldnessDelta) parts.push(interp.boldnessDelta > 0 ? '투자 비중을 더 과감하게 잡아 보겠습니다' : '위험을 줄이는 쪽으로 다시 잡겠습니다');
  if (interp.removed.length) parts.push(`${interp.removed.slice(0, 3).map(nameOf).join(', ')}${interp.removed.length > 3 ? ' 등' : ''}은 제안에서 빼겠습니다`);
  if (interp.added.length) parts.push(`${interp.added.map(nameOf).join(', ')}을 검토에 넣겠습니다`);
  const lines = [];
  if (parts.length) lines.push(`네, ${parts.join('. ')}.`);
  if (after.notes?.includes('blocked_by_profile')) lines.push('다만 G-01에 따라 진단 전에는 상품을 권유할 수 없어 브리핑으로 유지했습니다. 의견은 그대로 기록해 두겠습니다.');
  const blocked = (ctx.blocked || []).filter(Boolean);
  if (blocked.length) lines.push(`다음 요청은 가이드라인 때문에 반영하지 못했습니다. ${blocked.join(' / ')}`);
  if (before.action !== after.action) lines.push(`활동 유형을 '${before.actionLabel}'에서 '${after.actionLabel}'(으)로 바꿨습니다.`);
  else if (changed(interp)) {
    const same = JSON.stringify(before.items) === JSON.stringify(after.items);
    lines.push(same ? `이번 조정만으로는 제안 내용이 달라지지 않았습니다. 활동 유형은 '${after.actionLabel}' 그대로입니다.` : `수정한 제안서를 올렸습니다. 활동 유형은 '${after.actionLabel}' 그대로입니다.`);
  }
  const up = Object.entries(interp.scoreDeltas).filter(([, v]) => v > 0).map(([k]) => SCORE_ITEMS.find((s) => s.id === k).label);
  const down = Object.entries(interp.scoreDeltas).filter(([, v]) => v < 0).map(([k]) => SCORE_ITEMS.find((s) => s.id === k).label);
  if (down.length) lines.push(`${down.join(', ')} 쪽이 부족했군요. 어떤 근거로 보시는지 조금 더 알려 주시면 가이드라인 자료로 남기겠습니다.`);
  else if (up.length) lines.push(`${up.join(', ')}은 잘 봤다고 기록하겠습니다. 감사합니다!`);
  if (!lines.length) lines.push('말씀을 기록했습니다. 제가 알아들을 수 있는 수정 지시는 없어서 제안서는 그대로 두었습니다. 활동 유형, 적극성, 빼거나 넣을 상품을 말씀해 주시면 바로 고쳐 보겠습니다.');
  return lines.join(' ');
}

export { blockedReason };

export function blockedAdds(interp, ctx) {
  const { products } = ctx;
  return interp.added.map((id) => {
    const p = products.find((x) => x.id === id);
    const why = p && blockedReason(p, ctx);
    return why ? `${p.name} (${why})` : null;
  });
}

export function expressionFor(interp) {
  const sum = Object.values(interp.scoreDeltas).reduce((a, b) => a + b, 0);
  if (sum > 0) return 'smile';
  if (sum < 0) return 'worried';
  if (changed(interp)) return 'thinking';
  return 'normal';
}
