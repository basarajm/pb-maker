// 현업 제안 기준집(12개 대분류·81개 통합규칙)을 안건으로 옮긴 제안 엔진.
// 안건은 시장·고객·상품 중 필요한 것만 담는다. 감지기가 기준값으로 발동 여부를 정하고, 제약형 규칙과 충돌 해소 원칙을 거쳐 제안 형태를 고른다.
import {
  ACTIONS, enrichHoldings, pickProducts, notEls, reasonFor, toItem, buildRisks, blockedReason,
  ruleOf, ruleMatches, specificity, adjustedMarket, money, pct, round5, clamp, parseAmount,
} from './engine.js';
import { applyProposalPatches, applyMarketRules } from './agent/patch.js';

export const CATEGORIES = {
  A: '유휴·만기 자금 운용', B: '목적자금·유동성 관리', C: '포트폴리오·리스크 점검', D: '상품 이벤트 모니터링',
  E: '시장·종목 정보 브리핑', F: '환율·해외투자', G: '세무·절세', H: '연금·노후', I: '증여·상속·가업승계',
  J: '생애 이벤트 대응', K: '투자 행동 코칭', L: '고객관리·내부통제', Z: '시장×고객 종합 점검',
};

export const NATURES = {
  market_event: '시장·상품 이벤트형', holding: '보유·거래 데이터형', statement: '고객 진술형', combined: '결합형',
};

// 평가서에서 PB가 고르는 처리 방식과 연락 시점. 기준집의 '실행 주체'와 '다면적 룰의 PB 확인 여부' 검토 항목에 대응한다.
export const EXECUTION_MODES = { auto: '에이전트가 바로 알림·기록', confirm: 'PB 확인 후 진행', judge: 'PB가 직접 판단' };
export const TIMINGS = { now: '오늘 바로', week: '이번 주 안에', next: '다음 정기 상담 때', none: '연락하지 않음' };
export const TRIGGER_VIEWS = { right: '적절한 시점에 알림', late: '더 일찍 알렸어야 함', noise: '알릴 필요 없음' };

// 기준집 충돌규칙 시트에서 안건으로 다루는 충돌. default는 기준집의 해소 원칙(제안)이다.
export const CONFLICTS = {
  X01: { title: '평가이익 기준 초과 vs 장기 투자 목적', options: { purpose_first: '투자 목적을 먼저 본다: 장기 목적이면 차익실현 대신 목표수익률·분할매도 기준 점검', threshold_first: '평가이익 기준을 넘으면 목적과 관계없이 차익실현 후보로 올린다' }, default: 'purpose_first' },
  X02: { title: '놀고 있는 자금 운용 vs 자금 사용 계획', options: { constraint_first: '자금 계획이 먼저: 필요일까지 현금화할 수 있는 상품만 남긴다', proposal_first: '필요 금액만 떼어 두고 나머지는 일반 운용 상품을 제안한다' }, default: 'constraint_first' },
  X03: { title: 'ELS 재투자 vs 낙인 손실 경험·ELS 비중 한도', options: { constraint_first: '손실 경험·비중 한도를 먼저 확인해 대체 상품을 제안한다', preference_first: '고객이 원하는 구조를 존중해 한도 안에서 ELS 재투자를 안내한다' }, default: 'constraint_first' },
  X04: { title: '금리 변동 시 채권 매도 vs 만기 보유 목적', options: { purpose_first: '만기 보유·정기소득 목적 채권은 매도 제안에서 뺀다', market_first: '금리 전망에 따라 보유 목적과 관계없이 매도 검토 대상에 넣는다' }, default: 'purpose_first' },
  X06: { title: "급락장 '빠지면 사 달라' 요청 vs 최근 위험 회피 발언", options: { recent_first: '최근 상담 내용과 단기 자금이 먼저: 분할매수를 보류하고 성향을 다시 확인한다', request_first: '고객이 먼저 해 둔 요청대로 분할매수 시작을 검토한다' }, default: 'recent_first' },
  X08: { title: '필요자금 마련 시 무엇부터 팔지', options: { blend: '유동성·세금·손익 점수를 함께 본다 (필요일이 가까울수록 유동성 비중 확대)', liquidity_first: '현금화가 빠른 자산부터 판다', tax_first: '세금 부담이 적거나 손익통산 효과가 있는 자산부터 판다' }, default: 'blend' },
  X09: { title: '후속 리마인드 반복 vs 결정 지연 고객 압박 금지', options: { protect_first: '리마인드 주기를 늘리고 정보 제공 중심으로 바꾼다', followup_first: '처리가 끝날 때까지 정해진 주기로 계속 알린다' }, default: 'protect_first' },
};

const NEUTRAL_MARKET = { id: null, name: '', tilts: {}, moves: {}, regime: {} };

const honor = (c) => (c?.name ? `${c.name.replace('○○', '')} 고객님` : '고객님');
const Q = (id, text) => ({ id: `q:${id}`, text });
const TODO = (id, when, text) => ({ id: `todo:${id}`, when, text });
const REC = (id, text) => ({ id: `rec:${id}`, text });
const HOLD = (id, text) => ({ id: `hold:${id}`, text });
const PT = (id, text) => ({ id: `pt:${id}`, text });
const ALERT = (id, text) => ({ id: `alert:${id}`, text });
// 상품 목록 밖의 계좌·서비스 제안 (ISA, 연금저축, 외화RP 등)
const svc = (id, name, side, weightText, why) => ({ productId: `svc-${id}`, name, type: 'service', typeLabel: '계좌·서비스', risk: null, riskLabel: '-', side, weightText, why });

const LIQUIDITY = (h) => {
  if (h.tags.includes('cash_like')) return { days: 1, label: '1영업일' };
  if (h.type === 'private') return { days: Infinity, label: '환매 제한' };
  if (h.type === 'els') return { days: Infinity, label: '조기·만기상환일 (중도상환 시 손실 가능)' };
  if (h.type === 'bond') return { days: 2, label: '1~2영업일 (장외 매도, 가격 변동)' };
  if (h.type === 'wrap') return { days: 3, label: '3영업일 (해지 후 정산)' };
  if (h.type === 'fund') return h.tags.includes('us_equity') ? { days: 8, label: '8영업일 (해외 환매)' } : { days: 4, label: '4영업일 (환매)' };
  if (h.region === 'US') return { days: 3, label: '3영업일 (해외 결제·환전)' };
  return { days: 2, label: '2영업일 (T+2 결제)' };
};

// 기준집 '신설필드' F01: 자금 일정. 확보되지 않은 일정만 제약으로 본다.
function fundNeed(k) {
  const c = k.client;
  if (!c) return null;
  const limit = k.T('P87');
  return (c.events || [])
    .filter((e) => e.months != null && e.months >= 0 && e.months <= limit && e.funded === false)
    .map((e) => ({ ...e, value: parseAmount(e.amount) }))
    .sort((a, b) => a.months - b.months)[0] || null;
}

const valueOf = (k, h) => ((k.client.totalAssets || 0) * h.weight) / 100;
const cashOf = (k) => k.holdings.filter((h) => h.tags.includes('cash_like')).reduce((s, h) => s + valueOf(k, h), 0);
const pastElsLoss = (c) => (c.events || []).some((e) => e.type === 'past' && /ELS/.test(e.title) && /손실/.test(e.title));
const said = (c, re) => (c.notes || []).some((n) => re.test(n.text));

function short(k, n, months = 6) {
  return pickProducts(k.ctx, n, (p) => notEls(p) && p.risk >= 5 && p.minHorizon <= months);
}

function notFired(k, r, fact) {
  r.fired = false;
  r.type = 'no_action';
  r.headline = '아직 알릴 기준에 이르지 않았습니다';
  r.rationale = [`${fact}: ${k.usedText()} 기준에 못 미칩니다.`, '기준에 닿으면 다시 점검합니다. 기준값이 현장 감각과 맞는지 의견을 주세요.'];
  r.todos = [TODO('recheck', '기준 도달 시', '자동으로 다시 점검')];
  r.mode = 'auto';
  r.timing = 'none';
  r.script = '(연락하지 않습니다.)';
  return r;
}

// ---------- 감지기 ----------
const D = {};

