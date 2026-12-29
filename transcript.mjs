export function combineTranscript(...parts) {
  return parts
    .map(part => String(part || '').trim())
    .filter(Boolean)
    .join('');
}

export function transcriptFromResults(results) {
  const parts = [];
  for (let index = 0; index < results.length; index += 1) {
    parts.push(results[index]?.[0]?.transcript || '');
  }
  return combineTranscript(...parts);
}

export function createTranscriptAccumulator(initialTranscript = '') {
  const beforeSession = String(initialTranscript || '');
  let committedThisSession = '';
  let interimThisSession = '';

  return {
    update(results) {
      const finalParts = [];
      const interimParts = [];

      for (let index = 0; index < results.length; index += 1) {
        const transcript = results[index]?.[0]?.transcript || '';
        if (results[index]?.isFinal) finalParts.push(transcript);
        else interimParts.push(transcript);
      }

      const finalSnapshot = combineTranscript(...finalParts);
      interimThisSession = combineTranscript(...interimParts);

      if (finalSnapshot && finalSnapshot !== committedThisSession) {
        if (finalSnapshot.startsWith(committedThisSession)) {
          committedThisSession = finalSnapshot;
        } else if (!committedThisSession.endsWith(finalSnapshot)) {
          committedThisSession = combineTranscript(committedThisSession, finalSnapshot);
        }
      }

      return combineTranscript(beforeSession, committedThisSession, interimThisSession);
    },
  };
}
