import { indexDocument, planRequest, chooseTask, extract, makeMessages } from './context.js';
import { createRuntime } from './runtime.js';
import { stored, directory, removeModel, MB } from './storage.js';
const byId = (name) => document.getElementById('ai' + name);
const element = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};
const starters = {
  summary: '핵심만 짧게 요약해 줘.',
  explain: '이 내용을 쉽게 설명해 줘.',
  facts: '날짜와 금액, 꼭 지켜야 할 조건을 찾아줘.',
  quiz: '이 문제의 정답과 이유를 알려줘.'
};

function references(rows, ids, reveal) {
  const details = element('details');
  details.append(element('summary', '', '참고 문장 ' + ids.length + '개 · 원문 확인'));
  for (const i of ids) {
    const { pair: p } = rows[i];
    const section = element('section');
    if (p.review) section.append(element('p', 'ai-warning', '인식이 불확실한 부분이 있어요.'));
    if (p.original && p.original !== p.source)
      section.append(element('p', 'ai-warning', '인식 원문 · ' + p.original));
    section.append(
      element('p', 'ai-source', (p.correction ? '교정 · ' : '') + p.source),
      element('p', '', p.target)
    );
    const jump = element('button', '', '본문 ' + (i + 1) + '번 문장으로 이동 ›');
    jump.onclick = () => reveal(i);
    section.append(jump);
    details.append(section);
  }
  return details;
}