// A-01 원화 예수금 · A-02 매도대금 · A-03 대규모 입금 · A-04 외화 예수금
D.idle_cash = (k, r) => {
  const { f, client } = k;
  const label = { deposit: '원화 예수금', sale: '매도대금', inflow: '신규 입금', fx: '외화 예수금' }[f.source];
  let fired;
  // 기준값은 미리 모두 읽어 둔다. 조건식 안에서 읽으면 앞 조건에서 끊긴 기준값이 평가서에 나오지 않는다.
  if (f.source === 'deposit') {
    const [minAmount, minDays] = k.Ts('P01', 'P02');
    fired = f.amount >= minAmount && f.days >= minDays;
  }
  else if (f.source === 'sale') fired = f.days >= k.T('P03');
  else if (f.source === 'inflow') fired = f.amount >= f.avgInflow * k.T('P06');
  else {
    const [minAmount, minDays] = k.Ts('P07', 'P08');
    fired = f.amount >= minAmount && f.days >= minDays;
  }
  r.executor = 'PB: 고객 연락·상품 권유';
  if (!fired) return notFired(k, r, `${label} ${money(f.amount)}, ${f.days}일 경과`);
  const nm = honor(client);

  if (f.source === 'inflow') {
    r.type = 'question';
    r.headline = '새로 들어온 자금의 성격부터 확인하겠습니다';
    r.rationale = [`최근 평균 입금액의 ${(f.amount / f.avgInflow).toFixed(1)}배인 ${money(f.amount)}이 들어왔습니다.`, '퇴직금인지, 매각대금인지, 증여받은 돈인지에 따라 세금과 운용 기간이 완전히 달라집니다.'];
    r.questions = [Q('source', '이번에 들어온 자금은 어떤 돈인지 (퇴직금·매각대금·증여 등)'), Q('use', '언제, 어디에 쓰실 계획인지'), Q('horizon', '운용한다면 얼마 동안 묶어 둘 수 있는지')];
    r.holds = [HOLD('until-purpose', '자금 성격과 사용 계획을 확인하기 전에는 상품을 제안하지 않음')];
    r.todos = [TODO('repropose', '확인 후 3영업일 안에', '용도에 맞는 운용안을 다시 올림')];
    r.script = `${nm}, 최근 큰 금액이 들어온 것을 봤습니다. 어떤 자금인지, 언제 쓰실 계획인지 여쭤봐도 될까요? 그에 맞춰 보관 방법을 말씀드리겠습니다.`;
    r.executor = 'PB: 고객 확인';
    return r;
  }

  if (f.source === 'fx') {
    r.records = [REC('fx-purpose', `외화 사용 목적 등록: ${f.purpose || '미확인'}`)];
    if (!f.purpose) {
      r.type = 'question';
      r.headline = '달러를 어디에 쓰실지부터 여쭙겠습니다';
      r.questions = [Q('fx-use', '달러를 쓰실 시점과 용도'), Q('fx-keep', '원화로 바꿀 계획이 있는지')];
    } else {
      r.type = 'recommend';
      r.headline = '송금에 쓸 달러는 남겨 두고 나머지만 굴리겠습니다';
      const usd = pickProducts(k.ctx, 1, (p) => p.tags.includes('usd') || p.tags.includes('us_bond'));
      r.items = [svc('fx-rp', '외화 RP', 'buy', `다음 송금분 ${money(f.reserve)}`, `${f.purpose} 일정에 맞춰 바로 꺼낼 수 있게 둡니다.`), ...usd.map((p) => toItem(p, 'buy', `나머지 ${money(f.amount - f.reserve)} 중 일부`, `${p.desc}. 달러를 원화로 바꾸지 않고 운용합니다.`))];
      r.questions = [Q('fx-confirm', `다음 송금 일정과 금액이 ${f.purpose}로 맞는지`)];
      r.todos = [TODO('fx-remind', '다음 송금 2주 전', '환율과 외화 잔액 점검 안내')];
    }
    r.rationale = [`외화 예수금 ${money(f.amount)}이 ${f.days}일째 그대로입니다.`, f.purpose ? `사용 목적(${f.purpose})이 확인돼 있어 필요한 만큼만 떼어 두면 됩니다.` : '사용 목적이 등록돼 있지 않습니다.'];
    r.script = `${nm}, 달러로 갖고 계신 자금이 그대로 있어 연락드렸습니다. ${f.purpose ? '송금하실 몫은 그대로 두고, 나머지를 달러로 운용하는 방법을 말씀드리겠습니다.' : '혹시 언제 쓰실 계획인지 여쭤봐도 될까요?'}`;
    r.executor = 'PB: 고객 확인·상품 권유 / 외환시스템: 환전';
    return r;
  }

  if (f.source === 'sale' && f.reason === 'need') {
    r.type = 'schedule';
    r.headline = '자금을 쓰신 뒤에 재투자 의향을 여쭙겠습니다';
    r.rationale = [`매도대금 ${money(f.amount)}이 ${f.days}영업일째 남아 있지만, 상담 기록상 자금이 필요해 판 것입니다.`, '지금 재투자를 권하면 고객의 자금 계획과 어긋납니다.'];
    r.records = [REC('need-sale', "'자금 필요 매도'로 표시")];
    r.todos = [TODO('reinvest', f.useWhen || '자금 사용 후', '남은 자금의 재투자 의향 확인')];
    r.script = `(지금은 연락하지 않습니다. ${f.useWhen || '자금 사용 후'} 남은 금액이 있으면 운용 의향을 여쭙습니다.)`;
    r.timing = 'next';
    return r;
  }

  const need = fundNeed(k);
  const avail = f.amount + cashOf(k);
  if (need) {
    const opt = k.conflict('X02');
    r.table = {
      title: '자금 일정과 쓸 수 있는 현금',
      columns: ['구분', '내용', '금액'],
      rows: [['필요 자금', `${need.when} ${need.title}`, money(need.value)], ['쓸 수 있는 현금', `${label}과 현금성 자산`, money(avail)], [avail >= need.value ? '여유' : '부족', '', money(Math.abs(avail - need.value))]],
    };
    const shortP = short(k, 1, Math.max(0, need.months));
    if (opt === 'constraint_first') {
      r.type = 'hold';
      r.headline = `${need.title} 자금이라 새 상품 제안은 미루겠습니다`;
      r.holds = [HOLD('new-products', `${need.when} ${need.title} 전까지 만기·환매 제약이 있는 상품은 제안하지 않음`)];
      r.items = shortP.map((p) => toItem(p, 'buy', '필요일까지 대기 자금', `${need.when}까지 현금화할 수 있는 상품만 남겼습니다.`));
      r.rationale = [`${label} ${money(f.amount)}이 ${f.days}일째 그대로지만, ${need.when} ${need.title}(${need.amount})이 잡혀 있습니다.`, '기준집 X02: 자금 계획이 있으면 운용 제안보다 유동성 관리가 먼저입니다.'];
    } else {
      r.type = 'recommend';
      r.headline = '필요 자금은 떼어 두고 나머지만 운용하겠습니다';
      const extra = Math.max(0, avail - need.value);
      const grow = extra > 0 ? pickProducts(k.ctx, 1, (p) => notEls(p) && p.minHorizon <= (client.horizonMonths || 12)) : [];
      r.items = [...shortP.map((p) => toItem(p, 'buy', `필요 자금 ${money(Math.min(avail, need.value))}`, '필요일까지 원금 변동이 작은 상품에 둡니다.')), ...grow.map((p) => toItem(p, 'buy', `여유분 ${money(extra)}`, reasonFor(p, k.ctx)))];
      r.rationale = [`${need.when} ${need.title}에 쓸 몫을 먼저 떼고, 남는 돈만 운용합니다.`];
    }
    r.questions = [Q('plan-change', `${need.title} 일정이나 금액이 바뀌었는지`)];
    r.todos = [TODO('fund-remind', `필요일 ${k.T('P15')}일 전`, '자금 일정 리마인드와 현금화 점검')];
    r.script = `${nm}, ${need.title} 일정이 다가와 그 자금을 먼저 챙기려고 연락드렸습니다. 남는 돈이 있으면 그때 운용 방법을 말씀드리겠습니다.`;
    return r;
  }

  if (!client.riskGrade) {
    r.type = 'question';
    r.headline = '상품보다 투자성향과 자금 계획을 먼저 여쭙겠습니다';
    r.questions = [Q('purpose', '이 자금을 쓰실 계획과 시점'), Q('profile', '투자성향 진단 진행')];
    r.holds = [HOLD('profile', '투자성향 진단 전이라 개별 상품은 권유하지 않음')];
    r.cites.push('requireProfile');
    r.rationale = [`${label} ${money(f.amount)}이 ${f.days}일째 그대로입니다.`, '진단 전이라 상품을 권하지 않고 정보부터 확인합니다.'];
    r.script = `${nm}, 맡기신 돈이 그대로 있어 연락드렸습니다. 쓰실 계획을 여쭙고, 괜찮으시면 투자성향 확인도 함께 진행하겠습니다.`;
    return r;
  }

  const candidates = [...short(k, 1, 6), ...pickProducts(k.ctx, 1, (p) => notEls(p) && p.risk < 5)];
  r.type = 'question';
  r.headline = f.source === 'sale' ? '판 돈이 쉬고 있어 다음 계획부터 여쭙겠습니다' : '돈이 쉬고 있어 쓰실 계획부터 여쭙겠습니다';
  r.questions = [Q('purpose', '이 자금을 쓰실 계획이 있는지, 있다면 언제인지'), Q('expect', '운용한다면 기대하시는 수익과 감내할 수 있는 손실')];
  r.items = candidates.map((p) => toItem(p, 'inform', '확인 후 검토', reasonFor(p, k.ctx)));
  r.rationale = [`${label} ${money(f.amount)}이 ${f.source === 'sale' ? `${f.days}영업일째 재투자되지 않았습니다` : `${f.days}일째 매수·출금 없이 남아 있습니다`}.`, '쓰실 계획을 모르는 채로 상품을 권하면 자금 일정과 어긋날 수 있어 질문을 먼저 합니다.'];
  if (client.contactLow) {
    r.timing = 'next';
    r.rationale.push('잦은 연락을 원하지 않는 고객이라 다음 정기 연락 때 함께 여쭙니다.');
  }
  r.todos = [TODO('repropose', '답변을 받은 뒤', '목적에 맞는 운용안 확정')];
  r.script = `${nm}, 계좌에 ${money(f.amount)}이 한동안 그대로 있어 연락드렸습니다. 혹시 쓰실 계획이 있으신지 먼저 여쭙고, 없으시면 몇 가지 보관 방법을 말씀드리겠습니다.`;
  return r;
};

// A-05 ELS 상환자금 재투자 (충돌 X03, 고령 G-04, 비중 한도 G-07·C-02)
D.els_redeem = (k, r) => {
  const { f, client } = k;
  if (f.payDays > k.T('P09')) return notFired(k, r, `상환금 지급까지 ${f.payDays}일`);
  const nm = honor(client);
  const elder = client.profile?.age >= k.T('P55');
  const loss = pastElsLoss(client);
  const elsW = k.holdings.filter((h) => h.tags.includes('els')).reduce((s, h) => s + h.weight, 0);
  const after = Math.max(0, elsW - (f.amount / client.totalAssets) * 100);
  const capPct = ruleOf(k.rules, 'elsCap')?.rule?.pct ?? 20;
  const room = Math.max(0, (client.totalAssets * (capPct - after)) / 100);
  const opt = k.conflict('X03');
  const constrained = loss || room < f.amount * 0.3;
  r.executor = 'PB: 재투자 상담 / 주문시스템: 가입';
  r.timing = 'now';
  const els = pickProducts(k.ctx, 1, (p) => p.tags.includes('els') && !p.tags.includes('els_pp'));
  const alts = pickProducts(k.ctx, elder ? 2 : 1, (p) => !p.tags.includes('els') && p.risk >= 4);
  const elb = pickProducts(k.ctx, 1, (p) => p.tags.includes('els_pp'));
  r.table = {
    title: '상환금 재투자 선택지',
    columns: ['선택지', '수익 구조', '원금 손실 조건', '이 고객에게'],
    rows: [
      ['같은 구조 ELS 재투자', f.structure || '조건 충족 시 쿠폰', '기초자산이 낙인(KI) 아래로 떨어지면 손실', loss ? '과거 낙인 손실 경험이 있음' : `G-07 한도상 ${money(room)} 이내`],
      ['원금지급형 ELB', '쿠폰이 낮은 대신 만기 원금 지급', '발행사 신용위험', '원금 보존을 원하면 적합'],
      ...alts.map((p) => [p.name, p.desc, p.type === 'bond' ? '중도 매도 시 금리 따라 가격 변동' : '가격 변동', '이자성 수익 목적과 맞음']),
    ],
  };
  if (opt === 'constraint_first' && constrained) {
    r.type = 'compare';
    r.headline = 'ELS 재투자 대신 대안과 비교해 보시도록 준비했습니다';
    r.items = [...elb, ...alts].map((p) => toItem(p, 'inform', '대안 비교', `${p.desc}.`));
    r.holds = [HOLD('els', loss ? 'ELS 재투자는 과거 낙인 손실 경험이 있어 대안을 먼저 제시 (X03)' : `ELS 비중 한도(G-07 ${capPct}%) 때문에 같은 금액 재투자는 하지 않음`)];
    r.rationale = [`${f.amount ? money(f.amount) : '상환금'}이 ${f.payDays}일 안에 들어옵니다.`, loss ? '과거 낙인 손실을 겪은 고객이라 같은 구조를 바로 권하지 않고 대안과 비교합니다.' : '재투자하면 ELS 비중이 한도를 넘습니다.'];
  } else {
    r.type = 'new_product';
    r.headline = '상환금의 일부만 ELS로, 나머지는 대안과 나누겠습니다';
    r.items = [...els.map((p) => toItem(p, 'inform', `${money(Math.min(room, f.amount))} 이내`, '고객이 원하는 구조입니다. 회차별 조건과 낙인 수준은 청약 시점 설명서로 확인합니다.')), ...alts.map((p) => toItem(p, 'inform', '대안 비교', `${p.desc}.`))];
    r.rationale = [`${money(f.amount)} 상환금이 들어옵니다.`, `G-07 한도 안(${money(room)})에서만 같은 구조를 안내합니다.`];
    r.cites.push('elsCap');
  }
  r.questions = [Q('use', '상환금 중 생활비·의료비 등으로 쓰실 부분'), Q('understand', '낙인·조기상환 조건을 직접 설명해 보시도록 이해 여부 확인')];
  if (client.riskExpired) {
    r.holds.push(HOLD('kyc', '투자성향 진단 유효기간이 지나 재진단 전에는 가입을 진행하지 않음'));
    r.todos.push(TODO('kyc', '상담 당일', '투자성향 재진단'));
    r.cites.push('requireFreshProfile');
  }
  if (elder) {
    r.records.push(REC('elder', '고령 투자자 절차: 녹취·숙려 안내'));
    r.cites.push('elderCare');
  }
  if (said(client, /청력/)) r.records.push(REC('hearing', '통화보다 대면 설명, 핵심 조건은 서면으로 다시 확인'));
  r.todos.push(TODO('payday', `지급일 ${k.T('P09')}일 전`, '상환금액·손익 정리 후 상담 일정 잡기'));
  r.script = `${nm}, 이번 ELS 상환금이 곧 들어옵니다. ${r.type === 'compare' ? '같은 상품을 바로 다시 가입하시기보다, 원금이 지켜지는 상품과 비교해 보시도록 표로 준비했습니다.' : '원하시는 구조는 한도 안에서 일부만 넣고, 나머지는 다른 상품과 나누는 방안을 말씀드리겠습니다.'}`;
  return r;
};

