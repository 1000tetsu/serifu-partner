import { parseScript, countSpeakers, suspiciousSpeakers, renameSpeaker, isRoleLine, similarityScore, diffTexts, splitDirections } from './parser.mjs';
import { extractPdfText, getPdfPageCount } from './pdf-reader.mjs';
import { normalizePageRange } from './pdf-range.mjs';
import { savePdf, loadPdf, deletePdf } from './pdf-store.mjs';
import { buildTestReport, safeReportFilename } from './report.mjs';
import { createTranscriptAccumulator } from './transcript.mjs';
import { canSpeak, japaneseVoices, onVoicesChanged, assignVoices, speak, stopSpeaking, unlockSpeech } from './speech.mjs';

const storageKey = 'serifuPartner.v6';
const LEAD_IN = 3; // 自分の台詞から始めるとき、いくつ前の台詞から流すか
// iPhone・iPad（iPadはMacと名乗ることがある）。ここではブラウザの種類によらず同じ音声認識が使われる
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

const $ = selector => document.querySelector(selector);
const elements = {
  setup: $('#setupScreen'), rehearsal: $('#rehearsalScreen'), finish: $('#finishScreen'),
  script: $('#scriptInput'), parseStatus: $('#parseStatus'), role: $('#roleSelect'),
  startAt: $('#startSelect'), sceneOnly: $('#sceneOnly'), sceneOnlyRow: $('#sceneOnlyRow'),
  pause: $('#pauseSelect'), pauseRow: $('#pauseRow'),
  voice: $('#voiceSelect'), rate: $('#rateInput'), rateOutput: $('#rateOutput'),
  varyVoices: $('#varyVoices'), roleVoices: $('#roleVoices'),
  start: $('#startButton'), mic: $('#micButton'), recognitionNote: $('#recognitionNote'),
  garbled: $('#garbledNote'), roleFixes: $('#roleFixes'),
  pdfInput: $('#pdfInput'), uploadZone: $('#uploadZone'), choosePdf: $('#choosePdfButton'),
  pdfProgress: $('#pdfProgress'), pdfProgressLabel: $('#pdfProgressLabel'),
  pdfProgressValue: $('#pdfProgressValue'), pdfProgressBar: $('#pdfProgressBar'),
  pdfFileCard: $('#pdfFileCard'), pdfFileName: $('#pdfFileName'), pdfFileMeta: $('#pdfFileMeta'),
  pdfRangeCard: $('#pdfRangeCard'), pdfRangeDescription: $('#pdfRangeDescription'),
  pdfPageStart: $('#pdfPageStart'), pdfPageEnd: $('#pdfPageEnd'), readPdfRange: $('#readPdfRangeButton'),
  removePdf: $('#removePdfButton'), textReview: $('#textReview'),
  progressLabel: $('#progressLabel'), progressBar: $('#progressBar'), modeLabel: $('#modeLabel'),
  previous: $('#previousLine'), cueCard: $('#cueCard'), turnBadge: $('#turnBadge'),
  listeningState: $('#listeningState'), speaker: $('#speakerName'), listeningPrompt: $('#listeningPrompt'),
  cue: $('#cueText'), direction: $('#directionHint'), notice: $('#practiceNotice'),
  comparisonPanel: $('#comparisonPanel'), comparisonHeard: $('#comparisonHeard'),
  comparisonExpected: $('#comparisonExpected'), matchScore: $('#matchScore'),
  back: $('#backButton'), answer: $('#answerButton'), replay: $('#replayButton'), next: $('#nextButton'),
  exit: $('#exitButton'), sound: $('#soundToggle'), finishSummary: $('#finishSummary'),
  downloadTest: $('#downloadTestButton'), restart: $('#restartButton'), edit: $('#editButton'), help: $('#helpButton'),
  helpDialog: $('#helpDialog'), toast: $('#toast'), brand: $('#brandLink')
};

let cues = [];
let roles = [];
let currentIndex = 0;
let startIndex = 0;
let endIndex = 0;
let activeRole = '';
let mode = 'improv';
let currentTranscript = '';
let answerRevealed = false;
let testResults = new Map();
let recognition = null;
let recognitionRun = 0;
let recognitionBlocked = false;
let recognitionFailures = 0;
let recognitionHeardOnce = false; // この稽古で一度でもマイクが動いたか
let silentRestarts = 0;
let micWatchdog = null;
let micReleased = Promise.resolve(); // 前のマイクが完全に閉じるのを待つため
const micLog = [];
let advanceTimer = null;
let isMuted = false;
let wakeLock = null;
let toastTimer = null;
let voiceMap = new Map();
let voiceOverride = {};
let keptRoles = [];
let resumeIndex = 0;
let isGarbled = false;
let pdf = { name: '', pages: 0, file: null, start: 1, end: 0 };
let isReadingPdf = false;
let parseTimer = null;

restoreSettings();
if (!SpeechRecognition) elements.recognitionNote.hidden = false;
if (isIOS) {
  elements.pdfInput.removeAttribute('accept'); // Googleドライブなどのファイルが灰色になって選べないのを防ぐ。中身は読み込むときに確かめる
  $('#iosFileHelp').hidden = false;
}
onVoicesChanged(refreshVoices);

