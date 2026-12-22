// The terminal in its own window: a copy of the lines the board writes. It follows the end unless the owner scrolled up.
(() => {
  const lines = document.getElementById('logLines');
  window.robinTerminal?.lines((html) => {
    const end = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40;
    lines.innerHTML = html;
    if (end) lines.scrollTop = lines.scrollHeight;
  });
})();
