/* 사진이 없는 옷의 종류와 등록 색상을 보여 주는 로컬 도식. */
function garmentIcon({ category, name = '', color }) {
  const fabric = /^#[0-9a-f]{6}$/i.test(color) ? color : '#b6b7b8';
  const rgb = parseInt(fabric.slice(1), 16);
  const light = (rgb >> 16) * .3 + (rgb >> 8 & 255) * .6 + (rgb & 255) * .1 > 132;
  const thread = light ? '#111' : '#fff';
  const shape = (d) => `<path d="${d}" fill="${fabric}" stroke="#111" stroke-opacity=".34"/>`;
  const seam = (d, width = 1.2) => `<path d="${d}" fill="none" stroke="${thread}" stroke-opacity=".33" stroke-width="${width}"/>`;
  const shade = (d) => `<path d="${d}" fill="#000" opacity=".16"/>`;
  const sheen = (d) => `<path d="${d}" fill="#fff" opacity=".13"/>`;
  const pair = (s) => s + `<g transform="translate(100 0) scale(-1 1)">${s}</g>`;

  function top() {
    const tee = /티셔츠|반팔/.test(name);
    const shirt = !tee && /셔츠|남방/.test(name);
    const sleeves = tee ? 'L20 22 5 48 21 56 27 44' : 'L21 22Q16 24 14 37L4 80 17 84 26 51';
    const hem = shirt ? 'L26 84Q50 94 74 84L74 51' : 'L27 83Q50 86 73 83L73 48';
    return shape(`M39 14${sleeves}${hem}${tee ? 'L73 44 79 56 95 48 80 22' : 'L83 84 96 80 86 37Q84 24 79 22'}L61 14Q50 17 39 14Z`) +
      pair(shade('M27 45L32 78 27 80ZM21 23L28 53 26 38Z') +
        seam(tee ? 'M8 44L23 52M20 23L27 44' : 'M6 74L18 78M21 23Q28 33 26 51')) +
      sheen('M31 22L40 18 35 68Z') +
      (shirt ? shade('M39 14L50 26 61 14Z') + pair(shape('M39 12L50 24 40 30 35 16Z')) +
        seam('M49 25V88M53 25V88M57 36H69V46L63 49 57 46Z') +
        [33, 45, 57, 69, 81].map(y => seam(`M51 ${y}h.1`, 2)).join('') :
        shade('M39 14Q50 31 61 14Z') + seam('M36 16Q50 37 64 16M27 77Q50 80 73 77', 1.8) +
        (/맨투맨/.test(name) ? seam('M45 24L50 31 55 24') : ''));
  }

  function bottom() {
    if (/스커트|치마/.test(name)) return shape('M31 13H69L86 82Q50 88 14 82Z') +
      seam('M30 19H70M15 78Q50 84 85 78') + pair(shade('M40 19L36 84 28 83Z'));
    const edge = /와이드/.test(name) ? 15 : 23;
    const short = /반바지|쇼츠/.test(name);
    const y = short ? 62 : 93;
    const inner = short ? 45 : 42;
    return shape(`M28 7Q50 10 72 7L${100-edge} ${y-1}L${100-inner} ${y} 50 37 ${inner} ${y} ${edge} ${y-1}Z`) +
      seam('M28 14Q50 17 72 14M49 16V34Q55 33 55 28V16M50 11h.1') +
      pair(seam(/청바지|진$/.test(name) ? 'M27 26Q39 25 39 16M34 9V16' : 'M27 32L38 15M42 9V16') +
        seam(`M${edge+1} ${y-5}l${inner-edge-1} 1`) +
        shade(`M50 37L${inner} ${y}H${inner-6}L45 32Z`) + sheen(`M38 24L${edge+6} ${y-6} 34 42Z`));
  }

  function outer() {
    const coat = /코트/.test(name);
    const formal = coat || /블레이저|정장/.test(name);
    const y = coat ? 94 : 82;
    return shape(`M39 11L19 19Q14 23 13 34L6 76 19 78 25 46 22 ${y}H46L50 ${y-7} 54 ${y}H78L75 46 81 78 94 76 87 34Q86 23 81 19L61 11Z`) +
      pair(shade(`M25 37L31 59 22 ${y}Z`) + seam('M19 20Q26 28 25 46M8 70L19 72M30 58L43 56V60L30 62Z')) +
      (formal ? shade('M38 11H62L50 50Z') + pair(shape('M39 9L50 50 32 27 37 24 31 22Z') +
        sheen('M39 9L50 50 32 27 37 24 31 22Z') + seam('M39 9L50 50 32 27 37 24 31 22Z')) +
        seam(`M50 49V${y-7}M59 38L70 36`) + seam('M47 52h.1M47 64h.1', 3) :
        pair(shape('M39 10L50 19 39 25 33 14Z') + seam('M29 31H43V43H29ZM29 35H43')) +
        seam('M50 19V76M24 76H76', 2));
  }

  function shoes() {
    const sport = /운동화|스니커|러닝|캔버스/.test(name);
    return shape('M10 38Q12 34 18 38Q31 47 46 31L69 49Q73 52 87 55Q96 57 95 65Q89 71 59 71L12 69Q5 67 8 54Z') +
      shade('M10 41Q27 55 46 32L44 40Q23 58 10 41ZM8 56Q49 66 94 59L94 65H9Z') +
      sheen('M51 52Q79 55 87 58L66 59Z') +
      (sport ? '<path d="M8 58Q72 66 95 60V67Q75 75 8 69Z" fill="#eee" stroke="#999"/>' +
        seam('M13 45L23 52V59M30 61L46 44 63 61M75 52L69 62M9 63L27 66', 1.7) :
        seam('M9 62Q76 67 94 62M12 45Q30 57 50 36') + shade('M9 64H36V71H9Z')) +
      (/로퍼/.test(name) ? seam('M50 36L40 49 46 52 56 41ZM52 51Q60 54 75 53', 2) :
        seam('M52 35L43 38M57 39L48 42M62 43L53 46M67 47L58 50', 2.2));
  }

  function bag() {
    if (!/백팩/.test(name)) return shape('M15 35H85L81 87H19Z') +
      `<path d="M34 43V26a16 16 0 0 1 32 0V43" fill="none" stroke="${fabric}" stroke-width="5"/>` + seam('M17 42H83M33 44V85M67 44V85');
    return shape('M40 19V14Q40 4 50 4T60 14V19H55V14Q55 9 50 9T45 14V19Z') +
      pair(shape('M26 41Q11 47 16 81L29 83Z') + seam('M17 56H24')) +
      shape('M21 80L23 40Q24 15 50 15T77 40L79 80Q79 92 66 92H34Q21 92 21 80Z') +
      seam('M26 51V41Q27 20 50 20T74 41V51M64 25L65 32M69 29V35') +
      sheen('M32 27Q49 14 68 27L56 24Z') + shape('M28 78V59Q28 53 34 53H66Q72 53 72 59V78Q72 84 66 84H34Q28 84 28 78Z') +
      shade('M28 60H72V65H28ZM29 78Q50 82 71 78L69 84H32Z') + seam('M29 60H71M37 61V67M45 38H55V43H45Z');
  }

  const draw = {
    top, bottom, outer, shoes, bag,
    hat: () => shape('M16 57Q17 22 46 22Q74 22 77 56L95 67Q77 78 35 65L16 63Z') + seam('M16 57Q45 51 77 56M46 22Q60 30 59 54'),
    acc: () => shape('M8 34Q50 38 92 34V49Q88 70 61 62Q55 58 53 47H47Q41 71 17 62L8 49Z') + pair(sheen('M16 40H38L23 57Z'))
  };
  const icon = Object.hasOwn(draw, category) ? draw[category] : top;
  return `<svg class="garment" viewBox="0 0 100 100" aria-hidden="true" stroke-linecap="round" stroke-linejoin="round">${icon()}</svg>`;
}
