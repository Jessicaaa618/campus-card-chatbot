'use strict';
/* Semantic intent layer.
 * The guide-answer engine must NOT force a guide answer onto questions the
 * guide cannot cover. This module decides, before any keyword/card matching:
 *   - intro      -> "what can you do / who are you" (describe the assistant)
 *   - offtopic   -> nonsense / unrelated to campus card (refuse, hotline)
 *   - uncovered  -> a campus-card topic the guide does NOT explain (honest
 *                   "not covered" + hotline, never a fabricated guide answer)
 *   - proceed    -> let the normal FAQ/card matcher handle it
 * It is deliberately conservative: only clear signals short-circuit.
 */
(function () {
  var HOTLINE = 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.';

  /* Words that mean the user is talking about a Tongji campus card at all. */
  var DOMAIN = /card|campus|tongji|recharge|top[\s-]?up|balance|password|passcode|\bpin\b|lost|found|refund|kiosk|portal|mini[\s-]?program|virtual|\bnfc\b|dorm|dormitory|meal|dining|canteen|librar|fee|service desk|service centre|service center|account|transaction|payment|\bpay\b|student|\bid\b|spend|spent|consum|money|charge|graduate|graduation|leave|withdraw|deposit|wallet|apple|google|\bchip\b|demagnet|reader|cardji|hotline|enquir|\bhelp\b|activate|valid|expire|passport|photo|identification|how|what|where|when|which|who|tell more|steps/i;

  /* Friendly self-introduction (never match "what can my CARD do"). */
  function isIntro(t) {
    if (/\bcard\b/.test(t)) return false;
    return /\b(what can (you|i) (do|ask|expect|help)|who are you|what are you|tell me about yourself|what can you help (me )?with|what should i ask you|what do you do)\b/i.test(t)
      || /^(hi|hello|hey|good (morning|afternoon|evening))\b/i.test(t);
  }

  /* Topics the User Guide does NOT explain. Each entry: {test, reply}.
     reply may be a custom honest answer (still pointing to 65989006 where a
     personal/official answer is needed) or HOTLINE for a bare refusal. */
  var UNCOVERED = [
    // applying for / collecting a brand-new card as a student (NOT a replacement)
    { test: function (q) {
        if (/\b(replacement|replace|lost|stolen|damaged|money back|remaining money|refund|balance|document|passport|photo|identification|bring)\b/i.test(q)) return false;
        return /\b(apply|application|get|obtain|issue|new)\b.{0,40}\b(campus\s+)?card\b|\b(card)\b.{0,30}\b(application|apply for)\b|\bregister\b.{0,20}\bcard\b/i.test(q);
      },
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' },
    // pick up / collect card on arrival (not a replacement card)
    { test: function (q) {
        if (/\b(replacement|replace|replaced|lost|stolen|damaged|how long|how much|cost|fee|money back|remaining|refund|balance|document|passport|photo|identification|bring)\b/i.test(q)) return false;
        return /\b(pick ?up|collect|receive|get)\b.{0,30}\b(card)\b|\bcard\b.{0,30}\b(pick ?up|collect)\b|\bafter (i|we) arrive\b/i.test(q);
      },
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' },
    // first-time activation
    { test: /\b(activat|activate|activation|first time|initial)\b.{0,30}\bcard\b|\bcard\b.{0,30}\bactivat/i,
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' },
    // paying from overseas / by a friend or parent
    { test: /\b(parent|parents|friend|family|someone else|another person|overseas|abroad|outside (the )?country|international transfer|from home)\b.{0,40}\b(top ?up|recharge|pay|add money|money)\b|\b(top ?up|recharge|pay)\b.{0,40}\b(parent|friend|overseas|abroad|outside the country)\b/i,
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' },
    // card reader / physical faults: demagnetised, chip, not working at reader
    { test: /\b(demagnet|magnetic|chip|faulty|broken|damaged|not working|doesn'?t work|won'?t work|fail)\b.{0,30}\b(card|reader|machine)\b|\bcard\b.{0,30}\b(demagnet|chip|reader|not work|doesn'?t work)\b|\bnot working at\b.{0,20}\bread/i,
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' },
    // gym / labs / printing - not listed as accepted places (computer labs ARE)
    { test: function (q) {
        if (/\bcomputer lab/i.test(q)) return false;
        return /\b(gym|fitness|laborator|labs?|printing|printer|photocopier)\b/i.test(q);
      },
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' },
    // money kept over summer / break and return
    { test: /\b(summer|winter|break|holiday|vacation|next semester|come back|return next)\b.{0,40}\b(money|balance|card|refund)\b|\b(money|balance)\b.{0,40}\b(summer|break|next semester)\b/i,
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' },
    // balance wrong / charged twice -> personal transaction, hotline
    { test: /\b(charged twice|balance (looks|is) wrong|wrong balance|double charg|overcharg|didn'?t get the money|money missing)\b/i,
      reply: HOTLINE },
    // dorm key / access permission question -> explain, guide has partial info
    { test: /\b(dorm|dormitory)\b.{0,20}\b(key|access|permission|entry)\b|\bkey\b.{0,20}\bdorm\b/i,
      reply: 'I don\u2019t know how to answer this question. Please call the service hotline 65989006 for assistance.' }
  ];

  /* Absurd subject matter: always off-topic regardless of a stray word like
     "lost" or "card" appearing in a silly sentence. */
  var ABSURD = /\b(hiccups?|elephants?|teacups?|sandwiches|sandwich|socks?|opera|tuesdays?|blueberry|pancakes?|moon|stars?|refrigerators?|clouds?|umbrellas?|thunderstorms?|juggle|staircases?|giraffes?|whisper|invisible|echoes)\b/i;

  function understand(q) {
    var t = String(q || '').toLowerCase();
    if (isIntro(t)) return { action: 'intro' };
    if (ABSURD.test(t)) return { action: 'offtopic', reply: HOTLINE };
    /* Nonsense / off-topic: no campus-card vocabulary at all, and not a
       short follow-up ("how ?", "tell me more") handled by inheritance. */
    var wordCount = (t.match(/[a-z]+/g) || []).length;
    if (wordCount >= 3 && !DOMAIN.test(t)) return { action: 'offtopic', reply: HOTLINE };
    for (var i = 0; i < UNCOVERED.length; i++) {
      var hit = typeof UNCOVERED[i].test === 'function' ? UNCOVERED[i].test(q) : UNCOVERED[i].test.test(t);
      if (hit) return { action: 'uncovered', reply: UNCOVERED[i].reply };
    }
    return { action: 'proceed' };
  }

  window.CardjiUnderstanding = { understand: understand, HOTLINE: HOTLINE };
})();