export function open(pairs, selected, reveal, signal, translateEnglish) {
  const rows = indexDocument(pairs);
  const runtime = createRuntime();
  const sessions = { doc: [], free: [] };
  const prompt = byId('Prompt'),
    scroll = byId('Scroll'),
    turns = byId('Turns'),
    state = byId('State');
  const scope = element('button', 'ai-scope');
  const preview = element('div', 'ai-preview');
  byId('Intro').append(preview);
  for (const { i, pair } of rows.slice(0, 3)) {
    const pick = element('button');
    pick.append(element('span', '', String(i + 1).padStart(2, '0')), element('span', '', pair.target));
    pick.addEventListener(
      'click',
      () => {
        selected = i;
        paint();
        prompt.focus();
      },
      { signal }
    );
    preview.append(pick);
  }
  if (rows.length) preview.prepend(element('p', '', '문장을 눌러 질문 범위를 좁혀 보세요'));
  byId('Intro').after(scope);
  const on = (el, fn, type = 'click') => el.addEventListener(type, fn, { signal });
  let free = !rows.length;
  let ready = false,
    partial = false,
    checking = true,
    supported = true,
    busy = '',
    revision = 0;
  const history = () => (free ? sessions.free : sessions.doc);
  const bottom = () => {
    scroll.scrollTop = scroll.scrollHeight;
  };
  function notice(text = '') {
    byId('Notice').hidden = !text;
    byId('Notice').textContent = text;
  }
  function resize() {
    prompt.style.height = 'auto';
    prompt.style.height = prompt.scrollHeight + 'px';
    byId('Send').disabled = checking || !prompt.value.trim() || (!ready && free);
  }
  function paint() {
    byId('Tabs').hidden = !rows.length;
    byId('Doc').setAttribute('aria-pressed', String(!free));
    byId('Free').setAttribute('aria-pressed', String(free));
    scope.hidden = free || selected < 0;
    preview.hidden = free || selected >= 0;
    if (!scope.hidden)
      scope.textContent = '전체로 변경 ×  ·  ' + (selected + 1) + '번  ' + rows[selected].pair.target;
    byId('Welcome').textContent = free ? '무엇이 궁금하세요?' : '번역한 내용을 물어보세요';
    byId('Hint').textContent =
      (free
        ? '번역본과 문서 대화는 사용하지 않아요. 웹 검색 없이 이 기기에서 대화해요.'
        : rows.length +
          '문장에서 관련 내용을 찾아요. ' +
          (rows.length > 3 ? '긴 문서는 주요 발췌문을 바탕으로 답해요. ' : '') +
          (ready
            ? '참고 문장을 눌러 원문과 번역을 비교해 보세요.'
            : '설치 전에도 핵심 문장과 날짜·조건을 바로 찾을 수 있어요.')) +
      (!ready && supported ? ' AI 설치 시 모델 파일만 내려받아요. Wi-Fi 사용을 권장해요.' : '');
    byId('Intro').hidden = !!history().length;
    byId('Actions').hidden = free;
    for (const b of byId('Actions').children) b.disabled = !!busy || checking;
    byId('Actions').querySelector('[data-task=summary]').textContent = ready ? '핵심 요약' : '핵심 문장';
    byId('Install').hidden = checking || !!busy || ready || !supported;
    byId('Install').textContent = 'AI 설치 · ' + MB + ' MB';
    byId('Remove').hidden = (!ready && !partial) || !!busy || checking;
    byId('Remove').textContent = ready ? '모델 삭제' : '파일 삭제';
    byId('Progress').hidden = busy !== 'install';
    byId('Stop').hidden = !busy;
    byId('Send').hidden = !!busy;
    prompt.disabled = !!busy || checking || (!ready && free);
    prompt.placeholder = free
      ? ready
        ? '메시지 입력'
        : 'AI 설치 후 대화할 수 있어요'
      : ready
        ? '이 문서에 질문하기'
        : '단어나 질문으로 문장 찾기';
    if (!busy)
      state.textContent = checking
        ? '설치 여부 확인 중…'
        : ready
          ? 'Qwen3 0.6B · 이 기기에서 실행'
          : supported
            ? '선택 설치 · 기기 안에서만 실행'
            : '이 환경은 AI 설치를 지원하지 않아요.';
    resize();
  }
  function resetView() {
    prompt.value = '';
    notice();
    turns.replaceChildren(...history().map((h) => h.article));
    paint();
    bottom();
  }
  function stop() {
    revision++;
    runtime.stop();
    if (busy === 'answer') {
      const current = history().at(-1);
      current.label.textContent = '답변 중지됨';
      current.output.textContent = current.a;
    } else if (busy === 'install') notice('설치를 멈췄어요. 재시도하면 저장된 파일을 먼저 확인해요.');
    busy = '';
    paint();
  }
  function switchMode(next) {
    if (free === next) return;
    // Keep KV cache and conversations isolated even when returning to a tab.
    if (busy !== 'install') stop();
    free = next;
    resetView();
  }
  async function check() {
    try {
      supported = !!(
        navigator.storage?.getDirectory &&
        window.Worker &&
        window.WebAssembly &&
        window.crypto?.subtle
      );
      ready = supported && !!(await stored(signal));
      partial = supported && !ready && !!(await directory().catch(() => null));
    } catch {
      supported = false;
      ready = false;
    }
    if (!signal.aborted) {
      checking = false;
      paint();
    }
  }
  async function install() {
    if (busy || checking || ready) return;
    const job = ++revision;
    busy = 'install';
    partial = true;
    notice();
    byId('Progress').value = 0;
    state.textContent = '설치 파일 연결 중…';
    paint();
    try {
      await runtime.install((progress) => {
        byId('Progress').value = progress;
        state.textContent = 'AI 설치 중 · ' + Math.floor(progress * 100) + '%';
      });
      if (job !== revision) return;
      ready = true;
      notice('설치 완료 · 질문할 때만 모델을 불러와요.');
    } catch (e) {
      if (job === revision) notice('AI 설치 실패 · ' + e.message);
    } finally {
      if (job === revision) {
        busy = '';
        paint();
      }
    }
  }
  async function remove() {
    if (busy || !confirm('이 기기에서 AI 모델을 삭제할까요? 번역 모델과 저장한 기록은 유지돼요.')) return;
    stop();
    checking = true;
    paint();
    try {
      await removeModel();
      ready = partial = false;
      notice('AI 모델을 삭제했어요.');
    } catch {
      notice('모델 삭제 실패 · 다른 창에서 사용 중인지 확인하세요.');
    } finally {
      if (!signal.aborted) {
        checking = false;
        paint();
      }
    }
  }
  async function ask(kind, question) {
    const q = question.trim();
    if (!q || busy || checking || (!ready && free)) return;
    const log = history();
    const plan = planRequest(rows, free ? 'free' : kind, q, selected, log.at(-1)?.plan.ids);
    const generate = ready && (free || (!plan.literal && kind !== 'facts' && plan.ids.length));
    // Small local models struggle with Korean factual recall. When the
    // EN→KO engine is already running, draft in English and translate in RAM.
    // No initialization, model download or translation cache on this path.
    const englishDraft = !!(
      free &&
      translateEnglish &&
      /[가-힣]/.test(q) &&
      !/영어로|영문으로|한국어로 번역|추천해|지어줘|글을 써/.test(q)
    );
    const messages = generate
      ? makeMessages(
          rows,
          plan,
          q,
          log.filter((h) => h.complete),
          englishDraft
        )
      : [];
    const article = element('article');
    const label = element('p', 'ai-kind');
    const output = element('p', 'ai-answer');
    article.append(element('p', 'ai-question', q), label, output);
    const ids = generate ? [...plan.context].sort((a, b) => a - b) : plan.ids;
    if (ids.length) article.append(references(rows, ids, reveal));
    const item = { article, label, output, q, a: '', plan };
    log.push(item);
    if (log.length > 30) log.shift().article.remove();
    turns.append(article);
    notice();
    prompt.value = '';
    if (!generate) {
      label.textContent = plan.literal
        ? '번역문에서 바로 찾기'
        : kind === 'summary'
          ? '핵심 문장 · 발췌'
          : kind === 'facts'
            ? '날짜·금액·조건 · 최대 10문장'
            : '문서에서 찾은 내용';
      output.textContent = item.a = extract(rows, plan);
      if (!ready && plan.ids.length && ['quiz', 'explain'].includes(kind))
        notice('관련 문장을 먼저 찾았어요. AI를 설치한 뒤 다시 누르면 답변을 만들어요.');
      paint();
      bottom();
      return;
    }
    const job = ++revision;
    busy = 'answer';
    paint();
    bottom();
    label.textContent = free
      ? englishDraft
        ? '기기 내 AI · 영어 초안'
        : '기기 내 AI'
      : '이 문서 · 기기 내 AI';
    try {
      const result = await runtime.answer(
        messages,
        (text) => {
          state.textContent = text;
        },
        (chunk) => {
          const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
          item.a += chunk;
          output.textContent = item.a;
          if (follow) bottom();
        }
      );
      if (job !== revision) return;
      if (!item.a.trim()) throw new Error('답을 만들지 못했어요. 질문을 바꿔 보세요.');
      if (englishDraft && /[a-z]/i.test(item.a) && !/[가-힣]/.test(item.a)) {
        state.textContent = '기기에서 한국어로 옮기는 중…';
        try {
          const lines = item.a
            .replaceAll('**', '')
            .split(/\n+/)
            .filter((s) => s.trim());
          const translated = await translateEnglish(lines, signal);
          if (job !== revision) return;
          if (translated.every(Boolean)) {
            output.textContent = translated.join('\n');
            const draft = element('details');
            draft.append(element('summary', '', 'AI 영어 답변 보기'), element('p', 'ai-answer', item.a));
            article.append(draft);
            label.textContent = '기기 내 AI · 한국어 번역';
          }
        } catch {
          if (job !== revision) return;
          notice('한국어로 옮기지 못해 영어 답변을 표시해요.');
        }
      }
      item.complete = !result.limited;
      if (result.limited) label.textContent += ' · 길이 제한으로 일부만 표시';
    } catch (e) {
      if (job !== revision) return;
      label.textContent = free ? '답변을 만들지 못했어요' : '참고 문장 · 발췌';
      output.textContent = item.a = free ? '' : extract(rows, plan);
      notice(e.message);
      if (e.message.includes('다시 설치')) {
        ready = false;
        partial = true;
      }
    } finally {
      if (job === revision) {
        busy = '';
        paint();
      }
    }
  }
  const send = () => ask(chooseTask(prompt.value), prompt.value);
  on(byId('Doc'), () => switchMode(false));
  on(byId('Free'), () => switchMode(true));
  on(scope, () => {
    selected = -1;
    paint();
  });
  on(byId('Install'), install);
  on(byId('Remove'), remove);
  on(byId('Send'), send);
  on(byId('Stop'), stop);
  on(prompt, resize, 'input');
  on(
    prompt,
    (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        send();
      }
    },
    'keydown'
  );
  for (const button of byId('Actions').children)
    on(button, () => ask(button.dataset.task, starters[button.dataset.task]));
  signal.addEventListener(
    'abort',
    () => {
      revision++;
      runtime.stop();
      sessions.doc.length = sessions.free.length = 0;
      turns.replaceChildren();
      prompt.value = '';
      scope.remove();
      preview.remove();
      byId('Hint').textContent = '';
      notice();
    },
    { once: true }
  );
  resetView();
  check();
}