elements.script.addEventListener('input', () => {
  clearTimeout(parseTimer);
  parseTimer = setTimeout(() => { resumeIndex = 0; parseAndRefresh(); persistSettings(); }, 250);
});
elements.choosePdf.addEventListener('click', () => elements.pdfInput.click());
elements.pdfInput.addEventListener('change', event => handlePdfFile(event.target.files?.[0]));
elements.removePdf.addEventListener('click', clearPdf);
elements.readPdfRange.addEventListener('click', () => readPdf(elements.pdfPageStart.value, elements.pdfPageEnd.value));
['dragenter', 'dragover'].forEach(type => elements.uploadZone.addEventListener(type, event => {
  event.preventDefault();
  if (!isReadingPdf) elements.uploadZone.classList.add('dragging');
}));
['dragleave', 'drop'].forEach(type => elements.uploadZone.addEventListener(type, event => {
  event.preventDefault();
  elements.uploadZone.classList.remove('dragging');
}));
elements.uploadZone.addEventListener('drop', event => handlePdfFile(event.dataTransfer?.files?.[0]));
elements.role.addEventListener('change', () => { resumeIndex = 0; refreshStartOptions(); refreshVoices(); persistSettings(); });
elements.startAt.addEventListener('change', syncSceneOnly);
document.querySelectorAll('input[name="mode"]').forEach(input => input.addEventListener('change', () => { syncMode(); persistSettings(); }));
[elements.pause, elements.sceneOnly].forEach(input => input.addEventListener('change', persistSettings));
[elements.voice, elements.varyVoices].forEach(input => input.addEventListener('change', () => { refreshVoices(); persistSettings(); }));
elements.rate.addEventListener('input', () => { syncRate(); persistSettings(); });
elements.start.addEventListener('click', startRehearsal);
elements.exit.addEventListener('click', leaveRehearsal);
elements.edit.addEventListener('click', returnToSetup);
elements.restart.addEventListener('click', startRehearsal);
elements.next.addEventListener('click', moveNext);
elements.back.addEventListener('click', moveBack);
elements.answer.addEventListener('click', revealAnswer);
elements.replay.addEventListener('click', replayPartner);
elements.downloadTest.addEventListener('click', downloadTestReport);
elements.sound.addEventListener('click', toggleSound);
elements.help.addEventListener('click', () => elements.helpDialog.showModal());
elements.brand.addEventListener('click', event => {
  event.preventDefault();
  if (elements.rehearsal.hidden) returnToSetup(); else leaveRehearsal();
});
elements.mic.addEventListener('click', restartMic);
$('#copyLogButton').addEventListener('click', copyMicLog);
document.addEventListener('visibilitychange', () => {
  if (elements.rehearsal.hidden) return;
  logMic(document.visibilityState);
  if (document.visibilityState !== 'visible') return;
  requestWakeLock();
  const cue = cues[currentIndex];
  if (recognition && isListeningTurn(cue)) startRecognition(cue); // 画面を離れるとマイクが切れるので、つなぎ直す
});
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));

// ---------- PDF ----------

async function handlePdfFile(file) {
  elements.pdfInput.value = '';
  if (!file || isReadingPdf) return;
  if (file.size > 50 * 1024 * 1024) return showToast('50MB以下のPDFを選んでください');
  setReading(true, file.name, 'ファイルを取り込み中');
  try {
    // クラウド上のファイルは後から読めなくなることがあるので、先に全部手元へ取り込む
    let bytes;
    try { bytes = await file.arrayBuffer(); } catch { throw new Error('NOT_LOADED'); }
    if (!bytes.byteLength) throw new Error('NOT_LOADED');
    if (!new TextDecoder('latin1').decode(bytes.slice(0, 1024)).includes('%PDF-')) throw new Error('NOT_PDF');
    file = new File([bytes], file.name || '台本.pdf', { type: 'application/pdf' });
    setReading(true, file.name, 'ページ数を確認中');
    const pages = await getPdfPageCount(file);
    pdf = { name: file.name, pages, file, start: 1, end: pages };
    elements.script.value = '';
    keptRoles = [];
    voiceOverride = {};
    resumeIndex = 0;
    elements.role.value = '';
    savePdf(file);
  } catch (error) {
    setReading(false);
    reportPdfError(error);
    return;
  }
  setReading(false);
  await readPdf(1, pdf.pages);
}

async function readPdf(from, to) {
  if (!pdf.file || isReadingPdf) return;
  const range = normalizePageRange(from, to, pdf.pages);
  setReading(true, `${pdf.name}　${range.start}〜${range.end}ページ`, '準備中');
  try {
    const result = await extractPdfText(pdf.file, progress => {
      elements.pdfProgressBar.style.width = `${progress.percent}%`;
      elements.pdfProgressValue.textContent = `${progress.page} / ${progress.total}ページ`;
    }, range);
    isGarbled = result.garbled;
    if (result.text.replace(/\s/g, '').length < 12) throw new Error(result.garbled ? 'GARBLED' : 'NO_TEXT');
    Object.assign(pdf, { start: result.startPage, end: result.endPage });
    elements.script.value = result.text;
    resumeIndex = 0;
    parseAndRefresh();
    persistSettings();
    if (roles.length < 2) {
      elements.textReview.open = true;
      showToast('役名と台詞の区切りを確認してください');
    } else showToast(`${cues.length}行の台詞を読み取りました。役を選んでください`);
  } catch (error) {
    elements.script.value = '';
    parseAndRefresh();
    reportPdfError(error);
  } finally {
    setReading(false);
    syncPdfUI();
  }
}