// A-06 채권 만기 · A-07 WRAP 만기 · C-06 부진 상품
D.maturity = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  if (f.kind === 'wrap') {
    if (f.days > k.T('P13')) return notFired(k, r, `WRAP 만기까지 ${f.days}일`);
    const poor = f.returnPct <= k.T('P30');
    r.type = 'compare';
    r.headline = poor ? '손실이 큰 WRAP이라 연장 전에 위험 감내 수준부터 다시 보겠습니다' : 'WRAP 만기 선택지를 비교해 드리겠습니다';
    const alt = pickProducts(k.ctx, 1, (p) => notEls(p) && p.risk >= 4);
    r.table = {
      title: `${f.product} 만기 선택지 (평가액 ${money(f.amount)}, 6개월 ${pct(f.returnPct)})`,
      columns: ['선택지', '내용', '유의점'],
      rows: [['연장', '같은 전략 유지', poor ? `최근 6개월 손실이 기준(${k.T('P30')}%)을 넘음` : '전략 변경 없음'], ['재가입', '다른 운용 전략으로 새로 계약', '수수료·운용 방식 재설명 필요'], ['해지 후 전환', alt[0] ? `${alt[0].name} 등으로 이동` : '안정형 상품으로 이동', '손실 확정, 재진입 시점 판단 필요']],
    };
    r.items = alt.map((p) => toItem(p, 'inform', '전환 시 후보', reasonFor(p, k.ctx)));
    r.questions = [Q('tolerance', '지금 손실이 처음 생각한 손실 허용 범위 안인지'), Q('goal', '이 자금의 목적과 기간이 처음과 같은지')];
    if (poor && client.riskGrade >= 4) r.todos.push(TODO('kyc', '상담 당일', '위험 감내 수준 재확인 (C-06·C-07)'));
    r.todos.push(TODO('decide', '만기 7일 전', '고객 선택 확인 후 계약시스템 처리'));
    r.rationale = [`${f.product} 만기가 ${f.days}일 남았습니다.`, poor ? `최근 6개월 ${pct(f.returnPct)}로 기준(${k.T('P30')}%)보다 손실이 큽니다. 자동 연장보다 고객 의사 확인이 먼저입니다.` : '연장·재가입·전환 중 고객이 고르도록 비교합니다.'];
    r.executor = 'PB: 고객 의사 확인 / 계약시스템: 연장·해지';
    r.script = `${nm}, 맡기신 WRAP 만기가 다가와 연락드렸습니다. ${poor ? '그동안 손실이 있었던 만큼, 계속 가져가셔도 괜찮으신지 먼저 여쭙고 싶습니다.' : '그대로 연장할지, 다른 방법이 나을지 비교해 드리겠습니다.'}`;
    return r;
  }
  if (f.days > k.T('P10')) return notFired(k, r, `만기까지 ${f.days}일`);
  const [bigAmount, bigShare] = k.Ts('P11', 'P12');
  const big = f.amount >= bigAmount * 10000 || (f.amount / client.totalAssets) * 100 >= bigShare;
  const reserves = (client.events || []).filter((e) => e.months > 0 && e.months <= 12 && e.type !== 'past' && e.type !== 'maturity' && parseAmount(e.amount) > 0);
  const reserved = Math.min(f.amount, reserves.reduce((s, e) => s + parseAmount(e.amount), 0));
  const ratesUp = k.market?.regime?.rates === 'up';
  const shortP = short(k, 1, 6);
  const longP = pickProducts(k.ctx, 1, (p) => notEls(p) && p.type === 'bond' && !shortP.includes(p) && p.minHorizon <= (client.horizonMonths || 12));
  const rest = f.amount - reserved;
  const stage = [];
  if (reserved) stage.push(['1단계', money(reserved), shortP[0]?.name || '단기 상품', `${reserves.map((e) => `${e.when} ${e.title}`).join(', ')}에 쓸 몫`]);
  if (rest > 0) {
    const now = ratesUp ? Math.round(rest * 0.5) : rest;
    stage.push([`${stage.length + 1}단계`, money(now), longP[0]?.name || '채권', ratesUp ? '금리 상승기라 절반만 먼저' : '현재 금리로 기간 확보']);
    if (ratesUp) stage.push([`${stage.length + 1}단계`, money(rest - now), shortP[0]?.name || '단기 상품', '금리 흐름을 보고 3개월 뒤 다시 배분']);
  }
  r.type = 'recommend';
  r.headline = big ? '큰 만기 자금이라 쓸 곳부터 나눠 단계별로 운용하겠습니다' : '만기 자금의 재운용 방안을 준비했습니다';
  r.table = { title: `${f.product} 만기 ${money(f.amount)} 단계별 재운용`, columns: ['단계', '금액', '상품', '이유'], rows: stage };
  r.items = [...shortP, ...longP].map((p) => toItem(p, 'buy', '단계별 계획 참고', reasonFor(p, k.ctx)));
  r.questions = [Q('need', '만기 자금 중 쓰실 곳이 정해진 금액과 시점'), Q('horizon', '나머지를 얼마 동안 운용할 수 있는지')];
  r.todos = [TODO('maturity', `만기 ${k.T('P10')}일 전`, '만기 일정·상환금액 안내')];
  r.rationale = [`${f.product} ${money(f.amount)}가 ${f.days}일 뒤 만기입니다${big ? ' (대규모 만기 기준 이상)' : ''}.`, reserved ? `12개월 안에 쓸 자금 ${money(reserved)}을 먼저 떼어 둡니다.` : '정해진 사용처가 없어 운용 기간 확인 후 배분합니다.'];
  if (ratesUp) r.rationale.push('금리가 오르는 국면이라 한 번에 장기물로 묶지 않습니다.');
  r.executor = 'PB: 재운용 상담';
  r.script = `${nm}, ${f.product} 만기가 다가왔습니다. 쓰실 곳이 정해진 돈은 먼저 떼어 두고, 나머지를 단계별로 운용하는 계획을 말씀드리겠습니다.`;
  return r;
};

// B-01·B-02·B-05·J-01 목적자금과 현금화 시점
D.fund_need = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  const ev = f.event;
  k.T('P15');
  k.T('P16');
  const cash = cashOf(k) + (f.cash || 0);
  const gap = ev.amount - cash;
  const rows = k.holdings.map((h) => {
    const l = LIQUIDITY(h);
    return [h.name, money(valueOf(k, h)), l.label, l.days === Infinity ? '어려움' : l.days <= ev.days ? '가능' : '불가'];
  });
  r.table = { title: `${ev.title} ${money(ev.amount)}까지 ${ev.days}일: 보유 자산별 현금화`, columns: ['보유', '평가액', '현금화 소요', '필요일까지'], rows };
  if (f.statement) r.records.push(REC('event', `자금 일정 등록: ${ev.title} ${money(ev.amount)}, ${ev.days}일 뒤 (신설필드 F01)`));
  r.questions = [Q('confirm', `${ev.title} 금액과 날짜가 확정됐는지`)];
  if (f.loan) r.questions.push(Q('loan', '대출을 함께 쓰실 계획이 있는지'));
  r.holds = [HOLD('lockup', `${ev.title} 전에 만기 ${k.T('P80')}개월 이상·환매 제약 상품은 새로 제안하지 않음`)];
  r.todos = [TODO('remind', `필요일 ${k.T('P15')}일 전`, '자금 준비 상태 재점검')];
  r.executor = 'PB: 고객 상담 / 주문시스템: 매도·환매';
  if (gap <= 0) {
    r.type = 'hold';
    r.headline = `${ev.title} 자금은 현금으로 충분해 새 제안은 미루겠습니다`;
    r.rationale = [`현금성 자산 ${money(cash)}으로 ${ev.title} ${money(ev.amount)}을 충당할 수 있습니다.`, '자금 계획이 있는 동안에는 신규 상품 제안을 보류합니다 (B-01).'];
    r.timing = 'next';
    r.script = `${nm}, ${ev.title} 자금은 지금 현금으로 준비돼 있습니다. 그때까지는 새 상품을 권하지 않고 그대로 두겠습니다.`;
    return r;
  }
  if (f.loan) {
    r.type = 'compare';
    r.headline = '팔아서 마련할지, 담보대출을 쓸지 비교해 드리겠습니다';
    r.table = { title: `부족액 ${money(gap)} 마련 방법 비교`, columns: ['방법', '비용', '유의점'], rows: [['보유 자산 매도', '매도 시 세금·수수료, 시장 재진입 기회 상실', '현금화 소요일 확인'], [`주식담보대출 (가정 금리 ${f.loan.rate}%)`, `연 이자 약 ${money(Math.round((gap * f.loan.rate) / 100))}`, `담보비율 하락 시 추가 담보·반대매매 위험, 한도 ${money(f.loan.limit)}`]] };
    r.extraTable = { title: rows.length ? '보유 자산별 현금화' : '', columns: ['보유', '평가액', '현금화 소요', '필요일까지'], rows };
    r.rationale = [`${ev.title}까지 ${money(gap)}이 부족합니다.`, '대출을 상담하고 있어 매도안과 비교해 고르시도록 합니다 (B-03).'];
    r.executor = 'PB: 상담 / 대출시스템: 실행';
    r.script = `${nm}, ${ev.title} 자금 마련 방법을 두 가지로 비교해 봤습니다. 파는 방법과 담보대출의 비용과 위험을 함께 보시죠.`;
    return r;
  }
  // 매도 순위 (충돌 X08): 유동성·세금·손익
  const opt = k.conflict('X08');
  const urgent = ev.days <= 60;
  const w = opt === 'liquidity_first' ? { l: 1, t: 0, p: 0 } : opt === 'tax_first' ? { l: 0.2, t: 0.8, p: 0 } : { l: k.T('P81') / 100 + (urgent ? 0.2 : 0), t: k.T('P82') / 100, p: k.T('P83') / 100 };
  const scored = k.holdings
    .filter((h) => !h.tags.includes('cash_like') && LIQUIDITY(h).days <= ev.days)
    .map((h) => {
      const liq = LIQUIDITY(h).days <= 2 ? 1 : 0.6;
      const tax = h.region === 'US' && h.type === 'stock' ? (h.currentReturn < 0 ? 1 : 0.3) : h.type === 'fund' ? (h.currentReturn > 0 ? 0.5 : 0.8) : 0.8;
      const pnl = h.currentReturn > 0 ? 0.8 : 0.4;
      return { h, s: w.l * liq + w.t * tax + w.p * pnl };
    })
    .sort((a, b) => b.s - a.s);
  let left = gap;
  for (const { h } of scored) {
    if (left <= 0) break;
    const sell = Math.min(valueOf(k, h), left);
    left -= sell;
    const p = k.products.find((x) => x.id === h.productId);
    const it = p ? toItem(p, 'reduce', `${money(sell)} 매도`, '') : svc(h.productId, h.name, 'reduce', `${money(sell)} 매도`, '');
    it.why = `${LIQUIDITY(h).label}, 평가손익 ${pct(h.currentReturn)}${h.region === 'US' && h.currentReturn < 0 ? ', 손실 실현 시 해외주식 양도차익과 통산 가능' : ''}.`;
    r.items.push(it);
  }
  r.type = 'rebalance';
  r.headline = `${ev.title}까지 부족한 ${money(gap)}을 매도 순서대로 정리했습니다`;
  r.rationale = [`${ev.title} ${money(ev.amount)}까지 ${ev.days}일, 현금성 자산은 ${money(cash)}입니다.`, `매도 순서는 ${CONFLICTS.X08.options[opt]} 기준입니다.`, urgent ? '필요일이 가까워 현금화가 빠른 자산의 비중을 높였습니다.' : `필요일 ${k.T('P16')}개월 전부터 주 단위로 순위를 다시 계산합니다.`];
  r.timing = urgent ? 'now' : 'week';
  r.script = `${nm}, ${ev.title}까지 ${money(gap)} 정도가 부족합니다. 세금과 현금화 기간을 따져 어떤 것부터 정리하면 좋을지 순서를 정리해 왔습니다.`;
  return r;
};

// C-03 평가이익 기준 초과 (충돌 X01, K-04 이익실현 습관)
D.profit_take = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  const h = k.holdings.find((x) => x.productId === f.productId);
  const fund = h.type === 'fund';
  const [minHeld, minAnnual] = fund ? k.Ts('P23', 'P24') : [];
  const fired = fund ? f.heldMonths >= minHeld && f.annual >= minAnnual : h.currentReturn >= k.T('P25');
  if (!fired) return notFired(k, r, `${h.name} 평가손익 ${pct(h.currentReturn)}`);
  const opt = k.conflict('X01');
  const sellIt = f.purpose === 'short' || opt === 'threshold_first';
  const tax = h.region === 'US' && h.type === 'stock' ? '해외주식 양도차익 250만원 초과분 22% 과세' : fund ? '이익 중 과세 대상분 배당소득세 15.4%' : '국내 상장주식 소액주주는 양도세 없음 (거래세만)';
  const sellPct = Math.min(h.weight, Math.max(5, round5(h.weight / 3)));
  r.table = {
    title: `${h.name} 일부 매도 시 변화 (보유 ${h.weight}%, 평가손익 ${pct(h.currentReturn)})`,
    columns: ['항목', '현재', `${sellPct}%p 매도 후`],
    rows: [['비중', `${h.weight}%`, `${h.weight - sellPct}%`], ['평가이익 실현', '-', money(Math.round(((client.totalAssets * sellPct) / 100) * (h.currentReturn / (100 + h.currentReturn))))], ['세금', '-', tax]],
  };
  r.records = [REC('purpose', `보유 목적: ${{ short: '단기', long: '장기', income: '정기소득' }[f.purpose]} (신설필드 F11)`)];
  r.executor = 'PB: 고객 상담 / 주문시스템: 매도';
  if (sellIt) {
    const p = k.products.find((x) => x.id === h.productId);
    r.type = 'rebalance';
    r.headline = `${h.name} 평가이익 일부를 확정하는 방안을 드리겠습니다`;
    r.items = [toItem(p, 'reduce', `비중 ${h.weight}% → ${h.weight - sellPct}%`, `평가손익 ${pct(h.currentReturn)}. ${f.purpose === 'short' ? '정해진 기간 안에 쓸 자금이라 이익을 지키는 쪽이 우선입니다.' : '기준 이상 이익이 난 자산입니다.'}`)];
    r.rationale = [`${h.name} 평가이익이 ${pct(h.currentReturn)}로 기준(${fund ? `연 ${k.T('P24')}%` : `${k.T('P25')}%`})을 넘었습니다.`, f.purpose === 'short' ? '단기 목적 자산이라 차익실현 검토 대상입니다 (X01).' : `기준집 X01 선택: ${CONFLICTS.X01.options[opt]}`];
    r.script = `${nm}, ${h.name}에서 이익이 많이 났습니다. 전부 파시라는 게 아니라, 일부를 확정해 두면 어떻게 달라지는지 보여드리겠습니다.`;
  } else {
    r.type = 'coaching';
    r.headline = '팔기보다 목표수익률과 분할매도 기준을 함께 정하겠습니다';
    r.points = [PT('target', '이 자산의 목표수익률이나 목표가를 미리 정해 두기'), PT('split', '목표에 닿으면 몇 번에 나눠 팔지 기준 정하기'), PT('habit', '이익이 나자마자 파는 습관인지, 장기 계획대로 가는지 함께 점검 (K-04)')];
    r.questions = [Q('goal', '이 자산을 언제까지, 무엇을 위해 보유하실지')];
    r.todos = [TODO('target', '상담 후', '목표가·목표수익률 등록 (신설필드 F02)')];
    r.rationale = [`${h.name} 평가이익 ${pct(h.currentReturn)}로 기준을 넘었지만 ${f.purpose === 'income' ? '정기소득' : '장기'} 목적 자산입니다.`, '기준집 X01: 장기 목적 자산은 차익실현 대신 기준 점검을 제안합니다.'];
    r.timing = client.contactLow ? 'next' : 'week';
    r.script = `${nm}, ${h.name} 수익이 많이 났습니다. 지금 파시라는 말씀은 아니고, 어디까지 가면 일부 정리할지 기준을 같이 정해 두면 좋겠습니다.`;
  }
  return r;
};

