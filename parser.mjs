// 「役名：台詞」のテキストを、稽古で使う行の一覧にする。
// 「■ 一幕」の行は場面の見出し。

const SPEAKER_MAX = 16;

export function parseScript(source = '') {
  const cues = [];
  const rows = String(source).replace(/\r\n?/g, '\n').split('\n');
  let pendingSpeaker = '';
  let scene = '';
  let open = false; // 「 が閉じていない台詞の途中

  const push = (speaker, text) => {
    const cue = { speaker, text: text.trim(), scene };
    cues.push(cue);
    scene = '';
    pendingSpeaker = '';
  };

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index].trim();
    if (!row) continue;

    const heading = row.match(/^■\s*(.+)$/);
    if (heading) {
      scene = heading[1].trim();
      pendingSpeaker = '';
      open = false;
      continue;
    }

    if (open) {
      const last = cues[cues.length - 1];
      open = !/[」』]$/.test(row);
      last.text += open ? row : row.slice(0, -1);
      continue;
    }

    let match = row.match(/^\[([^\]]{1,16})\]\s*(.+)$/) || row.match(/^【([^】]{1,16})】\s*(.+)$/);
    if (!match) match = row.match(new RegExp(`^([^：:\\t「『。！？!?]{1,${SPEAKER_MAX}})[：:\\t]\\s*(.+)$`));
    if (!match) match = row.match(/^([^「『。、！？!?]{1,16})[「『](.+)[」』]$/);
    if (match) {
      const speaker = cleanSpeaker(match[1]);
      if (speaker) { push(speaker, match[2]); continue; }
    }

    const opening = row.match(/^([^「『。、！？!?]{1,16})[「『]([^」』]*)$/);
    if (opening && cleanSpeaker(opening[1])) {
      push(cleanSpeaker(opening[1]), opening[2]);
      open = true;
      continue;
    }

    if (pendingSpeaker && !isStageDirection(row)) {
      push(pendingSpeaker, row);
      continue;
    }

    const nextRow = rows.slice(index + 1).find(candidate => candidate.trim())?.trim() || '';
    if (looksLikeSpeakerLine(row, nextRow)) {
      pendingSpeaker = cleanSpeaker(row);
      continue;
    }

    if (cues.length && !isStageDirection(row)) {
      const last = cues[cues.length - 1];
      last.text += /[A-Za-z0-9]$/.test(last.text) && /^[A-Za-z0-9]/.test(row) ? ` ${row}` : row;
    }
  }

  return cues.filter(cue => cue.text).map(cue => ({ ...cue, spoken: spokenText(cue.text) }));
}

// （ト書き）を除いた、実際に声に出す部分
export function spokenText(text = '') {
  let value = String(text);
  for (let i = 0; i < 4; i += 1) {
    const next = value.replace(/[（(][^（）()]*[）)]/g, '');
    if (next === value) break;
    value = next;
  }
  value = value.trim();
  return /[\p{L}\p{N}]/u.test(value) ? value : '';
}

// 画面表示用に、台詞とト書きを分ける
export function splitDirections(text = '') {
  return String(text).split(/([（(][^（）()]*[）)])/).filter(Boolean)
    .map(part => ({ text: part, direction: /^[（(].*[）)]$/.test(part) }));
}

function cleanSpeaker(value) {
  return value.trim().replace(/^[—―\-\s]+|[—―\-\s]+$/g, '').replace(/^([^\sA-Za-z]{1,4})[\s　]+([^\sA-Za-z]{1,4})$/, '$1$2');
}

function isStageDirection(row) {
  return /^(?:\(|（|\[|【|〈|《).+(?:\)|）|\]|】|〉|》)$/.test(row);
}

function looksLikeSpeakerLine(row, nextRow) {
  if (!nextRow || row.length > 10 || nextRow.length < 2) return false;
  if (isStageDirection(row) || isStageDirection(nextRow)) return false;
  if (/[。！？!?、：:「」『』…・]/.test(row)) return false;
  if (/^(?:第?[\d０-９一二三四五六七八九十]+|scene|page|シーン|場面|柱|ト書き)/i.test(row)) return false;
  return /[\p{L}\p{N}]/u.test(row);
}