function reportPdfError(error) {
  console.error('PDF read failed', error);
  const messages = {
    PasswordException: 'パスワードを解除したPDFをお使いください',
    NOT_PDF: 'PDFではないファイルです。PDFの台本を選んでください',
    NOT_LOADED: 'ファイルを取り込めませんでした。一度スマホの中に保存してから選んでください',
    NO_TEXT: '画像だけのPDFのため、文字を取得できません（文字認識〔OCR〕済みのPDFが必要です）',
    GARBLED: 'PDFの中の文字情報が壊れていて読み取れません。元の文書からPDFを作り直してください'
  };
  const message = messages[error?.name] || messages[error?.message] || 'PDFを読み取れませんでした';
  elements.parseStatus.textContent = message;
  elements.parseStatus.classList.remove('ready');
  showToast(message);
}

function setReading(active, label = '', value = '') {
  isReadingPdf = active;
  elements.choosePdf.disabled = active;
  elements.readPdfRange.disabled = active;
  elements.pdfProgress.hidden = !active;
  if (!active) return;
  elements.pdfProgressBar.style.width = '2%';
  elements.pdfProgressLabel.textContent = label;
  elements.pdfProgressValue.textContent = value;
}

function clearPdf() {
  if (isReadingPdf) return;
  pdf = { name: '', pages: 0, file: null, start: 1, end: 0 };
  isGarbled = false;
  keptRoles = [];
  voiceOverride = {};
  resumeIndex = 0;
  elements.script.value = '';
  elements.textReview.open = false;
  deletePdf();
  parseAndRefresh();
  persistSettings();
}

function syncPdfUI() {
  const hasFile = Boolean(pdf.name);
  const hasText = Boolean(elements.script.value.trim());
  elements.uploadZone.hidden = hasFile;
  elements.pdfFileCard.hidden = !hasFile;
  elements.pdfRangeCard.hidden = !hasFile || !pdf.file || pdf.pages < 2;
  elements.textReview.hidden = !hasText;
  elements.garbled.hidden = !(hasText && isGarbled);
  if (!hasFile) return;
  elements.pdfFileName.textContent = pdf.name;
  elements.pdfPageStart.max = elements.pdfPageEnd.max = String(pdf.pages || 1);
  elements.pdfPageStart.value = String(pdf.start);
  elements.pdfPageEnd.value = String(pdf.end || pdf.pages);
  elements.pdfRangeDescription.textContent = `全${pdf.pages}ページ。必要なページだけに絞って読み直せます。`;
  elements.pdfFileMeta.textContent = hasText ? `${pdf.start}〜${pdf.end}ページを読取済み・全${pdf.pages}ページ` : `全${pdf.pages}ページ`;
}

// ---------- 台本と設定 ----------

function parseAndRefresh(preferredRole = elements.role.value) {
  cues = parseScript(elements.script.value);
  roles = countSpeakers(cues);
  elements.role.replaceChildren(new Option(roles.length ? '役を選んでください' : '先にPDF台本を読み込んでください', ''));
  roles.forEach(role => elements.role.append(new Option(`${role.name}（${role.count}）`, role.name)));
  elements.role.value = roles.some(role => role.name === preferredRole) ? preferredRole : '';
  elements.role.disabled = !roles.length;
  elements.parseStatus.textContent = roles.length
    ? `${cues.length}行・${roles.length}役を認識`
    : elements.script.value.trim() ? '読み取った台本の役名と台詞を確認してください' : 'PDFを待っています';
  elements.parseStatus.classList.toggle('ready', roles.length > 0);
  syncPdfUI();
  refreshRoleFixes();
  refreshStartOptions();
  refreshVoices();
}

function refreshRoleFixes() {
  const items = suspiciousSpeakers(roles).filter(item => !keptRoles.includes(item.name));
  elements.roleFixes.replaceChildren();
  elements.roleFixes.hidden = !items.length;
  if (!items.length) return;
  const title = document.createElement('b');
  title.textContent = '役名の誤字かもしれません';
  elements.roleFixes.append(title);
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'role-fix';
    const label = document.createElement('span');
    const sample = cues.find(cue => cue.speaker === item.name)?.text || '';
    label.textContent = `${item.name}（${item.count}行）「${shorten(sample, 18)}」`;
    row.append(label);
    item.candidates.forEach(candidate => row.append(makeButton(`${candidate}に直す`, () => {
      elements.script.value = renameSpeaker(elements.script.value, item.name, candidate);
      parseAndRefresh(elements.role.value === item.name ? candidate : elements.role.value);
      persistSettings();
    })));
    row.append(makeButton('このまま', () => { keptRoles.push(item.name); refreshRoleFixes(); persistSettings(); }));
    elements.roleFixes.append(row);
  }
}

