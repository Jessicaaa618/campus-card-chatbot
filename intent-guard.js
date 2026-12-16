'use strict';
/* ================================================================== *
 * Intent Guard - report-driven hard constraints for CardJi
 * ------------------------------------------------------------------ *
 * The A5.2 decision chain ranks cards by identity coverage. That lets a
 * card which merely contains a shared word (e.g. "online" in the lost-card
 * card) outrank the card that actually performs the requested operation
 * ("recharge online" -> KC-030 Report lost instead of KC-021 Recharge).
 *
 * This module adds a narrow, high-precision layer ON TOP of the existing
 * chain. It only fires for the exact intents that the 2026-12-16 test
 * report identified as wrong. Everything it does not recognise is left
 * completely untouched, so the report's highlights (clarification,
 * honest refusal, structured service desks, Chinese UI steps) keep their
 * original behaviour.
 *
 * Two outcomes:
 *   pinCards(q)  -> { ids:[...], facets:[...], reason } : force these guide
 *                   cards to be the answer for this question.
 *   abstain(q)   -> { reason, hint } : the guide genuinely cannot answer;
 *                   respond with the standard honest refusal.
 * Returns null when there is nothing to enforce.
 * ================================================================== */
(function () {
  var T = function (q) { return ' ' + String(q || '').toLowerCase().replace(/\s+/g, ' ') + ' '; };

  /* An intent is a named operation with:
   *   when  : regex that must match the question
   *   unless: regex that vetoes the intent (avoids stealing highlight cases)
   *   ids   : the guide cards that really answer it
   * Order matters: first match wins. Keep the most specific first. */
  var PINS = [
    /* Recharge arrival time / pending transfer -> the pending-transfer card,
       never the card-validity card (KC-004) that mentions "expires".
       Checked BEFORE the generic recharge rule so "how long ... appear" wins. */
    { id: 'recharge_pending',
      when: /\b(how\s+long|time|when|minutes|days)\b[^.?]{0,60}\b(recharg\w*|top[\s-]?up|topup|money|transfer|credit)\b|\b(recharg\w*|top[\s-]?up|topup|money)\b[^.?]{0,60}\b(appear|show\s+up|arrive|credited|pending|wait|take)\b/i,
      ids: ['KC-020'], facets: ['condition'] },

    /* Recharge / top-up: the operation, not the card state or the failure.
       "add money" must NOT become "add virtual card to phone"; a parent /
       friend / overseas payer is an uncovered scenario handled downstream. */
    { id: 'recharge',
      when: /\b(recharg\w*|top[\s-]?up|topup|add\s+(?:money|funds|credit|value)|load\s+(?:money|funds|value)|put\s+(?:money|funds)|deposit\s+(?:money|funds))\b/i,
      unless: /\b(virtual|nfc|phone|iphone|android|device|card\s+to\s+(?:my\s+)?phone|parent|parents|friend|family|overseas|abroad|from\s+home|fail\w*|deduct\w*|declined|reject\w*)\b/i,
      ids: ['KC-019', 'KC-021', 'KC-022'], facets: ['procedure', 'condition'] },

    /* Check where to see the balance -> balance cards, never a recharge card.
       Fires for any "balance / money left / how much on card" phrasing. */
    { id: 'balance',
      when: /\b(balance|how\s+much\s+(?:money|funds)?\s*(?:is\s*)?left|money\s+left|funds?\s+left|how\s+much\s+(?:money|funds)?\s*(?:is\s+)?on\s+(?:my\s+|the\s+)?card|see\s+how\s+much)\b/i,
      unless: /\b(recharg\w*|top[\s-]?up|add\s+money|refund|withdraw|close\s+account)\b/i,
      ids: ['KC-026', 'KC-027'], facets: ['procedure', 'balance'] },

    /* Documents needed to get a replacement / "new card" after loss -> the
       machine-replacement card which lists passport + student ID. */
    { id: 'replace_docs',
      when: /\b(what\s+do\s+i\s+(?:need|bring)|documents?|identification|passport|bring)\b[^.?]{0,60}\b(new|replacement|replace|card)\b|\b(new|replacement|replace)\b[^.?]{0,60}\b(need|bring|documents?|identification|passport)\b/i,
      ids: ['KC-034'], facets: ['condition'] },

    /* Lost / stolen / frozen -> report-lost (already correct, pinned so a
       neighbouring card cannot drift it). */
    { id: 'report_lost',
      when: /\b(lost|lose|stolen|missing|freeze|block|frozen)\b/i,
      /* replace / replacement, replacement timing, temporary block (freeze
         only) and payment failures all belong to other cards or abstain - do
         not pin them to the report-lost card. */
      unless: /\b(payment|recharg\w*|top[\s-]?up|declined|fail\w*|replac\w*|how\s+long|temporar\w*|documents?|bring|passport)\b/i,
      ids: ['KC-030'], facets: ['procedure'] },

    /* Where are the service desks / offices (not kiosks), fees, contacts. */
    { id: 'service_desk',
      when: /\b(service\s+(?:desk|cent(?:er|re)|office)|management\s+cent(?:er|re)|settlement\s+cent(?:er|re)|contact|phone\s+number|where\s+is\s+the\s+card\s+office)\b/i,
      ids: ['KC-040'], facets: ['location'] },

    /* Accepted venues that the GUIDE really lists (KC-003): canteen,
       supermarket, library entry and book borrowing, computer labs, campus
       gates, dormitory access. Give a focused YES + the exact listed scope
       instead of dumping the whole generic functions card. Venues the guide
       does NOT list (gym, laundry, bus, printing, shower-by-phone) are
       excluded here and handled by the honest-refusal rules below / normal
       chain, so they are never answered with this card. */
    { id: 'venue_capability',
      when: /\b(cafeteria|canteens?|restaurants?|dining\s+halls?|supermarkets?|bakeries|bakery|libraries|library|borrow\s+(?:a\s+)?books?|computer\s+labs?|dormitor\w*\s+access|access\s+(?:to\s+)?(?:the\s+)?dormitor\w*|entrance\s+gates?)\b/i,
      unless: /\b(gym|fitness|sport|laundr\w*|wash\w*|bus|buses|print\w*|photocop\w*|shower)\b/i,
      ids: ['KC-003'], facets: ['status'], focus: 'venue' }
  ];

  /* Honest refusals: the guide genuinely has no such content, and the A5.2
     chain keeps forcing an unrelated card onto them. */
  var ABSTAINS = [
    /* A declined *payment* / failed top-up is a live account state or a
       payment-provider issue; the guide has no general "why declined" rule. */
    { id: 'payment_declined',
      when: /\b(payment|pay|top[\s-]?up|recharg\w*|transaction)\b[^.?]{0,40}\b(declined|reject\w*|refus\w*|denied)\b|\b(declined|reject\w*|refus\w*|denied)\b[^.?]{0,40}\b(payment|pay|top[\s-]?up|recharg\w*)\b/i,
      /* "top-up fails but money was deducted" is a separate disputed-charge
         case handled by the normal chain - leave it there. */
      unless: /\b(deduct\w*|money\s+was|charge[sd]?\s+but)\b/i,
      reason: 'payment_declined_not_in_guide',
      hint: 'The guide explains how to recharge and what to do at a kiosk, but it does not explain why a specific payment was declined. Please contact the campus card service desk.' },
    /* Temporary card is not a guide topic (only replacement of lost/damaged). */
    { id: 'temporary_card',
      when: /\btemporar\w*\s+(?:campus\s+)?card\b|\bapply\s+for\s+a\s+temporary\b/i,
      reason: 'temporary_card_not_in_guide',
      hint: 'The guide does not describe a temporary campus card. Please ask the campus card service desk.' },
    /* Printing / copying with the card is not listed as an accepted place. */
    { id: 'printing',
      when: /\b(print\w*|photocop\w*|copier)\b/i,
      reason: 'printing_not_in_guide',
      hint: 'The guide does not list printing or photocopying as a campus-card payment use. Please ask the campus card service desk.' },
    /* Campus buses / shuttle are not listed as an accepted place. */
    { id: 'bus',
      when: /\b(bus|buses|shuttle|public\s+transport|metro|subway)\b/i,
      reason: 'transport_not_in_guide',
      hint: 'The guide does not say the campus card can be used on buses. Please ask the campus card service desk.' },
    /* Office opening hours are not in the guide (only kiosk hours are). */
    { id: 'office_hours',
      when: /\b(opening\s+hours?|office\s+hours?|business\s+hours?|when\s+(?:is|are)\s+the\s+(?:office|desk))\b/i,
      unless: /\b(kiosk|machine|self[-\s]?service)\b/i,
      reason: 'office_hours_not_in_guide',
      hint: 'The guide lists kiosk opening hours (daily 5:30 to 23:00) but not service-office hours. Please call the campus card service desk to confirm.' },
    /* First card application / collection is not in the guide. */
    { id: 'first_card',
      when: /\b(apply\s+for\s+(?:a\s+)?(?:first\s+)?(?:campus\s+)?card\b|get\s+a\s+(?:first\s+)?card\b|collect\s+(?:my\s+|a\s+)?card\b)/i,
      unless: /\b(replac\w*|lost|stolen|damaged|new\s+one|another\s+card|renew|extend)\b/i,
      reason: 'first_issuance_not_in_guide',
      hint: 'The guide covers replacing a lost or damaged card, not applying for a first card. Please contact the Campus Card Management Centre.' }
  ];

  function pinCards(q) {
    var t = T(q);
    for (var i = 0; i < PINS.length; i++) {
      if (!PINS[i].when.test(t)) continue;
      if (PINS[i].unless && PINS[i].unless.test(t)) continue;
      return { id: PINS[i].id, ids: PINS[i].ids.slice(), facets: (PINS[i].facets || []).slice(), focus: PINS[i].focus || null, reason: 'intent_guard:' + PINS[i].id };
    }
    return null;
  }

  function abstain(q) {
    var t = T(q);
    for (var i = 0; i < ABSTAINS.length; i++) {
      if (!ABSTAINS[i].when.test(t)) continue;
      if (ABSTAINS[i].unless && ABSTAINS[i].unless.test(t)) continue;
      return { id: ABSTAINS[i].id, reason: ABSTAINS[i].reason, hint: ABSTAINS[i].hint };
    }
    return null;
  }

  window.CardjiIntentGuard = { pinCards: pinCards, abstain: abstain, VERSION: '1.0' };
})();
