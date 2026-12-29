// PDFの文字（位置つき）を「役名：台詞」の形に組み立てる。
// pages: [{ items, styles, viewTransform }]  座標は表示の向きに直してから使う（y は下向き）。

const SCENE_ROW = /^(?:[○◯●■□◆◇★☆#＃]|第?[一二三四五六七八九十百\d０-９]+\s*(?:幕|場|景|話)(?!所|面|合|人|色|し|す|を|に|が|は|の)|プロローグ|エピローグ|シーン|SCENE|Scene)/;
const OPEN = /[「『]/g;
const CLOSE = /[」』]/g;

export function reconstructDocument(pageInputs, chosenNames = []) {
  return analyzeDocument(pageInputs, chosenNames).text;
}

// chosenNames: 使う人が選んだ役名。あれば、その名前だけを手がかりに読む
export function analyzeDocument(pageInputs, chosenNames = []) {
  const pages = pageInputs.map(preparePage);
  const chosen = [...new Set(chosenNames.map(cleanName).filter(Boolean))].sort((a, b) => b.length - a.length);
  const sheets = pages.map(page => (page.vertical ? page.columns : horizontalLines(page.glyphs, page.body)));
  return { text: reconstruct(pages, chosen), sheets, candidates: nameCandidates(sheets) };
}

function reconstruct(pages, chosen) {
  const verticalPages = pages.filter(page => page.vertical);
  // 本文が縦書きの台本では、横書きの表紙・奥付は台詞ではないので読まない。
  if (verticalPages.length >= Math.max(1, pages.length * 0.4)) return reconstructVertical(verticalPages, chosen);
  if (chosen.length) return reconstructHorizontalCues(pages, chosen);
  return reconstructHorizontalCues(pages) || pages.map(page => reconstructHorizontal(page.glyphs)).filter(Boolean).join('\n');
}

// 役名かもしれない言葉：行の頭で繰り返し出てくるもの（多い順）
function nameCandidates(sheets) {
  const counts = new Map();
  const add = value => {
    const name = cleanName(value || '');
    if (name && Array.from(name).length <= 10 && isPossibleName(name)) counts.set(name, (counts.get(name) || 0) + 1);
  };
  const texts = sheets.flat().map(line => line.text);
  for (const line of sheets.flat()) {
    const labeled = bracketHead(line.text)?.speaker || line.text.match(/^([^「」『』。、！？!?…：:]{1,12}?)\s*[：:]/)?.[1];
    add(labeled || (line.segments?.length > 1 ? line.segments[0].text : line.lead || line.text.match(/^(\S{1,10})[\t　]/)?.[1] || (line.text.length <= 8 ? line.text : '')));
  }
  for (const name of repeatedPrefixes(texts)) if (!counts.has(name)) counts.set(name, texts.filter(text => text.startsWith(name)).length);
  return [...counts].filter(([, count]) => count >= 2).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([name, count]) => ({ name, count }));
}

// 行の頭が、選ばれた役名か。attached: 役名と台詞がくっついた台本
function matchChosen(line, names, attached) {
  const chars = line.text;
  for (const name of names) {
    let i = 0;
    let n = 0;
    while (i < chars.length && n < name.length) {
      if (/[\s　]/.test(chars[i])) { i += 1; continue; }
      if (chars[i] !== name[n]) break;
      i += 1;
      n += 1;
    }
    if (n < name.length) continue;
    const rest = chars.slice(i);
    const text = rest.replace(/^[\s　：:]+/, '');
    const separated = !text || rest !== text || /^[「『（(]/.test(rest) || line.lead === name;
    if (separated || (attached && !/^[はがもをにのとへやで、，・]/.test(rest))) return { speaker: name, text, separated };
  }
  return null;
}

// くっついた行のほうが多ければ、くっついた台本とみなす
function isAttached(lines, names) {
  const found = lines.map(line => matchChosen(line, names, true)).filter(Boolean);
  return found.filter(head => !head.separated).length > found.length * 0.5;
}

function chooseVerticalLayout(columns, names, body) {
  const attached = isAttached(columns, names);
  const heads = columns.map(column => ({ column, head: matchChosen(column, names, attached) })).filter(entry => entry.head);
  const top = weightedMode(heads.map(({ column }) => [Math.round(column.top / 4) * 4, 1]));
  const near = heads.filter(({ column }) => Math.abs(column.top - top) <= body * 2.6);
  const type = near.filter(({ head }) => /^[「『]/.test(head.text)).length >= near.length * 0.5 ? 'bracket' : 'gap';
  const layout = { type, top, chosen: names, attached };
  layout.start = median(near.map(({ column, head }) => dialogueStart(column, head, body))) || top;
  return layout;
}

function dialogueStart(column, head, body) {
  for (let i = 1; i < column.segments.length; i += 1) {
    if (cleanName(joinSegments(column, i)).length >= head.speaker.length) return column.segments[i].start;
  }
  return column.top + body * (head.speaker.length + 1);
}

// 文字の対応表が壊れたPDF（画面では読めるが中身が別の文字）を見分ける。
export function looksGarbled(text = '') {
  const chars = Array.from(text.replace(/\s/g, ''));
  if (chars.length < 80) return false;
  const body = chars.join('');
  const broken = (body.match(/[\uFFFD\uE000-\uF8FF]/g) || []).length;
  const kana = (body.match(/[ぁ-んァ-ヶ]/g) || []).length;
  const japanese = (body.match(/[ぁ-んァ-ヶ一-龠]/g) || []).length;
  // 日本語の文字に直接はさまれた英字・記号（例:「言Oて」）
  const wedged = (body.match(/(?<=[ぁ-んァ-ヶ一-龠])[A-Za-zÀ-ÿ¬=*+(ᇫ-ᇿ](?=[ぁ-んァ-ヶ一-龠])/g) || []).length;
  return broken / chars.length > 0.01 || wedged / chars.length > 0.012
    || (japanese > 40 && kana / japanese < 0.12) || japanese / chars.length < 0.3;
}

function preparePage({ items, styles = {}, viewTransform = [1, 0, 0, -1, 0, 0], height = Infinity }) {
  const raw = [];
  for (const item of items) {
    if (!item?.str?.trim()) continue;
    const t = multiply(viewTransform, item.transform);
    const size = Math.max(Math.hypot(t[0], t[1]), Math.hypot(t[2], t[3])) || 10;
    const text = normalizeGlyphs(item.str);
    const length = Array.from(text.trim()).length;
    if (styles[item.fontName]?.vertical) {
      raw.push({ text, length, size, kind: 'run', cx: t[4], top: t[5], extent: Math.abs(item.height) || size * length });
    } else if (Math.abs(t[1]) > Math.abs(t[0])) {
      raw.push({ text, length, size, kind: 'run', cx: t[4] + size * 0.38, top: t[5], extent: Math.abs(item.width) || size * length });
    } else {
      raw.push({ text, length, size, kind: 'upright', cx: t[4] + Math.min(item.width || size, size) / 2, x: t[4], top: t[5] - size * 0.88, y: t[5], width: item.width || size * length, extent: size });
    }
  }
  const body = weightedMode(raw.map(glyph => [Math.round(glyph.size * 2) / 2, glyph.length])) || 10;
  // ふりがな（本文より明らかに小さい文字）を除く
  const glyphs = raw.filter(glyph => glyph.size >= body * 0.7);
  const vertical = isVerticalLayout(glyphs, body);
  return { glyphs, body, vertical, columns: vertical ? buildColumns(glyphs, body, height) : [] };
}

// 縦書き用の異体字・部首文字を普通の文字に戻す
function normalizeGlyphs(value) {
  return value
    .replace(/[\u2E80-\u2FDF\uFE10-\uFE19\uFE30-\uFE4F]/g, char => char.normalize('NFKC'))
    .replace(/[｡-･]/g, char => char.normalize('NFKC'))
    .replace(/[\u48CD-\u4985]/g, char => LEGACY_VERTICAL[char] || char);
}

const LEGACY_VERTICAL = (() => {
  const map = { '\u48CD': '、', '\u48CE': '。', '\u48D3': '「', '\u48D4': '」', '\u48D5': '『', '\u48D6': '』', '\u4900': 'ー', '\u4985': '〜', '\u48D7': '【', '\u48D8': '】', '\u4979': '（', '\u497A': '）' };
  Array.from('ぁぃぅぇぉっゃゅょゎ').forEach((char, i) => { map[String.fromCharCode(0x48E7 + i)] = char; });
  Array.from('ァィゥェォッャュョヮヵ').forEach((char, i) => { map[String.fromCharCode(0x48F4 + i)] = char; });
  return map;
})();

function isVerticalLayout(glyphs, body) {
  let vertical = 0;
  let horizontal = 0;
  const singles = [];
  for (const glyph of glyphs) {
    if (glyph.kind === 'run') vertical += glyph.length;
    else if (glyph.length >= 3) horizontal += glyph.length;
    else singles.push(glyph);
  }
  const buckets = new Map();
  const key = (x, y) => `${Math.round(x / body)}:${Math.round(y / body)}`;
  singles.forEach(glyph => {
    const k = key(glyph.cx, glyph.top);
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(glyph);
  });
  const near = (x, y, self) => {
    for (let dx = -1; dx <= 1; dx += 1) for (let dy = -1; dy <= 1; dy += 1) {
      const found = buckets.get(`${Math.round(x / body) + dx}:${Math.round(y / body) + dy}`);
      if (found?.some(other => other !== self && Math.abs(other.cx - x) < body * 0.3 && Math.abs(other.top - y) < body * 0.3)) return true;
    }
    return false;
  };
  for (const glyph of singles) {
    const below = [1, 1.17, 1.34].some(step => near(glyph.cx, glyph.top + body * step, glyph));
    const right = near(glyph.cx + body * glyph.length, glyph.top, glyph);
    if (below && !right) vertical += 1;
    else if (right && !below) horizontal += 1;
  }
  return vertical >= 6 && vertical > horizontal;
}

function buildColumns(glyphs, body, height) {
  // 横に並んだ3文字以上（ページ番号・柱）は縦書きの本文ではない
  const usable = glyphs.filter(glyph => glyph.kind === 'run' || glyph.length <= 2);
  const groups = [];
  for (const glyph of [...usable].sort((a, b) => a.cx - b.cx)) {
    const group = groups[groups.length - 1];
    if (group && Math.abs(group.cx - glyph.cx) <= body * 0.3) {
      group.items.push(glyph);
      group.weight += glyph.length;
      group.cx += (glyph.cx - group.cx) / group.items.length;
    } else groups.push({ cx: glyph.cx, items: [glyph], weight: glyph.length });
  }
  // 少しずれて置かれた句読点・長音を、となりの本来の列へ戻す
  const main = [];
  for (const group of [...groups].sort((a, b) => b.weight - a.weight)) {
    const host = main.filter(other => Math.abs(other.cx - group.cx) < body * 0.95)
      .sort((a, b) => Math.abs(a.cx - group.cx) - Math.abs(b.cx - group.cx))[0];
    if (!host) { main.push(group); continue; }
    for (const glyph of group.items) {
      const mark = /^[。、．，]+$/.test(glyph.text.trim()) && glyph.kind === 'upright';
      host.items.push(mark ? { ...glyph, top: glyph.top + glyph.size * 0.6 } : glyph);
    }
  }

  return main.map(group => {
    const sorted = group.items.sort((a, b) => a.top - b.top);
    const segments = [];
    let end = null;
    for (const glyph of sorted) {
      const lead = glyph.text.length - glyph.text.trimStart().length;
      const start = glyph.top + (glyph.kind === 'run' && lead ? (glyph.extent * lead) / glyph.text.length : 0);
      const text = glyph.text.trim().replace(/\s+/g, '　');
      if (end === null || start - end > body * 0.55) segments.push({ start, text });
      else segments[segments.length - 1].text += text;
      end = Math.max(end ?? -Infinity, glyph.top + glyph.extent);
    }
    // ページの端にあるページ番号が、同じ位置の台詞に混ざるのを防ぐ
    const edge = segment => /^\d{1,3}$/.test(segment.text) && (segment.start > height * 0.88 || segment.start < height * 0.08);
    if (segments.length > 1 && edge(segments[segments.length - 1])) segments.pop();
    if (segments.length > 1 && edge(segments[0])) segments.shift();
    return { x: group.cx, top: segments[0].start, bottom: end, segments, text: segments.map(segment => segment.text).join('　') };
  })
    .filter(column => !/^[\d０-９\-－ー—\s　.]+$/.test(column.text))
    .sort((a, b) => b.x - a.x);
}

function reconstructVertical(pages, chosen = []) {
  const all = pages.flatMap(page => page.columns);
  const body = weightedMode(pages.map(page => [page.body, page.columns.length])) || 10;
  const pitch = median(pages.flatMap(page => page.columns.slice(1).map((column, i) => page.columns[i].x - column.x)).filter(gap => gap > body)) || body * 1.8;
  let layout = chosen.length ? chooseVerticalLayout(all, chosen, body) : detectCueLayout(all, body);
  if (layout.type === 'none' && splitAttachedNames(all, body)) layout = detectCueLayout(all, body);
  layout.bottom = commonBottom(all, body);
  if (layout.type === 'bracket' && !chosen.length) {
    layout.names = new Map();
    all.filter(column => column.top <= layout.top + body * 2.6).map(column => bracketHead(column.text)).filter(Boolean)
      .forEach(({ speaker }) => layout.names.set(speaker, (layout.names.get(speaker) || 0) + 1));
  }
  if (layout.type === 'gap') {
    layout.names = countHeadNames(all, layout, body);
    layout.wrap = wrapIndent(pages, layout, body);
  }
  // ト書きが台詞より深く字下げされた台本なら、ふりがなで行間が広がっていても続きと判断できる
  const deeper = all.filter(column => column.top > layout.start + body * 1.2 && column.top < layout.start + body * 5).length;
  const spaced = pages.flatMap(page => page.columns.filter((column, i) => i > 0
    && page.columns[i - 1].x - column.x > pitch * 1.45 && Math.abs(column.top - layout.start) <= body * 0.75)).length;
  const reach = layout.type === 'gap' && deeper > spaced * 2 ? 3.2 : 1.45;
  const output = [];
  let cue = null;
  let lastColumn = null;

  for (const page of pages) {
    const pageStart = output.length;
    page.columns.forEach((column, index) => {
      const contiguous = index === 0 || (lastColumn && lastColumn.x - column.x <= pitch * reach);
      const previousColumn = lastColumn;
      lastColumn = column;
      const scene = sceneTitle(column);
      if (scene) {
        output.push({ scene });
        cue = null;
        return;
      }
      const head = readHead(column, layout, body);
      if (head) {
        cue = { speaker: head.speaker, text: head.text, dialogueTop: head.dialogueTop };
        output.push(cue);
        return;
      }
      if (cue && chosen.length && !cue.text && contiguous) { // 役名だけの行の次から台詞が始まる台本
        cue.text = column.text;
        cue.dialogueTop = column.top;
      } else if (cue && continues(cue, column, previousColumn, contiguous, layout, body)) cue.text += column.text;
      else cue = null;
    });
    // 登場人物紹介のページ（「――説明」が並ぶ）は台詞に含めない
    const added = output.slice(pageStart).filter(entry => entry.speaker);
    if (added.length >= 2 && added.filter(entry => /^[―—─ー]{2}/.test(entry.text)).length >= added.length * 0.6) {
      output.length = pageStart;
      cue = null;
    }
  }

  return output
    .map(entry => (entry.scene ? `■ ${entry.scene}` : { ...entry, text: finishText(entry.text, layout) }))
    .filter(entry => typeof entry === 'string' || entry.text)
    .map(entry => (typeof entry === 'string' ? entry : `${entry.speaker}：${entry.text}`))
    .join('\n\n');
}

// 台本の書式を見分ける：「」で台詞を囲む型か、役名の下を空ける型か
function detectCueLayout(columns, body) {
  const bracketTops = [];
  for (const column of columns) {
    const match = bracketHead(column.text);
    if (match) bracketTops.push(column.top);
  }
  const pairs = [];
  for (const column of columns) {
    for (let i = 1; i < column.segments.length; i += 1) {
      const start = column.segments[i].start;
      const head = column.segments.slice(0, i).map(segment => segment.text).join('');
      if (start - column.top > body * 11 || !isPossibleName(head)) break;
      pairs.push({ top: column.top, start, head });
    }
  }
  let best = null;
  for (const seed of dedupe(pairs, pair => `${Math.round(pair.top / 4)}:${Math.round(pair.start / 4)}`)) {
    const group = pairs.filter(pair => Math.abs(pair.top - seed.top) <= body * 0.6 && Math.abs(pair.start - seed.start) <= body * 0.6);
    if (!best || group.length > best.count) best = { count: group.length, top: median(group.map(p => p.top)), start: median(group.map(p => p.start)) };
  }
  if (bracketTops.length >= 2 && bracketTops.length >= (best?.count || 0) * 0.6) {
    return { type: 'bracket', top: weightedMode(bracketTops.map(top => [Math.round(top / 4) * 4, 1])) };
  }
  if (best && best.count >= 2) return { type: 'gap', top: best.top, start: best.start };
  return { type: 'none', top: 0 };
}

// 「リンどこに？」のように役名と台詞がくっついた台本。行の頭で何度も繰り返され、
// その直後の文字がばらばらな部分を役名とみなし、台詞と切り離す。
function splitAttachedNames(columns, body) {
  const top = weightedMode(columns.map(column => [Math.round(column.top / 4) * 4, 1]));
  const rows = columns.filter(column => Math.abs(column.top - top) <= body * 0.7);
  const joined = rows.map(column => column.text).join('');
  if ((joined.match(/[ぁ-ん]/g) || []).length < joined.length * 0.15) return false; // 文字化けしたPDF
  const names = repeatedPrefixes(rows.map(column => column.text));
  const heads = rows.map(column => ({ column, name: names.find(name => column.text.startsWith(name) && column.text.length > name.length) })).filter(head => head.name);
  if (names.length < 2 || heads.length < 8 || heads.length < rows.length * 0.6) return false;
  for (const { column, name } of heads) {
    const text = column.text.slice(name.length).trim();
    column.segments = [{ start: column.top, text: name }, { start: column.top + body * (name.length + 1), text }];
  }
  return true;
}

function repeatedPrefixes(texts) {
  const counts = new Map();
  for (const text of texts) for (let n = 1; n <= 9 && n <= text.length; n += 1) counts.set(text.slice(0, n), (counts.get(text.slice(0, n)) || 0) + 1);
  const names = [];
  for (const [prefix, count] of counts) {
    if (count < 4 || prefix.length < 2 || !isPlainName(prefix)) continue;
    const next = new Map();
    texts.filter(text => text.startsWith(prefix)).forEach(text => next.set(text[prefix.length], (next.get(text[prefix.length]) || 0) + 1));
    if (next.size >= 3 && Math.max(...next.values()) <= count * 0.6) names.push(prefix);
  }
  // 「リン」と「リンマ」のように重なるときは、短いほう（本来の役名）を残す
  return names.filter(name => !names.some(other => other !== name && name.startsWith(other)));
}

function isPlainName(value) {
  return /^[ァ-ヶー一-龠々・A-Za-z０-９0-9]+$/.test(value) && isPossibleName(value);
}

function bracketHead(text) {
  const match = text.match(/^([^「」『』。、！？!?…：:]{1,16}?)\s*[「『]/);
  if (!match) return null;
  const speaker = cleanName(match[1]);
  return isPossibleName(speaker) ? { speaker, rest: text.slice(match[0].length - 1) } : null;
}

function readHead(column, layout, body) {
  if (layout.chosen) {
    const head = matchChosen(column, layout.chosen, layout.attached);
    const reach = layout.type === 'bracket' && /^[「『]/.test(head?.text || '') ? 9 : 2.6; // 「」付きなら、字下げされた場面でも台詞
    return head && Math.abs(column.top - layout.top) <= body * reach && { ...head, dialogueTop: dialogueStart(column, head, body) };
  }
  const colon = column.text.match(/^([^「」『』。、！？!?…：:]{1,14})[：:]\s*(.+)$/);
  if (colon && isPossibleName(cleanName(colon[1])) && layout.type !== 'gap') return { speaker: cleanName(colon[1]), text: colon[2] };
  if (layout.type === 'bracket') {
    const head = bracketHead(column.text);
    // ページや場面によって台詞ごと字下げされた台本：何度も出てくる役名なら、低い位置から始まっていても台詞
    if (column.top > layout.top + body * 2.6 && !(head && column.top <= layout.top + body * 9 && layout.names?.get(head.speaker) >= 3)) return null;
    return head && { speaker: head.speaker, text: head.rest };
  }
  if (layout.type !== 'gap' || Math.abs(column.top - layout.top) > body * 0.7) return null;
  const split = nameSplit(column, layout, body);
  if (!split) return null;
  const speaker = cleanName(joinSegments(column, split));
  return { speaker, text: column.segments.slice(split).map(segment => segment.text).join('　'), dialogueTop: column.segments[split].start };
}

function joinSegments(column, count) {
  return column.segments.slice(0, count).map(segment => segment.text).join('');
}

// 役名が何番目の区切りまでかを決める。「ト　ム」のように字間の空いた役名と、
// 「ニーナ　ええ。　そう」のように台詞の中に空白がある行の両方を扱う。
function nameSplit(column, layout, body) {
  if (column.segments.length < 2) return 0;
  let split = column.segments.findIndex(segment => segment.start >= layout.start - body * 0.7);
  if (split < 0) split = 1;
  const names = layout.names;
  if (split > 1 && names && (names.get(cleanName(column.segments[0].text)) || 0) >= 2
    && (names.get(cleanName(joinSegments(column, split))) || 0) < 2) split = 1;
  while (split > 1 && !isPossibleName(joinSegments(column, split))) split -= 1;
  return split >= 1 && isPossibleName(joinSegments(column, split)) ? split : 0;
}

function countHeadNames(columns, layout, body) {
  const names = new Map();
  for (const column of columns) {
    if (Math.abs(column.top - layout.top) > body * 0.7) continue;
    const split = nameSplit(column, layout, body);
    if (split) names.set(cleanName(joinSegments(column, split)), (names.get(cleanName(joinSegments(column, split))) || 0) + 1);
  }
  return names;
}

function isFull(column, layout, body) {
  return column.bottom >= layout.bottom - body * 2.6;
}

// 下端まで埋まった行の次の行が、いちばん多く始まる高さ＝続きの行の高さ
function wrapIndent(pages, layout, body) {
  const tops = pages.flatMap(page => page.columns.filter((column, i) => i > 0 && isFull(page.columns[i - 1], layout, body)
    && column.top >= layout.top - body * 0.7 && column.top <= layout.start + body * 0.75 && !readHead(column, layout, body)).map(column => column.top));
  if (!tops.length) return null;
  const near = top => tops.filter(other => Math.abs(other - top) <= body * 0.5).length;
  return tops.reduce((best, top) => (near(top) > near(best) ? top : best));
}

function continues(cue, column, previousColumn, contiguous, layout, body) {
  if (layout.type === 'bracket') return isOpen(cue.text) && column.top > layout.top + body * 0.5 && cue.text.length < 1500;
  if (!contiguous || !previousColumn) return false;
  // 続きの行が役名と同じ高さや1字下げから始まる台本もある。前の行が下端まで埋まっていれば、文の途中とみなす
  // ただし、余白を残して文が終わっていれば、次の行は別の段落（ト書きなど）
  const ended = /[。！？!?]$/.test(previousColumn.text) && previousColumn.bottom < layout.bottom - body * 0.9;
  if (layout.wrap !== null && !ended && isFull(previousColumn, layout, body) && Math.abs(column.top - layout.wrap) <= body * 0.75) return true;
  return Math.abs(column.top - layout.start) <= body * 0.75 || Math.abs(column.top - (cue.dialogueTop ?? layout.start)) <= body * 0.75;
}

// 本文の行の下端（たまたま1行だけ長い列には引きずられない）
function commonBottom(columns, body) {
  const bottoms = columns.map(column => column.bottom).sort((a, b) => b - a);
  return bottoms.find((bottom, i) => i + 1 < bottoms.length && bottom - bottoms[i + 1] <= body) ?? bottoms[0] ?? 0;
}

function isOpen(text) {
  return (text.match(OPEN) || []).length > (text.match(CLOSE) || []).length;
}

function finishText(text, layout) {
  // ふりがなや字間のために空いたすき間を詰める（文の切れ目の空白は残す）
  let value = text.trim().replace(/(?<![！？!?。…」）)ッー―～〜])　+/g, '');
  if (layout.type === 'bracket' && /^[「『]/.test(value)) {
    // 外側の「」だけを外し、閉じた後ろのト書きは捨てる
    let depth = 0;
    let end = value.length;
    for (let i = 0; i < value.length; i += 1) {
      if (/[「『]/.test(value[i])) depth += 1;
      else if (/[」』]/.test(value[i])) { depth -= 1; if (depth === 0) { end = i; break; } }
    }
    value = value.slice(1, end).trim();
  }
  return value;
}

function sceneTitle(column) {
  const text = column.text.trim();
  if (text.length > 34 || !SCENE_ROW.test(text) || /[「」。、]/.test(text)) return '';
  return text.replace(/^[○◯●■□◆◇★☆#＃]\s*/, '').replace(/　+/g, ' ').trim();
}

function cleanName(value) {
  return value.replace(/[\s　]/g, '').replace(/^[—―\-・]+|[—―\-・]+$/g, '');
}

function isPossibleName(value) {
  const name = cleanName(value);
  if (!name || Array.from(name).length > 12) return false;
  if (/[。！？!?、：:「」『』…○◯●■♪]/.test(name)) return false;
  if (SCENE_ROW.test(name)) return false;
  if (/^[\d０-９]+$/.test(name) || !/[\p{L}\p{N}]/u.test(name)) return false;
  return !/(?:は|が|を|に|で|と|も|へ|から|ながら|して|って|である|する|した|いる)$/.test(name) || Array.from(name).length <= 5;
}

// ---------- 横書きで「」のない台本 ----------
// 「役名：台詞」、または役名のあとに少しだけすき間のある台本。段落・字下げ・見出しの大きさからト書きと分ける。
// 当てはまらない台本では '' を返し、行をそのまま渡す。
function reconstructHorizontalCues(pages, chosen = []) {
  const body = weightedMode(pages.map(page => [page.body, page.glyphs.length])) || 10;
  const sheets = pages.map(page => horizontalLines(page.glyphs, body)).filter(lines => lines.length);
  const lines = sheets.flat();
  if (!chosen.length && lines.filter(line => bracketHead(line.text)).length > lines.length * 0.2) return '';
  if (!chosen.length && lines.filter(line => line.text.includes('\t')).length > lines.length * 0.2) return ''; // 表のように列がそろった台本

  const colon = countNames(lines.map(line => line.text.match(/^([^：:]{1,12}?)\s*[：:]/)?.[1]));
  const spaced = countNames(lines.map(line => line.lead));
  const style = total(colon) >= total(spaced) ? 'colon' : 'spaced';
  const names = chosen.length ? new Map(chosen.map(name => [name, 1])) : style === 'colon' ? colon : spaced;
  // 「フラン電話：」のように、役名に短い注記が付いただけのものは役名に数えない
  for (const [name, count] of [...names]) {
    if ([...names].some(([other, most]) => other !== name && name.startsWith(other) && most >= count * 10 && name[other.length] !== 'の')) names.delete(name);
  }
  if (!chosen.length && (names.size < 2 || total(names) < 8 || total(names) < lines.length * 0.15)) return '';
  const known = [...names.keys()].sort((a, b) => b.length - a.length || names.get(b) - names.get(a));

  const attached = chosen.length > 0 && isAttached(lines, known);
  const chosenHeads = chosen.length ? lines.map(line => matchChosen(line, known, attached)).filter(Boolean) : [];
  const bracketed = chosenHeads.filter(head => /^[「『]/.test(head.text)).length > chosenHeads.length * 0.5;
  const labeled = !chosen.length || lines.filter(line => readHorizontalHead(line, known, 'colon', false)).length > chosenHeads.length * 0.5;
  const headOf = (line, allowRare, apart) => (!labeled ? matchChosen(line, known, attached) : chosen.length ? readHorizontalHead(line, known, 'colon', false) : readHorizontalHead(line, known, style, allowRare, apart));

  const right = commonBottom(lines.map(line => ({ bottom: line.end })), body);
  const full = line => line.end >= right - body * 2.6;
  const pitch = median(sheets.flatMap(sheet => sheet.slice(1).filter((line, i) => full(sheet[i])).map(line => line.y - sheet[sheet.indexOf(line) - 1].y))) || body * 1.5;
  // AIに整えてもらった文書のように、ほぼすべての段落が「役名：台詞」なら、1回しか出ない役名も台詞とみなす
  const starts = sheets.flatMap(sheet => sheet.filter((line, i) => !(i && full(sheet[i - 1])) && !line.text.startsWith('■') && line.size < body * 1.35));
  const tidy = style === 'colon' && starts.filter(line => readHorizontalHead(line, known, 'colon', true)).length >= starts.length * 0.9;
  const output = [];
  let cue = null; // いま話している役
  let last = null; // 直前の段落の種類：'cue' か 'direction'
  let previous = null;
  let owner = ''; // 「春 ベン」のような見出しに書かれた、独白する役

  for (const sheet of sheets) {
    const margin = median(sheet.filter(line => headOf(line, true)).map(line => line.x)) || median(sheet.map(line => line.x));
    sheet.forEach((line, index) => {
      const before = previous;
      previous = line;
      if ((line.size >= body * 1.35 || (tidy && line.text.startsWith('■'))) && !(chosen.length && headOf(line, false))) {
        output.push({ scene: line.text.replace(/^■\s*/, '').replace(/\s+/g, ' ') });
        owner = known.find(name => line.text.endsWith(name)) || '';
        cue = null;
        last = null;
        return;
      }
      const newPage = index === 0;
      const tight = before && (newPage ? full(before) : line.y - before.y <= pitch * 1.45);
      const head = headOf(line, (Boolean(cue) || tidy) && !(tight && before && full(before)), !tight);
      if (head) {
        cue = { speaker: head.speaker, text: head.text };
        output.push(cue);
        last = 'cue';
        return;
      }
      if (cue && chosen.length && last === 'cue') {
        if (!cue.text) { cue.text = line.text; return; } // 役名だけの行の次から台詞が始まる台本
        if (bracketed && /^[「『]/.test(cue.text)) { // 「」で囲む台本は、閉じるまでが台詞
          if (isOpen(cue.text)) cue.text += line.text;
          else last = 'direction';
          return;
        }
      }
      if (/^[―ー─\-－\s]*(?:終わり|おわり|終|完|幕|了)[―ー─\-－\s]*$/.test(line.text)) { cue = null; owner = ''; last = 'direction'; return; }
      if (tight && last) {
        if (last === 'cue') cue.text += line.text;
        return;
      }
      const speaking = cue?.speaker || owner;
      const direction = line.x > margin + body * 0.4 && !(newPage && last === 'cue' && style === 'spaced')
        || (style === 'spaced' && !looksSpoken(paragraphFrom(sheet, index, pitch), known));
      if (!speaking || direction) { last = 'direction'; return; }
      // 役名のない段落：ト書きをはさんで同じ人が話し続けている
      if (cue && last === 'cue') cue.text += line.text;
      else {
        cue = { speaker: speaking, text: line.text };
        output.push(cue);
      }
      last = 'cue';
    });
  }
  const finish = text => (chosen.length ? finishText(text, { type: bracketed ? 'bracket' : 'gap' }) : text.replace(/\t/g, '').trim());
  return output.map(entry => (entry.scene ? `■ ${entry.scene}` : `${entry.speaker}：${finish(entry.text)}`)).join('\n\n');
}

function horizontalLines(glyphs, body) {
  const lines = [];
  for (const glyph of glyphs.filter(item => item.kind === 'upright')) {
    let line = lines.find(candidate => Math.abs(candidate.y - glyph.y) <= Math.max(3, glyph.size * 0.28));
    if (!line) lines.push(line = { y: glyph.y, items: [] });
    line.items.push(glyph);
  }
  return lines.sort((a, b) => a.y - b.y).map(({ y, items }) => {
    const text = joinHorizontalLine(items); // items は左から順に並べ替えられる
    const first = items[0];
    const final = items[items.length - 1];
    // 最初の語のあとに、すき間があるか（＝役名らしいか）
    let count = 1;
    while (count < items.length && items[count].x - (items[count - 1].x + items[count - 1].width) < body * 0.25) count += 1;
    const word = first.text.match(/^(\S{1,8})[ 　]+\S/)?.[1];
    const lead = word || (count < items.length ? items.slice(0, count).map(item => item.text).join('').trim() : '');
    return { y, text, x: first.x, end: final.x + final.width, size: Math.max(...items.map(item => item.size)), lead: isPlainName(lead) && lead.length <= 8 ? lead : '' };
  }).filter(line => line.text && !/^[\d０-９\-－\s]+$/.test(line.text));
}

function countNames(values) {
  const counts = new Map();
  values.filter(value => value && isPlainName(value.trim())).forEach(value => counts.set(value.trim(), (counts.get(value.trim()) || 0) + 1));
  return new Map([...counts].filter(([, count]) => count >= 3));
}

function total(counts) {
  return [...counts.values()].reduce((sum, count) => sum + count, 0);
}

// allowRare: 数回しか出ない役名も認めてよい場所か（台詞の途中の行ではない）
// apart: 前の段落と離れているか
function readHorizontalHead(line, known, style, allowRare, apart = false) {
  const name = known.find(candidate => line.text.startsWith(candidate));
  if (style === 'spaced') {
    let lead = line.lead && (line.lead === name || (allowRare && line.lead.length >= 2)) ? line.lead : '';
    const rest = name ? line.text.slice(name.length) : '';
    if (name && lead && name.startsWith(lead)) lead = name; // 「シルビ ア…」のように役名の途中にすき間がある
    // すき間がなくても「ローラ（続き）」「ミッチだろうな。」は台詞。「ミッチは…」はト書き
    if (!lead && name && (/^[（(]/.test(rest) || (apart && rest && !/^[はがもをにのとへ、，・]/.test(rest)))) lead = name;
    if (!lead && allowRare && apart) {
      const noted = line.text.match(/^([^（()）]{2,8})[（(][^（()）]*[）)]./)?.[1];
      if (noted && isPlainName(noted)) lead = noted;
    }
    return lead ? { speaker: usualSpelling(lead, known), text: line.text.slice(lead.length).trim() } : null;
  }
  const match = line.text.match(/^([^：:。、「『！？!?]{1,16}?)\s*[：:]\s*(.*)$/);
  if (!match) return null;
  const label = match[1].trim();
  if (label === name) return { speaker: name, text: match[2] };
  if (name) {
    // 「フランとピップ：」は連名、「フラン去りながら：」は役名とト書き
    const partner = known.find(other => label === `${name}と${other}`);
    if (partner) return { speaker: `${name}・${partner}`, text: match[2] };
    return { speaker: name, text: `（${label.slice(name.length).trim()}）${match[2]}` };
  }
  return allowRare && isPlainName(label) && label.length <= 6 ? { speaker: label, text: match[2] } : null;
}

// 読み取りの誤り「プランチ」「フランチ」を、ふだんの役名「ブランチ」にそろえる
function usualSpelling(name, known) {
  // 「シルビ」「シル」のような書きかけの役名
  const whole = known.filter(other => other.startsWith(name));
  if (whole.length === 1) return whole[0];
  if (name.length < 3) return name;
  const plain = value => value.normalize('NFD').replace(/[\u3099\u309A]/g, '');
  return known.find(other => plain(other) === plain(name)) || name;
}

function paragraphFrom(sheet, index, pitch) {
  let text = sheet[index].text;
  for (let i = index + 1; i < sheet.length && sheet[i].y - sheet[i - 1].y <= pitch * 1.45; i += 1) text += sheet[i].text;
  return text;
}

// 役名のない段落が、話し言葉か（ト書きではないか）
function looksSpoken(text, known) {
  const start = text.replace(/^間。\s*/, '');
  if (known.some(name => start.startsWith(name) && /^[はがもをにのと]/.test(start.slice(name.length)))) return false;
  const plain = text.replace(/[（(][^（）()]*[）)]/g, '');
  if (/^(?:彼|彼女|二人|彼ら)[はがの]/.test(start) && !/[！？!?]|[わよねさぜぞ]。/.test(plain)) return false;
  return /[！？!?]/.test(plain) || /(?:わ|よ|ね|の|さ|ぜ|ぞ|な|か|けど|から|です|ます|でしょう|だろう|ください)(?:。|…|$)/.test(plain);
}

function reconstructHorizontal(glyphs) {
  const lines = [];
  for (const glyph of glyphs.filter(item => item.kind === 'upright')) {
    let line = lines.find(candidate => Math.abs(candidate.y - glyph.y) <= Math.max(2.5, glyph.size * 0.28));
    if (!line) {
      line = { y: glyph.y, items: [] };
      lines.push(line);
    }
    line.items.push(glyph);
  }
  return lines.sort((a, b) => a.y - b.y).map(line => joinHorizontalLine(line.items)).filter(Boolean).join('\n');
}

function joinHorizontalLine(items) {
  const sorted = items.sort((a, b) => a.x - b.x);
  let result = '';
  let previousEnd = null;
  for (const item of sorted) {
    if (previousEnd !== null) {
      const gap = item.x - previousEnd;
      if (gap > Math.max(24, item.size * 2.2)) result += '\t';
      else if (gap > 2 && /[A-Za-z0-9]$/.test(result) && /^[A-Za-z0-9]/.test(item.text)) result += ' ';
    }
    result += item.text;
    previousEnd = item.x + item.width;
  }
  return result.trim();
}

function multiply(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]
  ];
}

function weightedMode(entries) {
  const totals = new Map();
  for (const [value, weight] of entries) totals.set(value, (totals.get(value) || 0) + weight);
  return [...totals.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
}

function dedupe(items, keyOf) {
  return [...new Map(items.map(item => [keyOf(item), item])).values()];
}

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
