// 수습 PB '새봄' 초상. 90년대 셀화 문법(잉크 윤곽, 경계가 또렷한 2단 그림자, 덩어리 머리)으로 그린 벡터 일러스트.
let uid = 0;

const INK = '#2a1512';
const SKIN = '#fde4d2';
const SKIN_SH = '#f1b9a0';
const HAIR = '#94452f';
const HAIR_SH = '#672b22';
const HAIR_HI = '#cf7d52';

const RIBBONS = {
  base: ['#e0b65c', '#a97d2c'],
  warm: ['#d9445c', '#9c2740'],
  calm: ['#6f97c6', '#44668f'],
};
const JACKETS = {
  base: ['#853049', '#5d1f33', '#e3bd6b'],
  active: ['#2f7a72', '#1d534e', '#e3bd6b'],
  senior: ['#2b2e55', '#1a1c3a', '#e3bd6b'],
};

const line = (d, w = 1.8, c = INK) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const shape = (d, fill, w = 2.4) => `<path d="${d}" fill="${fill}" stroke="${INK}" stroke-width="${w}" stroke-linejoin="round"/>`;
const flat = (d, fill) => `<path d="${d}" fill="${fill}"/>`;

const EYE = 'M-27 8 C-23 -16 -4 -28 13 -25 C22 -23 27 -12 29 1 C26 15 13 25 -3 26 C-15 26 -24 19 -27 8Z';

// 눈은 바깥쪽 꼬리가 +x 방향인 좌표로 그린 뒤 좌우 눈 위치에 맞게 뒤집는다.
function eye({ x, y, sx, gaze, mood, id, irisClr }) {
  const t = `translate(${x} ${y}) scale(${sx} 1)`;
  if (mood === 'smile') {
    return `<g transform="${t}">
      ${line('M-27 7 C-14 -16 12 -18 30 3', 4.6)}
      ${line('M30 3 L38 -3', 3)}
      ${line('M26 6 L33 8', 2)}
    </g>`;
  }
  const iy = mood === 'worried' ? 2 : mood === 'thinking' ? -3 : 0;
  return `<g transform="${t}">
    <clipPath id="${id}"><path d="${EYE}"/></clipPath>
    <path d="${EYE}" fill="#fffdf8"/>
    <g clip-path="url(#${id})">
      <ellipse cx="${gaze}" cy="${iy + 2}" rx="17" ry="24" fill="${irisClr[1]}"/>
      <path d="M${gaze - 17} ${iy + 6} C${gaze - 12} ${iy + 30} ${gaze + 12} ${iy + 30} ${gaze + 17} ${iy + 6} C${gaze + 8} ${iy + 14} ${gaze - 8} ${iy + 14} ${gaze - 17} ${iy + 6}Z" fill="${irisClr[0]}"/>
      <ellipse cx="${gaze}" cy="${iy + 2}" rx="17" ry="24" fill="none" stroke="${INK}" stroke-width="1.8"/>
      <ellipse cx="${gaze}" cy="${iy + 3}" rx="8.5" ry="13" fill="${INK}"/>
      <path d="M-30 -30 H32 V-9 C14 -21 -8 -21 -30 -3Z" fill="#8f7f94" opacity=".55"/>
    </g>
    <ellipse cx="${gaze + 6}" cy="${iy - 7}" rx="6.5" ry="8" fill="#fff"/>
    <circle cx="${gaze - 7}" cy="${iy + 13}" r="3" fill="#fff"/>
    <path d="M-28 9 C-24 -18 -4 -31 14 -28 C24 -26 30 -13 33 1 L39 -5 C35 -22 24 -35 11 -36 C-8 -37 -26 -20 -31 4Z" fill="${INK}"/>
    ${line('M-14 -36 C-2 -45 16 -44 28 -32', 1.4, '#7c4a3b')}
    ${line('M-13 26 C-4 29 8 27 18 20', 1.5, '#8a4f42')}
    <g class="pt-blink">
      <path d="M-31 10 C-26 -24 8 -40 33 -2 C30 18 12 30 -4 30 C-18 30 -28 22 -31 10Z" fill="${SKIN}"/>
      ${line('M-28 9 C-12 18 14 18 32 3', 3.6)}
    </g>
  </g>`;
}

function brows(mood) {
  const near = { normal: 'M196 137 C212 126 236 125 252 134', smile: 'M196 132 C212 120 236 120 252 130', thinking: 'M196 128 C212 115 236 115 252 125', worried: 'M196 128 C212 130 236 137 252 146' }[mood];
  const far = { normal: 'M134 136 C142 128 156 127 168 134', smile: 'M134 130 C142 122 156 122 168 129', thinking: 'M134 140 C142 136 156 136 168 139', worried: 'M134 146 C142 137 154 130 168 128' }[mood];
  return line(near, 2.6, '#5a2a20') + line(far, 2.4, '#5a2a20');
}