// C-04 평가손실 · K-03 물타기·본전 심리
D.loss_review = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  const h = k.holdings.find((x) => x.productId === f.productId);
  if (h.currentReturn > k.T('P26')) return notFired(k, r, `${h.name} 평가손익 ${pct(h.currentReturn)}`);
  const need = fundNeed(k);
  const [minAdds, avgLoss] = k.Ts('P75', 'P74');
  const averaging = (f.addBuys || 0) >= minAdds && h.currentReturn <= avgLoss;
  r.executor = 'PB: 고객 상담';
  r.mode = 'judge';
  r.questions = [Q('thesis', `${h.name}을 처음 산 이유가 지금도 유효한지`)];
  if (f.sellIntent) {
    r.type = 'question';
    r.headline = '매도하시려는 이유와 목적부터 여쭙겠습니다';
    r.questions.unshift(Q('why-sell', '지금 파시려는 이유 (손실 한도, 자금 필요, 불안감 등)'));
    r.rationale = [`${h.name} ${pct(h.currentReturn)}로 손실 기준(${k.T('P26')}%) 아래이고, 고객이 매도 의사를 밝혔습니다.`, 'C-04: 매도 의사가 있으면 이유·목적 확인을 먼저 합니다.'];
  } else {
    r.type = 'coaching';
    r.headline = averaging ? '추가 매수 전에 손실 시나리오부터 같이 보겠습니다' : '본전이 아니라 지금 다시 살 만한지로 판단하시도록 돕겠습니다';
    r.points = [PT('rebuy', `"지금 현금이 있다면 ${h.name}을 다시 사겠는가"로 판단하기`), PT('cost', '본전 회복을 기다리는 동안의 기회비용 점검')];
    if (averaging) {
      const w = h.weight;
      r.table = { title: `${h.name} 추가매수 후 비중·손실 시나리오`, columns: ['시나리오', '비중', '평가손익 변화'], rows: [['추가매수 없음', `${w}%`, '-'], ['같은 금액 한 번 더', `${Math.min(100, round5(w * 1.4))}%`, '10% 더 하락 시 손실이 약 1.4배'], ['20% 반등', `${w}%`, `손실 ${pct(h.currentReturn)} → ${pct((1 + h.currentReturn / 100) * 1.2 * 100 - 100)}`]] };
      r.points.push(PT('averaging', `최근 손실 종목을 ${f.addBuys}회 추가매수했습니다. 비중이 커질수록 한 종목이 전체를 좌우합니다 (K-03)`));
    }
    r.rationale = [`${h.name} 평가손익 ${pct(h.currentReturn)}로 손실 점검 기준(${k.T('P26')}%)을 넘었습니다.`, f.statement ? `고객 발언: "${f.statement}"` : '최초 투자 근거와 현재 상황을 비교할 자료가 필요합니다.'];
  }
  if (need) {
    r.holds.push(HOLD('no-add', `${need.when} ${need.title}(${need.amount})이 미확보라 추가 매수는 권하지 않음`));
    r.rationale.push(`${need.title} 자금이 먼저입니다.`);
  }
  r.todos = [TODO('review', '상담 후 1개월', '투자 가설 재점검')];
  r.script = `${nm}, ${h.name} 손실 때문에 마음이 무거우시죠. 본전 생각은 잠시 내려놓고, 지금 처음 산다면 사실지를 같이 따져 보고 싶습니다.`;
  return r;
};

// C-01 종목·산업 집중 · C-02 상품 간 중복
D.concentration = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  r.executor = 'PB: 고객 상담';
  if (f.kind === 'duplicate') {
    const groups = {};
    for (const h of k.holdings) {
      const key = h.tags.includes('broad') && h.tags.includes('us_equity') ? '미국 S&P500 지수' : h.name;
      (groups[key] ||= []).push(h);
    }
    const dup = Object.entries(groups).filter(([, list]) => list.length > 1);
    if (!dup.length) return notFired(k, r, '겹치는 보유 없음');
    r.type = 'briefing';
    r.headline = '계좌가 달라도 같은 자산이 겹쳐 있어 실제 노출을 보여드리겠습니다';
    r.table = { title: '실질 중복 노출', columns: ['노출 대상', '보유 상품·계좌', '합산 비중'], rows: dup.map(([key, list]) => [key, list.map((h) => `${h.name}${h.account ? ` (${h.account})` : ''} ${h.weight}%`).join(', '), `${list.reduce((s, h) => s + h.weight, 0)}%`]) };
    r.records = [REC('dup', '신규 제안 시 중복 노출을 함께 표시')];
    r.points = [PT('same', '이름이 다른 상품도 같은 지수를 따라가면 분산 효과가 없음')];
    r.rationale = ['여러 계좌·상품에 같은 지수 노출이 나뉘어 있습니다 (C-02).', '당장 매매가 필요한 수준은 아니어서 현황 공유를 먼저 합니다.'];
    r.timing = client.contactLow ? 'next' : 'week';
    r.script = `${nm}, 계좌별로 나눠 보면 잘 안 보이는데, 합쳐 보면 같은 지수에 꽤 몰려 있습니다. 표로 보여드리겠습니다.`;
    return r;
  }
  const top = [...k.holdings].filter((h) => !h.tags.includes('cash_like')).sort((a, b) => b.weight - a.weight)[0];
  const themes = {};
  for (const h of k.holdings) for (const t of ['semi', 'defense', 'ai_tech', 'ev']) if (h.tags.includes(t)) themes[t] = (themes[t] || 0) + h.weight;
  const theme = Object.entries(themes).sort((a, b) => b[1] - a[1])[0];
  if (top.weight <= k.T('P17')) return notFired(k, r, `최대 보유 ${top.name} ${top.weight}%`);
  const p = k.products.find((x) => x.id === top.productId);
  const target = k.T('P17');
  // 이미 몰려 있는 테마는 분산 후보에서 뺀다.
  const heavy = Object.entries(themes).filter(([, w]) => w >= 20).map(([t]) => t);
  const div = pickProducts(k.ctx, 2, (x) => notEls(x) && !x.tags.some((t) => heavy.includes(t) || (top.tags.includes(t) && t !== 'kr_equity' && t !== 'us_equity')));
  r.type = 'rebalance';
  r.headline = `${top.name} 한 종목에 몰린 비중을 나누겠습니다`;
  r.table = { title: '집중 현황', columns: ['구분', '비중', '기준'], rows: [[top.name, `${top.weight}%`, `${target}%`], ...(theme ? [[`${{ semi: '반도체', defense: '방산', ai_tech: 'AI·기술', ev: '전기차' }[theme[0]]} 테마`, `${theme[1]}%`, '-']] : [])] };
  r.items = [toItem(p, 'reduce', `비중 ${top.weight}% → ${target}%`, `한 종목 변동이 자산 전체를 좌우합니다. 평가손익 ${pct(top.currentReturn)}.`), ...div.map((x) => toItem(x, 'buy', '매도 자금 분산', reasonFor(x, k.ctx)))];
  r.rationale = [`${top.name} 비중이 ${top.weight}%로 기준(${target}%)을 넘었습니다.`];
  if (client.profile?.age < 35) r.points = [PT('young', '젊은 고객이라도 한 종목 집중은 회복 기간이 길어질 수 있음을 설명')];
  r.cites.push('concentration');
  r.script = `${nm}, ${top.name} 비중이 ${top.weight}%입니다. 좋은 종목이어도 한 곳에 몰리면 흔들림이 커서, 일부를 나눠 두는 방법을 보여드리겠습니다.`;
  return r;
};

// C-07 투자성향·목적과 보유상품 불일치
D.suitability = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  const risky = k.holdings.filter((h) => h.risk && h.risk <= 3);
  const share = risky.reduce((s, h) => s + h.weight, 0);
  r.type = 'question';
  r.headline = '위험을 피하고 싶다고 하셔서 성향과 보유 구성을 다시 맞춰 보겠습니다';
  r.table = { title: `고위험(1~3등급) 보유 ${share}%, 고객 성향 ${client.riskLabel}`, columns: ['상품', '위험등급', '비중', '평가손익'], rows: risky.map((h) => [h.name, `${h.risk}등급`, `${h.weight}%`, pct(h.currentReturn)]) };
  r.questions = [Q('tolerance', '지금 어느 정도 손실이면 잠을 못 이루실지'), Q('change', '투자 목적이나 기간이 바뀌었는지')];
  r.todos = [TODO('kyc', '상담 당일', '투자성향 재진단 (KYC 시스템 갱신)'), TODO('sim', '재진단 후', '자산배분 조정 시뮬레이션 제시')];
  r.holds = [HOLD('new-risky', '재진단 전에는 위험자산 신규 제안을 하지 않음')];
  r.rationale = [f.statement ? `최근 상담에서 "${f.statement}"라고 하셨습니다.` : '위험 회피 발언이 있었습니다.', `${client.riskLabel}인데 위험등급 1~3 자산이 ${share}%입니다 (C-07).`];
  r.executor = 'PB: 재진단·상담 / KYC시스템: 성향 갱신';
  r.mode = 'judge';
  r.script = `${nm}, 요즘 시장 때문에 마음이 편치 않으시다고 하셔서요. 지금 갖고 계신 것 중 흔들림이 큰 상품이 어느 정도인지 보여드리고, 성향도 다시 여쭙고 싶습니다.`;
  return r;
};

// D-01 ELS 낙인 근접 (보유 고객 리스트)
D.els_ki = (k, r) => {
  const { f } = k;
  if (f.distance > k.T('P33')) return notFired(k, r, `낙인까지 ${f.distance}%`);
  r.type = 'briefing';
  r.headline = `낙인까지 ${f.distance}% 남은 ELS 보유 고객별로 안내 방식을 나눴습니다`;
  r.points = [PT('fact', `${f.product}: 기초자산 ${f.underlying}이 낙인(KI) 기준까지 ${f.distance}% 남음`), PT('scenario', '낙인이 발생해도 만기에 기초자산이 상환 조건을 회복하면 손실이 없음을 함께 설명'), PT('date', `다음 조기상환 평가일 ${f.nextEval}`)];
  r.targets = k.targets.map(({ client: c, holdings }) => {
    const h = holdings.find((x) => f.productIds.includes(x.productId));
    const elder = c.profile?.age >= k.T('P55');
    let response;
    let type = 'briefing';
    if (elder && said(c, /청력/)) response = '대면 설명 일정 잡기. 통화로는 핵심 조건 재확인이 어려움';
    else if (elder) response = '안심 연락과 만기 손익 조건 설명, 이해 여부 재확인';
    else if (c.contactLow) response = '연락 자제 요청 고객이지만 손실 위험 안내는 고객 보호상 필요. 문자로 현황 먼저';
    else response = '현황 공유와 만기 시나리오 설명';
    if ((h?.weight || 0) >= 30) {
      response += ', 비중이 커서 만기 시 대안도 함께 준비';
      type = 'compare';
    }
    return { id: `target:${c.id}`, clientId: c.id, name: c.name, situation: `${h ? `${h.weight}% 보유` : ''}${elder ? `, ${c.profile.age}세` : ''}`, response, type };
  });
  r.table = { title: '보유 고객별 영향', columns: ['고객', '비중', '연령·특이사항', '안내 방식'], rows: r.targets.map((t) => [t.name, t.situation.split(',')[0], t.situation.split(',').slice(1).join(',') || '-', t.response]) };
  r.todos = [TODO('monitor', '매일', '기초자산 가격 모니터링 등록'), TODO('eval', '다음 평가일 5영업일 전', '상환 가능성 재계산 후 재안내')];
  r.rationale = [`기초자산이 낙인 기준까지 ${f.distance}% 남아 기준(${k.T('P33')}%) 안에 들어왔습니다.`, '고객마다 연령·연락 선호가 달라 같은 내용을 다른 방식으로 전합니다.'];
  r.executor = 'PB: 고객 안내';
  r.mode = 'confirm';
  r.timing = 'now';
  r.script = '고객님, 보유하신 ELS의 기초자산이 많이 내려 현황을 말씀드리려 연락드렸습니다. 지금 당장 손실이 확정된 것은 아니고, 만기까지의 조건을 설명드리겠습니다.';
  return r;
};