function makeButton(label, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', onClick);
  return button;
}

function refreshStartOptions() {
  const role = elements.role.value;
  elements.startAt.replaceChildren(new Option('台本のはじめから', '0'));
  if (resumeIndex > 0 && resumeIndex < cues.length) {
    elements.startAt.append(new Option(`前回の続きから（${resumeIndex + 1}行目）`, `r:${resumeIndex}`));
  }
  const scenes = cues.map((cue, index) => ({ cue, index })).filter(entry => entry.cue.scene);
  if (scenes.length) appendGroup('場面から', scenes.map(entry => [shorten(entry.cue.scene, 34), `s:${entry.index}`]));
  if (role) {
    const own = cues.map((cue, index) => ({ cue, index })).filter(entry => isRoleLine(entry.cue.speaker, role));
    appendGroup(`${role}の台詞から（${LEAD_IN}つ前から始まります）`, own.map((entry, i) => [`${i + 1}. ${shorten(entry.cue.text, 26)}`, `l:${entry.index}`]));
  }
  if (resumeIndex > 0 && resumeIndex < cues.length) elements.startAt.value = `r:${resumeIndex}`;
  elements.startAt.disabled = !cues.length;
  elements.start.disabled = !role || cues.length < 2 || roles.length < 2;
  syncSceneOnly();
}

function appendGroup(label, entries) {
  const group = document.createElement('optgroup');
  group.label = label;
  entries.forEach(([text, value]) => group.append(new Option(text, value)));
  elements.startAt.append(group);
}

function syncSceneOnly() {
  elements.sceneOnlyRow.hidden = !elements.startAt.value.startsWith('s:');
}

function resolveRange() {
  const [kind, number] = elements.startAt.value.includes(':') ? elements.startAt.value.split(':') : ['0', '0'];
  const index = Number(number) || 0;
  if (kind === 's' && elements.sceneOnly.checked) {
    const next = cues.findIndex((cue, i) => i > index && cue.scene);
    return { start: index, end: next < 0 ? cues.length : next };
  }
  return { start: kind === 'l' ? Math.max(0, index - LEAD_IN) : index, end: cues.length };
}

function refreshVoices() {
  const available = japaneseVoices();
  const selected = elements.voice.value || elements.voice.dataset.wanted || '';
  elements.voice.replaceChildren(new Option('端末の標準音声', ''), ...available.map(voice => new Option(voiceLabel(voice), voice.voiceURI)));
  if (available.some(voice => voice.voiceURI === selected)) elements.voice.value = selected;

  const partners = roles.map(role => role.name).filter(name => name !== elements.role.value);
  voiceMap = assignVoices(partners, { override: voiceOverride, vary: elements.varyVoices.checked, base: elements.voice.value });
  elements.roleVoices.replaceChildren();
  if (!elements.varyVoices.checked) return;
  for (const name of partners.slice(0, 16)) {
    const row = document.createElement('div');
    row.className = 'role-voice';
    const label = document.createElement('span');
    label.textContent = name;
    label.title = name;
    const voice = document.createElement('select');
    voice.setAttribute('aria-label', `${name}の声`);
    voice.append(new Option('声：自動', ''), ...available.map(item => new Option(voiceLabel(item), item.voiceURI)));
    voice.value = voiceOverride[name]?.voice || '';
    const pitch = document.createElement('select');
    pitch.setAttribute('aria-label', `${name}の声の高さ`);
    [['高さ：自動', ''], ['低い', '0.7'], ['ふつう', '1'], ['高い', '1.35']].forEach(([text, value]) => pitch.append(new Option(text, value)));
    pitch.value = voiceOverride[name]?.pitch || '';
    [voice, pitch].forEach(input => input.addEventListener('change', () => {
      voiceOverride[name] = { voice: voice.value, pitch: pitch.value };
      voiceMap = assignVoices(partners, { override: voiceOverride, vary: true, base: elements.voice.value });
      persistSettings();
      if (canSpeak) speak(cues.find(cue => cue.speaker === name && cue.spoken)?.spoken.slice(0, 30) || name, speechOptions(name));
    }));
    row.append(label, voice, pitch);
    elements.roleVoices.append(row);
  }
}

function voiceLabel(voice) {
  return voice.name.replace(/^Microsoft /, '').replace(/ - Japanese.*$/, '');
}

function speechOptions(speaker) {
  return { ...(voiceMap.get(speaker) || {}), rate: Number(elements.rate.value) || 1 };
}

function syncRate() { elements.rateOutput.value = `${Number(elements.rate.value).toFixed(1)}×`; }
function syncMode() { elements.pauseRow.hidden = checkedValue('mode') !== 'run' || !SpeechRecognition; }

// ---------- 稽古 ----------

async function startRehearsal() {
  if (!cues.length || !elements.role.value) return;
  stopSpeaking();
  unlockSpeech();
  activeRole = elements.role.value;
  mode = checkedValue('mode') || 'improv';
  ({ start: startIndex, end: endIndex } = resolveRange());
  currentIndex = startIndex;
  testResults = new Map();
  recognitionBlocked = false;
  recognitionFailures = 0;
  recognitionHeardOnce = false;
  silentRestarts = 0;
  isMuted = false;
  elements.sound.textContent = '♪';
  elements.sound.setAttribute('aria-label', '音声を停止');
  elements.toast.classList.remove('show');
  showScreen(elements.rehearsal);
  requestWakeLock();
  processCue();
}

