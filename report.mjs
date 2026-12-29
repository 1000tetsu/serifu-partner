export function buildTestReport({ pdfName = '', role = '', results = [], date = new Date() }) {
  const average = results.length
    ? Math.round(results.reduce((sum, result) => sum + Number(result.score || 0), 0) / results.length)
    : 0;
  const timestamp = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit'
  }).format(date);
  const lines = [
    'セリフパートナー テスト結果',
    `台本: ${pdfName || '名称未設定'}`,
    `役: ${role || '未設定'}`,
    `実施日時: ${timestamp}`,
    `回答数: ${results.length}`,
    `平均一致度: ${average}%`,
    '',
    '----------------------------------------'
  ];
  results.forEach((result, index) => {
    lines.push(
      '',
      `${index + 1}.`,
      `台本の正解: ${result.expected || ''}`,
      `文字起こし: ${result.heard || '（文字起こしなし）'}`,
      `一致度: ${Number(result.score || 0)}%`
    );
  });
  return `${lines.join('\n')}\n`;
}

export function safeReportFilename(pdfName = '', role = '') {
  const base = (pdfName || '台本').replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|]/g, '_').trim() || '台本';
  const cast = (role || '役').replace(/[\\/:*?"<>|]/g, '_').trim() || '役';
  return `${base}_${cast}_テスト結果.txt`;
}
