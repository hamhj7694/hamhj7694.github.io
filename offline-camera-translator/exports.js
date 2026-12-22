import { canvasToBlob } from './vision.js';

// Wrap at word boundaries where possible. Split oversized tokens as well.
export function wrapText(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? line + ' ' + word : word;
      if (ctx.measureText(next).width <= maxWidth) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const char of word) {
        if (line && ctx.measureText(line + char).width > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

// Lay out the whole document, then rasterize only the requested page. This
// bounds memory use on a phone without truncating the last lines.
const width = 1080,
  pad = 56,
  bodyWidth = width - pad * 2,
  firstY = 152,
  lastY = 5800;
async function plan(data, includeOriginal) {
  const measure = document.createElement('canvas').getContext('2d');
  const pages = [[]];
  let y = firstY;
  function place(row, height) {
    if (y + height > lastY) {
      pages.push([]);
      y = firstY;
    }
    if (y === firstY && row.text === '') return;
    pages.at(-1).push({ ...row, y, height });
    y += height;
  }
  if (includeOriginal && data.photo) {
    const img = await createImageBitmap(data.photo);
    const ratio = Math.min(bodyWidth / img.width, 1900 / img.height);
    const w = Math.round(img.width * ratio),
      h = Math.round(img.height * ratio);
    img.close();
    place({ photo: data.photo, w, h }, h + 32);
  }
  function print(content, font, size, color) {
    measure.font = font;
    for (const text of wrapText(measure, content, bodyWidth)) {
      place({ text, font, color }, text ? size : 25);
    }
  }
  print(data.translation, '38px system-ui, sans-serif', 58, '#162537');
  if (includeOriginal) {
    place({ text: '' }, 30);
    print('원문', 'bold 32px system-ui, sans-serif', 54, '#0b7067');
    print(data.original, '32px system-ui, sans-serif', 48, '#45566b');
  }
  return { pages, title: data.direction === 'en-ko' ? '영어 → 한국어' : '한국어 → 영어' };
}
async function renderPage(layout, index) {
  const rows = layout.pages[index];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = rows.at(-1).y + rows.at(-1).height + pad;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, canvas.height);
  ctx.textBaseline = 'top';
  ctx.font = 'bold 35px system-ui, sans-serif';
  ctx.fillStyle = '#0b7067';
  ctx.fillText(layout.title, pad, pad);
  ctx.textAlign = 'right';
  ctx.fillText(index + 1 + ' / ' + layout.pages.length, width - pad, pad);
  ctx.textAlign = 'left';
  for (const row of rows) {
    if (row.photo) {
      const img = await createImageBitmap(row.photo);
      ctx.drawImage(img, (width - row.w) / 2, row.y, row.w, row.h);
      img.close();
    } else if (row.text) {
      ctx.font = row.font;
      ctx.fillStyle = row.color;
      ctx.fillText(row.text, pad, row.y);
    }
  }
  return canvasToBlob(canvas, 'image/png');
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.getElementById('exportCard').append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('클립보드 접근을 허용해 주세요.');
  }
}

export function installExports({ fileStamp, downloadBlob }, read) {
  const $ = id => document.getElementById(id);
  const dialog = $('exportCard'),
    options = $('pageOptions'),
    select = $('pngPage');
  let layout, name;
  const note = msg => {
    $('exportFeedback').textContent = msg;
  };
  $('exportButton').onclick = () => {
    options.hidden = true;
    layout = null;
    note('TXT에는 번역문과 원문이 모두 포함돼요.');
    dialog.showModal();
  };
  $('closeExport').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    layout = null;
  });
  function action(id, fn) {
    $(id).onclick = async () => {
      $(id).disabled = true;
      try {
        await fn(read());
      } catch (e) {
        note(e.name === 'AbortError' ? '공유를 취소했어요.' : '처리 실패 · ' + e.message);
      } finally {
        $(id).disabled = false;
      }
    };
  }
  action('copyTranslationButton', async data => {
    await copy(data.translation);
    note('번역문 전체를 복사했어요.');
  });
  action('copyOriginalButton', async data => {
    await copy(data.original);
    note('원문 전체를 복사했어요.');
  });
  action('downloadTxtButton', data => {
    const content = '[번역문]\n' + data.translation + '\n\n[원문]\n' + data.original + '\n';
    downloadBlob(
      new Blob([content], { type: 'text/plain;charset=utf-8' }),
      'translation-' + data.direction + '-' + fileStamp() + '.txt'
    );
    note('전체 문서를 TXT로 저장했어요.');
  });
  async function save(index) {
    const total = layout.pages.length;
    const blob = await renderPage(layout, index);
    downloadBlob(blob, name + (total > 1 ? '-' + (index + 1) + '-of-' + total : '') + '.png');
    note(total > 1 ? index + 1 + '/' + total + '쪽을 저장했어요.' : 'PNG를 저장했어요.');
    if (index + 1 < total) select.selectedIndex = index + 1;
  }
  async function prepare(data, both) {
    note('이미지 준비 중…');
    options.hidden = true;
    name = 'translation-' + data.direction + '-' + fileStamp() + (both ? '-original' : '');
    layout = await plan(data, both);
    if (layout.pages.length === 1) return save(0);
    select.replaceChildren(
      ...layout.pages.map((_, i) => new Option(i + 1 + ' / ' + layout.pages.length + '쪽', String(i)))
    );
    options.hidden = false;
    note('긴 문서라 여러 장으로 나눴어요. 전체 내용은 TXT 한 파일로 저장할 수 있어요.');
  }
  action('savePage', () => save(select.selectedIndex));
  action('downloadPngButton', data => prepare(data, false));
  action('downloadOriginalPngButton', data => prepare(data, true));
  action('shareButton', async data => {
    if (navigator.share) {
      const payload = { title: '번역 결과', text: data.translation };
      // Retain image sharing for short documents and send the whole long text
      // when an image would only cover the first page.
      if (navigator.canShare && data.translation.length < 1800) {
        const short = await plan(data, false);
        if (short.pages.length === 1) {
          const files = [
            new File([await renderPage(short, 0)], 'translation-' + fileStamp() + '.png', { type: 'image/png' })
          ];
          if (navigator.canShare({ files })) payload.files = files;
        }
      }
      await navigator.share(payload);
    } else {
      await copy(data.translation);
      note('공유할 번역문 전체를 복사했어요.');
    }
  });
}