function processCue() {
  clearTimeout(advanceTimer);
  stopRecognition();
  stopSpeaking();
  if (currentIndex >= endIndex) return completeRehearsal();
  currentTranscript = '';
  answerRevealed = false;
  const cue = cues[currentIndex];
  const isUser = isRoleLine(cue.speaker, activeRole);
  const previousCue = currentIndex > startIndex ? cues[currentIndex - 1] : null;
  const total = endIndex - startIndex;
  const position = currentIndex - startIndex + 1;

  elements.progressLabel.textContent = `${position} / ${total}`;
  elements.progressBar.style.width = `${(position / total) * 100}%`;
  elements.modeLabel.textContent = ({ improv: '即興モード', run: '通しモード', test: 'テストモード' })[mode];
  elements.previous.textContent = cue.scene ? `― ${cue.scene} ―` : previousCue ? `${previousCue.speaker}「${previousCue.text}」` : '場面のはじまり';
  elements.speaker.textContent = cue.speaker;
  elements.turnBadge.textContent = isUser ? 'あなたの番' : '相手役';
  elements.cueCard.classList.toggle('partner-turn', !isUser);
  elements.cueCard.classList.toggle('user-turn', isUser);
  elements.cueCard.classList.remove('is-arming', 'is-listening', 'has-transcript');
  elements.listeningState.textContent = '';
  elements.listeningPrompt.hidden = true;
  elements.direction.hidden = true;
  elements.comparisonPanel.hidden = true;
  elements.answer.hidden = true;
  elements.mic.hidden = true;
  elements.back.disabled = currentIndex <= startIndex;
  elements.next.textContent = '次へ';
  elements.next.hidden = false;
  elements.replay.disabled = !partnerCueForReplay();
  elements.notice.textContent = '';
  elements.cue.classList.remove('is-long');
  if (isUser) beginUserCue(cue); else beginPartnerCue(cue);
}

function beginPartnerCue(cue) {
  renderLine(elements.cue, cue.text);
  elements.cue.classList.toggle('is-long', cue.text.length > 70);
  if (isMuted || !canSpeak) {
    elements.notice.textContent = '読み上げは停止中です。「次へ」で進めます。';
    return;
  }
  if (!cue.spoken) { // 「…。」や、ト書きだけの台詞は、少し間を置いて進む
    elements.notice.textContent = '台詞のない間です。';
    advanceAfter(cue, 1400);
    return;
  }
  elements.next.hidden = true;
  elements.notice.textContent = '相手役が話しています。';
  micReleased.then(() => { // マイクが閉じきる前に読み上げると、iPhoneで音が出なかったり次のマイクが止まったりする
    if (cues[currentIndex] !== cue || elements.rehearsal.hidden || isMuted) return;
    speak(cue.spoken, speechOptions(cue.speaker), () => advanceAfter(cue, 40));
  });
}

function beginUserCue(cue) {
  const directions = splitDirections(cue.text).filter(part => part.direction).map(part => part.text).join(' ');
  elements.direction.hidden = !directions;
  elements.direction.textContent = directions ? `ト書き ${directions}` : '';
  if (!cue.spoken) {
    elements.cue.textContent = directions ? '（台詞はありません。動きをどうぞ）' : '（言葉のない間です）';
    elements.notice.textContent = mode === 'run' ? '少し待って、自動で進みます。' : '済んだら「次へ」を押してください。';
    if (mode === 'run') advanceAfter(cue, pauseSeconds() * 1000 + 800);
    return;
  }
  elements.answer.hidden = mode !== 'improv';
  elements.mic.hidden = !SpeechRecognition;
  elements.next.textContent = mode === 'test' ? '回答を記録して次へ' : mode === 'run' ? '次へ（手動）' : '次へ';
  if (!SpeechRecognition || recognitionBlocked) {
    elements.cue.textContent = '台詞をどうぞ';
    elements.notice.textContent = '言い終えたらボタンで進めてください。';
    return;
  }
  elements.cue.textContent = 'マイクを準備しています…';
  elements.notice.textContent = mode === 'run'
    ? `声が途切れて${pauseSeconds()}秒たつと、次へ進みます。`
    : mode === 'test'
      ? '正解は最後まで表示されません。話し終えたら回答を確定してください。'
      : '話し終えたら「正解を見る」または「次へ」を押してください。';
  startRecognition(cue);
}

function advanceAfter(cue, delay) {
  clearTimeout(advanceTimer);
  advanceTimer = setTimeout(() => {
    if (cues[currentIndex] !== cue || elements.rehearsal.hidden) return;
    currentIndex += 1;
    processCue();
  }, delay);
}

function pauseSeconds() { return Number(elements.pause.value) || 2; }