// E-01 시장 급락 대응 (충돌 X06): 고객 상황별 분기
D.market_drop = (k, r) => {
  const { f } = k;
  const [dayDrop, drawdown, elderAge] = k.Ts('P36', 'P35', 'P55');
  if (f.dayChange > dayDrop && f.drawdown > drawdown) return notFired(k, r, `지수 ${pct(f.dayChange)}`);
  const opt = k.conflict('X06');
  r.type = 'briefing';
  r.headline = '급락 대응을 고객 상황별로 나눠 준비했습니다';
  r.points = (k.market?.aiView?.points || []).slice(0, 3).map((p, i) => PT(`why${i}`, p));
  r.targets = k.targets.map(({ client: c, holdings }) => {
    const sub = { ...k, client: c, holdings };
    const need = fundNeed(sub);
    const flags = c.flags || {};
    let response;
    let type;
    if (need) {
      response = `${need.when} ${need.title}(${need.amount}) 미확보: 위험 점검과 수익 종목 일부 현금화 검토`;
      type = 'rebalance';
    } else if (flags.marginCall) {
      response = '담보부족 경험 고객: 강제청산 위험 점검';
      type = 'alert';
    } else if (flags.redeemRequest) {
      response = '환매 요청: 자금 용도부터 확인';
      type = 'question';
    } else if (flags.dipBuy && flags.recentRiskOff && opt === 'recent_first') {
      response = `'빠지면 사 달라'고 했지만 최근 "${flags.recentRiskOff}" 발언: 분할매수 보류, 성향 재확인`;
      type = 'question';
    } else if (flags.dipBuy) {
      response = '사전 요청대로 분할매수 시작 검토 (3회 이상 나눠서)';
      type = 'recommend';
    } else if (c.contactLow) {
      response = '시장 변동으로는 연락하지 않음 (고객 요청). 다음 정기 점검 때 설명';
      type = 'no_action';
    } else if (c.riskGrade >= 4 || c.profile?.age >= elderAge) {
      response = '안심 연락: 보유 자산 영향 설명, 매매 권유 없음';
      type = 'briefing';
    } else {
      response = '장기·분산 고객: 투자 논리 점검 브리핑';
      type = 'briefing';
    }
    return { id: `target:${c.id}`, clientId: c.id, name: c.name, situation: c.tagline, response, type };
  });
  r.table = { title: '고객별 대응', columns: ['고객', '상황', '대응', '유형'], rows: r.targets.map((t) => [t.name, t.situation, t.response, ACTIONS[t.type]]) };
  r.rationale = [`지수가 하루 ${pct(f.dayChange)}, 고점 대비 ${pct(f.drawdown)} 하락했습니다.`, `분기 우선순위: 단기 자금·담보 위험 > 환매 요청 > 성향 불일치 > 매수 대기 요청 (X06: ${CONFLICTS.X06.options[opt]})`];
  r.todos = [TODO('brief', '오늘 장 마감 후', '하락 요인 브리핑 자료 배포'), TODO('recheck', '3영업일 후', '대응 결과와 추가 하락 여부 점검')];
  r.executor = 'PB: 고객 안내·상담 / 주문시스템: 매매';
  r.timing = 'now';
  r.script = '고객님, 오늘 시장이 크게 빠져 연락드렸습니다. 고객님 자산에 어떤 영향이 있는지와 지금 하실 일, 하지 않으셔도 될 일을 말씀드리겠습니다.';
  return r;
};

// E-02 금리 변동 (충돌 X04)
D.rate_change = (k, r) => {
  const opt = k.conflict('X04');
  r.type = 'briefing';
  r.headline = '금리 변화가 고객별 채권·현금성 자산에 주는 영향을 나눴습니다';
  r.points = [PT('rate', k.f.note || '금리 인상 기대가 커지는 초기 국면')];
  r.targets = k.targets.map(({ client: c, holdings }) => {
    const bonds = holdings.filter((h) => h.type === 'bond' || h.tags.includes('long_bond'));
    const cash = holdings.filter((h) => h.tags.includes('cash_like')).reduce((s, h) => s + h.weight, 0);
    const purposeHold = /생활비|이자|정기|현금흐름/.test(`${c.goal || ''} ${c.expectation || ''}`);
    const longB = bonds.filter((h) => h.tags.includes('long_bond'));
    let response;
    let type = 'briefing';
    if (longB.length && (!purposeHold || opt === 'market_first')) {
      response = `${longB.map((h) => h.name).join(', ')}: 금리 상승 시 가격 하락. 매도 시 vs 만기 보유 시 손익 비교 제시`;
      type = 'compare';
    } else if (bonds.length && purposeHold) {
      response = `${bonds.map((h) => h.name).join(', ')}: 정기소득·만기 보유 목적이라 매도 제안 제외, 영향만 설명`;
    } else if (bonds.length) {
      response = `${bonds.map((h) => h.name).join(', ')}: 만기가 짧아 가격 하락폭은 작음. 만기 때 더 높은 금리로 재투자할 수 있다는 점 설명`;
    } else if (cash >= 20) {
      response = `현금성 ${cash}%: 단기 금리 상승 수혜. ELB 등 단기상품 전환 검토`;
      type = 'recommend';
    } else response = '채권 노출이 적어 브리핑만';
    return { id: `target:${c.id}`, clientId: c.id, name: c.name, situation: `채권 ${bonds.reduce((s, h) => s + h.weight, 0)}%, 현금성 ${cash}%`, response, type };
  });
  r.table = { title: '고객별 영향', columns: ['고객', '노출', '대응'], rows: r.targets.map((t) => [t.name, t.situation, t.response]) };
  r.rationale = ['금리 인상이 예상되는 초기라 채권·대출·현금성 자산 영향이 고객마다 다릅니다.', `X04: ${CONFLICTS.X04.options[opt]}`];
  r.executor = 'PB: 고객 안내 / 주문시스템: 매매';
  r.script = '고객님, 금리 흐름이 바뀌고 있어 보유하신 채권과 예치 자금에 어떤 영향이 있는지 말씀드리려 합니다.';
  return r;
};

// F-01 환율 변동·외화 일정 · F-03 해외투자 환헤지
D.fx = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  r.executor = 'PB: 고객 안내 / 외환시스템: 환전·송금';
  if (f.kind === 'hedge') {
    const hedged = pickProducts(k.ctx, 1, (p) => p.name.includes('(H)'));
    const open = pickProducts(k.ctx, 1, (p) => p.tags.includes('us_equity') && !p.name.includes('(H)'));
    r.type = 'compare';
    r.headline = '해외투자의 환율 영향을 나눠 설명하고 환헤지 여부를 비교하겠습니다';
    r.table = { title: '환헤지형 vs 환노출형', columns: ['구분', '원화 강세(환율 하락) 때', '원화 약세(환율 상승) 때', '맞는 고객'], rows: [['환헤지형', '환율 손실 없음', '환율 이익 없음', '달러 쓸 계획 없음, 환율 변동이 불안'], ['환노출형', '자산 가격 외에 환손실', '환이익이 손실을 일부 상쇄', '달러 자산을 분산 목적으로 보유']] };
    r.items = [...hedged, ...open].map((p) => toItem(p, 'inform', '비교 예시', `${p.desc}.`));
    r.questions = [Q('usd-use', '앞으로 달러를 쓰실 계획이 있는지'), Q('worry', '환율이 10% 움직일 때 감내할 수 있는지')];
    r.rationale = [f.statement ? `고객 발언: "${f.statement}"` : '해외자산이 없거나 환율을 걱정합니다.', '가격 변동과 환율 변동을 나눠 설명하면 판단이 쉬워집니다 (F-03).'];
    r.script = `${nm}, 해외 투자에서 걱정하신 환율 부분을 따로 떼어 설명드리겠습니다. 환율 영향을 없앤 상품과 그대로 둔 상품을 나란히 보시죠.`;
    return r;
  }
  const chg = ((f.currentRate - f.lastRate) / f.lastRate) * 100;
  if (Math.abs(chg) < k.T('P42')) return notFired(k, r, `최근 환전 대비 환율 ${pct(chg)}`);
  r.type = 'schedule';
  r.headline = '다음 송금 전에 환전 시점을 미리 의논드리겠습니다';
  r.questions = [Q('next', `다음 송금 일정과 금액 (${f.purpose})`), Q('split', '나눠서 환전하는 방법을 원하시는지')];
  r.todos = [TODO('fx', '송금 2주 전', '환율 안내와 분할 환전 일정 제안'), TODO('after', '송금 후', '남은 외화 운용 점검')];
  r.records = [REC('fx-purpose', `외화 사용 목적 등록: ${f.purpose} (신설필드 F07)`)];
  r.rationale = [`최근 환전 환율 ${f.lastRate}원 대비 지금 ${f.currentRate}원(${pct(chg)})으로 기준(±${k.T('P42')}%)을 넘었습니다.`, '환율 전망보다 송금 일정에 맞춘 분할 환전이 핵심입니다.'];
  r.script = `${nm}, 환율이 지난번 환전 때보다 ${chg > 0 ? '많이 올랐습니다' : '많이 내렸습니다'}. ${f.purpose} 일정에 맞춰 나눠서 바꾸는 방법을 미리 말씀드리려 합니다.`;
  return r;
};

// G-01 절세계좌 미보유 · G-03 금융소득종합과세
D.tax = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  if (f.kind === 'income') {
    if (f.expected < k.T('P45')) return notFired(k, r, `예상 금융소득 ${money(f.expected)}`);
    r.type = 'referral';
    r.headline = '금융소득이 종합과세 기준을 넘을 것 같아 세무 상담을 연결하겠습니다';
    r.referral = { id: 'ref:tax', to: '세무 전문가', text: '예상 금융소득과 다른 소득을 합친 세금 영향 검토' };
    r.table = { title: `예상 금융소득 ${money(f.expected)} (기준 ${money(k.T('P45'))})`, columns: ['원천', '예상 금액'], rows: f.sources.map((x) => [x.name, money(x.amount)]) };
    r.items = [svc('sep-tax', '분리과세·비과세 상품 검토 (개인투자용 국채 등)', 'inform', '세무 상담 후', '이자 수령 시기를 나누거나 분리과세 상품으로 옮기는 방안')];
    r.todos = [TODO('timing', '연말 60일 전', '남은 기간 이자·배당 수령 시기 분산 검토'), TODO('file', '5월 신고 전', '신고 준비 자료 정리')];
    r.questions = [Q('other', '타사·부동산 임대 등 다른 소득 규모')];
    r.rationale = [`올해 예상 금융소득이 ${money(f.expected)}으로 종합과세 기준(${money(k.T('P45'))})을 넘습니다.`, '타사 소득까지 합쳐야 정확해서 세무 전문가 확인이 필요합니다 (G-03).'];
    r.executor = 'PB: 고객 안내 / 세무전문가: 상담';
    r.script = `${nm}, 올해 이자와 배당이 많아 종합과세 대상이 될 수 있습니다. 세무 전문가와 함께 보시면 연말 전에 조정할 수 있는 부분이 있습니다.`;
    return r;
  }
  r.type = 'question';
  r.headline = '절세계좌가 다른 곳에 있는지부터 확인하겠습니다';
  r.questions = [Q('other-isa', '타사에 ISA·연금저축·IRP가 있는지'), Q('limit', '올해 남은 납입 한도')];
  r.table = { title: '절세계좌별 세제 혜택 (연간 납입 기준 예시)', columns: ['계좌', '혜택', '유의점'], rows: [['ISA', '순이익 200만원(서민형 400만원)까지 비과세, 초과분 9.9% 분리과세', '의무가입 3년'], ['연금저축', '납입액의 13.2~16.5% 세액공제 (한도 600만원)', '55세 이전 인출 시 기타소득세'], ['IRP', '연금저축 합산 900만원까지 세액공제', '위험자산 70% 한도']] };
  r.items = [svc('isa', 'ISA 계좌', 'inform', '확인 후 개설 검토', '세제혜택 계좌'), svc('pension', '연금저축계좌', 'inform', '확인 후 개설 검토', '세액공제')];
  r.rationale = [f.statement ? `고객 발언: "${f.statement}"` : '세제혜택 계좌 보유가 확인되지 않습니다.', '당사에는 없지만 타사에 있을 수 있어 확인 질문이 먼저입니다 (G-01).'];
  r.executor = 'PB: 고객 확인·가입 권유 / 계좌시스템: 개설';
  if (client.contactLow) r.timing = 'next';
  r.script = `${nm}, 연말정산 이야기를 하셔서요. 혹시 다른 곳에 ISA나 연금저축이 있으신지 여쭙고, 없으시면 세금 효과를 표로 보여드리겠습니다.`;
  return r;
};

