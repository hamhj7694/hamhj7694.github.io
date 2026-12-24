// Small, intentionally closed OCR vocabulary. Derive candidates only from
// glyphs that are visually confusable in print. Never send tokens to a service.
const words = new Set(
  (
    'about above accept access according account accounts across action address advance after afternoon again ' +
    'agreement airport along already amount application appointment approved area arrival article arrive arrived ' +
    'attention available before beginning between bicycle boarding booking branch breakfast bridge building business ' +
    'cancel cancellation center check children city class cleaning closed collection coming common communication community ' +
    'company companies complete completed computer confirmation contact contains continue contract control copy correct ' +
    'cost country credit current customer customers daily delivery department direction directions document documents ' +
    'during early education emergency employees entrance equipment evening example exchange expires family first floor ' +
    'follow following foreign form forms forward from front general government group guidelines health history holiday ' +
    'home hospital hotel hours important include including individual information instructions insurance international ' +
    'issued language leave letter library local machine main management market meeting member members message mobile ' +
    'model money morning museum national nearby notice number office online order original other outside package ' +
    'parking passenger passengers passport payment period person personal phone please platform point policy possible ' +
    'present price private product products program project provide public purchase question questions reading receipt ' +
    'receive received reference registration remember report request required reservation return right room route ' +
    'safety school screen second secure security service services should small special standard station status ' +
    'street student students system table terminal terms there these through ticket tickets time today together ' +
    'tomorrow train transfer translation travel under until using valid village visit visitor visitors waiting ' +
    'water weekend welcome where which while window without working world written your ' +
    'annual analysis approval certificate compliance consumer country description design development effective email export ' +
    'factory financial inspection instructions internal invoice laboratory manager material materials measurement ' +
    'method monthly necessary notification operation package performance planning process production quality regulations ' +
    'relevant requirements result results review sample samples schedule shipment signature solution submit supplier support ' +
    'technical testing total training transport update verification within new document documentation summary available ' +
    'monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december'
  ).split(/\s+/)
);
const variants = new Map();
const changes = [
  ['m', 'rn'],
  ['d', 'cl'],
  ['w', 'vv'],
  ['i', 'l'],
  ['l', 'i'],
  ['h', 'li'],
  ['b', 'li'],
  ['o', 'c']
];
for (const word of words) {
  if (word.length < 5) continue;
  for (const [letter, glyph] of changes) {
    for (let i = word.indexOf(letter); i >= 0; i = word.indexOf(letter, i + 1)) {
      const key = word.slice(0, i) + glyph + word.slice(i + 1);
      if (!variants.has(key)) variants.set(key, new Set());
      variants.get(key).add(word);
    }
  }
}
const grammatical = new Set(
  'a an the this that these those our their your its for by at from in on of to with please each all before after during and must are is was be can should has have will his her my we they you'.split(
    ' '
  )
);
const fixed = new Set(
  'no none not never nor without except only cannot do may must shall deny allowed prohibited disallowed required increase decrease positive negative before after monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december zero one two three four five six seven eight nine ten hundred thousand million billion'.split(
    ' '
  )
);
const names = /^(?:mr|mrs|ms|dr|prof|inc|ltd|llc|corp|co|www|http|https)$/i;
const looksLikeCode = /[0-9@:/\\_%#=+₩$£¥€]|[a-z][A-HJ-Z]|[A-Z]{2}/;
const commonValid = new Set(
  'modem modern form from moral model time fine tile file line lie life word world then them mile mine wide will well sale safe right light public policy cost cast most first last east west'.split(
    ' '
  )
);
function checkWord(token, prev, next, first, confidence) {
  const word = token.toLowerCase();
  if (word.length < 5 || word.length > 26 || words.has(word) || commonValid.has(word) || fixed.has(word))
    return {};
  const choices = variants.get(word);
  if (!choices || !choices.size) return {};
  if ([...choices].some((w) => fixed.has(w))) return { check: true };
  const valid = [...choices];
  const candidate = valid[0];
  const title = /^[A-Z]/.test(token);
  const guarded =
    (title && !first) || /[A-HJ-Z]/.test(token.slice(1)) || names.test(prev) || names.test(next);
  const context = grammatical.has(prev) || grammatical.has(next) || words.has(prev) || words.has(next);
  if (guarded || valid.length !== 1 || !context) return { check: true };
  // rn/m, cl/d and vv/w are a common printed two-glyph substitution.
  // For a single letter require two context words, mixed l/I or a weak score.
  const supported = grammatical.has(prev) && grammatical.has(next);
  if (word.length === candidate.length && confidence >= 85 && !supported && !token.slice(1).includes('I'))
    return { check: true };
  return { text: title ? candidate[0].toUpperCase() + candidate.slice(1) : candidate };
}

// Standalone values have meaning even when their row contains no letters.
// They must not be reformatted, spell-corrected or translated.
export function isValue(text) {
  const s = text.normalize('NFKC').trim();
  return /\d/.test(s) && /^[\d\s+()\-−–.,:/%#₩$€¥£₹°×=]+$/u.test(s);
}

// Restore a missing subject/verb space only at a sentence boundary
// followed by a known complement. Leave names, IDs and all-caps text alone.
const joinedVerb = /^(It|That|This|There)(is|was)$|^(You|They|We|There|These|Those)(are|were)$/;
const complement =
  /^(?:a|an|the|not|no|in|on|at|also|open|closed|available|required|allowed|valid|important|possible|ready|located|recommended|necessary|prohibited|free|only|your|our)$/;

// Keep the initial OCR transcription available after any correction.
export function proofread(unit, lang = 'eng') {
  const original = unit.original ?? unit.source;
  const why = unit.review ? [unit.review] : [];
  const weak = unit.confidence < 65;
  if (weak) why.push('인식 신뢰도가 낮아요');
  if (isValue(unit.source)) why.push('숫자는 원본과 대조해 주세요');
  let source = unit.source;
  if (
    !isValue(source) &&
    /(?:[$£€₩¥]\s*\d|\d\s*(?:원|달러|USD\b|KRW\b)|\b\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b)/i.test(source)
  )
    why.push('금액·날짜는 원본과 대조해 주세요');
  if (lang === 'eng') {
    const parts = source.split(/(\s+)/);
    const core = (t) => (t || '').replace(/^[("'“‘]+|[.,;!?)"'”’]+$/g, '');
    const clean = parts.map((t) => core(t).toLowerCase());
    for (let i = 0; i < parts.length; i += 2) {
      const t = core(parts[i]);
      if (!t) continue;
      if (/(?:\d[OoIlS]|[OoIlS]\d)/.test(t) && !/^\d+(st|nd|rd|th)$/i.test(t)) why.push('숫자와 글자 확인');
      if (/^(?:n[o0]t|n[o0]|never|without|cannot|nct|n0t)$/i.test(t) && (weak || /0|nct/i.test(t)))
        why.push('부정 표현 확인');
      if (
        !i &&
        joinedVerb.test(t) &&
        complement.test(clean[i + 2]) &&
        parts[i + 2]?.startsWith(clean[i + 2])
      ) {
        parts[i] = parts[i].replace(/(is|was|are|were)$/, ' $1');
        continue;
      }
      if (looksLikeCode.test(t) || !/^[a-zA-Z]+$/.test(t)) continue;
      const score = unit.scores?.find((w) => core(w.text) === t)?.confidence ?? unit.confidence ?? 100;
      const result = checkWord(t, clean[i - 2], clean[i + 2], !i, score);
      if (result.text) parts[i] = parts[i].replace(t, result.text);
      else if (result.check || score < 52) why.push('철자 확인');
    }
    source = parts.join('');
  }
  if (unit.scores?.some((w) => w.confidence < 60 && /[\d₩$€£¥%]/.test(w.text))) why.push('숫자 확인');
  if (unit.scores?.some((w) => w.confidence < 48 && /[가-힣]/.test(w.text))) why.push('한글 확인');
  const { scores, confidence, ...rest } = unit;
  return {
    ...rest,
    source,
    original,
    review: [...new Set(why)].join(' · '),
    correction: source !== unit.source ? '영어 철자 교정' : original !== source ? '다시 읽어 교정' : ''
  };
}

// Changes to amounts, codes, named dates or the polarity of a phrase are
// not visual corrections. Keep incompatible readings apart even when the
// surrounding sentence is long and the edit distance is small.
export function protectedParts(source) {
  if (isValue(source)) return source.normalize('NFKC').replace(/\s/g, '');
  return (
    source
      .normalize('NFKC')
      .match(
        /(?:[-+₩$€¥£]?\b[a-zA-Z]*\d[\dA-Za-z]*(?:[-/.,:]\d+)*%?)|(?:\b(?:no|not|none|never|without|cannot|except|only|must|shall|before|after|allowed|prohibited|positive|negative|increase|decrease|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|zero|one|two|three|four|five|six|seven|eight|nine|ten|hundred|thousand|million|billion)\b)|(?:n['’]t\b)|(?:않|없|금지|제외|불가|안\s|못\s|이상|이하|미만|초과|오전|오후)/giu
      ) || []
  )
    .map((x) => x.toLowerCase())
    .concat(source.match(/\b[A-Z]\b/g) || [])
    .join('|');
}

export function compatible(a, b) {
  if (a === b) return true;
  if (protectedParts(a) !== protectedParts(b)) return false;
  const tokens = (t) => t.match(/[a-zA-Z가-힣]+/g) || [];
  const left = tokens(a),
    right = tokens(b);
  if (left.length === right.length) {
    for (let i = 0; i < left.length; i++) {
      const x = left[i],
        y = right[i];
      if (x.toLowerCase() === y.toLowerCase()) continue;
      if (i > 0 && (/^[A-Z]/.test(x) || /^[A-Z]/.test(y))) return false;
      const known = (t) =>
        words.has(t.toLowerCase()) || commonValid.has(t.toLowerCase()) || grammatical.has(t.toLowerCase());
      if (known(x) && known(y)) return false;
    }
  }
  return true;
}