function renderLine(target, text) {
  target.replaceChildren(...splitDirections(text).map(part => {
    const span = document.createElement('span');
    span.textContent = part.text;
    if (part.direction) span.className = 'direction';
    return span;
  }));
}

function renderDiff(target, runs, className) {
  target.replaceChildren(...runs.map(run => {
    const node = document.createElement(run.same ? 'span' : 'mark');
    if (!run.same) node.className = className;
    node.textContent = run.text;
    return node;
  }));
}

function revealAnswer() {
  const cue = cues[currentIndex];
  if (!cue || !isRoleLine(cue.speaker, activeRole)) return;
  stopRecognition();
  answerRevealed = true;
  elements.mic.hidden = true;
  if (currentTranscript) {
    const diff = diffTexts(cue.spoken, currentTranscript);
    renderDiff(elements.comparisonHeard, diff.heard, 'extra');
    renderDiff(elements.comparisonExpected, diff.expected, 'miss');
    elements.matchScore.textContent = `一致度 ${Math.round(similarityScore(cue.spoken, currentTranscript) * 100)}%`;
  } else {
    elements.comparisonHeard.textContent = '（文字起こしなし）';
    elements.comparisonExpected.textContent = cue.spoken;
  }
  elements.matchScore.hidden = !currentTranscript;
  elements.comparisonPanel.hidden = false;
  elements.answer.hidden = true;
  elements.next.textContent = '確認して次へ';
  elements.listeningState.textContent = '';
  elements.notice.textContent = '違いを確認したら「次へ」を押してください。';
}

function isListeningTurn(cue) {
  return Boolean(cue) && cues[currentIndex] === cue && !elements.rehearsal.hidden && !answerRevealed && Boolean(cue.spoken) && isRoleLine(cue.speaker, activeRole);
}

// 相手役の声や前のマイクが終わりきってから、新しいマイクを開く
function startRecognition(cue) {
  if (!SpeechRecognition || recognitionBlocked || !isListeningTurn(cue)) return;
  stopRecognition();
  const run = ++recognitionRun;
  elements.listeningPrompt.hidden = false;
  elements.listeningPrompt.textContent = 'マイクを準備しています';
  elements.cueCard.classList.add('is-arming');
  micReleased.then(() => setTimeout(() => {
    if (run === recognitionRun && isListeningTurn(cue)) openMic(cue, run);
  }, isIOS ? 250 : 0));
}

function openMic(cue, run) {
  const accumulator = createTranscriptAccumulator(currentTranscript);
  const mic = new SpeechRecognition();
  recognition = mic;
  mic.lang = 'ja-JP';
  mic.continuous = true;
  mic.interimResults = true;
  mic.maxAlternatives = 3;
  let failed = false;

  // 何の知らせもないままマイクが止まることがあるので、見張って開き直す
  const watch = delay => {
    clearTimeout(micWatchdog);
    micWatchdog = setTimeout(() => {
      if (run !== recognitionRun) return;
      silentRestarts += 1;
      logMic(`no-response x${silentRestarts}`);
      if (silentRestarts > 6) return pauseMic('声が届いていません。「マイクを入れ直す」を押してから、台詞をどうぞ。');
      startRecognition(cue);
    }, delay);
  };
  const retry = () => setTimeout(() => { if (run === recognitionRun) startRecognition(cue); }, 180 + recognitionFailures * 300);

  mic.onstart = () => {
    if (run !== recognitionRun) return;
    logMic('start');
    elements.cueCard.classList.remove('is-arming');
    elements.cueCard.classList.add('is-listening');
    elements.listeningState.textContent = '● 聞いています';
    elements.listeningState.classList.add('active');
    elements.listeningPrompt.textContent = '台詞をどうぞ';
    if (!currentTranscript) elements.cue.textContent = '聞いています…';
    if (isIOS) watch(9000); else clearTimeout(micWatchdog);
  };
  mic.onresult = event => {
    if (run !== recognitionRun) return;
    if (!recognitionHeardOnce || silentRestarts || recognitionFailures) logMic('result');
    recognitionHeardOnce = true;
    recognitionFailures = 0;
    silentRestarts = 0;
    if (isIOS) watch(9000);
    const heard = accumulator.update(Array.from(event.results, result => bestAlternative(result, cue.spoken)));
    if (!heard || heard === currentTranscript) return;
    currentTranscript = heard;
    elements.cue.textContent = heard;
    elements.cue.classList.toggle('is-long', heard.length > 70);
    elements.cueCard.classList.add('has-transcript');
    if (mode === 'run') advanceAfter(cue, pauseSeconds() * 1000); // 声が続くかぎり、待ち時間は数え直す
  };
  mic.onerror = event => {
    if (run !== recognitionRun) return;
    logMic(`error ${event.error}`);
    if (event.error === 'aborted' || event.error === 'no-speech') return;
    failed = true;
    recognitionFailures += 1;
    const denied = event.error === 'not-allowed' || event.error === 'service-not-allowed';
    if (denied && !recognitionHeardOnce) {
      pauseMic(isIOS
        ? 'マイクを使えません。許可を確かめて「マイクを入れ直す」を押すか、ボタンで進めてください。'
        : 'マイクを使えないため、ボタンで進めてください。');
      showToast('マイクの許可を確認してください');
    } else if (recognitionFailures >= 4) {
      pauseMic('マイクが止まりました。「マイクを入れ直す」を押すと続けられます。');
    } else elements.notice.textContent = 'マイクをつなぎ直しています。';
  };
  mic.onend = () => {
    if (run !== recognitionRun) return;
    logMic('end');
    clearTimeout(micWatchdog);
    elements.listeningState.classList.remove('active');
    elements.listeningState.textContent = '';
    elements.cueCard.classList.remove('is-listening', 'is-arming');
    elements.listeningPrompt.hidden = true;
    if (isListeningTurn(cue) && !recognitionBlocked) retry();
  };
  watch(4000);
  try { mic.start(); } catch (error) {
    logMic(`start-failed ${error.name}`);
    if (!failed) recognitionFailures += 1;
    if (recognitionFailures >= 4) pauseMic('マイクが止まりました。「マイクを入れ直す」を押すと続けられます。');
    else retry();
  }
}

