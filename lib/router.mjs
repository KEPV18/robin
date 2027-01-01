// Which model does a request. The owner's usual model answers talk in about 6 seconds and ordinary work in about 13,
// so it keeps nearly everything. Writing and repairing programs goes to Codex, as long as its plan has room.
// A rule of words, not another model: it costs no time and can be read here.
export const CODER = { provider: 'codex-cli', model: 'gpt-6.2-astra' };
const THING = '(?:code|script|program|function|bug|repo(?:sitory)?|unit tests?|website|web ?page|web ?app|extension|css|html|python|javascript|typescript|bash|sql|api endpoint)';
const WORK = '(?:write|build|create|make|develop|implement|code|fix|debug|repair|refactor|rewrite|change|edit|add|test|review|optimi[sz]e|port)';
const EN = new RegExp(`\\b${WORK}\\b[^.!?\\n]{0,60}\\b${THING}\\b|\\b(?:debug|refactor)\\b`, 'i');
const AR = /(?:^|\s)(?:و)?(?:اكتب|ابني|إبني|اعمل|أعمل|صلح|عدل|عدّل|طور|طوّر|برمج|راجع|ضيف|حسن|حسّن)(?:ل?ي|ه|ها)?\s[^.!؟\n]{0,60}?(?:كود|سكريبت|سكربت|برنامج|موقع|صفح[ةه]\s+ويب|ريبو|دال[ةه]|باج|بايثون|جافا\s*سكريبت|api)|(?:^|\s)برمج/iu;
// Words that name a program but ask for something else.
const NOT = /\b(?:message|mail|email|whatsapp|wechat|tell|send|sheet|qr code|zip code|code (?:for|to) (?:sign|log|verify))\b|ابعت|رسال|إيميل|ايميل|واتس|شيت|كود\s+(?:التحقق|التفعيل|الدخول)/iu;
export const isCoding = (text) => { const t = String(text || '').slice(0, 1500); return (EN.test(t) || AR.test(t)) && !NOT.test(t); };

// selected: what the owner chose. Only the usual first model is routed; another one chosen by hand always does the work itself.
// left: percent left of the Codex plan, or null when nobody knows. blocked: it refused lately.
export function route(text, { selected, usual, left = null, blocked = false } = {}) {
  if (!selected || selected.provider !== usual?.provider || selected.model !== usual?.model) return null;
  return isCoding(text) && !blocked && !(left !== null && left < 15) ? { ...CODER } : null;
}
