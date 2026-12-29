// 読み取り結果の点検。元のPDFの行と台詞を突き合わせ、入っていない行・気になる役名・長い台詞を探す。
import { normalizeForMatch } from './parser.mjs';

const LONG_CUE = 300;

// lines: [{ page, text }]（元のPDFの行。上から順）  cues: parseScript の結果
// 返り値: [{ page, text, after, anchor, likely, continues }]  after は直前の台詞の番号（なければ -1）
export function findSkipped(lines, cues) {
  if (!lines.length || !cues.length) return [];
  const starts = [];
  let stream = '';
  for (const cue of cues) {
    stream += normalizeForMatch(cue.scene || '');
    starts.push(stream.length);
    stream += normalizeForMatch(cue.speaker) + normalizeForMatch(cue.text);
  }
  const cueAt = position => {
    let low = 0;
    let high = starts.length - 1;
    let found = -1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= position) { found = middle; low = middle + 1; } else high = middle - 1;
    }
    return found;
  };
  const repeated = new Map();
  lines.forEach(line => repeated.set(line.text, (repeated.get(line.text) || 0) + 1));

  const names = [...new Set(cues.map(cue => cue.speaker))];
  const skipped = [];
  let cursor = 0;
  let after = -1;
  let anchor = '';
  let previous = -2; // 直前に見つからなかった行の番号
  lines.forEach((line, index) => {
    const key = normalizeForMatch(line.text);
    if (!key) return;
    let position = locate(stream, key, cursor);
    if (position < 0) { // 「花子『ええ』太郎は笑う」のように、台詞の後ろにト書きが続く行
      const head = readSpeaker(line.text, names);
      if (head) position = locate(stream, normalizeForMatch(head.speaker + head.line), cursor);
    }
    if (position >= 0) {
      // 遠くの同じ言葉に一致しただけのときは、読む位置を動かさない
      if (Math.abs(position - cursor) > 1500 && key.length < 20) return;
      cursor = position + Math.min(key.length, 4);
      after = cueAt(position + key.length - 1);
      anchor = line.text;
      return;
    }
    if (repeated.get(line.text) >= 4 && line.text.length < 30) return; // 各ページの柱など
    const last = skipped[skipped.length - 1];
    if (last && previous === index - 1 && last.page === line.page && last.text.length < 200 && !/[。！？!?」』）)]$/.test(last.text)) last.text += line.text;
    else skipped.push({ page: line.page, text: line.text, after, anchor, touching: previous !== index - 1 });
    previous = index;
  });

  const closed = text => /[。．.！？!?…」』）)〉》―—ー~〜♪]$/.test(text.trim());
  const punctuated = cues.filter(cue => closed(cue.text)).length >= cues.length * 0.7;
  return skipped.map(item => {
    const before = cues[item.after];
    // 句点で終わる台本なのに、直前の台詞が文の途中で終わっている＝続きが抜けた可能性
    const continues = Boolean(before) && punctuated && item.touching && !closed(before.text) && !directionLike(item.text, names);
    const head = readSpeaker(item.text, names);
    return { ...item, ...head, continues, likely: continues || Boolean(head) || (item.after >= 0 && spokenLike(item.text, names)) };
  });
}

// 行が台詞の流れの中にあるか。役名の直しや少しの違いは許す
function locate(stream, key, cursor) {
  const ahead = stream.indexOf(key, Math.max(0, cursor - 60));
  if (ahead >= 0 && ahead - cursor < 400) return ahead;
  const behind = stream.lastIndexOf(key, cursor);
  if (behind >= 0 && cursor - behind < 400) return behind;
  if (ahead >= 0 && key.length >= 8) return ahead;
  if (key.length >= 8) {
    const anywhere = stream.indexOf(key);
    if (anywhere >= 0) return anywhere;
  }
  if (key.length < 6) return -1;
  const from = Math.max(0, cursor - 60);
  const area = stream.slice(from, cursor + 4000);
  let hits = 0;
  let first = -1;
  const count = key.length - 3;
  for (let i = 0; i < count; i += 1) {
    const found = area.indexOf(key.slice(i, i + 4));
    if (found < 0) continue;
    hits += 1;
    if (first < 0) first = found;
  }
  return hits / count >= 0.6 ? from + first : -1;
}

// 「薫　『どうぞ』」のように、行の頭に知っている役名があれば取り出す
function readSpeaker(text, names) {
  const match = text.match(/^([^「『：:。、]{1,12}?)\s*[「『：:]\s*(.+)$/) || text.match(/^(\S{1,8})[ 　]+(\S.+)$/);
  const label = match?.[1].replace(/[\s　]/g, '');
  // 台詞が1つも読めていない役でも、「」の前が短い名前ならその人の台詞とみなす
  const speaker = match && (names.find(name => name === label) || (/^\S.*?[「『：:]/.test(match[0]) && /^(?:[一-龠々]{1,5}|[ァ-ヶー]{2,8})$/.test(label) ? label : ''));
  return speaker ? { speaker, line: match[2].replace(/[」』][^」』]*$/, '') } : null;
}