// 自動での立て直しをあきらめ、入れ直しのボタンを待つ
function pauseMic(message) {
  recognitionBlocked = true;
  stopRecognition();
  elements.cue.textContent = currentTranscript || '台詞をどうぞ';
  elements.notice.textContent = message;
}

function restartMic() {
  const cue = cues[currentIndex];
  if (!isListeningTurn(cue)) return;
  logMic('button');
  clearTimeout(advanceTimer);
  stopSpeaking();
  recognitionBlocked = false;
  recognitionFailures = 0;
  silentRestarts = 0;
  currentTranscript = '';
  elements.cueCard.classList.remove('has-transcript');
  elements.cue.classList.remove('is-long');
  elements.cue.textContent = 'マイクを準備しています…';
  elements.notice.textContent = '台詞の頭からどうぞ。';
  if (recognition) return startRecognition(cue);
  openMic(cue, ++recognitionRun); // iPhoneでは、押した瞬間に開くのがいちばん確実
}

// 困ったときに送ってもらう記録。台詞や台本の中身は入れない
function logMic(event) {
  micLog.push(`${new Date().toLocaleTimeString('ja-JP', { hour12: false })} ${currentIndex + 1}行目 ${event}`);
  if (micLog.length > 80) micLog.shift();
}

async function copyMicLog() {
  const text = ['セリフパートナー 動作の記録', navigator.userAgent, `音声認識 ${SpeechRecognition ? 'あり' : 'なし'}／声 ${japaneseVoices().length}種類／モード ${mode}`, ...micLog].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    const button = $('#copyLogButton'); // 知らせは説明画面の裏に隠れるので、ボタンの文字で伝える
    button.textContent = 'コピーしました。貼り付けて送れます';
    setTimeout(() => { button.textContent = '動作の記録をコピー'; }, 4000);
  } catch {
    const box = $('#logText');
    box.hidden = false;
    box.value = text;
    box.select();
  }
}

// 同じ音の別表記が候補にあれば、台本に近いほうを採る
function bestAlternative(result, expected) {
  const options = Array.from({ length: result.length }, (_, i) => result[i].transcript);
  const score = text => diffTexts(expected, text).heard.filter(run => run.same).reduce((sum, run) => sum + run.text.length, 0) / Math.max(1, text.length);
  const best = result.isFinal && options.length > 1 ? options.reduce((a, b) => (score(b) > score(a) + 0.001 ? b : a)) : options[0];
  return { 0: { transcript: best || '' }, isFinal: result.isFinal };
}

function stopRecognition() {
  recognitionRun += 1;
  clearTimeout(micWatchdog);
  elements.listeningState.classList.remove('active');
  elements.listeningState.textContent = '';
  elements.cueCard.classList.remove('is-arming', 'is-listening');
  elements.listeningPrompt.hidden = true;
  if (!recognition) return;
  const mic = recognition;
  recognition = null;
  mic.onstart = mic.onresult = null;
  mic.onerror = () => {};
  micReleased = new Promise(resolve => {
    mic.onend = resolve;
    setTimeout(resolve, 600); // 終わりの知らせが来ないこともある
  });
  try { mic.abort(); } catch { /* すでに停止している */ }
}

function moveNext() {
  const cue = cues[currentIndex];
  const own = cue && isRoleLine(cue.speaker, activeRole) && cue.spoken;
  if (own && mode === 'improv' && !answerRevealed) return revealAnswer();
  if (own && mode === 'test') {
    testResults.set(currentIndex, {
      index: currentIndex, expected: cue.spoken, heard: currentTranscript || '',
      score: Math.round(similarityScore(cue.spoken, currentTranscript) * 100)
    });
  }
  currentIndex += 1;
  processCue();
}

function moveBack() {
  if (currentIndex <= startIndex) return;
  currentIndex -= 1;
  processCue();
}

function partnerCueForReplay() {
  for (let i = currentIndex; i >= 0; i -= 1) if (!isRoleLine(cues[i].speaker, activeRole) && cues[i].spoken) return cues[i];
  return null;
}