// H-01 연금 준비 · H-02 연금 개시 · G-05 연금 수령 세금
D.pension = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  if (f.kind === 'start') {
    if (f.months > k.T('P71')) return notFired(k, r, `연금 개시까지 ${f.months}개월`);
    r.type = 'schedule';
    r.headline = '연금 개시 전에 수령 방법을 미리 상담하겠습니다';
    r.table = { title: '연금 수령 방법과 세금', columns: ['방법', '내용', '세금'], rows: [['분리과세', `연 ${money(k.T('P43'))} 이하 수령`, '3.3~5.5% 연금소득세'], ['종합과세 또는 16.5% 분리과세 선택', `연 ${money(k.T('P43'))} 초과 수령`, '다른 소득과 합산 여부 선택']] };
    r.questions = [Q('nps', '국민연금 예상 수령액과 개시 나이'), Q('need', '매달 필요한 생활비')];
    r.todos = [TODO('consult', `개시 ${k.T('P71')}개월 전`, '연금 수령 방법 상담 일정'), TODO('apply', '개시 1개월 전', '연금 개시 신청 (연금시스템)')];
    r.rationale = [`연금 개시가 ${f.months}개월 남았습니다.`, `연간 수령액이 ${money(k.T('P43'))}을 넘으면 과세 방식이 달라져 수령 계획이 먼저입니다.`];
    r.executor = 'PB: 상담 / 연금시스템: 개시 신청';
    r.script = `${nm}, 연금 받으실 시기가 다가와 수령 방법을 미리 의논드리려 합니다. 얼마씩 받느냐에 따라 세금이 달라집니다.`;
    return r;
  }
  const age = client.profile?.age;
  const [minAge, maxAge, maxBalance] = k.Ts('P46', 'P47', 'P48');
  if (age < minAge || age > maxAge || f.balance > maxBalance) return notFired(k, r, `${age}세, 연금 잔고 ${money(f.balance)}`);
  const need = fundNeed(k);
  r.records = [REC('pension', '연금 준비 필요 고객 표시')];
  if (need) {
    r.type = 'schedule';
    r.headline = `${need.title} 이후에 연금 준비를 상담하겠습니다`;
    r.holds = [HOLD('after-need', `${need.when} ${need.title} 전까지 연금 신규 납입 권유 보류`)];
    r.todos = [TODO('after', `${need.title} 후 1개월`, '연금저축·IRP 상담')];
    r.rationale = [`${age}세인데 연금저축·IRP가 ${f.balance ? money(f.balance) : '없'}${f.balance ? '뿐입' : '습'}니다.`, `다만 ${need.title}(${need.amount})이 먼저라 순서를 미룹니다.`];
    r.timing = 'next';
  } else {
    r.type = 'recommend';
    r.headline = '연금저축·IRP로 노후 준비를 시작하시도록 제안하겠습니다';
    r.items = [svc('pension', '연금저축계좌', 'buy', '연 600만원 한도', '세액공제 13.2~16.5%'), svc('irp', 'IRP', 'buy', '연금저축 합산 900만원 한도', '추가 세액공제, 위험자산 70% 한도')];
    r.rationale = [`${age}세인데 연금 잔고가 ${money(f.balance)}으로 기준(${money(k.T('P48'))}) 이하입니다 (H-01).`];
  }
  r.executor = 'PB: 상품 권유 / 계좌시스템: 개설';
  r.script = `${nm}, 노후 준비 계좌가 아직 적어서 말씀드립니다. ${need ? `${need.title}이 끝나면 다시 이야기 나누시죠.` : '세금 혜택이 있는 계좌부터 시작하시면 좋겠습니다.'}`;
  return r;
};

// I-01 헤리티지 잠재고객 · I-02 자녀 명의 자금 이전
D.heritage = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  r.mode = 'judge';
  if (f.kind === 'transfer') {
    if (f.amount < k.T('P49') * 10000) return notFired(k, r, `자녀 계좌 이체 ${money(f.amount)}`);
    r.type = 'question';
    r.headline = '자녀 계좌로 옮긴 돈이 증여인지부터 확인하겠습니다';
    r.questions = [Q('kind', '증여인지, 빌려준 것인지, 생활비 지원인지'), Q('history', '최근 10년 안에 같은 자녀에게 증여한 이력')];
    r.table = { title: '증여세 확인 항목', columns: ['항목', '내용'], rows: [['성년 자녀 증여재산공제', '10년 합산 5,000만원'], ['신고 기한', '증여일이 속한 달 말일부터 3개월'], ['대여로 볼 경우', '차용증·이자 지급 기록 필요']] };
    r.todos = [TODO('report', '이체일로부터 2개월 안에', '증여세 신고 필요 여부 검토')];
    r.referral = { id: 'ref:tax', to: '세무 전문가', text: '증여·대여 구분과 신고 상담' };
    r.rationale = [`${f.to} 계좌로 ${money(f.amount)}이 이체됐습니다 (기준 ${k.T('P49')}억원).`, '증여 여부에 따라 신고 의무가 생기므로 확인이 먼저입니다 (I-02).'];
    r.executor = 'PB: 고객 확인 / 세무전문가: 상담';
    r.script = `${nm}, ${f.to} 계좌로 큰 금액을 옮기신 것을 봤습니다. 증여로 보면 신고 기한이 있어서, 어떤 성격의 돈인지 여쭤봐도 될까요?`;
    return r;
  }
  r.type = 'referral';
  r.headline = '재산 정리 고민을 헤리티지 전문가와 연결하겠습니다';
  r.referral = { id: 'ref:heritage', to: '헤리티지(자산승계) 전문가', text: '이전 대상·시기·배분 원칙 정리와 상속 절차 상담' };
  r.records = [REC('heritage', '헤리티지 잠재고객 표시')];
  r.questions = [Q('who', '재산을 물려주실 대상과 시기에 대한 생각'), Q('family', '가족과 이미 이야기된 부분이 있는지')];
  r.holds = [HOLD('products', '이번 상담에서는 상품 제안을 하지 않음')];
  r.rationale = [f.statement ? `고객 발언: "${f.statement}"` : '승계 관련 언급이 있었습니다.', '감정적으로 민감한 주제라 상품보다 전문가 연결과 경청이 먼저입니다 (I-01).'];
  if (client.profile?.age >= k.T('P55')) r.records.push(REC('elder', '고령 고객: 가족 동석 여부는 고객 의사로 결정'));
  r.executor = 'PB: 전문가 연결';
  r.timing = 'week';
  r.script = `${nm}, 지난번 말씀하신 재산 정리 고민은 서두르실 일은 아니지만, 미리 생각해 두시면 마음이 편하실 겁니다. 전문가와 한번 이야기해 보시겠어요?`;
  return r;
};

// J-02 결혼 · J-04 소득 변화 · J-05 의료비·부양비
D.life_event = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  r.records = [REC('event', `생애 이벤트 등록: ${f.title}`)];
  r.executor = 'PB: 상담';
  if (f.kind === 'wedding') {
    const shortP = short(k, 2, f.months);
    r.type = 'recommend';
    r.headline = '결혼 자금은 따로 떼어 안전하게 두시도록 제안하겠습니다';
    r.items = shortP.map((p) => toItem(p, 'buy', `결혼 자금 ${money(f.amount)}`, `${f.months}개월 안에 쓸 돈이라 원금 변동이 작은 상품에 둡니다.`));
    const risky = k.holdings.filter((h) => h.risk <= 2).reduce((s, h) => s + h.weight, 0);
    if (risky * client.totalAssets / 100 >= f.amount && cashOf(k) < f.amount) {
      r.table = { title: '결혼 자금 마련', columns: ['구분', '금액'], rows: [['필요 자금', money(f.amount)], ['현금성 자산', money(cashOf(k))], ['위험자산에서 옮길 금액', money(f.amount - cashOf(k))]] };
      r.points = [PT('move', '결혼 자금이 위험자산에 들어 있어 일부를 나눠 옮기는 일정이 필요')];
    }
    r.questions = [Q('date', '결혼 날짜와 필요한 시점별 금액 (예식·신혼집)')];
    r.todos = [TODO('remind', `필요일 ${k.T('P15')}일 전`, '자금 준비 상태 점검')];
    r.rationale = [`${f.months}개월 뒤 ${f.title}에 ${money(f.amount)}이 필요합니다 (J-02).`, 'G-05: 12개월 안에 쓸 자금은 원금 변동이 작은 상품으로 먼저 확보합니다.'];
    r.cites.push('ringFence');
    r.script = `${nm}, 결혼 축하드립니다! 결혼 자금은 투자 수익보다 확실하게 준비하는 게 중요해서, 따로 떼어 두는 방법을 말씀드리겠습니다.`;
    return r;
  }
  if (f.kind === 'income_drop') {
    const gap = f.monthlyGap * f.months;
    r.type = 'schedule';
    r.headline = '휴직 기간 동안 적립 금액을 조정하고 생활비 잔고를 확보하겠습니다';
    r.table = { title: `${f.title} 기간 현금흐름`, columns: ['항목', '금액'], rows: [['월 소득 감소', money(f.monthlyGap)], ['기간', `${f.months}개월`], ['기간 중 부족액', money(gap)], ['현재 현금성 자산', money(cashOf(k))]] };
    r.questions = [Q('period', '휴직 기간과 휴직 중 급여 수준'), Q('keep', '적립식 납입을 줄일지, 잠시 멈출지')];
    r.todos = [TODO('adjust', '휴직 시작 1개월 전', '적립 금액 조정 (납입 설계 변경)'), TODO('return', '복직 시점', '적립 재개 상담')];
    r.holds = [HOLD('new', '휴직 기간에는 신규 투자 제안 보류')];
    r.rationale = [`${f.title}으로 월 ${money(f.monthlyGap)} 소득이 줄어듭니다 (J-04).`, '고객이 요청한 "납입 설계가 바뀔 때"에 해당해 연락이 필요합니다.'];
    r.timing = 'week';
    r.script = `${nm}, 납입 설계를 바꿔야 할 때라 연락드렸습니다. 휴직 기간에 적립 금액을 어떻게 할지, 생활비를 얼마나 두실지 정해 두면 좋겠습니다.`;
    return r;
  }
  // 의료비·부양비
  const monthlyIncome = f.monthlyIncome;
  r.type = 'compare';
  r.headline = '매달 드는 간병비를 이자·배당으로 감당할 수 있는지 계산했습니다';
  r.table = { title: `월 ${money(f.monthly)} 부담 충당 방법`, columns: ['방법', '월 금액', '유의점'], rows: [['현재 이자·배당 수령', money(monthlyIncome), monthlyIncome >= f.monthly ? '충당 가능' : `월 ${money(f.monthly - monthlyIncome)} 부족`], ['예수금·만기 자금 사용', money(cashOf(k)), '언제까지 버틸 수 있는지 확인'], ['일부 환매', '-', '환매 소요일과 세금 확인']] };
  r.questions = [Q('period', '간병이 얼마나 이어질지'), Q('share', '형제자매와 비용을 나누는지')];
  r.rationale = [`매달 ${money(f.monthly)}이 새로 나갑니다 (J-05).`, '이자·배당만으로 부족하면 어디서 꺼낼지 미리 정해 두어야 손실 매도를 피할 수 있습니다.'];
  r.script = `${nm}, 부모님 간병비 걱정이 크시죠. 지금 받으시는 이자와 배당으로 얼마나 감당되는지, 부족하면 어디서 꺼내는 게 나은지 정리해 봤습니다.`;
  return r;
};