function directionLike(text, names) {
  if (/^[（(〔［\[].*[）)〕］\]]$/.test(text.trim())) return true;
  return names.some(name => text.startsWith(name) && /^[はがもをにのと、]/.test(text.slice(name.length)))
    || /^(?:彼|彼女|二人|彼ら|一同|全員|みんな)[はがの、]/.test(text);
}

function spokenLike(text, names) {
  if (directionLike(text, names) || text.length < 3) return false;
  const plain = text.replace(/[（(][^（）()]*[）)]/g, '').trim();
  return /[！？!?]/.test(plain) || /(?:わ|よ|ね|の|さ|ぜ|ぞ|な|けど|です|ます|でしょう|だろう|ください)(?:。|…|」|$)/.test(plain);
}

// 1〜2回しか出ない役名（台詞の多い役がいる台本だけ）
export function rareSpeakers(roles, kept = []) {
  if (!roles.some(role => role.count >= 8)) return [];
  return roles.filter(role => role.count <= 2 && !kept.includes(role.name));
}

export function longCues(cues) {
  return cues.map((cue, index) => ({ ...cue, index })).filter(cue => cue.text.length >= LONG_CUE)
    .sort((a, b) => b.text.length - a.text.length).slice(0, 10).sort((a, b) => a.index - b.index);
}

export function serializeCues(cues) {
  return cues.map(cue => `${cue.scene ? `■ ${cue.scene}\n\n` : ''}${cue.speaker}：${cue.text}`).join('\n\n');
}

// 入っていなかった行を、直前の台詞の正しい位置につなげる
export function joinToPrevious(cues, item) {
  const target = cues[item.after];
  if (!target) return cues;
  const tail = item.anchor.slice(-6);
  const found = tail ? target.text.lastIndexOf(tail) : -1;
  const at = found >= 0 ? found + tail.length : target.text.length;
  const text = target.text.slice(0, at) + item.text + target.text.slice(at);
  return cues.map((cue, index) => (index === item.after ? { ...cue, text } : cue));
}

export function insertCue(cues, item, speaker, text = item.text) {
  const next = [...cues];
  next.splice(item.after + 1, 0, { speaker, text, scene: '' });
  return next;
}

// 役名ではなかった行を、前の台詞の続きに戻す
export function dissolveSpeaker(cues, name) {
  const result = [];
  for (const cue of cues) {
    const last = result[result.length - 1];
    if (cue.speaker === name && last) last.text += cue.speaker + cue.text;
    else result.push({ ...cue });
  }
  return result;
}

// AIの答えに付いてくる飾り（** や ``` など）を取り除く
export function cleanPastedScript(text) {
  return String(text).replace(/\r\n?/g, '\n').split('\n')
    .filter(row => !/^\s*(?:```.*|-{3,}|\*{3,})\s*$/.test(row))
    .map(row => row.replace(/\*\*/g, '').replace(/^\s*(?:[-*•]\s+|#{1,4}\s+(?=■))/, '').replace(/^\s*#{1,4}\s+/, '■ ').trimEnd())
    .join('\n').trim();
}

export const AI_PROMPT = `添付した台本（PDFや写真）から、役名と台詞を抜き出してください。セリフ練習アプリに貼り付けるので、次の決まりを必ず守ってください。

【書き方】
・1つの台詞を1行にして「役名：台詞」の形で書く。台詞の途中で改行しない。
・台詞と台詞の間は1行空ける。
・場面が変わるところは「■ 場面名」と書く。
・台詞の中の短い動作の指示は、（　）に入れて残す。
・台詞ではないト書き、登場人物の表、ページ番号、ふりがなは書かない。
・役名は台本のとおりに書き、同じ人はいつも同じ書き方にする。

【大切なこと】
・台詞は一字一句そのまま書き写す。省略、要約、言い換え、書き足しをしない。
・読めない文字は、推測せずに〓と書く。
・台本の最初から最後まで、順番どおりに全部書く。
・長くて一度に書ききれないときは、台詞の切れ目で止めて、最後に「続きがあります」と書く。私が「続けて」と送ったら、次の台詞から続ける。
・あいさつ、説明、感想、記号の飾りは書かない。

【書き方の例】
■ 第一場　公園

花子：待った？

太郎：（時計を見て）いや、今来たところ。`;