function replayPartner() {
  const current = cues[currentIndex];
  const partner = partnerCueForReplay();
  if (!partner || !canSpeak) return;
  clearTimeout(advanceTimer);
  stopRecognition();
  elements.notice.textContent = '相手役の台詞をもう一度、受け取ってください。';
  micReleased.then(() => {
    if (cues[currentIndex] !== current || elements.rehearsal.hidden) return;
    speak(partner.spoken, speechOptions(partner.speaker), () => {
      if (cues[currentIndex] !== current) return;
      if (current === partner) advanceAfter(current, 40);
      else startRecognition(current);
    });
  });
}

function toggleSound() {
  isMuted = !isMuted;
  elements.sound.textContent = isMuted ? '×' : '♪';
  elements.sound.setAttribute('aria-label', isMuted ? '音声を再開' : '音声を停止');
  showToast(isMuted ? '読み上げを停止しました' : '読み上げを再開しました');
  if (isMuted) stopSpeaking();
  if (!isRoleLine(cues[currentIndex].speaker, activeRole)) processCue();
}

function completeRehearsal() {
  releaseWakeLock();
  resumeIndex = 0;
  const range = cues.slice(startIndex, endIndex);
  const results = getTestResults();
  if (mode === 'test') {
    const average = results.length ? Math.round(results.reduce((sum, result) => sum + result.score, 0) / results.length) : 0;
    elements.finishSummary.textContent = `${activeRole}として${results.length}の台詞を記録しました。平均一致度は${average}%です。`;
  } else {
    elements.finishSummary.textContent = `${activeRole}として${range.filter(cue => isRoleLine(cue.speaker, activeRole)).length}の台詞、場面全体で${range.length}の台詞を通しました。`;
  }
  elements.downloadTest.hidden = mode !== 'test' || !results.length;
  persistSettings();
  showScreen(elements.finish);
}

function getTestResults() { return [...testResults.values()].sort((a, b) => a.index - b.index); }

function downloadTestReport() {
  const results = getTestResults();
  if (!results.length) return;
  const report = buildTestReport({ pdfName: pdf.name, role: activeRole, results });
  const url = URL.createObjectURL(new Blob([`\uFEFF${report}`], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = safeReportFilename(pdf.name, activeRole);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function leaveRehearsal() {
  resumeIndex = currentIndex > startIndex && currentIndex < cues.length ? currentIndex : resumeIndex;
  returnToSetup();
}

function returnToSetup() {
  clearTimeout(advanceTimer);
  stopRecognition();
  stopSpeaking();
  releaseWakeLock();
  showScreen(elements.setup);
  refreshStartOptions();
  persistSettings();
}

function showScreen(screen) {
  [elements.setup, elements.rehearsal, elements.finish].forEach(item => { item.hidden = item !== screen; });
  window.scrollTo({ top: 0, behavior: 'instant' });
}

// ---------- 保存 ----------

function checkedValue(name) { return document.querySelector(`input[name="${name}"]:checked`)?.value; }
function shorten(text, length) { return text.length > length ? `${text.slice(0, length)}…` : text; }

function persistSettings() {
  const data = {
    script: elements.script.value, pdfName: pdf.name, pdfPages: pdf.pages, pdfStart: pdf.start, pdfEnd: pdf.end,
    isGarbled, keptRoles, voiceOverride, resumeIndex,
    role: elements.role.value, mode: checkedValue('mode'), pause: elements.pause.value, sceneOnly: elements.sceneOnly.checked,
    voice: elements.voice.value, varyVoices: elements.varyVoices.checked, rate: elements.rate.value
  };
  try { localStorage.setItem(storageKey, JSON.stringify(data)); } catch { /* 保存できない環境 */ }
}

function restoreSettings() {
  let data = null;
  try { data = JSON.parse(localStorage.getItem(storageKey)); } catch { /* 保存なし */ }
  if (data) {
    pdf = { name: data.pdfName || '', pages: Number(data.pdfPages) || 0, file: null, start: Number(data.pdfStart) || 1, end: Number(data.pdfEnd) || 0 };
    elements.script.value = pdf.name ? data.script || '' : '';
    isGarbled = Boolean(data.isGarbled);
    keptRoles = data.keptRoles || [];
    voiceOverride = data.voiceOverride || {};
    resumeIndex = Number(data.resumeIndex) || 0;
    const saved = document.querySelector(`input[name="mode"][value="${['improv', 'run', 'test'].includes(data.mode) ? data.mode : 'improv'}"]`);
    if (saved) saved.checked = true;
    elements.pause.value = data.pause || '2';
    elements.sceneOnly.checked = data.sceneOnly !== false;
    elements.varyVoices.checked = data.varyVoices !== false;
    elements.voice.dataset.wanted = data.voice || '';
    elements.rate.value = data.rate || '1';
  }
  syncRate();
  syncMode();
  parseAndRefresh(data?.role || '');
  if (pdf.name) {
    loadPdf().then(saved => {
      if (!saved || saved.name !== pdf.name || pdf.file) return;
      pdf.file = saved.blob;
      syncPdfUI();
    });
  }
}

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch { /* なくても動く */ }
}

function releaseWakeLock() {
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
}

function showToast(message) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.add('show');
  toastTimer = setTimeout(() => elements.toast.classList.remove('show'), 3200);
}