// K-01 반복 매매 · K-05 추격 매수 · K-08 결정 지연 (충돌 X09)
D.behavior = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  r.executor = 'PB: 상담';
  r.mode = 'judge';
  if (f.kind === 'churn') {
    if (f.trades < k.T('P51')) return notFired(k, r, `한 달 ${f.trades}회 매매`);
    r.type = 'coaching';
    r.headline = '잦은 매매의 비용을 숫자로 보여드리고 기준을 함께 정하겠습니다';
    r.table = { title: `최근 ${k.T('P52')}개월 매매 집계`, columns: ['항목', '값'], rows: [['같은 종목 매매 횟수', `${f.trades}회`], ['매매 금액', money(f.turnover)], ['실현손익', money(f.realized)], ['수수료·세금', money(f.costs)]] };
    r.points = [PT('cost', `실현손익 대비 비용이 ${Math.round((f.costs / Math.max(1, Math.abs(f.realized))) * 100)}%입니다`), PT('rule', '사고팔 기준(가격·기간)을 미리 정해 두기')];
    r.rationale = [`같은 종목을 한 달에 ${f.trades}회 사고팔았습니다 (기준 ${k.T('P51')}회).`];
    r.script = `${nm}, 최근 매매를 정리해 보니 비용이 꽤 나갔습니다. 숫자로 한번 같이 보시고, 사고파는 기준을 정해 두면 어떨까요?`;
    return r;
  }
  if (f.kind === 'theme') {
    r.type = 'coaching';
    r.headline = '관심 테마를 사기 전에 독립적인 근거를 같이 보겠습니다';
    r.questions = [Q('why', '이 테마에 관심을 갖게 된 계기'), Q('period', '얼마 동안 보유할 생각인지')];
    r.points = [PT('valuation', '최근 상승률과 실적·밸류에이션을 나눠 보기'), PT('source', `정보 출처(${f.source})와 반대 의견 함께 보기`)];
    const conc = k.holdings.filter((h) => h.tags.includes(f.tag)).reduce((s, h) => s + h.weight, 0);
    if (conc >= k.T('P17')) r.holds = [HOLD('add', `이미 해당 테마 비중이 ${conc}%라 추가 매수 제안은 하지 않고 정보만 제공 (X05)`)];
    r.rationale = [`고객 발언: "${f.statement}"`, conc >= k.T('P17') ? `이미 같은 테마 비중이 ${conc}%입니다.` : '충분한 검토 없이 외부 정보로 투자하려는 상황입니다 (K-05).'];
    r.script = `${nm}, 관심 가지신 종목들 저도 찾아봤습니다. 오른 이유와 지금 가격이 적정한지 근거를 나눠서 같이 보시면 판단에 도움이 될 겁니다.`;
    return r;
  }
  const opt = k.conflict('X09');
  r.type = 'schedule';
  r.headline = opt === 'protect_first' ? '결정을 재촉하지 않고 연락 간격을 늘리겠습니다' : '결정하실 때까지 정해진 주기로 다시 연락드리겠습니다';
  r.points = [PT('cause', '미루는 이유가 손실 걱정인지, 이해 부족인지, 시점 고민인지 파악'), PT('split', '한 번에 정하기 어렵다면 나눠서 시작하는 방법 안내')];
  r.questions = [Q('block', '결정이 어려운 가장 큰 이유')];
  r.todos = opt === 'protect_first' ? [TODO('soft', '3주 뒤', '정보 제공 중심 안부 연락 (결정 요구 없음)')] : [TODO('remind', '매주', '결정 여부 확인 연락')];
  r.records = [REC('delay', '결정 지연 고객 표시 (리마인드 주기 조정)')];
  r.rationale = [`상담 ${f.meetings}회 동안 결정을 미뤘습니다 (K-08).`, `X09: ${CONFLICTS.X09.options[opt]}`];
  r.timing = opt === 'protect_first' ? 'next' : 'week';
  r.script = `${nm}, 서두르실 필요는 없습니다. 어떤 점이 가장 고민되시는지만 여쭤보고, 필요한 자료를 정리해 드리겠습니다.`;
  return r;
};

// L-05·L-06 후속 관리 · L-07 자금 유출 · L-10 금융사기 의심
D.admin = (k, r) => {
  const { f, client } = k;
  const nm = honor(client);
  if (f.kind === 'fraud') {
    r.type = 'alert';
    r.headline = '금융사기 의심 정황이 있어 계좌 점검을 요청하겠습니다';
    r.alerts = [ALERT('flag', '금융사기 의심 표시'), ALERT('account', `최근 출금·이체 점검: ${f.flow}`)];
    r.todos = [TODO('cpd', '오늘', '소비자보호 부서에 공유하고 주문·출금 정지 필요 여부 판단 요청'), TODO('call', '오늘', '고객에게 리딩방 수법 안내 (송금 요구·수익 보장은 사기)')];
    r.holds = [HOLD('products', '상품 제안 중단')];
    r.rationale = [`상담 기록: "${f.statement}"`, '수익 보장·리딩방은 대표적인 투자사기 수법입니다 (L-10). 고객 보호가 다른 제안보다 먼저입니다.'];
    r.executor = 'PB·소비자보호 부서: 판단 / 계좌시스템: 정지';
    r.mode = 'judge';
    r.timing = 'now';
    r.script = `${nm}, 말씀하신 리딩방은 요즘 피해가 많은 방식이라 걱정돼서 연락드렸습니다. 혹시 돈을 보내라거나 수익을 보장한다는 말을 들으셨는지 여쭤봐도 될까요?`;
    return r;
  }
  if (f.kind === 'outflow') {
    if (f.pct < k.T('P59')) return notFired(k, r, `30일 유출 ${f.pct}%`);
    r.type = 'question';
    r.headline = '자산이 빠져나간 배경을 조심스럽게 여쭙겠습니다';
    r.questions = [Q('why', '자금이 필요하셨던 일이 있는지 (안부 중심으로)'), Q('service', '저희 서비스에 아쉬운 점이 있었는지')];
    r.records = [REC('outflow', `자금 유출 ${f.pct}% (${f.to})`)];
    r.rationale = [`최근 ${k.T('P60')}일간 금융자산의 ${f.pct}%가 ${f.to}로 나갔습니다 (L-07).`, '이유를 캐묻기보다 안부와 도울 일을 여쭙는 방식이 좋습니다.'];
    r.executor = 'PB: 고객 확인·상담';
    r.script = `${nm}, 요즘 어떻게 지내시는지 궁금해 연락드렸습니다. 혹시 자금 쓰실 일이 있으셨다면 제가 도울 부분이 있을지 여쭙고 싶습니다.`;
    return r;
  }
  if (f.months < k.T('P58')) return notFired(k, r, `마지막 상담 ${f.months}개월 전`);
  r.type = 'schedule';
  r.headline = client.contactLow ? '전화 대신 자산점검 리포트를 보내 드리겠습니다' : '오랜만에 정기 자산점검을 제안하겠습니다';
  r.todos = [TODO('report', '이번 주', '자산점검 리포트 초안 작성 (발송시스템)'), TODO('next', `${client.contactLow ? '고객 요청 시' : '2주 안'}`, '점검 상담 일정 제안')];
  r.records = [REC('cycle', '정기 점검 주기 등록 (신설필드 F09)')];
  r.rationale = [`마지막 상담 후 ${f.months}개월이 지났습니다 (기준 ${k.T('P58')}개월).`, client.contactLow ? '연락을 줄여 달라는 고객이라 리포트 발송만 하고 전화는 하지 않습니다.' : '변화를 놓치지 않도록 정기 점검이 필요합니다.'];
  r.executor = 'PB: 연락 / 발송시스템: 리포트 발송';
  r.timing = client.contactLow ? 'none' : 'week';
  r.script = client.contactLow ? '(전화하지 않고 리포트만 보냅니다.)' : `${nm}, 오랜만에 연락드립니다. 그동안 시장이 많이 움직여 자산 현황을 한번 같이 점검해 보시면 좋겠습니다.`;
  return r;
};

// 자유형 커스텀 안건 (정책관리자 신규 등록 또는 PB 현장 사례 제보 게시용)
D.custom = (k, r) => {
  const { f = {}, client, kase } = k;
  const nm = honor(client);
  r.type = f.defaultAction && ACTIONS[f.defaultAction] ? f.defaultAction : 'question';
  r.headline = f.headline || `${kase.title}에 대한 맞춤 대응을 제안하겠습니다`;
  r.rationale = (Array.isArray(f.rationale) && f.rationale.length)
    ? f.rationale
    : [kase.trigger, ...(kase.situation || []).slice(0, 2)].filter(Boolean);
  r.questions = (Array.isArray(f.questions) && f.questions.length)
    ? f.questions.map((q, i) => (typeof q === 'string' ? Q(`cq${i}`, q) : q))
    : [Q('cq0', '고객의 자금 일정과 최우선 목표를 먼저 확인하겠습니다')];
  if (Array.isArray(f.points) && f.points.length) {
    r.points = f.points.map((p, i) => (typeof p === 'string' ? PT(`cp${i}`, p) : p));
  }
  if (Array.isArray(f.todos) && f.todos.length) {
    r.todos = f.todos.map((t, i) => (typeof t === 'string' ? TODO(`ct${i}`, '이번 주', t) : t));
  }
  if (Array.isArray(f.holds) && f.holds.length) {
    r.holds = f.holds.map((h, i) => (typeof h === 'string' ? HOLD(`ch${i}`, h) : h));
  }
  if (Array.isArray(f.risks) && f.risks.length) {
    r.risks = f.risks.filter(Boolean);
  }
  r.mode = f.mode && EXECUTION_MODES[f.mode] ? f.mode : 'confirm';
  r.timing = f.timing && TIMINGS[f.timing] ? f.timing : 'week';
  r.executor = f.executor || 'PB: 고객 확인·상담';
  r.script = f.script || `${nm}, ${kase.title} 관련해서 현재 상황을 점검하고 고객님 계획에 맞는 방향을 함께 상의드리고자 연락드렸습니다.`;
  return r;
};

export const DETECTORS = Object.keys(D);
export const DETECTOR_LABELS = {
  idle_cash: '유휴 자금', els_redeem: 'ELS 상환 재투자', maturity: '만기 도래', fund_need: '목적자금', profit_take: '평가이익', loss_review: '평가손실',
  concentration: '집중·중복', suitability: '성향 불일치', els_ki: 'ELS 낙인 근접', market_drop: '시장 급락', rate_change: '금리 변동', fx: '환율·해외투자',
  tax: '세무', pension: '연금', heritage: '증여·승계', life_event: '생애 이벤트', behavior: '투자 행동', admin: '고객관리·내부통제', custom: '자유형 현장 사례',
};

// ---------- 제안 유형 맞춤 ----------
const GENERIC = {
  recommend: ['운용할 상품 후보를 제안하겠습니다', '상황에 맞는 운용 방법을 몇 가지 준비했습니다. 기대효과와 손실 가능성을 함께 말씀드리겠습니다.'],
  new_product: ['조건을 먼저 설명하고 신규 상품을 안내하겠습니다', '새 상품의 조건과 손실 가능성을 먼저 설명드리고, 다른 대안과 비교해 보시도록 하겠습니다.'],
  rebalance: ['보유 비중을 조정하는 방안을 드리겠습니다', '지금 구성에서 일부를 줄이고 나누는 방안을 말씀드리겠습니다.'],
  compare: ['선택지를 표로 비교해 드리겠습니다', '몇 가지 방법을 나란히 놓고 장단점을 비교해 드리겠습니다.'],
  question: ['제안하기 전에 확인할 것부터 여쭙겠습니다', '말씀드리기 전에 몇 가지 여쭤보고 싶은 것이 있습니다.'],
  briefing: ['매매 권유 없이 상황만 설명드리겠습니다', '지금 매매를 권하려는 것은 아니고, 어떤 영향이 있는지 설명드리겠습니다.'],
  coaching: ['투자 습관을 함께 점검하겠습니다', '숫자를 같이 보면서 앞으로의 기준을 정해 보면 좋겠습니다.'],
  schedule: ['지금은 일정만 잡아 두겠습니다', '지금 결정하실 필요는 없고, 적당한 시점에 다시 말씀드리겠습니다.'],
  referral: ['전문가 상담을 연결하겠습니다', '이 부분은 전문가와 함께 보시는 것이 정확해서 상담을 연결해 드리겠습니다.'],
  hold: ['지금은 제안을 미루겠습니다', '지금은 새로 권해 드릴 때가 아니라서, 상황이 정리된 뒤 다시 말씀드리겠습니다.'],
  alert: ['내부통제 점검이 먼저 필요합니다', '확인이 필요한 부분이 있어 먼저 연락드렸습니다.'],
  no_action: ['이번에는 움직이지 않고 지켜보겠습니다', '(먼저 연락하지 않습니다.)'],
};

function adapt(type, r, k) {
  if (type === r.type) return;
  const ensure = (key, val) => {
    if (!r[key] || (Array.isArray(r[key]) && !r[key].length)) r[key] = val;
  };
  switch (type) {
    case 'no_action':
      r.items = [];
      r.questions = [];
      r.points = [];
      r.referral = null;
      r.todos = [TODO('recheck', '한 달 뒤 또는 고객 이벤트 시점', '다시 점검')];
      break;
    case 'briefing':
      r.items = r.items.map((i) => ({ ...i, side: 'inform', weightText: '정보 제공' }));
      ensure('points', r.rationale.map((t, i) => PT(`r${i}`, t)));
      break;
    case 'question':
      r.items = r.items.map((i) => ({ ...i, side: 'inform', weightText: '확인 후 검토' }));
      ensure('questions', [Q('intent', '고객의 현재 계획과 의향')]);
      break;
    case 'recommend':
    case 'new_product':
      if (!r.items.some((i) => i.side === 'buy' || i.side === 'inform') && k.client) r.items.push(...pickProducts(k.ctx, 2, notEls).map((p) => toItem(p, 'buy', '상담 후 결정', reasonFor(p, k.ctx))));
      break;
    case 'rebalance':
      if (!r.items.some((i) => i.side === 'reduce') && k.client) {
        const top = [...k.holdings].filter((h) => !h.tags.includes('cash_like')).sort((a, b) => b.weight - a.weight)[0];
        const p = top && k.products.find((x) => x.id === top.productId);
        if (p) r.items.push(toItem(p, 'reduce', `비중 ${top.weight}% → ${Math.max(0, top.weight - 10)}%`, '가장 큰 비중을 일부 줄입니다.'));
      }
      break;
    case 'compare':
      ensure('table', { title: '선택지 비교', columns: ['선택지', '내용'], rows: [['현재 유지', '지금 구성 그대로'], ['제안안', r.headline]] });
      break;
    case 'coaching':
      ensure('points', r.rationale.map((t, i) => PT(`r${i}`, t)));
      r.items = [];
      break;
    case 'schedule':
      r.items = [];
      ensure('todos', [TODO('followup', '다음 상담 전', '후속 연락')]);
      break;
    case 'referral':
      ensure('referral', { id: 'ref:expert', to: '세무·자산관리 전문가', text: '전문가 상담 연결' });
      r.items = [];
      break;
    case 'hold':
      r.items = r.items.filter((i) => i.side === 'reduce' || (i.risk != null && i.risk >= 5));
      ensure('holds', [HOLD('new', '확인 전까지 신규 상품 제안 보류')]);
      break;
    case 'alert':
      ensure('alerts', [ALERT('check', '내부통제 부서 확인 요청')]);
      r.items = [];
      break;
    default:
  }
  r.headline = GENERIC[type][0];
  r.script = k.client ? `${honor(k.client)}, ${GENERIC[type][1]}` : `고객님, ${GENERIC[type][1]}`;
}