// 役の一覧（台詞の多い順）
export function countSpeakers(cues) {
  const counts = new Map();
  cues.forEach(cue => counts.set(cue.speaker, (counts.get(cue.speaker) || 0) + 1));
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

// 1〜2回しか出ず、よく出る役と1字違いの役名＝誤字の可能性。候補は最大3つ。
export function suspiciousSpeakers(roles) {
  return roles.filter(role => role.count <= 2 && !/[・＆&、／/]/.test(role.name)).map(role => {
    const candidates = roles
      .filter(other => other.count >= 10 && !sameActor(role.name, other.name) && similarName(role.name, other.name))
      .sort((a, b) => Number(b.name.includes(role.name)) - Number(a.name.includes(role.name)) || b.count - a.count)
      .slice(0, 3).map(other => other.name);
    return candidates.length ? { ...role, candidates } : null;
  }).filter(Boolean);
}

function similarName(a, b) {
  if (a.length < 2 || b.length < 2 || /[\d０-９]/.test(a + b)) return false;
  return levenshtein(Array.from(a), Array.from(b)) === 1;
}

// 「紅山・志摩」のような連名、「亮Ｎ」（ナレーション）「美雨の声」も本人の台詞とみなす
export function isRoleLine(speaker, role) {
  return Boolean(role) && (speaker === role || speaker.split(/[・＆&、／/]/).some(part => sameActor(part, role)));
}

function sameActor(name, role) {
  const base = value => value.replace(/(?:[ＮＭNM]|の声|（声）|（Ｎ）|（N）)$/, '');
  return name === role || base(name) === role;
}

export function renameSpeaker(source, from, to) {
  return String(source).split('\n').map(row => (row.startsWith(`${from}：`) ? `${to}：${row.slice(from.length + 1)}` : row)).join('\n');
}

export function normalizeForMatch(value = '') {
  return Array.from(String(value)).map(normalizeChar).join('');
}

function normalizeChar(char) {
  const value = char.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]|[ー～]/gu, '');
  return value.replace(/[ァ-ヶ]/g, kana => String.fromCharCode(kana.charCodeAt(0) - 0x60));
}

export function similarityScore(expected, heard) {
  const a = Array.from(normalizeForMatch(expected));
  const b = Array.from(normalizeForMatch(heard));
  if (!a.length || !b.length) return 0;
  return Math.max(0, 1 - levenshtein(a, b) / Math.max(a.length, b.length));
}

// 台本と聞き取りを1文字ずつ比べる。記号の違いは無視する。
export function diffTexts(expected, heard) {
  const a = Array.from(expected || '').map(char => ({ char, key: normalizeChar(char) }));
  const b = Array.from(heard || '').map(char => ({ char, key: normalizeChar(char) }));
  const left = a.filter(entry => entry.key);
  const right = b.filter(entry => entry.key);
  const table = Array.from({ length: left.length + 1 }, () => new Uint16Array(right.length + 1));
  for (let i = left.length - 1; i >= 0; i -= 1) {
    for (let j = right.length - 1; j >= 0; j -= 1) {
      table[i][j] = left[i].key === right[j].key ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    if (left[i].key === right[j].key) { left[i].same = true; right[j].same = true; i += 1; j += 1; }
    else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  }
  return { expected: toRuns(a), heard: toRuns(b) };
}

function toRuns(entries) {
  const runs = [];
  for (const entry of entries) {
    const last = runs[runs.length - 1];
    const same = entry.key ? Boolean(entry.same) : last?.same ?? true;
    if (last && last.same === same) last.text += entry.char;
    else runs.push({ text: entry.char, same });
  }
  return runs;
}

function levenshtein(a, b) {
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = previous[j];
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return previous[b.length];
}
