// 수습 PB '새봄' 초상. 복장 5종 × 표정 4종의 일러스트를 성향과 경력에 맞게 고른다.
const MOODS = ['normal', 'smile', 'thinking', 'worried'];

export function portraitLook({ activity = 50, boldness = 50, level = '수습' } = {}) {
  if (level === '시니어') return 'senior';
  if (boldness <= 35) return 'calm';
  if (boldness >= 65) return 'bold';
  if (activity >= 65) return 'active';
  return 'base';
}

// 그림은 브라우저에 하루 동안 저장된다. 그림을 교체하면 이 값을 바꿔야 새 그림이 바로 보인다.
const IMG_VERSION = 2;
const src = (look, mood) => `/img/saebom/${look}_${mood}.webp?v=${IMG_VERSION}`;
const preloaded = new Set();

// 표정이 바뀔 때 깜빡이지 않도록 같은 복장의 표정을 미리 받아 둔다.
function preload(look) {
  if (preloaded.has(look) || typeof Image === 'undefined') return;
  preloaded.add(look);
  for (const mood of MOODS) new Image().src = src(look, mood);
}

export function portraitImg(mood = 'normal', traits = {}, label = '수습 PB 새봄') {
  const look = portraitLook(traits);
  preload(look);
  return `<img class="portrait-img" src="${src(look, MOODS.includes(mood) ? mood : 'normal')}" alt="${label}" width="1200" height="1500">`;
}
