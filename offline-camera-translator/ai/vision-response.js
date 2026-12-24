// Request a readable transcription in the same generation. This is still a
// single image-to-text inference. Never invent a missing translation locally.
export function photoPrompt(english) {
  const [from, to] = english ? ['English', 'Korean'] : ['Korean', 'English'];
  return (
    'Read the sign. Transcribe all lines exactly in ' +
    from +
    ', then translate each line to ' +
    to +
    '. Preserve negations and numbers.'
  );
}

export function photoResult(raw, english, limited) {
  const clean = raw.replace(/^`{3}(?:text|plaintext|markdown)?\s*$/gim, '').trim();
  if (!clean) return { text: '', status: '글자가 크게 보이도록 다시 촬영해 주세요.' };
  if (limited) return { text: clean, status: '출력 길이 제한 · 원문이나 번역이 잘렸어요' };
  const latin = /[A-Za-z]{2,}/,
    korean = /[가-힣]{2,}/;
  const target = english ? korean : latin;
  const original = english ? latin : korean;
  const lines = clean
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(
      (s) => s && !/^(?:한국어|영어|Korean|English|원문|번역문?|Translation|Transcription)\s*[:：]?$/i.test(s)
    );
  const pivot = lines.findIndex((s) => target.test(s));
  const unverified = { text: clean, status: '원문과 번역을 구분하지 못했어요 · 사진과 대조하세요' };
  if (pivot < 0 && original.test(lines.join(' '))) {
    return { text: lines.join('\n'), sourceOnly: true, status: '원문만 읽었어요 · 번역을 확인하지 못했어요' };
  }
  if (pivot < 1 || !original.test(lines[0])) return unverified;
  const source = lines.slice(0, pivot).join('\n');
  const translated = lines.slice(pivot).join('\n');
  if (english && lines.slice(pivot).some((s) => original.test(s) && !target.test(s))) return unverified;
  const numbers = (s) => (s.match(/\d+(?:[.,:]\d+)*/g) || []).sort().join('|');
  const mismatch = numbers(source) !== numbers(translated);
  return {
    text: '인식한 원문\n' + source + '\n\n번역\n' + translated,
    status: mismatch ? '숫자가 다르게 나왔어요 · 원본을 확인하세요' : '실험 결과 · 누락이나 오역을 확인하세요'
  };
}