function mouth(mood) {
  if (mood === 'smile') {
    return `${shape('M160 247 C170 252 192 252 202 245 C200 266 188 276 178 275 C168 274 161 263 160 247Z', '#b23a48', 1.8)}
      ${flat('M163 249 C172 253 190 253 199 248 L197 254 C188 257 172 257 165 254Z', '#fff')}
      ${flat('M170 268 C175 263 186 263 190 267 C186 273 176 275 170 268Z', '#e8747f')}`;
  }
  if (mood === 'worried') return line('M168 258 C172 252 178 252 182 256 C186 260 191 259 194 254', 2.2, '#7a2a30');
  if (mood === 'thinking') return line('M170 254 C178 257 186 255 193 250', 2.2, '#7a2a30');
  return line('M164 250 C172 258 188 258 197 248', 2.2, '#7a2a30') + line('M175 262 C179 263 183 263 186 262', 1.5, '#d98f86');
}

export function portraitSvg(mood = 'normal', { activity = 50, boldness = 50, level = '수습' } = {}, label = '수습 PB 새봄') {
  const p = `pt${++uid}-`;
  const ribbon = boldness >= 65 ? RIBBONS.warm : boldness <= 35 ? RIBBONS.calm : RIBBONS.base;
  const jacket = level === '시니어' ? JACKETS.senior : activity >= 65 ? JACKETS.active : JACKETS.base;
  const glasses = boldness <= 35;
  const irisClr = ['#c9884a', '#5c3020'];
  const blush = mood === 'worried' ? 3 : 2;
  const hatch = (cx, cy) => Array.from({ length: blush + 1 }, (_, i) => line(`M${cx - 8 + i * 7} ${cy + 5} L${cx - 3 + i * 7} ${cy - 5}`, 1.4, '#dd7d78')).join('');

  return `<svg class="portrait-svg" viewBox="0 0 400 500" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="${p}sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8fbcd6"/><stop offset=".6" stop-color="#d4e6e6"/><stop offset="1" stop-color="#f7e6cf"/></linearGradient>
    <linearGradient id="${p}wall" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#efe0c6"/><stop offset="1" stop-color="#cdb693"/></linearGradient>
    <filter id="${p}soft" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3.2"/></filter>
    <radialGradient id="${p}cheek"><stop offset="0" stop-color="#f2857f" stop-opacity=".5"/><stop offset="1" stop-color="#f2857f" stop-opacity="0"/></radialGradient>
  </defs>

  <rect width="400" height="500" fill="url(#${p}wall)"/>
  <g filter="url(#${p}soft)">
    <path d="M70 500 V170 C70 70 140 26 215 26 C290 26 360 70 360 170 V500Z" fill="url(#${p}sky)"/>
    <g fill="#fffaf0"><ellipse cx="140" cy="130" rx="52" ry="20"/><ellipse cx="180" cy="116" rx="38" ry="22"/><ellipse cx="300" cy="190" rx="48" ry="17"/><ellipse cx="268" cy="178" rx="30" ry="16"/></g>
    <g fill="#9fb0bf" opacity=".75"><rect x="74" y="300" width="42" height="200"/><rect x="112" y="268" width="28" height="232"/><rect x="290" y="258" width="34" height="242"/><rect x="320" y="302" width="40" height="198"/></g>
    <path d="M0 0 H66 C80 120 60 300 18 500 H0Z" fill="#3f6b68"/>
    <path d="M400 0 H372 C368 150 380 330 396 500 H400Z" fill="#3f6b68"/>
    <path d="M26 0 C34 150 22 320 4 500" fill="none" stroke="#284a48" stroke-width="7"/>
    <path d="M48 0 C60 140 40 300 14 500" fill="none" stroke="#5c8c87" stroke-width="5"/>
  </g>
  <path d="M70 500 V170 C70 70 140 26 215 26 C290 26 360 70 360 170 V500" fill="none" stroke="#8d6d42" stroke-width="5" opacity=".75"/>
  <path d="M215 26 V500 M70 210 H360" stroke="#8d6d42" stroke-width="3" opacity=".5"/>

  <g class="pt-figure" stroke-linejoin="round">
    <!-- 머리 뒤 리본 -->
    <g transform="translate(286 74) rotate(16)">
      ${shape('M0 0 C-10 -26 -34 -40 -52 -30 C-58 -12 -50 12 -36 18 C-20 18 -6 10 0 2Z', ribbon[0])}
      ${shape('M0 0 C14 -30 42 -40 58 -26 C62 -8 54 14 38 20 C22 20 6 10 0 2Z', ribbon[0])}
      ${flat('M0 2 C-8 10 -22 18 -36 17 C-42 12 -46 6 -48 -2 C-34 6 -16 4 0 0Z', ribbon[1])}
      ${flat('M0 2 C8 10 24 19 38 19 C44 14 48 8 51 0 C36 8 16 4 0 0Z', ribbon[1])}
    </g>

    <!-- 뒷머리 -->
    ${shape('M215 50 C150 46 104 86 96 150 C90 212 84 270 64 330 C52 372 62 416 92 436 C96 408 110 388 128 378 L300 378 C312 398 330 416 356 424 C368 384 350 340 336 292 C322 240 324 192 318 150 C308 86 272 52 215 50Z', HAIR_SH)}
    ${flat('M100 250 C94 300 78 350 80 400 C92 380 104 366 118 352 C110 320 108 284 110 250Z', HAIR)}
    ${flat('M322 250 C326 300 344 350 346 396 C334 380 322 366 310 350 C316 320 318 284 316 250Z', HAIR)}

    <!-- 목 -->
    ${shape('M172 262 L170 312 C184 330 220 330 234 312 L232 250Z', SKIN)}
    ${flat('M172 268 C186 298 214 294 232 262 L233 286 C214 310 190 310 171 290Z', SKIN_SH)}

    <g transform="translate(0 -26)">
    <!-- 재킷 -->
    ${shape('M36 540 C38 450 74 396 150 368 L204 440 L262 368 C330 392 368 450 372 540Z', jacket[0])}
    ${flat('M262 368 C330 392 368 450 372 540 H280 C296 480 296 420 262 368Z', jacket[1])}
    ${flat('M36 540 C38 490 50 450 74 424 C70 460 72 500 78 540Z', jacket[1])}

    <!-- 블라우스 -->
    ${shape('M150 368 C160 340 176 334 200 340 C224 334 248 340 262 368 L232 470 L204 500 L176 470Z', '#fffaf0')}
    ${flat('M232 350 C246 354 256 360 262 368 L232 470 L216 486 C226 440 234 396 232 350Z', '#e4d9cf')}
    ${shape('M172 332 L204 376 L166 400 C154 384 150 362 156 344Z', '#ffffff')}
    ${shape('M238 330 L204 376 L244 400 C256 384 260 360 252 342Z', '#ffffff')}

    <!-- 라펠 -->
    ${shape('M150 368 L118 390 L134 430 L120 446 L188 540 H204 V478Z', jacket[0])}
    ${shape('M262 368 L292 390 L276 430 L290 446 L222 540 H204 V478Z', jacket[1])}
    ${line('M122 392 L136 430 L124 446 L190 536', 2, jacket[2])}
    ${line('M288 392 L274 430 L286 446 L220 536', 2, jacket[2])}
    ${shape('M314 462 m-9 0 a9 9 0 1 0 18 0 a9 9 0 1 0 -18 0', jacket[2], 1.8)}
    ${flat('M314 458 l3 4 l-3 4 l-3 -4Z', '#fff4cf')}

    <!-- 목 리본 -->
    ${shape('M204 382 C188 364 158 358 146 368 C142 384 146 402 156 408 C172 406 192 398 204 390Z', ribbon[0])}
    ${shape('M204 382 C222 364 252 358 264 368 C268 384 264 402 254 408 C238 406 216 398 204 390Z', ribbon[0])}
    ${flat('M204 390 C192 398 172 406 156 408 C152 404 149 398 148 392 C166 396 188 392 204 384Z', ribbon[1])}
    ${flat('M204 390 C216 398 238 406 254 408 C258 404 261 398 262 392 C244 396 220 392 204 384Z', ribbon[1])}
    ${shape('M198 392 L182 452 L198 442 L206 456 L208 392Z', ribbon[1])}
    ${shape('M208 392 L226 448 L212 440 L204 452 L200 392Z', ribbon[0])}
    <rect x="195" y="376" width="20" height="20" rx="6" fill="${ribbon[0]}" stroke="${INK}" stroke-width="2.2"/>
    </g>

    <!-- 얼굴 -->
    ${shape('M138 108 C126 138 122 168 126 196 C130 224 150 264 184 288 C192 293 200 293 208 287 C246 266 280 226 288 168 C292 128 272 88 216 82 C180 80 154 88 138 108Z', SKIN)}
    ${flat('M286 186 C276 232 244 268 208 287 C236 262 258 232 268 204 C274 198 280 192 286 186Z', SKIN_SH)}
    <ellipse cx="140" cy="226" rx="20" ry="13" fill="url(#${p}cheek)"/>
    <ellipse cx="238" cy="228" rx="26" ry="15" fill="url(#${p}cheek)"/>
    ${hatch(138, 226)}
    ${hatch(234, 228)}
    ${eye({ x: 224, y: 178, sx: 1, gaze: -3, mood, id: `${p}e1`, irisClr })}
    ${eye({ x: 152, y: 178, sx: -0.74, gaze: mood === 'thinking' ? 2 : 5, mood, id: `${p}e2`, irisClr })}
    ${line('M178 218 C176 224 174 228 172 231 C175 233 178 233 181 232', 1.7, '#b86f5c')}
    ${mouth(mood)}
    ${mood === 'worried' ? shape('M300 118 C290 134 292 146 300 146 C308 146 310 134 300 118Z', '#c9e6f2', 1.8) : ''}

    <!-- 앞머리 -->
    ${shape('M232 50 C176 42 126 74 112 138 C108 158 108 178 114 200 C118 180 124 164 132 150 C134 164 136 176 140 186 C146 164 154 146 164 130 C168 144 172 156 178 164 C184 146 192 128 204 112 C210 128 218 142 228 152 C232 138 238 124 246 112 C256 132 270 154 292 186 C300 160 304 126 290 96 C278 70 258 54 232 50Z', HAIR)}
    ${flat('M132 150 C136 138 142 128 150 118 C148 136 144 160 140 186 C136 176 134 164 132 150Z', HAIR_SH)}
    ${flat('M178 164 C182 146 188 130 196 118 L204 112 C192 128 184 146 178 164Z', HAIR_SH)}
    ${flat('M228 152 C232 138 238 124 246 112 L252 122 C244 130 234 142 228 152Z', HAIR_SH)}
    ${flat('M292 186 C284 170 276 156 268 142 C280 136 292 124 296 112 C302 138 300 162 292 186Z', HAIR_SH)}

    <!-- 머리 하이라이트 -->
    ${flat('M128 124 C134 108 142 96 152 86 L158 104 L172 74 L180 96 L198 64 L206 90 C214 80 226 70 240 66 L240 90 L258 76 L260 98 L276 90 C280 96 282 102 284 110 C270 106 262 110 254 118 L244 104 L232 124 L222 100 L208 118 L198 100 L182 128 L174 108 L160 134 L152 116 L138 144Z', HAIR_HI)}
    ${line('M204 112 C206 92 214 72 228 54', 1.6)}
    ${line('M164 130 C168 108 178 88 196 66', 1.6)}
    ${line('M246 112 C246 94 250 76 258 62', 1.6)}

    <!-- 옆머리 -->
    ${shape('M114 150 C102 196 104 240 94 288 C90 310 84 330 72 348 C92 346 110 328 118 300 C126 268 128 232 124 200 C122 184 118 166 114 150Z', HAIR)}
    ${flat('M118 300 C110 328 92 346 72 348 C86 332 96 312 102 290 C108 262 112 232 112 204 C118 232 122 268 118 300Z', HAIR_SH)}
    ${shape('M292 140 C306 190 304 244 314 296 C318 322 328 346 344 366 C318 362 298 340 290 310 C280 268 278 226 282 190 C284 172 288 156 292 140Z', HAIR)}
    ${flat('M292 140 C306 190 304 244 314 296 C318 322 328 346 344 366 C330 360 320 346 312 330 C304 292 298 238 296 186 C296 170 294 154 292 140Z', HAIR_SH)}
    ${flat('M288 206 C291 222 292 236 294 250 L300 246 L297 208Z', HAIR_HI)}
    ${flat('M112 214 C110 226 108 240 106 252 L100 248 L104 218Z', HAIR_HI)}

    ${brows(mood)}
    ${glasses ? '<g fill="none" stroke="#6b4a24" stroke-width="2.6"><ellipse cx="224" cy="180" rx="38" ry="33"/><ellipse cx="150" cy="180" rx="27" ry="31"/><path d="M178 174 C182 170 184 170 186 173"/><path d="M262 174 L286 164"/></g><path d="M198 164 L212 196 M210 158 L222 188" stroke="#fff" stroke-width="3" opacity=".6"/>' : ''}
  </g>
  </svg>`;
}
