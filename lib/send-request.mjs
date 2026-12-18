// Did the owner themselves ask for a message to be sent? Then Robin sends it without a second question.
// Anything else (a text that Robin read somewhere, for example) still needs the on-screen approval.
const ASKS = /(?:^|[^\p{L}])(?:و|ف)?(?:ا?بعت|[إا]?بعث|[أا]رسل|رد (?:على|علي|عليه|عليها|عليهم)|رد علي|قول(?:ه|ها|هم)? ?ل|قوله|قولها|قولهم|بلغ|اكتبل)|\b(?:send|tell|reply|inform|forward|text (?:him|her|them)|message (?:him|her|them)|write (?:to|him|her|them)|let \w+ know|answer (?:him|her|them))\b/iu;
export const asksToSend = (prompt) => ASKS.test(String(prompt).replace(/\n\[(?:Use the|Context:|For live|To open) [\s\S]*$/, ''));

// The answer to a question from Robin ("it is in this sheet") still belongs to the request before it.
export function sendRequested(job, jobs, now = Date.now()) {
  return [...jobs].filter((j) => j.conversationId === job.conversationId && j.createdAt <= job.createdAt && now - j.createdAt < 15 * 60000)
    .sort((a, b) => b.createdAt - a.createdAt).slice(0, 4).some((j) => asksToSend(j.prompt));
}
