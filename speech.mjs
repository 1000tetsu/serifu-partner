// 相手役の読み上げ。役ごとに声と高さを変え、長い台詞は文ごとに分けて読む。
const synth = window.speechSynthesis;
const PITCHES = [1, 0.75, 1.3, 0.88, 1.15];
let run = 0;
let speaking = null;

export const canSpeak = Boolean(synth);

export function japaneseVoices() {
  const voices = synth ? synth.getVoices() : [];
  return voices.filter(voice => /^ja/i.test(voice.lang));
}

export function onVoicesChanged(callback) {
  if (synth) synth.onvoiceschanged = callback;
}

// 役 → { voice, pitch }。override で選ばれたものを優先し、残りは自動で割り当てる。
export function assignVoices(roles, { override = {}, vary = true, base = '' } = {}) {
  const voices = japaneseVoices();
  const fallback = voices.find(voice => voice.voiceURI === base) || null;
  const pool = fallback ? [fallback, ...voices.filter(voice => voice !== fallback)] : voices;
  const result = new Map();
  roles.forEach((role, index) => {
    const chosen = override[role] || {};
    const auto = vary
      ? { voice: pool[index % Math.max(1, pool.length)] || null, pitch: PITCHES[Math.floor(index / Math.max(1, pool.length)) % PITCHES.length] }
      : { voice: fallback, pitch: 1 };
    result.set(role, {
      voice: voices.find(voice => voice.voiceURI === chosen.voice) || auto.voice,
      pitch: chosen.pitch ? Number(chosen.pitch) : auto.pitch
    });
  });
  return result;
}

export function stopSpeaking() {
  run += 1;
  if (synth && (synth.speaking || synth.pending)) synth.cancel();
}

// iPhoneでは、ボタンを押した瞬間に一度声を出さないと読み上げが許可されない
export function unlockSpeech() {
  if (!synth) return;
  const silent = new SpeechSynthesisUtterance(' ');
  silent.volume = 0;
  synth.speak(silent);
}

export function speak(text, { voice = null, pitch = 1, rate = 1 } = {}, onend = () => {}) {
  stopSpeaking();
  const current = run;
  const parts = splitSentences(text);
  const next = () => {
    if (current !== run) return;
    const part = parts.shift();
    if (!part) { onend(); return; }
    const utterance = new SpeechSynthesisUtterance(part);
    utterance.lang = 'ja-JP';
    utterance.rate = rate;
    utterance.pitch = pitch;
    if (voice) utterance.voice = voice;
    // iPhoneでは終わりの知らせが来ないことがある。声が止まって1.5秒たったら終わったとみなす
    let finished = false;
    let quiet = 0;
    const timer = setInterval(() => {
      if (current !== run) return clearInterval(timer);
      quiet = synth.speaking || synth.pending ? 0 : quiet + 1;
      if (quiet >= 3) finish();
    }, 500);
    const finish = () => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      next();
    };
    utterance.onend = finish;
    utterance.onerror = finish;
    speaking = utterance; // 途中で片づけられて知らせが消えるのを防ぐ
    synth.speak(utterance);
  };
  next();
}

export function splitSentences(text) {
  const pieces = String(text).match(/[^。！？!?]+[。！？!?」』…]*/g) || [];
  const parts = [];
  for (const piece of pieces) {
    if (!/[\p{L}\p{N}]/u.test(piece)) continue;
    const last = parts.length - 1;
    if (last >= 0 && parts[last].length + piece.length <= 60) parts[last] += piece;
    else parts.push(piece);
  }
  return parts;
}
