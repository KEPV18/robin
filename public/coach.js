(function(root) {
  function coachRequest(text, uncertain = []) {
    const words = uncertain.filter(s => /^[a-z'-]{2,24}$/i.test(s)).slice(0,2);
    return text + '\n\n[English Coach for this turn only. Reply entirely in English, including questions. ' +
      'Complete the request and keep replies short and easy to say aloud. When my English needs work, first quote the exact issue, give a corrected sentence and briefly explain why. Suggest a simpler natural expression if useful. Never invent mistakes or correct names or code. ' +
      (words.length ? 'The local speech recognizer was unsure about ' + words.join(', ') +
        '. Offer one short pronunciation example with stressed syllables and ask me to repeat if useful. ' : '') +
      'You only have a transcript. Never claim to hear my pronunciation or confuse transcription errors with certain mistakes. Ask before acting on ambiguous instructions.]';
  }
  root.coachRequest = coachRequest;
})(globalThis);
