/* ============================================================================
 * CardJi — evidence-coverage.js  (Phase A5.1b)
 *
 * Evidence-Level Coverage for the Answer Decision Router.
 *
 * Responsibilities (and only these):
 *   Step A  scope identification — reuse the facets A5.1a already detected; split
 *           them into per-clause scopes so two asks of the same facet stay apart.
 *   Step B  fact evidence extraction — pull sentences out of the A4.1 Knowledge
 *           Context (answer / method intro / prereq / step / result /
 *           troubleshooting / caution / notes / tables) with full provenance.
 *   Step C  scope-evidence matching — facet, entity, venue/place, channel,
 *           user state, device condition, attribute and source completeness.
 *
 * It does NOT decide answer / partial / clarify / abstain. It does NOT retrieve,
 * call an LLM, write storage, mutate its inputs, or emit a combined score.
 * Product of two channels (semantic cosine / FAQ) never enters this module; it
 * only sees the A5.1a result and the A4.1 context.
 *
 * Public surface:
 *   window.CardjiEvidenceCoverage = {
 *     version, evaluate(input, options), domainRelevance(input, options), debug
 *   }
 * ========================================================================== */
(function () {
  'use strict';

  var VERSION = 'a5.1b';

  /* ========================================================================
   * 1. small pure helpers
   * ====================================================================== */
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function pushUniq(arr, v) { if (v !== null && v !== undefined && arr.indexOf(v) === -1) arr.push(v); }
  function intersect(a, b) {
    var out = [];
    for (var i = 0; i < (a || []).length; i++) if ((b || []).indexOf(a[i]) !== -1) pushUniq(out, a[i]);
    return out;
  }
  function disjoint(a, b) { return !intersect(a, b).length; }
  function sortedJoin(a) { return (a || []).slice().sort().join('+'); }
  function collapse(v) { return str(v).replace(/\s+/g, ' ').trim(); }

  function tokenize(text) {
    var clean = str(text).toLowerCase().replace(/['\u2019]s\b/g, '');
    var m = clean.match(/[a-z][a-z0-9'-]*/g);
    return m || [];
  }
  function prefix4(tok) { return tok.slice(0, 4); }

  /* Sentence splitting without lookbehind (portable across Node versions). */
  function splitSentences(text) {
    var t = collapse(text);
    if (!t) return [];
    var out = [], buf = '';
    for (var i = 0; i < t.length; i++) {
      var ch = t[i];
      if (ch === '\u2022' || ch === '\u25cf' || ch === '\u25aa') {
        if (buf.trim()) out.push(buf.trim());
        buf = '';
        continue;
      }
      buf += ch;
      if (ch === '.' || ch === '!' || ch === '?') {
        var rest = t.slice(i + 1);
        if (/^\s+[A-Z0-9(\u4e00-\u9fff]/.test(rest)) {
          if (buf.trim()) out.push(buf.trim());
          buf = '';
        }
      }
    }
    if (buf.trim()) out.push(buf.trim());
    return out;
  }

  /* Merge a short pronoun-led sentence into its predecessor so a subject stated
     in the previous sentence ("At the service desk...") is not lost. This never
     borrows text from another section/method; both sentences share provenance. */
  function groupSentences(block) {
    var sents = splitSentences(block), out = [];
    for (var i = 0; i < sents.length; i++) {
      var s = sents[i];
      if (out.length && s.length < 140 &&
          /^(it|this|that|they|these|those|there|the same|such|both)\b/i.test(s)) {
        out[out.length - 1] = out[out.length - 1] + ' ' + s;
      } else {
        out.push(s);
      }
    }
    return out;
  }

  /* ========================================================================
   * 2. lexicons (independent copy — this module never reads answer-policy.js
   *    internals, so that A5.1a stays removable)
   * ====================================================================== */

  /* Subject / service channel vocabulary. Used both on the question clause and
     on each evidence sentence; a named subject in the question must be present
     in the evidence, and two different named subjects never match. */
  var VENUE_LEX = [
    ['portal',  /\b(portal|website|web platform|online platform|online)\b/i],
    ['kiosk',   /\b(kiosk|self[- ]?service(?: machine)?|card machine|machine)\b/i],
    ['desk',    /\b(service (?:desk|counter|cent(?:er|re))|service counter|counters?|desks?|general affairs hall|management cent(?:er|re)|settlement cent(?:er|re))\b/i],
    ['wechat',  /\b(wechat|weixin|mini ?program)\b/i],
    ['alipay',  /\balipay\b/i],
    ['app',     /\b(app|application|wallet)\b/i],
    ['bank',    /\b(bank|unionpay)\b/i]
  ];
  var CHANNEL_KEYS = ['portal', 'wechat', 'alipay', 'app', 'bank'];

  var PLACE_LEX = [
    ['siping',   /\bsiping\b/i],
    ['jiading',  /\bjiading\b/i],
    ['huxi',     /\bhuxi\b/i],
    ['hubei',    /\bhubei\b/i],
    ['zhangwu',  /\bzhangwu\b/i],
    ['library',  /\b(library|canteen|cafeteria|supermarket|bakery)\b/i],
    ['dorm',     /\b(dorm|dormitory|dorm room)\b/i],
    ['pool',     /\b(swimming pool|pool|gym|gymnasium|laboratory|lab)\b/i],
    ['campus',   /\bcampus(es)?\b/i]
  ];

  var STATE_LEX = [
    ['lost',    /\b(lost|missing|stolen)\b/i],
    ['found',   /\b(found|recovered|got it back|get it back)\b/i],
    ['damaged', /\b(damaged|broken|cracked|faulty|malfunction\w*)\b/i],
    ['blocked', /\b(blocked|frozen|freeze|suspended|deactivated)\b/i],
    ['reported', /\breport(?:ed|ing)?\b/i]
  ];

  var DEVICE_LEX = [
    ['phone',    /\b(iphone|android|phone|mobile|smartphone)\b/i],
    ['computer', /\b(computer|pc|laptop)\b/i],
    ['nfc',      /\b(nfc|virtual card|virtual campus card)\b/i]
  ];

  /* Exclusive entity families. Within a family the two sides must share at
     least one key; a generic key ("password_any") is compatible with anything
     but is flagged as non-specific. */
  var ENTITY_FAMILIES = [
    { id: 'password', strict: true, keys: [
      ['consumption_password', /\bconsumption password\b|\u6d88\u8d39\u5bc6\u7801/i],
      ['query_password',       /\b(?:query|inquiry) password\b|\u67e5\u8be2\u5bc6\u7801/i],
      ['initial_password',     /\binitial password\b|\u521d\u59cb\u5bc6\u7801/i],
      ['password_any',         /\bpassword\b|\u5bc6\u7801/i]
    ] },
    { id: 'utility', strict: true, keys: [
      ['electricity', /\belectricity\b|\belectric\b/i],
      ['water',       /\bwater\b/i]
    ] },
    { id: 'card_object', strict: false, keys: [
      ['nfc_card',         /\b(nfc|virtual (?:campus )?card)\b/i],
      ['replacement_card', /\b(replacement|new card|replace[ds]?)\b/i],
      ['campus_card',      /\b(campus card|student card|yikatong|\bcard\b)/i]
    ] }
  ];
  var GENERIC_ENTITY_KEYS = { password_any: true, campus_card: true };

  function venueKeys(text) {
    var out = [], t = str(text);
    for (var i = 0; i < VENUE_LEX.length; i++) if (VENUE_LEX[i][1].test(t)) out.push(VENUE_LEX[i][0]);
    return out;
  }
  function channelKeys(text) { return venueKeys(text).filter(function (k) { return CHANNEL_KEYS.indexOf(k) !== -1; }); }
  function placeKeys(text) {
    var out = [], t = str(text);
    for (var i = 0; i < PLACE_LEX.length; i++) if (PLACE_LEX[i][1].test(t)) out.push(PLACE_LEX[i][0]);
    /* a campus name already implies `campus`; keep them separate so a question
       about "Siping campus" is not satisfied by "Jiading Campus" only */
    return out;
  }
  function stateKeys(text) {
    var out = [], t = str(text);
    for (var i = 0; i < STATE_LEX.length; i++) if (STATE_LEX[i][1].test(t)) out.push(STATE_LEX[i][0]);
    return out;
  }
  function deviceKeys(text) {
    var out = [], t = str(text);
    for (var i = 0; i < DEVICE_LEX.length; i++) if (DEVICE_LEX[i][1].test(t)) out.push(DEVICE_LEX[i][0]);
    return out;
  }
  function entityKeys(text) {
    var map = {}, t = str(text);
    for (var i = 0; i < ENTITY_FAMILIES.length; i++) {
      var fam = ENTITY_FAMILIES[i], keys = [];
      for (var j = 0; j < fam.keys.length; j++) if (fam.keys[j][1].test(t)) keys.push(fam.keys[j][0]);
      map[fam.id] = keys;
    }
    return map;
  }

  /* ========================================================================
   * 3. fact probes — sentence level
   *
   * Unlike the card-level probes in A5.1a, every probe here is applied to a
   * single sentence that carries explicit provenance. A section is never
   * assumed to support a facet because a neighbouring section does.
   * ====================================================================== */
  var FACT_PROBES = {
    hours: [
      /\b\d{1,2}:\d{2}\b/,
      /\b\d{1,2}\s*(?:am|pm)\b/i,
      /\b(?:opening|office|business|service|working) hours\b/i,
      /\bopen(?:s|ed)?\s+(?:daily|from|at|on)\b/i,
      /\b(?:close[sd]?|closes)\s+(?:at\s+)?\d{1,2}/i,
      /\b24\s*hours?\b/i, /\b24\/7\b/,
      /\b(?:weekdays?|weekends?|daily)\b[^.]{0,30}\b\d{1,2}\b/i
    ],
    location: [
      /\b(?:is|are)\s+(?:located|situated)\b/i,
      /\baddress(?:es)?\b/i,
      /\b(?:room|suite)\s*(?:no\.?\s*)?[A-Z]?\d+/i,
      /\b(?:first|second|third|fourth|ground|\d+(?:st|nd|rd|th))\s+floor\b/i,
      /\b(?:siping|jiading|huxi)\s+campus\b/i,
      /\b(?:general affairs hall|administration building|service hall|service cent(?:er|re)|settlement cent(?:er|re))\b/i,
      /\bat\s+(?:a|the)\s+(?:[A-Za-z0-9\u4e00-\u9fff-]+\s+){0,3}(?:service\s+desk|service\s+cent(?:er|re)|settlement\s+cent(?:er|re)|general affairs hall|kiosk|self[- ]?service(?: card)? machine|card machine|office)\b/i,
      /\b(?:room|building|hall)\s+[A-Z0-9][A-Za-z0-9-]*\b/,
      /\b(?:use|visit|go to|apply at|apply in person at|available at|apply through)\s+(?:a |the )?(?:[A-Za-z0-9-]+\s+){0,2}(?:machine|desk|counter|kiosk|hall|cent(?:er|re)|portal|website)\b/i,
      /\bhttps?:\/\/[^\s]+/i
    ],
    fee: [
      /\b(?:RMB|CNY)\s*\d/i, /[\u00a5\uffe5]\s*\d/,
      /\b\d+(?:\.\d+)?\s*(?:yuan|\u5143)\b/i,
      /\b(?:fee|fees|charge|charges|cost|costs|price)\b/i,
      /\b(?:free|free of charge|no charge|at no cost)\b/i,
      /\bdeposit\b/i
    ],
    condition: [
      /\b(?:bring|present|provide|prepare|submit)\b[^.]{0,50}\b(?:card|ID|passport|document|letter|certificate|form|photo|receipt)\b/i,
      /\b(?:required?|requirements?|prerequisites?|eligib\w*)\b/i,
      /\b(?:valid|original)\s+(?:ID|passport|student card|document)/i,
      /\bbefore you (?:can|apply|do|start|receive)\b/i,
      /\b(?:must|need to|have to|should)\s+(?:first|also)?\s*(?:report|bring|provide|present|register|apply|return|hand)\b/i,
      /\b(?:for personal use only|must not be (?:lent|shared|transferred|used by)|may not be (?:lent|shared|used|sold)|not transferable|cannot be (?:lent|shared|sold)|without (?:permission|authorization))\b/i,
      /\b(?:will|would|cannot|can't|won't)\b[^.]{0,40}\b(?:go through|be accepted|be declined|work|succeed)\b/i,
      /\b(?:only one|either)[^.]{0,30}\b(?:can be )?(?:active|used|default)\b/i,
      /\b(?:only card|only the default|disables? (?:payments?|use|the other)|can only (?:make|use|be))\b/i,
      /\b(?:not both|at the same time|simultaneously)\b/i
    ],
    status: [
      /\b(?:not supported|supported|works?|working|not work\w*|out of service|under maintenance|in service|operational)\b/i,
      /\b(?:is|are|was|be)\s+(?:not\s+)?(?:available|possible|supported|usable)\b/i,
      /\bcan(?:not| ?not|'t)?\s+(?:be\s+)?(?:use[ds]?|do|pay|withdraw)\b/i,
      /\b(?:unavailable|disabled|deactivated|blocked|frozen)\b/i
    ],
    procedure: [
      /\b(?:tap|click|select|choose|enter|scan|insert|swipe|open|go to|visit|apply|present|sign in|log in|download|search|pick|confirm|switch|follow|use)\b/i
    ],
    replacement: [/\b(?:replac\w*|new card|apply for a new|another card)\b/i, /\bRMB\s*20\b/i],
    balance: [/\bbalance\b|\u4f59\u989d/i],
    limit: [/\b(?:limit|cap|maximum|max|ceiling)\b/i, /\b(?:twice|once|three times|\d+\s*(?:times|switches|changes|slots))\b/i, /\bat least\s+\d+\s*(?:hours?|days?|minutes?)\b/i],
    validity: [/\b(?:valid\w*|invalid|expire\w*|expiration)\b/i, /\b\d+\s*(?:day|days|month|months|year|years)\s+(?:after|before|from)\b/i],
    refund: [/\b(?:refund\w*|remaining balance|withdraw\w*|bank account)\b/i],
    dispute: [/\b(?:dispute|incorrect charge|wrong charge|charged twice|double[ -]?charg\w*|official (?:record|proof))\b/i],
    contact: [/\b\d{7,8}\b/, /\b(?:phone|hotline|telephone)\b/i],
    card_price: [/\b(?:first|replacement|new)\b[^.]{0,40}\bcard\b[^.]{0,40}\b(?:free|RMB)\b/i]
  };

  /* Attribute the scope actually asks for. Evidence that supports the facet but
     lacks the attribute yields partially_covered, never covered. */
  var ATTRIBUTE_TESTS = {
    hours:      function (t) { return /\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b|\b24\s*hours?\b|\b24\/7\b/i.test(t); },
    fee:        function (t) { return /\b(?:RMB|CNY)\s*\d|[\u00a5\uffe5]\s*\d|\b\d+(?:\.\d+)?\s*(?:yuan|\u5143)\b|\bfree\b/i.test(t); },
    location:   function (t) { return /\b(?:room|suite)\s*(?:no\.?\s*)?[A-Z]?\d+|\b(?:first|second|third|fourth|ground|\d+(?:st|nd|rd|th))\s+floor\b|\b(?:general affairs hall|administration building|service hall|settlement cent(?:er|re))\b|\b(?:siping|jiading|huxi)\s+campus\b|\broom\s+[A-Z]?\d+|\bhttps?:\/\/[^\s]+|\b(?:service desk|service cent(?:er|re)|kiosk|self[- ]?service|card machine|portal|website)\b/i.test(t); },
    contact:    function (t) { return /\b\d{7,8}\b/.test(t); },
    condition:  function (t) { return /\b(?:bring|present|provide|submit)\b|\b(?:required?|requirements?|prerequisites?|eligib\w*)\b|\b(?:for personal use only|must not be (?:lent|shared|transferred|used by)|may not be (?:lent|shared|used|sold)|not transferable|cannot be (?:lent|shared|sold)|without (?:permission|authorization))\b|\b(?:will|would|cannot|can't|won't)\b[^.]{0,40}\b(?:go through|be accepted|be declined|work|succeed)\b|\b(?:only one|either)[^.]{0,30}\b(?:can be )?(?:active|used|default)\b|\b(?:only card|only the default|disables? (?:payments?|use|the other)|can only (?:make|use|be))\b|\b(?:not both|at the same time|simultaneously)\b/i.test(t); },
    status:     function (t) { return /\b(?:available|not available|supported|not supported|works?|working|not work\w*|possible|not possible|out of service|under maintenance|in service|operational|unavailable|disabled)\b/i.test(t); },
    balance:    function (t) { return /\bbalance\b|\u4f59\u989d/i.test(t); },
    limit:      function (t) { return /\b(?:RMB|CNY)\s*\d|[\u00a5\uffe5]\s*\d|\b\d+(?:\.\d+)?\s*(?:yuan|\u5143)\b|\b(?:twice|once|three times|\d+\s*(?:times|switches|changes|slots))\b|\bat least\s+\d+\s*(?:hours?|days?|minutes?)\b/i.test(t); },
    validity:   function (t) { return /\b\d+\s*(?:day|days|month|months|year|years)\b/i.test(t); },
    procedure:  function (t) { return FACT_PROBES.procedure[0].test(t); }
  };

  /* The knowledge base explicitly says it does not contain the answer. */
  var GAP_PATTERNS = [
    /\b(?:does|do|did) not (?:specify|state|mention|provide|cover|list|give)\b/i,
    /\b(?:is|are) not (?:specified|stated|covered|provided|published|listed|given)\b/i,
    /\bnot specified\b/i,
    /\bno formal\b/i,
    /\bmust be checked in the latest\b/i,
    /\bcheck the latest\b/i,
    /\b(?:status|information|details?)\s+(?:is|are)\s+not available\b/i,
    /\bnot (?:available|known) from (?:this|the) guide\b/i
  ];

  var ACTION_RE = FACT_PROBES.procedure[0];

  /* ========================================================================
   * 4. Step A — scope identification
   * ====================================================================== */

  var META_FACETS = { concept: true };

  /* Question-form cue per facet. These only attribute an already-detected
     facet to a clause of the question; they never create a new facet. */
  var SCOPE_CUES = {
    dispute:      /\bdispute\b|\bcharged twice\b|\bincorrect charge\b|\bwrong charge\b|\bovercharg/i,
    card_price:   /\bcard itself\b|\bpay .* for the card\b|\bhow much .*card.*cost\b|\bfees? for the card\b/i,
    replacement:  /\breplac\w*|\bnew (?:card|one)\b|\banother card\b|\bbreak my card\b|\bbroken card\b/i,
    refund:       /\brefund\w*|\bmoney back\b|\bleftover\b|\bremaining money\b|\bwithdraw\b/i,
    balance:      /\bbalance\b|\bhow much money\b|\bmoney (?:is )?(?:left|on)\b|\bhow much (?:do|did) i (?:have|got)\b/i,
    limit:        /\blimit\b|\bcap\b|\bmax(?:imum)?\b|\bmost i can\b/i,
    validity:     /\bhow long\b|\bvalid\w*|\bexpir\w*|\bgood for\b/i,
    hours:        /\bwhat time\b|\bwhen .{0,30}(?:open|close)\b|\bopening hours\b|\bhours\b|\bwhen does\b|\bwhat are the .*hours\b/i,
    contact:      /\b(?:phone|telephone) number\b|\bhotline\b|\bcontact (?:number|details)\b|\bnumber for\b/i,
    location:     /\bwhere\b|\bwhich (?:office|desk|campus|building)\b|\baddress\b/i,
    fee:          /\bhow much\b|\bcost\b|\bfees?\b|\bprice\b|\bcharge\b(?!d twice)/i,
    condition:    /\bwhat do i need\b|\bbefore i can\b|\brequirement|\bprerequisite|\beligible\b|\bdo i need\b|\bwhat .*required\b/i,
    procedure:    /\bhow (?:do|can|should|would) i\b|\bhow to\b|\bwhat should i do\b|\bwhat do i do\b|\bsteps?\b|\bprocess\b|\bi (?:want|need|have) to\b|\bcan i (?:top ?up|recharge|pay|add|check|change|reset|report|replace|close|get|put|set)\b/i,
    status:       /\bdoes .* work\b|\bis .* (?:available|possible|supported)\b|\bis it possible\b|\bcan i (?:still )?use\b|\bworking\b|\bin service\b|\bout of service\b|\boperational\b/i,
    concept:      /\bwhat is\b|\bwhat are\b|\bwhat does\b|\bmean\b|\bused for\b|\bfunctions?\b|\bhow many\b/i
  };

  /* A question about the user's own live account value ("how much do I have on
     my card right now", "what is my balance") can never be answered from a
     static guide: the guide explains the concept or how to look it up, it does
     not hold the user's current amount. Such a scope is flagged so that
     procedural/conceptual evidence is recorded as insufficient rather than as
     a direct answer. */
  var PERSONAL_VALUE_CUE = /\bhow (?:much|many)\b[^?]*\b(?:do|does|did)\s+i\s+(?:have|got|owe)\b|\bhow much (?:money|balance|credit|points?|cash)\b[^?]*\b(?:is\s+)?(?:left|remaining|on|in)\b[^?]*\b(?:my|me)\b|\bwhat(?:'s| is) my (?:current |available |remaining |account )*(?:balance|credit|points?|amount)\b|\bmy (?:current|available|remaining) (?:balance|credit|points?)\b|\bhow much (?:is )?(?:left|remaining) on my\b/i;

  function splitClauses(question) {
    var q = collapse(question);
    if (!q) return [];
    var raw = q.split(/\s*(?:;|\?|\band\b|\bthen\b|\balso\b|\bplus\b|,\s*)\s*/i);
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var c = raw[i].trim().replace(/^[,\s]+|[,\s]+$/g, '');
      if (c) out.push(c);
    }
    /* drop trailing empty artefacts; keep punctuation-free clauses readable */
    return out;
  }

  var QUESTION_STOP = {
    how: 1, do: 1, does: 1, did: 1, i: 1, me: 1, my: 1, mine: 1, the: 1, a: 1, an: 1,
    is: 1, are: 1, was: 1, were: 1, be: 1, what: 1, where: 1, when: 1, which: 1, who: 1,
    to: 1, of: 1, for: 1, on: 1, in: 1, at: 1, if: 1, it: 1, its: 1, this: 1, that: 1,
    should: 1, still: 1, after: 1, before: 1, but: 1, then: 1, and: 1, or: 1, with: 1,
    need: 1, needs: 1, get: 1, got: 1, use: 1, using: 1, make: 1, have: 1, has: 1,
    there: 1, will: 1, would: 1, could: 1, can: 1, possible: 1, right: 1, now: 1,
    today: 1, much: 1, many: 1, long: 1, time: 1, any: 1, some: 1, must: 1, also: 1,
    please: 1, tell: 1, know: 1, want: 1, about: 1, from: 1, into: 1, out: 1,
    anything: 1, something: 1, bring: 1, take: 1, show: 1, past: 1, can: 1, still: 1,
    through: 1, per: 1, via: 1, within: 1, without: 1, during: 1, around: 1,
    across: 1, until: 1, while: 1, whether: 1, besides: 1, else: 1, myself: 1,
    someone: 1, anyone: 1, everyone: 1, together: 1, same: 1, different: 1
  };

  /* Tokens that are structural vocabulary of the domain, not "objects":
     never treated as an unknown term even if absent from the context text. */
  var STRUCTURAL_WORDS = {
    card: 1, cards: 1, campus: 1, student: 1, service: 1, desk: 1, counter: 1,
    center: 1, centre: 1, hall: 1, building: 1, room: 1, floor: 1, kiosk: 1,
    machine: 1, portal: 1, wechat: 1, alipay: 1, app: 1, application: 1, bank: 1,
    office: 1, station: 1, window: 1, online: 1, phone: 1, number: 1, hours: 1,
    hour: 1, time: 1, open: 1, close: 1, opening: 1, closing: 1, fee: 1, fees: 1,
    cost: 1, price: 1, charge: 1, balance: 1, money: 1, limit: 1, maximum: 1,
    valid: 1, validity: 1, expire: 1, expiry: 1, replace: 1, replacement: 1,
    password: 1, consumption: 1, query: 1, inquiry: 1, initial: 1, condition: 1,
    conditions: 1, requirement: 1, requirements: 1, prerequisite: 1, eligible: 1,
    status: 1, working: 1, work: 1, works: 1, available: 1, possible: 1,
    supported: 1, lost: 1, found: 1, damaged: 1, blocked: 1, report: 1, reported: 1,
    refund: 1, replacement: 1, top: 1, up: 1, topup: 1, recharge: 1, utility: 1,
    utilities: 1, dorm: 1, dormitory: 1, electricity: 1, water: 1, transaction: 1,
    history: 1, summary: 1, record: 1, records: 1, receipt: 1, deposit: 1, nfc: 1,
    virtual: 1, account: 1, closure: 1, close: 1, closed: 1, guide: 1, website: 1,
    door: 1, doors: 1, gate: 1, gates: 1, entrance: 1, access: 1, canteen: 1, canteens: 1,
    supermarket: 1, bakery: 1, shower: 1, showers: 1, computer: 1, computers: 1, lab: 1, labs: 1,
    lent: 1, lend: 1, library: 1, form: 1, forms: 1, wifi: 0
  };

  /* Build the 4-character prefix vocabulary of every text we already hold.
     A question word whose prefix is absent from the context is a term the
     retrieved evidence never mentions ("hospital", "wifi", "flight"). */
  function contextPrefixVocabulary(contextTexts) {
    var set = {};
    for (var i = 0; i < contextTexts.length; i++) {
      var toks = tokenize(contextTexts[i]);
      for (var j = 0; j < toks.length; j++) set[prefix4(toks[j])] = true;
    }
    return set;
  }

  function unknownTermsOf(clause, vocab) {
    var toks = tokenize(clause), out = [];
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      if (t.length < 4) continue;
      if (QUESTION_STOP[t]) continue;
      if (STRUCTURAL_WORDS[t]) continue;
      if (TOPIC_VERBS[t]) continue;
      if (vocab[prefix4(t)]) continue;
      /* light plural / suffix normalisation before declaring it unknown */
      var stem = t.replace(/(ies|es|s|ed|ing)$/, '');
      if (stem.length >= 3 && vocab[prefix4(stem)]) continue;
      pushUniq(out, t);
    }
    return out.slice(0, 4);
  }

  /* words that name a venue / channel / place, or a generic request verb:
     excluded when computing the "about what" tokens of a clause */
  var TOPIC_VERBS = {
    check: 1, view: 1, see: 1, get: 1, use: 1, make: 1, take: 1, bring: 1,
    need: 1, wants: 1, want: 1, show: 1, tell: 1, know: 1, give: 1, open: 1,
    put: 1, add: 1, set: 1, go: 1, try: 1, find: 1, look: 1, ask: 1, help: 1,
    available: 1, possible: 1, right: 1, exactly: 1, currently: 1,
    call: 1, dial: 1, ring: 1, click: 1, tap: 1, press: 1, walk: 1, visit: 1,
    flip: 1, switch: 1, share: 1, lend: 1, borrow: 1, hand: 1, pay: 1, buy: 1,
    load: 1, raise: 1, lower: 1, lock: 1, unlock: 1, cancel: 1, report: 1,
    undo: 1, sort: 1, log: 1, logging: 1, myself: 1, someone: 1, else: 1,
    somewhere: 1, happens: 1, fill: 1, enter: 1, type: 1, select: 1, choose: 1
  };
  var TOPIC_VENUE_WORDS = {
    alipay: 1, wechat: 1, weixin: 1, portal: 1, app: 1, application: 1,
    kiosk: 1, kiosks: 1, machine: 1, machines: 1, desk: 1, desks: 1,
    counter: 1, counters: 1, service: 1, center: 1, centre: 1, hall: 1,
    building: 1, room: 1, floor: 1, campus: 1, online: 1, website: 1,
    bank: 1, phone: 1, office: 1, siping: 1, jiading: 1, huxi: 1, hubei: 1,
    zhangwu: 1, library: 1, dorm: 1, dormitory: 1, any: 1, something: 1,
    anything: 1, first: 1, second: 1, yikatong: 1, laptop: 1,
    cap: 1, ceiling: 1, limit: 1, number: 1, pin: 1, id: 1, ids: 1
  };
  function topicTokensOf(clause) {
    var toks = tokenize(clause), out = [];
    for (var i = 0; i < toks.length; i++) {
      var t = toks[i];
      if (t.length < 3) continue;
      if (QUESTION_STOP[t] || TOPIC_VERBS[t] || TOPIC_VENUE_WORDS[t]) continue;
      pushUniq(out, t);
    }
    return out;
  }

  function clauseAttributes(clause) {
    return {
      venues: venueKeys(clause),
      channels: channelKeys(clause),
      places: placeKeys(clause),
      states: stateKeys(clause),
      devices: deviceKeys(clause),
      entities: entityKeys(clause)
    };
  }

  function buildScopes(question, requestedScopes, vocab, hintBasis) {
    var facets = [];
    for (var i = 0; i < requestedScopes.length; i++) {
      var f = requestedScopes[i];
      if (META_FACETS[f]) continue;
      if (facets.indexOf(f) === -1) facets.push(f);
    }
    var excludedMeta = [];
    for (var m = 0; m < requestedScopes.length; m++) {
      if (META_FACETS[requestedScopes[m]]) pushUniq(excludedMeta, requestedScopes[m]);
    }
    /* concept alone is the whole ask (e.g. "what is a campus card?"). It is a
       generic whole-question scope, never a fallback for a specific facet. */
    var conceptOnly = false;
    if (!facets.length && requestedScopes.indexOf('concept') !== -1) {
      facets.push('concept');
      conceptOnly = true;
    }

    /* A5.1a may supply its own facet -> clause decomposition (scopeBasis).
       When present it is authoritative for which clause asks which facet;
       the cue regexes below are only the standalone fallback. */
    var hintMap = {};
    var useHints = false;
    if (Array.isArray(hintBasis) && hintBasis.length) {
      for (var hb = 0; hb < hintBasis.length; hb++) {
        var he = hintBasis[hb];
        if (!he || !he.facet || facets.indexOf(he.facet) === -1) continue;
        if (!hintMap[he.facet]) hintMap[he.facet] = [];
        var hcl = collapse(he.clause);
        if (!hcl) continue;
        var dup = false;
        for (var hd = 0; hd < hintMap[he.facet].length; hd++) {
          if (hintMap[he.facet][hd].clause === hcl) { dup = true; break; }
        }
        if (!dup) hintMap[he.facet].push({ clause: hcl, clauseIndex: he.clauseIndex });
        useHints = true;
      }
    }

    var clauses = splitClauses(question);
    var scopes = [], clauseIdx = 0, usedFallback = [];

    /* pronoun resolution across clauses: "where is the service desk and what
       are its opening hours" — the second clause inherits the first clause's
       subject because it explicitly refers back to it ("its"), and only then. */
    var clauseData = [];
    var prevAttrs = null;
    for (var pc = 0; pc < clauses.length; pc++) {
      var pcl = clauses[pc];
      var pat = clauseAttributes(pcl);
      if (prevAttrs && /\b(it|its|this|that|these|those|they|them|their)\b/i.test(pcl)) {
        if (!pat.venues.length) pat.venues = prevAttrs.venues.slice();
        if (!pat.places.length) pat.places = prevAttrs.places.slice();
        if (!pat.channels.length) pat.channels = prevAttrs.channels.slice();
        for (var famId in pat.entities) {
          if (Object.prototype.hasOwnProperty.call(pat.entities, famId) &&
              (!pat.entities[famId] || !pat.entities[famId].length) &&
              prevAttrs.entities && prevAttrs.entities[famId] && prevAttrs.entities[famId].length) {
            pat.entities[famId] = prevAttrs.entities[famId].slice();
          }
        }
      }
      clauseData.push(pat);
      if (pat.venues.length || pat.places.length || pat.channels.length) prevAttrs = pat;
    }

    var prevClauseFacets = [];
    for (var ci = 0; ci < clauses.length; ci++) {
      var cl = clauses[ci];
      var matchedFacets = [];
      for (var mf = 0; mf < facets.length; mf++) {
        if (useHints && hintMap[facets[mf]]) continue;
        var mcue = SCOPE_CUES[facets[mf]];
        if (mcue && mcue.test(cl)) matchedFacets.push(facets[mf]);
      }
      var viaEllipsis = false;
      /* elided continuation: "…in alipay and in wechat" — the second clause
         has no verb or question word of its own, only a prepositional phrase.
         It inherits the facets of the clause it continues. */
      if (!matchedFacets.length && prevClauseFacets.length &&
          /^(?:in|at|on|via|through|for|by|with|using|from|to)\b/i.test(cl) && cl.length <= 60) {
        matchedFacets = prevClauseFacets.slice();
        viaEllipsis = true;
      }
      for (var fi = 0; fi < matchedFacets.length; fi++) {
        var facet = matchedFacets[fi];
        var attrs = clauseData[ci];
        scopes.push({
          scopeId: 'S' + (scopes.length + 1),
          facet: facet,
          clause: cl,
          clauseIndex: ci,
          spanSource: viaEllipsis ? 'ellipsis' : 'clause',
          materialized: true,
          materialization: viaEllipsis ? 'ellipsis' : 'clause',
          venues: attrs.venues,
          channels: attrs.channels,
          places: attrs.places,
          states: attrs.states,
          devices: attrs.devices,
          entities: attrs.entities,
          topicTokens: topicTokensOf(cl),
          unknownTerms: unknownTermsOf(cl, vocab)
        });
        clauseIdx++;
      }
      if (matchedFacets.length) prevClauseFacets = matchedFacets.slice();
    }

    /* facet -> clause decomposition supplied by A5.1a (authoritative when
       present): create one materialised scope per (facet, ask clause). */
    if (useHints) {
      for (var hf = 0; hf < facets.length; hf++) {
        var hfacet = facets[hf];
        var entries = hintMap[hfacet];
        if (!entries || !entries.length) continue;
        for (var hei = 0; hei < entries.length; hei++) {
          var entry = entries[hei];
          var hci = -1;
          for (var hc = 0; hc < clauses.length; hc++) {
            if (collapse(clauses[hc]).toLowerCase() === entry.clause.toLowerCase()) { hci = hc; break; }
          }
          var ha = clauseAttributes(entry.clause);
          scopes.push({
            scopeId: 'S' + (scopes.length + 1),
            facet: hfacet,
            clause: entry.clause,
            clauseIndex: hci,
            spanSource: 'router_clause',
            materialized: true,
            materialization: 'router_clause',
            venues: ha.venues,
            channels: ha.channels,
            places: ha.places,
            states: ha.states,
            devices: ha.devices,
            entities: ha.entities,
            topicTokens: topicTokensOf(entry.clause),
            unknownTerms: unknownTermsOf(entry.clause, vocab)
          });
        }
      }
    }

    /* every requested facet must own at least one scope. A facet that asked
       for a specific attribute and was never bound to an ask clause is kept
       as an UNMATERIALISED scope: it is reported, never treated as covered.
       The single exception is `personal_state`: it is materialised from the
       router's personal-state clause as an explicitly unavailable scope. */
    for (var k = 0; k < facets.length; k++) {
      var fk = facets[k];
      var has = false;
      for (var s = 0; s < scopes.length; s++) if (scopes[s].facet === fk) { has = true; break; }
      if (has) continue;
      var a = clauseAttributes(question);
      if (fk === 'personal_state') {
        scopes.push({
          scopeId: 'S' + (scopes.length + 1),
          facet: fk,
          clause: collapse(question),
          clauseIndex: -1,
          spanSource: 'personal_state_clause',
          materialized: true,
          materialization: 'personal_state_clause',
          venues: a.venues,
          channels: a.channels,
          places: a.places,
          states: a.states,
          devices: a.devices,
          entities: a.entities,
          topicTokens: [],
          unknownTerms: []
        });
        continue;
      }
      if (fk === 'concept' && conceptOnly) {
        scopes.push({
          scopeId: 'S' + (scopes.length + 1),
          facet: fk,
          clause: collapse(question),
          clauseIndex: -1,
          spanSource: 'whole_question_concept',
          materialized: true,
          materialization: 'whole_question_concept',
          venues: a.venues,
          channels: a.channels,
          places: a.places,
          states: a.states,
          devices: a.devices,
          entities: a.entities,
          topicTokens: topicTokensOf(question),
          unknownTerms: unknownTermsOf(question, vocab)
        });
        continue;
      }
      scopes.push({
        scopeId: 'S' + (scopes.length + 1),
        facet: fk,
        clause: collapse(question),
        clauseIndex: -1,
        spanSource: 'whole_question_fallback',
        materialized: false,
        materialization: 'whole_question_fallback',
        venues: a.venues,
        channels: a.channels,
        places: a.places,
        states: a.states,
        devices: a.devices,
        entities: a.entities,
        topicTokens: topicTokensOf(question),
        unknownTerms: unknownTermsOf(question, vocab)
      });
      pushUniq(usedFallback, fk);
    }

    /* keep the A5.1a requested order stable when clauses did not reorder them */
    scopes.sort(function (x, y) {
      var fx = requestedScopes.indexOf(x.facet), fy = requestedScopes.indexOf(y.facet);
      if (fx !== fy) return (fx === -1 ? 99 : fx) - (fy === -1 ? 99 : fy);
      return x.sequence - y.sequence;
    });
    for (var q = 0; q < scopes.length; q++) {
      scopes[q].personalValue = scopes[q].facet === 'personal_state' || PERSONAL_VALUE_CUE.test(scopes[q].clause);
      scopes[q].scopeId = 'S' + (q + 1);
    }

    /* materialisation audit: requested scopes without a clause-bound scope */
    var materializedFacets = [];
    for (var mf2 = 0; mf2 < scopes.length; mf2++) {
      if (scopes[mf2].materialized !== false) pushUniq(materializedFacets, scopes[mf2].facet);
    }
    var requestedForMaterialization = requestedScopes.filter(function (rf) {
      if (META_FACETS[rf]) return requestedScopes.length === 1 && rf === 'concept';
      return true;
    });
    var missingRequestedScopes = requestedForMaterialization.filter(function (rf) {
      return materializedFacets.indexOf(rf) === -1;
    });

    /* clauses that did not map to any scope: a facet A5.1a did not detect may
       still be visible in the wording. Reported as a diagnostic only — this
       module never adds a requested scope on its own. */
    var unattributed = [];
    for (var uc = 0; uc < clauses.length; uc++) {
      var mapped = false;
      for (var us = 0; us < scopes.length; us++) if (scopes[us].clauseIndex === uc) { mapped = true; break; }
      if (mapped) continue;
      var suggested = [];
      for (var sf in SCOPE_CUES) {
        if (!Object.prototype.hasOwnProperty.call(SCOPE_CUES, sf)) continue;
        if (sf === 'concept') continue;
        if (SCOPE_CUES[sf].test(clauses[uc])) pushUniq(suggested, sf);
      }
      unattributed.push({ clauseIndex: uc, clause: clauses[uc], suggestedFacets: suggested });
    }

    return {
      scopes: scopes, clauses: clauses, fallbackFacets: usedFallback,
      excludedMeta: excludedMeta, unattributedClauses: unattributed,
      materializedFacets: materializedFacets, missingRequestedScopes: missingRequestedScopes
    };
  }

  /* ========================================================================
   * 5. Step B — evidence extraction from the A4.1 Knowledge Context
   * ====================================================================== */

  function evidenceIdGen() {
    var n = 0;
    return function () { n++; return 'E' + (n < 10 ? '0' + n : String(n)); };
  }

  function probeFacets(text, sourceType) {
    var out = [], t = str(text);
    for (var f in FACT_PROBES) {
      if (!Object.prototype.hasOwnProperty.call(FACT_PROBES, f)) continue;
      var probes = FACT_PROBES[f];
      for (var i = 0; i < probes.length; i++) {
        if (probes[i].test(t)) { pushUniq(out, f); break; }
      }
    }
    /* structural boosts — a step is a procedure step by provenance, a prereq is
       a condition requirement by provenance; this is not inferred from any
       neighbouring section */
    if ((sourceType === 'step' || sourceType === 'substep') && out.indexOf('procedure') === -1) {
      out.push('procedure');
    }
    if (sourceType === 'prereq' && out.indexOf('condition') === -1) out.push('condition');
    return out;
  }

  function gapMarked(text) {
    var t = str(text);
    for (var i = 0; i < GAP_PATTERNS.length; i++) if (GAP_PATTERNS[i].test(t)) return GAP_PATTERNS[i].test(t);
    return false;
  }

  function attributeFlags(text, facetList, sourceType) {
    var flags = {};
    for (var f in ATTRIBUTE_TESTS) {
      if (!Object.prototype.hasOwnProperty.call(ATTRIBUTE_TESTS, f)) continue;
      flags[f] = !!ATTRIBUTE_TESTS[f](text);
    }
    if (sourceType === 'step' || sourceType === 'substep' || sourceType === 'method_intro') flags.procedure = true;
    return flags;
  }

  function sectionRelationMap(card) {
    var map = {};
    var refs = card.sectionRefs || [];
    for (var i = 0; i < refs.length; i++) {
      if (refs[i] && refs[i].sectionId) map[refs[i].sectionId] = refs[i];
    }
    return map;
  }

  function relationshipStatusFor(card, sectionId) {
    if (!sectionId) return 'card_answer';
    var res = card.sectionResolution || {};
    var resolved = res.resolved || [];
    for (var i = 0; i < resolved.length; i++) {
      if (resolved[i].sectionId === sectionId) return resolved[i].relationType || 'explicit';
    }
    var refs = card.sectionRefs || [];
    for (var j = 0; j < refs.length; j++) {
      if (refs[j].sectionId === sectionId) return refs[j].relationType || 'unresolved';
    }
    var unresolved = res.unresolved || [];
    for (var k = 0; k < unresolved.length; k++) {
      var u = str(unresolved[k]);
      if (u.indexOf(sectionId) !== -1) return 'unresolved';
    }
    return 'none';
  }

  function sourceCompletenessFor(card, sourceType) {
    if (card.contentLevel === 'compact' || (card.contentCompleteness && card.contentCompleteness.isCompressed)) {
      return sourceType === 'answer' || sourceType === 'section_note' || sourceType === 'condition' || sourceType === 'exception'
        ? 'complete' : 'compact_omitted';
    }
    if (card.truncations && card.truncations.length) return 'truncated';
    return 'complete';
  }

  /* Card-level flag: the card carries section content AND cites at least one
     source relation the context could not resolve. In that case answer-level
     (summary) sentences are not resolvable to a verified section and must not
     support a scope by themselves; only evidence from a section that actually
     resolved may. Answer-only cards (no sections at all) keep their card-level
     answer as the declared content. */
  function cardHasUnresolvedRelation(card) {
    if (!card) return false;
    var res = card.sectionResolution || {};
    if (Array.isArray(res.unresolved) && res.unresolved.length) return true;
    var gaps = card.dataGaps || [];
    for (var i = 0; i < gaps.length; i++) {
      if (/not_found|unresolved|missing/i.test(str(gaps[i]))) return true;
    }
    return false;
  }

  function cardAnswerRelationUnresolved(card) {
    if (!card || !cardHasUnresolvedRelation(card)) return false;
    if (Array.isArray(card.sections) && card.sections.length) return true;
    var resolved = card.sectionResolution && card.sectionResolution.resolved;
    if (Array.isArray(resolved) && resolved.length) return true;
    return false;
  }

  function extractEvidence(context, options) {
    var cards = (context && context.cards) || [];
    var maxPerCard = (options && options.maxEvidencePerCard) || 400;

    /* single extraction pass: explicit section/method frame, one evidence
       record per sentence with provenance */
    var list = [];
    var seen = {};
    var nextId = evidenceIdGen();
    for (var cc = 0; cc < cards.length; cc++) {
      var card2 = cards[cc];
      if (!card2 || !card2.knowledgeId) continue;
      var kid2 = card2.knowledgeId;
      var count2 = { n: 0 };
      var add2 = function (cardArg, rec) {
        if (count2.n >= maxPerCard) return;
        var text = collapse(rec.text);
        if (!text || text.length < 3) return;
        var key = rec.knowledgeId + '|' + rec.sourceType + '|' + (rec.sourceSection || '') + '|' + (rec.sourceStep || '') + '|' + text.toLowerCase();
        if (seen[key]) return;
        seen[key] = true;
        var rel = relationshipStatusFor(cardArg, rec.sourceSection || null);
        list.push({
          evidenceId: nextId(),
          knowledgeId: rec.knowledgeId,
          sourceType: rec.sourceType,
          sourceSection: rec.sourceSection || null,
          sourceSectionTitle: rec.sourceSectionTitle || null,
          sourceMethod: rec.sourceMethod || null,
          sourceMethodIndex: rec.sourceMethodIndex === undefined ? null : rec.sourceMethodIndex,
          sourceStep: rec.sourceStep === undefined ? null : rec.sourceStep,
          text: text,
          supportedScopes: probeFacets(text, rec.sourceType),
          entities: entityKeys(text),
          venues: venueKeys(text),
          channels: channelKeys(text),
          places: placeKeys(text),
          states: stateKeys(text),
          devices: deviceKeys(text),
          conditions: extractConditions(text),
          declaresGap: gapMarked(text),
          attributeFlags: attributeFlags(text, null, rec.sourceType),
          relationshipStatus: rel,
          cardUnresolved: cardAnswerRelationUnresolved(cardArg),
          sourceCompleteness: sourceCompletenessFor(cardArg, rec.sourceType)
        });
        count2.n++;
      };
      var frame2 = { sectionId: null, sectionTitle: null, methodTitle: null, methodIndex: null };

      var emitSentences = function (arr, sourceType, stepNo) {
        if (!arr || !arr.length) return;
        for (var i = 0; i < arr.length; i++) {
          var raw = arr[i];
          if (!raw) continue;
          var sents = groupSentences(raw);
          for (var s2 = 0; s2 < sents.length; s2++) {
            add2(card2, {
              knowledgeId: card2.knowledgeId,
              sourceType: sourceType,
              sourceSection: frame2.sectionId,
              sourceSectionTitle: frame2.sectionTitle,
              sourceMethod: frame2.methodTitle,
              sourceMethodIndex: frame2.methodIndex,
              sourceStep: stepNo,
              text: sents[s2]
            });
          }
        }
      };

      /* answer */
      var ans = groupSentences(card2.answer || '');
      for (var ai = 0; ai < ans.length; ai++) {
        add2(card2, { knowledgeId: kid2, sourceType: 'answer', text: ans[ai] });
      }

      var secs2 = card2.sections || [];
      var anyMethods = false;
      for (var ss = 0; ss < secs2.length; ss++) {
        var sec2 = secs2[ss];
        var ms2 = sec2.methods || [];
        if (!ms2.length) continue;
        anyMethods = true;
        for (var mm = 0; mm < ms2.length; mm++) {
          var md = ms2[mm];
          frame2.sectionId = sec2.sectionId || null;
          frame2.sectionTitle = sec2.title || null;
          frame2.methodTitle = md.title || null;
          frame2.methodIndex = mm;
          emitSentences(md.intro, 'method_intro', null);
          emitSentences(md.prereqs, 'prereq', null);
          emitSentences(md.result, 'result', null);
          emitSentences(md.troubleshooting, 'troubleshooting', null);
          emitSentences(md.cautions, 'caution', null);
          if (md.notes && md.notes.length) {
            for (var nn = 0; nn < md.notes.length; nn++) {
              var no = md.notes[nn];
              emitSentences([typeof no === 'string' ? no : (no && no.text)], 'method_note', null);
            }
          }
          var sts = md.steps || [];
          for (var stt = 0; stt < sts.length; stt++) {
            var stp = sts[stt];
            emitSentences([stp.text], 'step', stp.n);
            var subs2 = stp.substeps || [];
            for (var sb2 = 0; sb2 < subs2.length; sb2++) {
              emitSentences([typeof subs2[sb2] === 'string' ? subs2[sb2] : (subs2[sb2] && subs2[sb2].text)], 'substep', stp.n);
            }
            var sns2 = stp.notes || [];
            for (var sn2 = 0; sn2 < sns2.length; sn2++) {
              var sone = sns2[sn2];
              emitSentences([typeof sone === 'string' ? sone : (sone && sone.text)], 'step_note', stp.n);
            }
          }
          if (md.tables && md.tables.length) {
            for (var tt = 0; tt < md.tables.length; tt++) {
              var tb = md.tables[tt];
              if (!tb || !tb.length) continue;
              var rws = [];
              for (var rr = 0; rr < tb.length; rr++) if (tb[rr] && tb[rr].length) rws.push(tb[rr]);
              if (!rws.length) continue;
              if (rws.length === 1) {
                add2(card2, {
                  knowledgeId: kid2, sourceType: 'table_row',
                  sourceSection: frame2.sectionId, sourceSectionTitle: frame2.sectionTitle,
                  sourceMethod: frame2.methodTitle, sourceMethodIndex: frame2.methodIndex,
                  sourceStep: 1, text: rws[0].join(' ')
                });
              } else {
                var hdr = rws[0];
                for (var rd = 1; rd < rws.length; rd++) {
                  var cells2 = rws[rd], pieces = [];
                  for (var cl2 = 0; cl2 < cells2.length; cl2++) {
                    var hh = hdr[cl2] || ('column ' + (cl2 + 1));
                    pieces.push(hh + ': ' + cells2[cl2]);
                  }
                  add2(card2, {
                    knowledgeId: kid2, sourceType: 'table_row',
                    sourceSection: frame2.sectionId, sourceSectionTitle: frame2.sectionTitle,
                    sourceMethod: frame2.methodTitle, sourceMethodIndex: frame2.methodIndex,
                    sourceStep: rd, text: pieces.join('; ')
                  });
                }
              }
            }
          }
        }
      }
      frame2.sectionId = null; frame2.sectionTitle = null;

      if (!anyMethods) {
        var cs2 = card2.conditions || [];
        for (var ci9 = 0; ci9 < cs2.length; ci9++) {
          var cdo = cs2[ci9];
          frame2.sectionId = cdo.sectionId || null; frame2.methodTitle = cdo.method || null;
          add2(card2, { knowledgeId: kid2, sourceType: 'prereq', sourceSection: frame2.sectionId, sourceMethod: frame2.methodTitle, text: cdo.text });
        }
        var es2 = card2.exceptions || [];
        for (var ei9 = 0; ei9 < es2.length; ei9++) {
          var exo = es2[ei9];
          frame2.sectionId = exo.sectionId || null; frame2.methodTitle = exo.method || null;
          add2(card2, {
            knowledgeId: kid2,
            sourceType: exo.kind === 'caution' ? 'caution' : 'troubleshooting',
            sourceSection: frame2.sectionId, sourceMethod: frame2.methodTitle, text: exo.text
          });
        }
      }
      frame2.sectionId = null; frame2.methodTitle = null;

      var secNotes = card2.sectionNotes || [];
      for (var sx = 0; sx < secNotes.length; sx++) {
        var en = secNotes[sx];
        var arrN = (en && en.notes) || [];
        for (var nx = 0; nx < arrN.length; nx++) {
          var val = arrN[nx];
          add2(card2, {
            knowledgeId: kid2, sourceType: 'section_note',
            sourceSection: en.sectionId || null,
            text: typeof val === 'string' ? val : (val && val.text)
          });
        }
      }
      if (!secNotes.length) {
        var rf2 = card2.sectionRefs || [];
        for (var rx = 0; rx < rf2.length; rx++) {
          var rf = rf2[rx];
          var rn2 = rf.notes || [];
          for (var ry = 0; ry < rn2.length; ry++) {
            var vv = rn2[ry];
            add2(card2, {
              knowledgeId: kid2, sourceType: 'section_note',
              sourceSection: rf.sectionId || null,
              text: typeof vv === 'string' ? vv : (vv && vv.text)
            });
          }
        }
      }
    }

    return list;
  }

  function extractConditions(text) {
    var t = str(text), out = [];
    var patterns = [
      { kind: 'if_condition', re: /\bif[^,.;]{3,80}/gi },
      { kind: 'only_requirement', re: /\bonly (?:on|at|through|via|for|if|available|works?)\b[^,.;]{0,50}/gi },
      { kind: 'requirement', re: /\b(?:must|required?|prerequisites?|need to|needs to|have to|should)\b[^,.;]{0,80}/gi }
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m;
      patterns[i].re.lastIndex = 0;
      while ((m = patterns[i].re.exec(t))) {
        pushUniq(out, { kind: patterns[i].kind, text: collapse(m[0]) });
        if (out.length >= 6) break;
      }
    }
    return out;
  }

  /* ========================================================================
   * 6. Step C — scope / evidence matching
   * ====================================================================== */

  /* Card-level subject profile. Used ONLY as a fallback when a sentence does
     not itself name the subject: if the sentence names a *different* venue /
     place / entity, that stays a mismatch; if it names none, the subject of the
     card it came from applies (the sentence and the card share provenance). */
  function cardProfileOf(card) {
    if (!card) return { venues: [], channels: [], places: [], states: [], devices: [], entities: {} };
    var ident = card.identity || {};
    var text = [
      str(ident.title),
      (ident.questions || []).join(' '),
      str(card.answer)
    ].join(' ');
    var topicPrefixes = {};
    var tt = tokenize(text);
    for (var ti = 0; ti < tt.length; ti++) topicPrefixes[prefix4(tt[ti])] = true;
    /* questions are part of the card identity: a card whose questions use the
       user's words is about that topic even if a given step repeats none of
       them */
    var qs2 = (ident.questions || []).join(' ');
    var qt = tokenize(qs2);
    for (var qi = 0; qi < qt.length; qi++) topicPrefixes[prefix4(qt[qi])] = true;
    return {
      venues: venueKeys(text),
      channels: channelKeys(text),
      places: placeKeys(text),
      states: stateKeys(text),
      devices: deviceKeys(text),
      entities: entityKeys(text),
      topicPrefixes: topicPrefixes
    };
  }

  function evidenceMentionsTerm(ev, term) {
    var pref = prefix4(term);
    var toks = tokenize(ev.text);
    for (var i = 0; i < toks.length; i++) {
      if (prefix4(toks[i]) === pref) return true;
    }
    return false;
  }

  function familyKeys(map, famId) {
    return (map && map[famId]) ? map[famId] : [];
  }

  function matchEvidence(scope, ev) {
    /* 1. facet */
    var facetMatched = false;
    if (scope.facet === 'concept') {
      /* generic topical scope: any evidence whose content tokens overlap the
         question clause (structural words excluded) */
      var qtoks = tokenize(scope.clause).filter(function (x) { return !QUESTION_STOP[x] && !STRUCTURAL_WORDS[x] && x.length >= 4; });
      var etoks = tokenize(ev.text);
      for (var qi = 0; qi < qtoks.length; qi++) {
        var qp = prefix4(qtoks[qi]);
        for (var ei = 0; ei < etoks.length; ei++) if (prefix4(etoks[ei]) === qp) { facetMatched = true; break; }
        if (facetMatched) break;
      }
      if (!facetMatched && ev.sourceType === 'answer') facetMatched = true;
    } else {
      facetMatched = ev.supportedScopes.indexOf(scope.facet) !== -1;
    }
    if (!facetMatched) return { ok: false, kind: 'no_fact', weight: 0 };

    /* 1b. topic gate — the sentence (or the card it belongs to) must be about
           the object/action the clause names. Without this, any procedural
           sentence in a card that merely shares a channel word ("wechat")
           would support any procedure scope asked about that channel. */
    if (scope.facet !== 'concept' && scope.topicTokens && scope.topicTokens.length) {
      var evToks = tokenize(ev.text);
      var profTopic = ev._cardProfile && ev._cardProfile.topicPrefixes || {};
      var topicHit = false, sentenceTopicHit = false;
      for (var ti = 0; ti < scope.topicTokens.length; ti++) {
        var tp = prefix4(scope.topicTokens[ti]);
        for (var ej = 0; ej < evToks.length; ej++) {
          if (prefix4(evToks[ej]) === tp) { topicHit = true; sentenceTopicHit = true; break; }
        }
        if (sentenceTopicHit) break;
        if (profTopic[tp]) topicHit = true;
      }
      if (!topicHit) return { ok: false, kind: 'topic_mismatch', weight: 2, detail: scope.topicTokens.join('/') };
      /* The topic gate above may fall back to the card profile. When the
         sentence itself shares no topic word with the ask AND the user named
         an object that does not exist anywhere in the retrieved knowledge,
         the sentence cannot be evidence for that object (e.g. "stamped
         receipt", "gym membership fees" matched only by unrelated card
         sentences). A paraphrased term (ceiling/wallet/lunch) is fine as long
         as the sentence is actually about the asked topic. */
      if (!sentenceTopicHit && scope.unknownTerms && scope.unknownTerms.length) {
        for (var uo = 0; uo < scope.unknownTerms.length; uo++) {
          var up = prefix4(scope.unknownTerms[uo]);
          var isTopic = false;
          for (var tj = 0; tj < scope.topicTokens.length; tj++) {
            if (prefix4(scope.topicTokens[tj]) === up) { isTopic = true; break; }
          }
          /* only the named core object counts; a scene/paraphrase word that
             is not a topic anchor must not veto otherwise topical evidence */
          if (isTopic) return { ok: false, kind: 'asked_object_absent', weight: 3, detail: scope.unknownTerms[uo] };
        }
      }
    }

    /* 2a. unresolved / inferred sourcing is never supporting evidence */
    if (ev.relationshipStatus === 'unresolved' || ev.relationshipStatus === 'inferred') {
      return { ok: false, kind: 'relation_unresolved', weight: 3, detail: ev.sourceCompleteness };
    }

    /* 2a-bis. answer-level evidence from a card with an unresolved source
       relation: the summary sentence cannot be tied to a verified section,
       so it cannot confer coverage on its own. Section evidence that did
       resolve (explicit / verified) is unaffected. */
    if (ev.cardUnresolved && (ev.sourceType === 'answer' || ev.relationshipStatus === 'card_answer' || ev.relationshipStatus === 'none')) {
      return { ok: false, kind: 'relation_unresolved', weight: 3, detail: 'answer-level evidence with unresolved source relation' };
    }

    /* 2b. source text was truncated by the context builder */
    if (ev.sourceCompleteness === 'truncated') {
      return { ok: false, kind: 'source_truncated', weight: 2 };
    }

    /* 2c. the KB itself declares the information is missing */
    if (ev.declaresGap) return { ok: false, kind: 'knowledge_base_declares_gap', weight: 3 };

    /* 3. object / attribute the question names that the evidence never mentions.
          Only the generic `concept` scope has no facet-specific gate of its
          own, so the unknown-term check applies there. Specific facets are
          already guarded by their facet probe, attribute test, topic gate and
          entity/venue/place/channel/state families — applying a literal
          term-absence test to them wrongly rejects correct evidence because a
          user's paraphrase (a verb, a purpose noun) need not appear verbatim. */
    if (scope.facet === 'concept' && scope.unknownTerms && scope.unknownTerms.length) {
      for (var u = 0; u < scope.unknownTerms.length; u++) {
        if (!evidenceMentionsTerm(ev, scope.unknownTerms[u])) {
          return { ok: false, kind: 'asked_object_absent', weight: 3, detail: scope.unknownTerms[u] };
        }
      }
    }

    /* 4. entity families — an explicit entity in the sentence wins; when the
          sentence states none, the card the sentence belongs to supplies it */
    var genericOnly = false;
    var prof = ev._cardProfile || { venues: [], channels: [], places: [], states: [], devices: [], entities: {} };
    for (var f = 0; f < ENTITY_FAMILIES.length; f++) {
      var fam = ENTITY_FAMILIES[f];
      var sk = familyKeys(scope.entities, fam.id);
      var ek = familyKeys(ev.entities, fam.id);
      var profK = familyKeys(prof.entities, fam.id);
      if (!ek.length) {
        ek = profK;
      } else {
        var evHasSpecific = false;
        for (var es = 0; es < ek.length; es++) if (!GENERIC_ENTITY_KEYS[ek[es]]) evHasSpecific = true;
        if (!evHasSpecific && profK.length) {
          var merged = ek.slice();
          for (var pk = 0; pk < profK.length; pk++) pushUniq(merged, profK[pk]);
          ek = merged;
        }
      }
      if (!sk.length || !ek.length) continue;
      if (disjoint(sk, ek)) return { ok: false, kind: 'entity_mismatch', weight: 3, detail: fam.id + ': ' + sk.join('/') + ' vs ' + ek.join('/') };
      var specific = sk.filter(function (k) { return !GENERIC_ENTITY_KEYS[k]; });
      var evSpecific = ek.filter(function (k) { return !GENERIC_ENTITY_KEYS[k]; });
      if (specific.length && !evSpecific.length) {
        /* the question asks about a specific member (consumption password /
           replacement card) and the evidence only says the generic noun */
        return { ok: false, kind: 'entity_mismatch', weight: 2, detail: fam.id + ': specific ' + specific.join('/') + ' not stated in evidence' };
      }
    }

    /* 5. venue (subject / channel that performs the action) */
    if (scope.venues.length) {
      var eVenues = ev.venues.length ? ev.venues : (prof.venues || []);
      if (!eVenues.length) return { ok: false, kind: 'subject_not_stated', weight: 2, detail: 'venue ' + scope.venues.join('/') };
      if (disjoint(scope.venues, eVenues)) return { ok: false, kind: 'venue_mismatch', weight: 3, detail: scope.venues.join('/') + ' vs ' + eVenues.join('/') };
    }

    /* 6. place */
    if (scope.places.length) {
      var ePlaces = ev.places.length ? ev.places : (prof.places || []);
      if (!ePlaces.length) return { ok: false, kind: 'subject_not_stated', weight: 2, detail: 'place ' + scope.places.join('/') };
      if (disjoint(scope.places, ePlaces)) return { ok: false, kind: 'place_mismatch', weight: 3, detail: scope.places.join('/') + ' vs ' + ePlaces.join('/') };
    }

    /* 7. channel — named channel must not contradict a different named channel;
          absence of a channel mention is not a contradiction */
    if (scope.channels.length && ev.channels.length && disjoint(scope.channels, ev.channels)) {
      return { ok: false, kind: 'channel_mismatch', weight: 3, detail: scope.channels.join('/') + ' vs ' + ev.channels.join('/') };
    }

    /* 8. device / platform condition */
    if (scope.devices.length && ev.devices.length && disjoint(scope.devices, ev.devices)) {
      return { ok: false, kind: 'condition_mismatch', weight: 3, detail: scope.devices.join('/') + ' vs ' + ev.devices.join('/') };
    }

    /* 9. user state */
    if (scope.states.length && ev.states.length && disjoint(scope.states, ev.states)) {
      return { ok: false, kind: 'state_mismatch', weight: 3, detail: scope.states.join('/') + ' vs ' + ev.states.join('/') };
    }

    /* 10. attribute the scope asks for */
    var needAttr = scope.facet !== 'concept' && ATTRIBUTE_TESTS[scope.facet];
    var hasAttr = !needAttr || !!(ev.attributeFlags && ev.attributeFlags[scope.facet]);
    if (!hasAttr) {
      return { ok: true, direct: false, kind: 'attribute_missing', weight: 1, genericEntity: genericOnly };
    }
    return { ok: true, direct: true, kind: 'matched', weight: 2, genericEntity: genericOnly };
  }

  /* --- conflict detection (conservative: only values the text states) --- */
  /* content-token overlap between a clause and a sentence (prefix-4 stems,
     stop and structural words excluded). Used to decide whether a "the guide
     does not specify X" sentence is about what was asked. */
  function clauseOverlap(clause, text) {
    var qt = tokenize(clause).filter(function (x) { return !QUESTION_STOP[x] && !STRUCTURAL_WORDS[x] && x.length >= 4; });
    var et = tokenize(text);
    var hits = [];
    for (var i = 0; i < qt.length; i++) {
      var p = prefix4(qt[i]);
      for (var j = 0; j < et.length; j++) {
        if (!QUESTION_STOP[et[j]] && prefix4(et[j]) === p) { pushUniq(hits, qt[i]); break; }
      }
    }
    return hits;
  }

  function conflictSignature(ev, facet) {
    if (facet === 'hours') {
      var times = ev.text.match(/\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b/gi);
      if (!times || !times.length) return null;
      return times.map(function (x) { return x.toLowerCase().replace(/\s+/g, ''); }).sort().join(',');
    }
    if (facet === 'fee' || facet === 'balance' || facet === 'limit') {
      var amounts = ev.text.match(/\b(?:RMB|CNY)\s*\d+(?:\.\d+)?|[\u00a5\uffe5]\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:yuan|\u5143)\b|\bfree\b/gi);
      if (!amounts || !amounts.length) return null;
      /* normalise notation so "RMB 20", "¥20" and "20 yuan" are the same value */
      return amounts.map(function (x) {
        var lx = x.toLowerCase().replace(/\s+/g, '');
        if (lx === 'free') return '0';
        var num = lx.replace(/[^0-9.]/g, '');
        return num || lx;
      }).sort().join(',');
    }
    if (facet === 'status') {
      var neg = /\b(?:not available|not supported|cannot|can not|out of service|under maintenance|unavailable|disabled|blocked|frozen|deactivated)\b/i.test(ev.text);
      var pos = /\b(?:available|supported|works?|working|possible|in service|operational)\b/i.test(ev.text);
      if (neg && pos) return null;
      if (neg) return 'no';
      if (pos) return 'yes';
      return null;
    }
    return null;
  }

  function conflictGroupKey(scope, ev, facet) {
    var entParts = [];
    for (var f = 0; f < ENTITY_FAMILIES.length; f++) {
      var kid = ENTITY_FAMILIES[f].id;
      entParts.push(kid + '=' + sortedJoin(familyKeys(ev.entities, kid)));
    }
    /* qualifiers keep "the first card is free" apart from "the replacement
       fee is RMB 20": they are different propositions even when both carry the
       fee facet and the same card noun */
    var quals = [];
    var qre = /\b(first|replacement|new|lost|damaged|deposit|initial|per day|per period)\b/gi;
    var m;
    /* qualifiers are read from the clause that actually carries the value, so a
       sentence that contrasts two cases ("the first card is free; replacement
       cards are not") does not merge the first-card fact into the replacement
       fee group */
    var literalRe = /\b(?:RMB|CNY)\b|[\u00a5\uffe5]\s*\d|\b\d+(?:\.\d+)?\s*(?:yuan|\u5143|day|days|hour|hours|minute|minutes)\b|\bfree\b|\b\d{1,2}:\d{2}\b|\b\d{1,2}\s*(?:am|pm)\b/i;
    var parts = str(ev.text).split(/[;\n]|\.(?=\s|$)/);
    var pickedParts = [];
    for (var pi = 0; pi < parts.length; pi++) if (literalRe.test(parts[pi])) pickedParts.push(parts[pi]);
    var qualText = pickedParts.length ? pickedParts.join(' ') : str(ev.text);
    while ((m = qre.exec(qualText))) pushUniq(quals, m[1].toLowerCase());
    return facet + '|' + entParts.join(';') + '|V' + sortedJoin(ev.venues) + '|P' + sortedJoin(ev.places) + '|Q' + quals.sort().join('+');
  }

  /* ========================================================================
   * 7. coverage evaluation
   * ====================================================================== */

  function emptyCoverage(reason) {
    return {
      scopeId: null, facet: null, status: 'uncovered',
      reasons: [reason], evidenceIds: [], conflictingEvidenceIds: [],
      insufficientEvidenceIds: [], detail: null
    };
  }

  function evaluate(inInput, secondOptions) {
    var input = inInput || {};
    var options = {};
    var src = secondOptions || input.options || {};
    for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k)) options[k] = src[k];

    var question = collapse(input.question || (input.decision && input.decision.query && input.decision.query.original) || '');
    var decision = input.decision || null;
    var context = input.context || null;

    /* ---- input guards ---- */
    var result = {
      version: VERSION,
      status: 'ok',
      question: question,
      requestedScopes: [],
      materializedScopes: [],
      missingRequestedScopes: [],
      scopes: [],
      scopeCoverage: [],
      supportingEvidence: [],
      insufficientEvidence: [],
      conflictingEvidence: [],
      unresolvedEvidence: [],
      overallCoverage: null,
      domainRelevance: null,
      diagnostics: {}
    };

    if (!question) { result.status = 'invalid_input'; result.diagnostics.message = 'question is required'; return result; }
    if (!context || !Array.isArray(context.cards)) { result.status = 'no_context'; result.diagnostics.message = 'A4.1 context with cards[] is required'; return result; }

    var requested = [];
    if (Array.isArray(input.requestedScopes) && input.requestedScopes.length) requested = input.requestedScopes.slice();
    else if (decision && decision.coverage && Array.isArray(decision.coverage.requestedScopes)) requested = decision.coverage.requestedScopes.slice();
    if (!requested.length) { result.status = 'invalid_input'; result.diagnostics.message = 'requestedScopes (or decision.coverage.requestedScopes) is required'; return result; }
    result.requestedScopes = requested.slice();

    var selected = [];
    if (Array.isArray(input.knowledgeIds)) selected = input.knowledgeIds.slice();
    else if (decision && Array.isArray(decision.selectedKnowledgeIds)) selected = decision.selectedKnowledgeIds.slice();

    var ctxCards = context.cards || [];
    var ctxById = {};
    for (var i = 0; i < ctxCards.length; i++) if (ctxCards[i] && ctxCards[i].knowledgeId) ctxById[ctxCards[i].knowledgeId] = ctxCards[i];

    /* texts for the vocabulary used by unknown-term detection */
    var ctxTexts = [];
    for (var ci = 0; ci < ctxCards.length; ci++) {
      var cc = ctxCards[ci];
      ctxTexts.push(str(cc.answer));
      var refs = cc.sectionRefs || [];
      for (var ri = 0; ri < refs.length; ri++) {
        ctxTexts.push(str(refs[ri].title));
        ctxTexts.push((refs[ri].methodTitles || []).join(' '));
        ctxTexts.push((refs[ri].notes || []).join(' '));
      }
      var secs = cc.sections || [];
      for (var si = 0; si < secs.length; si++) {
        var mts = secs[si].methods || [];
        for (var mi = 0; mi < mts.length; mi++) {
          var m = mts[mi];
          ctxTexts.push(str(m.title));
          ctxTexts.push((m.intro || []).join(' '));
          ctxTexts.push((m.prereqs || []).join(' '));
          ctxTexts.push((m.result || []).join(' '));
          ctxTexts.push((m.troubleshooting || []).join(' '));
          ctxTexts.push((m.cautions || []).join(' '));
          ctxTexts.push((m.notes || []).map(function (n) { return typeof n === 'string' ? n : (n && n.text); }).join(' '));
          var sts = m.steps || [];
          for (var sti = 0; sti < sts.length; sti++) ctxTexts.push(str(sts[sti].text));
        }
      }
      var sns = cc.sectionNotes || [];
      for (var snj = 0; snj < sns.length; snj++) ctxTexts.push((sns[snj].notes || []).join(' '));
    }
    var vocab = contextPrefixVocabulary(ctxTexts);

    /* ---- Step A ---- */
    var hintBasis = (decision && decision.diagnostics && Array.isArray(decision.diagnostics.scopeBasis))
      ? decision.diagnostics.scopeBasis : null;
    var scopeInfo = buildScopes(question, requested, vocab, hintBasis);
    /* record sequence before sort for stable reuse */
    var scopes = scopeInfo.scopes;
    result.materializedScopes = scopeInfo.materializedFacets.slice();
    result.missingRequestedScopes = scopeInfo.missingRequestedScopes.slice();

    result.scopes = scopes.map(function (s) {
      return {
        scopeId: s.scopeId, facet: s.facet, clause: s.clause,
        clauseIndex: s.clauseIndex, spanSource: s.spanSource,
        materialized: s.materialized !== false,
        materialization: s.materialization || s.spanSource,
        venues: s.venues.slice(), channels: s.channels.slice(), places: s.places.slice(),
        states: s.states.slice(), devices: s.devices.slice(),
        entities: JSON.parse(JSON.stringify(s.entities)),
        topicTokens: s.topicTokens ? s.topicTokens.slice() : [],
        unknownTerms: s.unknownTerms.slice(),
        personalState: !!s.personalValue
      };
    });

    /* ---- Step B ---- */
    var evidence = extractEvidence(context, options);
    var profiles = {};
    for (var pc = 0; pc < ctxCards.length; pc++) {
      if (ctxCards[pc] && ctxCards[pc].knowledgeId) profiles[ctxCards[pc].knowledgeId] = cardProfileOf(ctxCards[pc]);
    }
    for (var pe = 0; pe < evidence.length; pe++) {
      evidence[pe]._cardProfile = profiles[evidence[pe].knowledgeId] || cardProfileOf(null);
    }

    /* ---- card presence diagnostics ---- */
    var cardsMissing = [], cardsDropped = [], compactCards = [], truncatedCards = [], unresolvedCards = [];
    var droppedSet = {};
    var droppedArr = (context && context.droppedByBudget) || [];
    for (var di = 0; di < droppedArr.length; di++) if (droppedArr[di] && droppedArr[di].knowledgeId) droppedSet[droppedArr[di].knowledgeId] = true;
    for (var sk = 0; sk < selected.length; sk++) {
      var sid = selected[sk];
      var card = ctxById[sid];
      if (!card) {
        if (droppedSet[sid]) cardsDropped.push(sid); else cardsMissing.push(sid);
        continue;
      }
      if (card.contentLevel === 'compact' || (card.contentCompleteness && card.contentCompleteness.isCompressed)) compactCards.push(sid);
      if (card.truncations && card.truncations.length) truncatedCards.push(sid);
      var gaps = card.dataGaps || [];
      for (var gi = 0; gi < gaps.length; gi++) {
        if (/not_found|unresolved|missing/i.test(str(gaps[gi]))) { pushUniq(unresolvedCards, sid); break; }
      }
    }

    /* evidence to consider = selected cards by default; includeAllContextCards
       lets a caller evaluate what the whole context supports (used for tests
       and for the "is a second card needed" diagnostic) */
    var includeAll = options.includeAllContextCards === true;
    var scopeEvidence = evidence.filter(function (ev) {
      if (includeAll) return true;
      return selected.indexOf(ev.knowledgeId) !== -1;
    });
    var evidenceByCard = {};
    for (var eb = 0; eb < evidence.length; eb++) {
      var eid = evidence[eb].knowledgeId;
      if (!evidenceByCard[eid]) evidenceByCard[eid] = [];
      evidenceByCard[eid].push(evidence[eb]);
    }

    /* ---- Step C ---- */
    var supporting = [], hasSupportIds = [], hasSupportMap = {};
    var insufficient = [];
    var conflicts = [];
    var coverageOut = [];

    for (var sc = 0; sc < scopes.length; sc++) {
      var scope = scopes[sc];
      var eligible = [], rejected = [];
      for (var evi = 0; evi < scopeEvidence.length; evi++) {
        var ev = scopeEvidence[evi];
        var m = matchEvidence(scope, ev);
        if (m.ok) eligible.push({ ev: ev, m: m });
        else if (m.kind !== 'no_fact') rejected.push({ ev: ev, m: m });
      }

      /* A live personal account value is not something a static guide can
         contain. Conceptual or procedural facts about the balance are kept as
         insufficient evidence instead of being treated as an answer. */
      if (scope.personalValue) {
        for (var pvi = 0; pvi < eligible.length; pvi++) {
          rejected.push({ ev: eligible[pvi].ev, m: { ok: false, kind: 'personal_state_unavailable', weight: 1, direct: false, detail: 'the guide holds no live personal account state' } });
        }
        eligible = [];
      }

      /* An unmaterialised scope (a specific requested facet that no ask
         clause bound to) can never be marked covered: a whole-question
         fallback cannot stand in for a specific attribute/sub-question. */
      if (scope.materialized === false) {
        for (var umi = 0; umi < eligible.length; umi++) {
          rejected.push({ ev: eligible[umi].ev, m: { ok: false, kind: 'scope_not_materialized', weight: 3, direct: false, detail: 'requested facet was not bound to any question clause' } });
        }
        eligible = [];
      }

      /* dedupe rejected: keep best (highest weight) per evidence */
      var rejectedByEv = {};
      for (var rj = 0; rj < rejected.length; rj++) {
        var re = rejected[rj];
        var prev = rejectedByEv[re.ev.evidenceId];
        if (!prev || re.m.weight > prev.m.weight) rejectedByEv[re.ev.evidenceId] = re;
      }

      var coverage = {
        scopeId: scope.scopeId,
        facet: scope.facet,
        materialized: scope.materialized !== false,
        status: 'uncovered',
        reasons: [],
        evidenceIds: [],
        conflictingEvidenceIds: [],
        insufficientEvidenceIds: [],
        attributeMissing: false,
        detail: null
      };

      /* KB gap sentences are not positive coverage; they explain the gap.
         For a factual facet, any gap sentence that carries the facet counts.
         For the generic `concept` scope the gap sentence must also share a
         content word with the question clause (otherwise every card with an
         unrelated caveat would downgrade it). */
      var gapHit = null, gapRelevant = [];
      for (var rb in rejectedByEv) {
        if (!Object.prototype.hasOwnProperty.call(rejectedByEv, rb)) continue;
        var item = rejectedByEv[rb];
        if (item.m.kind !== 'knowledge_base_declares_gap') continue;
        if (!gapHit) gapHit = item.ev;
        if (scope.facet === 'concept') {
          if (clauseOverlap(scope.clause, item.ev.text).length) gapRelevant.push(item.ev);
        } else {
          gapRelevant.push(item.ev);
        }
      }

      if (eligible.length && gapRelevant.length) {
        /* part of the ask is answerable and part is explicitly not in the guide */
        coverage.status = 'partially_covered';
        coverage.reasons.push('knowledge_base_declares_gap');
        coverage.detail = gapRelevant[0].text;
        coverage.evidenceIds = eligible.map(function (x) { return x.ev.evidenceId; });
        for (var gr = 0; gr < gapRelevant.length; gr++) pushUniq(coverage.insufficientEvidenceIds, gapRelevant[gr].evidenceId);
      } else if (eligible.length) {
        /* conflicts */
        var groups = {};
        for (var e2 = 0; e2 < eligible.length; e2++) {
          var pair = eligible[e2];
          var sig = conflictSignature(pair.ev, scope.facet);
          if (sig === null) continue;
          var gk = conflictGroupKey(scope, pair.ev, scope.facet);
          if (!groups[gk]) groups[gk] = [];
          groups[gk].push({ evidenceId: pair.ev.evidenceId, value: sig, text: pair.ev.text });
        }
        var conflictFound = null;
        for (var gkey in groups) {
          if (!Object.prototype.hasOwnProperty.call(groups, gkey)) continue;
          var members = groups[gkey], vals = {};
          for (var mv = 0; mv < members.length; mv++) vals[members[mv].value] = true;
          if (Object.keys(vals).length > 1) {
            conflictFound = { scopeId: scope.scopeId, facet: scope.facet, group: gkey, values: members };
            break;
          }
        }

        var directIds = [], partialIds = [];
        for (var e3 = 0; e3 < eligible.length; e3++) {
          (eligible[e3].m.direct ? directIds : partialIds).push(eligible[e3].ev.evidenceId);
        }

        if (conflictFound) {
          coverage.status = 'conflicting';
          coverage.reasons.push('conflicting_values');
          for (var cf = 0; cf < conflictFound.values.length; cf++) pushUniq(coverage.conflictingEvidenceIds, conflictFound.values[cf].evidenceId);
          coverage.evidenceIds = eligible.map(function (x) { return x.ev.evidenceId; });
          conflicts.push(conflictFound);
        } else if (directIds.length) {
          coverage.status = 'covered';
          coverage.reasons.push('direct_evidence');
          coverage.evidenceIds = eligible.map(function (x) { return x.ev.evidenceId; });
        } else {
          coverage.status = 'partially_covered';
          coverage.reasons.push('attribute_missing');
          coverage.attributeMissing = true;
          coverage.evidenceIds = eligible.map(function (x) { return x.ev.evidenceId; });
          coverage.detail = 'evidence supports the facet but lacks the requested attribute (' + scope.facet + ')';
        }
      } else {
        /* uncovered — pick the most informative reason code */
        if (!selected.length) {
          coverage.reasons.push('no_cards_retrieved');
        } else if (gapHit) {
          coverage.reasons.push('knowledge_base_declares_gap');
          coverage.detail = gapHit.text;
          pushUniq(coverage.insufficientEvidenceIds, gapHit.evidenceId);
        } else {
          var reasonsSeen = {};
          for (var rk in rejectedByEv) {
            if (!Object.prototype.hasOwnProperty.call(rejectedByEv, rk)) continue;
            var it = rejectedByEv[rk];
            reasonsSeen[it.m.kind] = (reasonsSeen[it.m.kind] || 0) + 1;
            pushUniq(coverage.insufficientEvidenceIds, it.ev.evidenceId);
          }
          var order = ['personal_state_unavailable', 'scope_not_materialized', 'asked_object_absent', 'relation_unresolved', 'source_truncated', 'topic_mismatch',
            'state_mismatch', 'condition_mismatch', 'venue_mismatch',
            'place_mismatch', 'entity_mismatch', 'channel_mismatch', 'subject_not_stated', 'attribute_missing'];
          var picked = null;
          for (var oi = 0; oi < order.length; oi++) if (reasonsSeen[order[oi]]) { picked = order[oi]; break; }
          if (picked) coverage.reasons.push(picked);

          /* distinguish: selected card not in context, dropped, omitted, or no fact */
          var inCtxMissing = selected.filter(function (id) { return !ctxById[id]; });
          var anyCtxCard = selected.some(function (id) { return !!ctxById[id]; });
          if (!anyCtxCard && cardsDropped.length) coverage.reasons.push('dropped_by_budget');
          else if (!anyCtxCard && cardsMissing.length) coverage.reasons.push('card_not_in_context');

          if (!picked) {
            var anyCompact = compactCards.length > 0;
            if (anyCompact) coverage.reasons.push('source_omitted_by_compact');
            else if (truncatedCards.length) coverage.reasons.push('source_truncated');
            else coverage.reasons.push('no_fact_for_scope');
          }
          /* compact omission still applies when nothing matched and the only
             cards are compact: make the distinction visible */
          if (compactCards.length && !eligible.length) {
            pushUniq(coverage.reasons, 'source_omitted_by_compact');
          }
          /* unresolved source relation is recorded when evidence came from a
             section with no verified body */
          if (picked !== 'no_fact_for_scope' && unresolvedCards.length) {
            var hadUnresolvedEv = rejected.length && rejected.some(function (x) { return x.ev.relationshipStatus === 'unresolved'; });
            if (hadUnresolvedEv) coverage.reasons.push('relation_unresolved');
          }
        }
        if (!coverage.reasons.length) coverage.reasons.push('no_fact_for_scope');
      }

      /* collect evidence records for this scope */
      for (var se = 0; se < eligible.length; se++) {
        var evObj = eligible[se].ev;
        var bucket = { scopeId: scope.scopeId, facet: scope.facet, evidence: evObj };
        var key = evObj.evidenceId + '|' + scope.scopeId;
        if (!hasSupportMap[key]) {
          hasSupportMap[key] = true;
          supporting.push({
            scopeId: scope.scopeId,
            facet: scope.facet,
            evidenceId: evObj.evidenceId,
            knowledgeId: evObj.knowledgeId,
            sourceType: evObj.sourceType,
            sourceSection: evObj.sourceSection,
            sourceMethod: evObj.sourceMethod,
            sourceStep: evObj.sourceStep,
            text: evObj.text,
            supportedScopes: evObj.supportedScopes.slice(),
            relationshipStatus: evObj.relationshipStatus,
            sourceCompleteness: evObj.sourceCompleteness,
            direct: eligible[se].m.direct
          });
          pushUniq(hasSupportIds, evObj.evidenceId);
        }
      }
      for (var rk2 in rejectedByEv) {
        if (!Object.prototype.hasOwnProperty.call(rejectedByEv, rk2)) continue;
        var rIt = rejectedByEv[rk2];
        insufficient.push({
          scopeId: scope.scopeId,
          facet: scope.facet,
          evidenceId: rIt.ev.evidenceId,
          knowledgeId: rIt.ev.knowledgeId,
          sourceType: rIt.ev.sourceType,
          sourceSection: rIt.ev.sourceSection,
          sourceMethod: rIt.ev.sourceMethod,
          sourceStep: rIt.ev.sourceStep,
          text: rIt.ev.text,
          reason: rIt.m.kind,
          detail: rIt.m.detail || null
        });
      }

      coverageOut.push(coverage);
    }

    /* ---- D10: scopes that the selected cards do not cover but another card
       in the context would. Reported as a diagnostic; coverage stays "what the
       selected evidence supports". ---- */
    var additionalNeeded = [];
    if (!includeAll && selected.length) {
      for (var an = 0; an < coverageOut.length; an++) {
        var cov = coverageOut[an];
        if (cov.status === 'covered') continue;
        var scObj = null;
        for (var sn = 0; sn < scopes.length; sn++) if (scopes[sn].scopeId === cov.scopeId) { scObj = scopes[sn]; break; }
        if (!scObj) continue;
        if (scObj.personalValue) continue;
        var candidatesForScope = [];
        for (var ck in evidenceByCard) {
          if (!Object.prototype.hasOwnProperty.call(evidenceByCard, ck)) continue;
          if (selected.indexOf(ck) !== -1) continue;
          var candEvs = evidenceByCard[ck], okIds = [];
          for (var ce = 0; ce < candEvs.length; ce++) {
            var cm = matchEvidence(scObj, candEvs[ce]);
            if (cm.ok && cm.direct) okIds.push(candEvs[ce].evidenceId);
          }
          if (okIds.length) candidatesForScope.push({ knowledgeId: ck, evidenceIds: okIds });
        }
        if (candidatesForScope.length) {
          candidatesForScope.sort(function (x, y) {
            if (y.evidenceIds.length !== x.evidenceIds.length) return y.evidenceIds.length - x.evidenceIds.length;
            return x.knowledgeId < y.knowledgeId ? -1 : 1;
          });
          var best = candidatesForScope.slice(0, 3);
          for (var bd = 0; bd < best.length; bd++) {
            pushUniq(cov.supplementedBy || (cov.supplementedBy = []), best[bd].knowledgeId);
          }
          additionalNeeded.push({ scopeId: cov.scopeId, facet: cov.facet, knowledgeIds: best.map(function (z) { return z.knowledgeId; }), evidenceCounts: best.map(function (z) { return z.evidenceIds.length; }) });
        }
      }
    }

    /* ---- unresolvedEvidence: evidence carrying unresolved / truncated sourcing ---- */
    var unresolvedEvidence = [];
    for (var ue = 0; ue < evidence.length; ue++) {
      var e = evidence[ue];
      if (!selected.length || selected.indexOf(e.knowledgeId) !== -1) {
        if (e.relationshipStatus === 'unresolved' || e.relationshipStatus === 'inferred' ||
            e.sourceCompleteness === 'truncated' || e.relationshipStatus === 'none') {
          unresolvedEvidence.push({
            evidenceId: e.evidenceId, knowledgeId: e.knowledgeId, sourceType: e.sourceType,
            sourceSection: e.sourceSection, sourceMethod: e.sourceMethod, sourceStep: e.sourceStep,
            text: e.text,
            relationshipStatus: e.relationshipStatus,
            sourceCompleteness: e.sourceCompleteness
          });
        }
      }
    }

    /* ---- overall coverage ---- */
    var cnt = { covered: 0, partially_covered: 0, uncovered: 0, conflicting: 0 };
    for (var oc = 0; oc < coverageOut.length; oc++) cnt[coverageOut[oc].status]++;
    var total = coverageOut.length;
    var coverageLevel = 'none';
    if (total && cnt.covered === total) coverageLevel = 'complete';
    else if (cnt.covered + cnt.partially_covered + cnt.conflicting > 0) coverageLevel = 'partial';

    result.scopeCoverage = coverageOut;
    result.supportingEvidence = supporting;
    result.insufficientEvidence = insufficient;
    result.conflictingEvidence = conflicts;
    result.unresolvedEvidence = unresolvedEvidence;
    result.overallCoverage = {
      totalScopes: total,
      covered: cnt.covered,
      partiallyCovered: cnt.partially_covered,
      uncovered: cnt.uncovered,
      conflicting: cnt.conflicting,
      coverageLevel: coverageLevel,
      anyUncovered: cnt.uncovered > 0,
      allCovered: total > 0 && cnt.covered === total
    };

    /* ---- diagnostics ---- */
    var bySource = {};
    for (var bs = 0; bs < evidence.length; bs++) bySource[evidence[bs].sourceType] = (bySource[evidence[bs].sourceType] || 0) + 1;
    var insuffByReason = {};
    for (var ir = 0; ir < insufficient.length; ir++) insuffByReason[insufficient[ir].reason] = (insuffByReason[insufficient[ir].reason] || 0) + 1;

    result.diagnostics = {
      cardsRequested: selected.length,
      cardsInContext: selected.filter(function (id) { return !!ctxById[id]; }).length,
      cardsMissing: cardsMissing,
      cardsDroppedByBudget: cardsDropped,
      compactCards: compactCards,
      truncatedCards: truncatedCards,
      unresolvedSourceCards: unresolvedCards,
      omittedByCompact: compactCards.map(function (id) {
        var c = ctxById[id], miss = (c && c.contentCompleteness && c.contentCompleteness.missingContent) || [];
        return { knowledgeId: id, missingContent: miss };
      }),
      evidenceExtracted: evidence.length,
      evidenceBySource: bySource,
      clauses: scopeInfo.clauses,
      scopesFromClauses: scopes.filter(function (x) { return x.spanSource === 'clause'; }).length,
      scopesFromEllipsis: scopes.filter(function (x) { return x.spanSource === 'ellipsis'; }).length,
      scopesFromRouterClauses: scopes.filter(function (x) { return x.spanSource === 'router_clause'; }).length,
      scopesPersonalState: scopes.filter(function (x) { return x.spanSource === 'personal_state_clause'; }).length,
      scopesFallbackWholeQuestion: scopeInfo.fallbackFacets,
      materializedScopes: result.materializedScopes.slice(),
      missingRequestedScopes: result.missingRequestedScopes.slice(),
      unmaterializedScopeIds: scopes.filter(function (x) { return x.materialized === false; }).map(function (x) { return x.scopeId; }),
      excludedMetaFacets: scopeInfo.excludedMeta,
      unattributedClauses: scopeInfo.unattributedClauses || [],
      insufficientByReason: insuffByReason,
      conflictsFound: conflicts.length,
      additionalCardsNeeded: additionalNeeded,
      selectedIds: selected.slice()
    };

    /* decision alignment: informational only, never a decision */
    result.diagnostics.decisionAlignment = alignWithDecision(decision, result);

    /* domain relevance: computed independently and kept beside, not merged */
    result.domainRelevance = domainRelevance({ question: question, decision: decision, context: context }, options);

    return result;
  }

  function alignWithDecision(decision, evalResult) {
    if (!decision || typeof decision.decision !== 'string') return null;
    var ov = evalResult.overallCoverage;
    var verdict = ov.conflicting > 0 ? 'conflicting'
      : ov.allCovered ? 'covered'
      : (ov.covered + ov.partiallyCovered > 0 ? 'partial' : 'uncovered');
    var domainOut = evalResult.domainRelevance && evalResult.domainRelevance.domain === 'out_of_domain';
    var aligned = null;
    if (decision.decision === 'answer') aligned = (verdict === 'covered') && !domainOut;
    else if (decision.decision === 'partial') aligned = (verdict === 'partial' || verdict === 'uncovered' || verdict === 'conflicting');
    else if (decision.decision === 'abstain') aligned = (verdict === 'uncovered') || domainOut;
    return {
      decision: decision.decision,
      coverageVerdict: verdict,
      domain: domainOut ? 'out_of_domain' : null,
      aligned: aligned,
      note: aligned === null ? 'clarify is not a coverage verdict' : (aligned ? 'consistent' : 'decision and coverage disagree')
    };
  }

  /* ========================================================================
   * 8. domain relevance — separate from evidence sufficiency
   *
   * Never a single cosine threshold. Basis: (a) explicit campus-card anchors,
   * (b) weaker domain vocabulary count, (c) terms the question uses that the
   * retrieved context never mentions, (d) optional semantic top1 as one
   * signal among several.
   * ====================================================================== */
  var DOMAIN_ANCHORS = [
    /\bcampus card\b/i, /\bstudent card\b/i, /\byikatong\b/i, /\btongji\b/i,
    /\bconsumption password\b/i, /\b(?:query|inquiry) password\b/i,
    /\bnfc\b/i, /\bvirtual (?:campus )?card\b/i,
    /\b(?:recharge|top ?up|recharge) (?:my |the |your )?(?:campus )?card\b/i,
    /\bcard (?:balance|recharge|top ?up|replacement|loss|loss report)\b/i,
    /\breport (?:my |the )?(?:card )?(?:lost|loss)\b/i,
    /\bdorm(?:itory)?\b/i, /\belectricity\b/i,
    /\bservice desk\b/i, /\bself[- ]?service kiosk\b/i, /\bkiosk\b/i,
    /\b(?:campus )?card service\b/i, /\baccount closure\b/i, /\bclose (?:my |the )?account\b/i,
    /\baccount (?:be )?closed\b/i, /\bclosing (?:my |the )?account\b/i,
    /\bspending (?:limit|cap)\b/i, /\btransaction (?:history|record)\b/i,
    /\b(?:lend|borrow|share)\b[^.]{0,24}\bcard\b/i, /\bcard\b[^.]{0,24}\b(?:lend|borrow|share)\b/i,
    /\b(?:replac\w*|new|another) (?:campus |student )?card\b/i,
    /\b(?:blocked|frozen|lost|found)\b[^.]{0,24}\bcard\b/i,
    /\bcard\b[^.]{0,24}\b(?:blocked|frozen|lost|found)\b/i,
    /\b(?:change|reset|forgot|forget|modify)\b[^.]{0,20}\bpassword\b/i,
    /\b(?:view|see|check|search|save)\b[^.]{0,24}\btransactions?\b/i,
    /\b(?:dispute|incorrect charge|wrong charge)\b/i,
    /\bspending (?:summary|for|history)\b/i
  ];
  var DOMAIN_WEAK = [
    /\bcampus\b/i, /\bcard\b/i, /\bpassword\b/i, /\brecharge\b/i, /\bbalance\b/i,
    /\bportal\b/i, /\bwechat\b/i, /\balipay\b/i, /\bmini ?program\b/i,
    /\breplacement\b/i, /\brefund\b/i, /\bdeposit\b/i, /\bfee\b/i,
    /\bvalidity\b/i, /\bexpire\b/i, /\blost\b/i, /\bdamaged\b/i, /\bbalance\b/i,
    /\baccount\b/i, /\btransaction\b/i, /\bguide\b/i, /\b(?:exchange|visiting|international) students?\b/i,
    /\bhotline\b/i, /\btop ?up\b/i, /\breceipt\b/i, /\bpassword\b/i,
    /\b(?:charge|dispute|spending|iphone|android|phone|machine|shower|month)\b/i
  ];
  var OUT_OF_DOMAIN_TERMS = [
    /\bwifi\b/i, /\bhospital\b/i, /\bflight\b/i, /\btrain ticket\b/i,
    /\brestaurant\b/i, /\bhotel\b/i, /\blibrary card\b/i, /\bvisa\b/i,
    /\bexam(?:s|ination)?\b/i, /\bcourse\b/i, /\btranscript\b/i, /\bloan\b/i
  ];

  function domainRelevance(inInput, secondOptions) {
    var input = inInput || {};
    var question = collapse(input.question || (input.decision && input.decision.query && input.decision.query.original) || '');
    var context = input.context || null;
    var decision = input.decision || null;

    var out = {
      domain: 'unknown',
      basis: '',
      signals: {
        anchors: [],
        weakTerms: [],
        unknownTerms: [],
        semanticTop1: null,
        contextCards: context && context.cards ? context.cards.length : 0
      }
    };
    if (!question) { out.domain = 'out_of_domain'; out.basis = 'empty question'; return out; }

    for (var i = 0; i < DOMAIN_ANCHORS.length; i++) {
      if (DOMAIN_ANCHORS[i].test(question)) pushUniq(out.signals.anchors, String(DOMAIN_ANCHORS[i]));
    }
    for (var j = 0; j < DOMAIN_WEAK.length; j++) {
      if (DOMAIN_WEAK[j].test(question)) pushUniq(out.signals.weakTerms, String(DOMAIN_WEAK[j]));
    }

    /* unknown terms relative to the retrieved context (if any) */
    if (context && Array.isArray(context.cards) && context.cards.length) {
      var texts = [];
      for (var c = 0; c < context.cards.length; c++) {
        var card = context.cards[c];
        texts.push(str(card.answer));
        var refs = card.sectionRefs || [];
        for (var r = 0; r < refs.length; r++) texts.push(str(refs[r].title) + ' ' + (refs[r].methodTitles || []).join(' '));
        var secs = card.sections || [];
        for (var s = 0; s < secs.length; s++) {
          var ms = secs[s].methods || [];
          for (var m = 0; m < ms.length; m++) {
            texts.push(str(ms[m].title) + ' ' + (ms[m].intro || []).join(' ') + ' ' + (ms[m].result || []).join(' '));
            var stp = ms[m].steps || [];
            for (var t = 0; t < stp.length; t++) texts.push(str(stp[t].text));
          }
        }
      }
      var vocab = contextPrefixVocabulary(texts);
      out.signals.unknownTerms = unknownTermsOf(question, vocab);
    } else {
      /* without a context we cannot speak about coverage; only lexicon signals */
      out.signals.unknownTerms = unknownTermsOf(question, {});
    }

    /* optional single signal from the decision channel (never the sole basis) */
    if (decision && decision.evidence && decision.evidence.supporting && decision.evidence.supporting.length) {
      var top = null;
      for (var e = 0; e < decision.evidence.supporting.length; e++) {
        var sem = decision.evidence.supporting[e].semantic;
        if (sem && typeof sem.rawScore === 'number' && (top === null || sem.rawScore > top)) top = sem.rawScore;
      }
      out.signals.semanticTop1 = top;
    }

    var outTerms = [];
    for (var ot = 0; ot < OUT_OF_DOMAIN_TERMS.length; ot++) {
      if (OUT_OF_DOMAIN_TERMS[ot].test(question)) pushUniq(outTerms, String(OUT_OF_DOMAIN_TERMS[ot]));
    }
    out.signals.outOfDomainTerms = outTerms;

    var a = out.signals.anchors.length;
    var w = out.signals.weakTerms.length;
    var u = out.signals.unknownTerms.length;

    if (outTerms.length) {
      out.domain = 'out_of_domain';
      out.basis = 'question names an object outside the campus-card domain (' + outTerms.join(', ') + ')';
      return out;
    }
    if (a >= 1) {
      out.domain = 'in_domain';
      out.basis = 'explicit campus-card anchor present';
    } else if (w >= 2 && u === 0) {
      out.domain = 'in_domain';
      out.basis = 'two or more domain terms and no unknown object';
    } else if (w >= 2) {
      out.domain = 'borderline';
      out.basis = 'two or more domain terms, plus terms not present in the retrieved context (' + out.signals.unknownTerms.join(', ') + ')';
    } else if (w >= 1) {
      out.domain = 'borderline';
      out.basis = 'single weak domain term';
    } else if (u >= 1) {
      out.domain = 'out_of_domain';
      out.basis = 'no domain term; question objects not present in the knowledge base (' + out.signals.unknownTerms.join(', ') + ')';
    } else {
      out.domain = 'out_of_domain';
      out.basis = 'no campus-card anchor or vocabulary';
    }
    return out;
  }

  /* ========================================================================
   * 9. export
   * ====================================================================== */
  var api = {
    version: VERSION,
    evaluate: evaluate,
    domainRelevance: domainRelevance,
    debug: {
      splitClauses: splitClauses,
      splitSentences: splitSentences,
      venueKeys: venueKeys,
      channelKeys: channelKeys,
      placeKeys: placeKeys,
      stateKeys: stateKeys,
      deviceKeys: deviceKeys,
      entityKeys: entityKeys,
      probeFacets: probeFacets,
      gapMarked: gapMarked,
      extractConditions: extractConditions
    }
  };

  if (typeof window !== 'undefined') window.CardjiEvidenceCoverage = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