// 시장×고객 종합 점검 제안서를 새 제안 유형으로 바꿀 때 쓴다. 상품 구성은 그대로 두고 유형에 맞게 걸러낸다.
export function retype(p, type, client) {
  const r = { ...p, type: p.action, questions: p.questions || [], todos: p.todos || [], records: [], referral: null, holds: [], points: [], alerts: [], targets: [], table: p.table || null };
  adapt(type, r, { client, ctx: null, holdings: [], products: [] });
  const { type: _drop, ...rest } = r;
  return { ...rest, action: type, actionLabel: ACTIONS[type], risks: r.items.length ? p.risks : [], nextStep: type === 'no_action' ? '먼저 연락하지 않음' : p.nextStep };
}

const TIMING_STEP = { now: '오늘 바로 연락', week: '이번 주 안에 상담', next: '다음 정기 상담 때 다루기', none: '먼저 연락하지 않음' };

export function components(p) {
  return [
    ...p.questions.map((x) => ({ id: x.id, kind: '질문', text: x.text })),
    ...p.items.map((x) => ({ id: `item:${x.productId}`, kind: '상품', text: `${x.name} (${x.weightText})` })),
    ...(p.table ? [{ id: 'table', kind: '비교표', text: p.table.title }] : []),
    ...p.points.map((x) => ({ id: x.id, kind: '상담 포인트', text: x.text })),
    ...p.targets.map((x) => ({ id: x.id, kind: '대상 고객', text: `${x.name}: ${x.response}` })),
    ...p.todos.map((x) => ({ id: x.id, kind: '할 일', text: `${x.when}: ${x.text}` })),
    ...p.records.map((x) => ({ id: x.id, kind: '기록', text: x.text })),
    ...p.holds.map((x) => ({ id: x.id, kind: '보류·제외', text: x.text })),
    ...p.alerts.map((x) => ({ id: x.id, kind: '점검', text: x.text })),
    ...(p.referral ? [{ id: p.referral.id, kind: '전문가 연결', text: `${p.referral.to}: ${p.referral.text}` }] : []),
  ];
}

// 안건 데이터에 고객 변형(overlay)을 얹는다. 같은 고객이라도 안건마다 상황이 다르다.
export function applyOverlay(client, overlay = {}) {
  if (!client) return null;
  return {
    ...client,
    ...(overlay.set || {}),
    profile: { ...client.profile, ...(overlay.set?.profile || {}) },
    holdings: [...(overlay.holdings || client.holdings), ...(overlay.addHoldings || [])],
    events: [...(overlay.replaceEvents || client.events || []), ...(overlay.events || [])],
    notes: [...(overlay.notes || []), ...(client.notes || [])],
    flags: { ...(client.flags || {}), ...(overlay.flags || {}) },
  };
}

export function caseClients(kase, clients) {
  const byId = new Map(clients.map((c) => [c.id, c]));
  const main = kase.clientId ? applyOverlay(byId.get(kase.clientId), kase.overlay) : null;
  const targets = (kase.targets || []).map((t) => applyOverlay(byId.get(t.clientId), t.overlay)).filter(Boolean);
  return { client: main, targets };
}

export function buildCaseProposal({ kase, market: rawMarket = null, client = null, targets = [], products, rules = [], thresholds = [], traits = { activity: 50, boldness: 50 }, overrides = {} }) {
  const market = rawMarket ? adjustedMarket(rawMarket, client, rules) : null;
  const scenario = { market, client, caseId: kase.id, detector: kase.detector };
  const applied = rules.filter((r) => r.rule?.type === 'traitShift' && ruleMatches(r.rule.when, scenario));
  const finalTraits = {
    activity: clamp(traits.activity + (overrides.activityDelta || 0) + applied.reduce((s, r) => s + (r.rule.activity || 0), 0)),
    boldness: clamp(traits.boldness + (overrides.boldnessDelta || 0) + applied.reduce((s, r) => s + (r.rule.boldness || 0), 0)),
  };
  const cited = [];
  const cite = (r) => r && !cited.some((c) => c.id === r.id) && cited.push({ id: r.id, layer: r.layer || 'company', text: r.text });

  // 기준값: 승인된 조정이 있으면 그 값을 쓴다.
  const used = new Map();
  const T = (id) => {
    const base = thresholds.find((t) => t.id === id);
    const approved = rules.filter((r) => r.rule?.type === 'threshold' && r.rule.param === id).at(-1);
    if (approved) cite(approved);
    const value = approved ? approved.rule.value : base?.value;
    used.set(id, { ...(base || { id, label: id, unit: '' }), value, default: base?.value });
    return value;
  };
  const conflictsApplied = [];
  const conflict = (id) => {
    const approved = rules.filter((r) => r.rule?.type === 'conflictPriority' && r.rule.conflict === id).at(-1);
    if (approved) cite(approved);
    const option = overrides.conflict?.[id] || approved?.rule.option || CONFLICTS[id].default;
    if (!conflictsApplied.some((c) => c.id === id)) conflictsApplied.push({ id, title: CONFLICTS[id].title, option, label: CONFLICTS[id].options[option], options: CONFLICTS[id].options });
    return option;
  };
  const ctxMarket = market || NEUTRAL_MARKET;
  const holdings = client ? enrichHoldings(client, ctxMarket, products) : [];
  const ctx = client ? { market: ctxMarket, client, products, rules, traits: finalTraits, overrides, scenario } : null;
  const k = {
    kase, f: kase.facts || {}, client, market, holdings, products, rules, ctx, T, Ts: (...ids) => ids.map(T), conflict,
    targets: targets.map((c) => ({ client: c, holdings: enrichHoldings(c, ctxMarket, products) })),
    usedText: () => [...used.values()].map((u) => `${u.label} ${u.value}${u.unit || ''}`).join(', '),
  };
  const r = { fired: true, type: 'no_action', headline: '', rationale: [], script: '', questions: [], items: [], table: null, extraTable: null, todos: [], records: [], referral: null, holds: [], points: [], alerts: [], targets: [], executor: '', mode: 'confirm', timing: 'week', cites: [] };
  D[kase.detector](k, r);

  // 제안 유형: 대화 지시 > 승인된 안건·유형 규칙 > 감지기 판단
  const pref = rules.filter((x) => x.rule?.type === 'actionPreference' && x.rule.when && ruleMatches(x.rule.when, scenario) && (x.rule.when.case || x.rule.when.detector || x.rule.when.clientType || x.rule.when.marketType))
    .sort((a, b) => specificity(b.rule) - specificity(a.rule))[0];
  let type = r.type;
  if (overrides.forceAction && ACTIONS[overrides.forceAction]) type = overrides.forceAction;
  else if (pref) {
    type = pref.rule.action;
    cite(pref);
  }
  const notes = [];
  if (client && !client.riskGrade && ['recommend', 'new_product', 'rebalance'].includes(type) && ruleOf(rules, 'requireProfile')) {
    notes.push('blocked_by_profile');
    type = 'question';
    r.cites.push('requireProfile');
  }
  adapt(type, r, k);

  // 승인된 구성 제외 규칙과 대화에서 뺀 상품
  const bans = rules.filter((x) => x.rule?.type === 'componentBan' && ruleMatches(x.rule.when, scenario));
  const banned = new Set(bans.map((x) => x.rule.component));
  for (const b of bans) cite(b);
  const keep = (x) => !banned.has(x.id);
  for (const key of ['questions', 'todos', 'records', 'holds', 'points', 'alerts', 'targets']) r[key] = r[key].filter(keep);
  if (r.referral && banned.has(r.referral.id)) r.referral = null;
  if (r.table && banned.has('table')) r.table = null;
  r.items = r.items.filter((i) => !banned.has(`item:${i.productId}`) && !(overrides.removed || []).includes(i.productId));
  if (client && ctx && !['no_action', 'schedule', 'referral', 'alert', 'coaching'].includes(type)) {
    for (const id of overrides.added || []) {
      const p = products.find((x) => x.id === id);
      if (p && !blockedReason(p, ctx) && !r.items.some((i) => i.productId === id)) r.items.push(toItem(p, type === 'rebalance' || type === 'recommend' ? 'buy' : 'inform', '상담 후 결정', 'PB 요청으로 포함'));
    }
  }

  const timingRule = rules.filter((x) => x.rule?.type === 'timing' && ruleMatches(x.rule.when, scenario)).sort((a, b) => specificity(b.rule) - specificity(a.rule))[0];
  if (timingRule) {
    r.timing = timingRule.rule.timing;
    cite(timingRule);
  }
  const execRule = rules.filter((x) => x.rule?.type === 'execution' && ruleMatches(x.rule.when, scenario)).sort((a, b) => specificity(b.rule) - specificity(a.rule))[0];
  if (execRule) {
    r.mode = execRule.rule.mode;
    cite(execRule);
  }

  // 승인된 시황별 상품 체크 규칙(marketRule) 및 구조화 패치 규칙(proposalPatch) 적용
  applyMarketRules(r, rules, { market, kase, cite });
  const patchBlocked = [];
  const patchRules = rules.filter((x) => x.rule?.type === 'proposalPatch' && ruleMatches(x.rule.when, scenario));
  for (const pr of patchRules) {
    const res = applyProposalPatches(r, pr.rule.ops || [], { client, rules, products, scenario, layer: pr.layer || 'company', kase });
    if (res.actionOverride && ACTIONS[res.actionOverride]) {
      type = res.actionOverride;
      adapt(type, r, k);
    }
    if (res.applied.length) cite(pr);
    patchBlocked.push(...res.blocked);
  }
  if (overrides.patches?.length) {
    const res = applyProposalPatches(r, overrides.patches, { client, rules, products, scenario, layer: 'pb', kase });
    if (res.actionOverride && ACTIONS[res.actionOverride]) {
      type = res.actionOverride;
      adapt(type, r, k);
    }
    patchBlocked.push(...res.blocked);
  }
  if (type === 'no_action') r.timing = 'none';

  for (const t of r.cites) cite(ruleOf(rules, t));
  if (type === 'no_action') cite(ruleOf(rules, 'respectNoAction'));
  for (const x of rules) {
    if (x.rule?.type === 'productBan' && ruleMatches(x.rule.when, scenario)) cite(x);
    if (x.rule?.type === 'traitBias' && x.layer === 'pb') cite(x);
  }
  for (const x of applied) cite(x);

  const risks = client && ctx ? buildRisks(r.items.filter((i) => i.type !== 'service'), { ...ctx, analysis: { holdings } }) : [];
  const usedList = [...used.values()];
  const proposal = {
    action: type,
    actionLabel: ACTIONS[type],
    headline: r.headline,
    rationale: r.rationale,
    items: r.items,
    questions: r.questions,
    table: r.table,
    extraTable: r.extraTable,
    todos: r.todos,
    records: r.records,
    referral: r.referral,
    holds: r.holds,
    points: r.points,
    alerts: r.alerts,
    targets: r.targets,
    risks,
    script: r.script,
    nextStep: `${TIMING_STEP[r.timing]} · ${EXECUTION_MODES[r.mode]}${r.executor ? ` (${r.executor})` : ''}`,
    timing: r.timing,
    mode: r.mode,
    executor: r.executor,
    situation: {
      category: kase.category, categoryLabel: CATEGORIES[kase.category], nature: kase.nature, natureLabel: NATURES[kase.nature],
      ruleIds: kase.ruleIds, title: kase.title, trigger: kase.trigger, facts: kase.situation || [], fired: r.fired,
      thresholds: usedList, conflicts: conflictsApplied,
    },
    marketRead: market?.aiView || null,
    clientRead: client ? { summary: `${client.tagline}. ${kase.trigger}`, points: (client.concerns || []).map((c) => `우려: ${c}`), unknowns: client.unknowns || [] } : null,
    citations: cited,
    traits: finalTraits,
    notes,
    ...(patchBlocked.length ? { blockedPatches: patchBlocked } : {}),
    source: 'rule',
  };
  proposal.components = components(proposal);
  return proposal;
}

