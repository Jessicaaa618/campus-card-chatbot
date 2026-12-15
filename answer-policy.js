'use strict';
/* ==================================================================
 * CardJi A5.1 - answer decision router (site/answer-policy.js)
 *
 * Input : one question + one A3 candidate pool + one A4.1 knowledge context.
 * Output: exactly one of answer | partial | clarify | abstain, plus the
 *         evidence it used, the evidence it refused, and the coverage it
 *         could and could not reach.
 *
 * This module decides. It does not retrieve, does not assemble, does not
 * write prose, does not call a model and does not touch storage. index.html
 * does not load it, and nothing in A1/A2/A3/A4/A4.1 is modified.
 *
 * Two rules shape every line below:
 *   1. The retrieval channels are never fused. A semantic cosine and a FAQ
 *      lexical score stay in their own fields and are only compared inside
 *      their own channel. There is no `confidence` number here.
 *   2. `contentCompleteness.completenessClass === 'complete'` is not evidence
 *      that a card answers the question. Measured on the 56 frozen pools,
 *      616 of 718 cards are "complete" while most of them are the wrong card.
 *      Coverage is decided against the question's requested facet, checked in
 *      the card's own text.
 *
 * Decision ladder (first match wins). Every rule that fired is listed in
 * diagnostics.rulesTriggered and every rule evaluated is listed in
 * diagnostics.rulesEvaluated, so no priority is hidden:
 *   R00 invalid_input          -> status invalid_input
 *   R00b uninformative_query   -> status invalid_input, abstain (no content word)
 *   R00c unsupported_language  -> status unsupported_language, abstain (no Latin token)
 *   R01 retrieval_unavailable  -> abstain
 *   R02 context_unavailable    -> abstain
 *   R03 no_usable_evidence     -> abstain
 *   R04 off_domain             -> abstain
 *   R05 uncovered_venue        -> abstain
 *   R06 onboarding_uncovered   -> abstain
 *   R07 personal_value         -> abstain
 *   R08 personal_verification  -> abstain
 *   R09 user_state_ambiguity   -> clarify
 *   R10 proxy_action           -> partial
 *   R11 personal_problem       -> partial
 *   R12 knowledge_gap_marker   -> partial
 *   R13 facet_gap              -> partial
 *   R14 covered                -> answer
 * ================================================================== */
(function () {
  var VERSION = 'a5.1a';

  var DEFAULTS = {
    /* below this cosine the semantic channel has found nothing. Calibrated on
       the 34 calibration cases only: lowest answering case 0.389, the
       off-topic case 0.155; 0.25 sits in the empty gap (report §6.3). */
    minSemanticTop1: 0.25,
    /* a card must reach the first two semantic ranks (or the first FAQ rank)
       to count as a first-class contender for the clarify test */
    firstClassSemanticRank: 2,
    firstClassFaqRank: 1,
    maxContenders: 3,
  contenderWindow: 3,
    clarifyOnUserStateAmbiguity: true,
    useKnowledgeBaseVocabulary: true,
    includeStepTextInProbes: true
  };

  /* ================================================================
   * 0. helpers
   * ================================================================ */
  function str(x) { return x == null ? '' : String(x); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function boolOr(v, d) { return typeof v === 'boolean' ? v : d; }
  function numOr(v, d) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isFinite(n) ? n : d;
  }
  function uniq(list) {
    var seen = {}, out = [];
    for (var i = 0; i < list.length; i++) {
      var k = String(list[i]);
      if (seen[k]) continue;
      seen[k] = 1; out.push(list[i]);
    }
    return out;
  }
  function normWs(s) { return str(s).replace(/\s+/g, ' ').trim(); }
  function round4(n) { return isNum(n) ? Math.round(n * 10000) / 10000 : null; }

  /* ================================================================
   * 1. text normalisation
   *
   * Multi-word expressions are folded first, then a small explicit synonym
   * table maps a word to a class id. The table is short by design and is
   * reproduced in the report (§5.2) so every equivalence can be audited.
   * It never merges a semantic score with a FAQ score; it only lets one
   * query word be compared with one card word.
   * ================================================================ */
  var PHRASES = [
    [/turn\s+(?:[a-z]+\s+){0,3}back\s+on/g, 'reactivate'],
    [/left\s+(?:my|the|his|her)\s+(?:card\s+)?(?:in|at|on|somewhere)/g, 'lost'],
    [/top[\s-]?up/g, 'topup'],
    [/pick\s?up/g, 'pickup'],
    [/hand\s?in/g, 'handin'],
    [/sign\s?in/g, 'signin'],
    [/log\s?in/g, 'login'],
    [/set\s?up/g, 'setup'],
    [/mini[\s-]?program/g, 'miniprogram'],
    [/service\s?(desk|center|centre)s?/g, 'desk'],
    [/self[\s-]?service/g, 'selfservice'],
    [/bank\s?card/g, 'bankcard'],
    [/student\s?id/g, 'studentid'],
    [/hot[\s-]?water/g, 'shower'],
    [/on[\s-]?campus/g, 'oncampus']
  ];

  var STOP = {};
  ('a an the is are am was were be been being do does did done i my me we our you your it its ' +
   'this that these those to of in on at for with by from about as into if or and but not no so ' +
   'can could should would will shall may might must have has had how what when where which who why ' +
   'whom there here then than also just any some all more most very up out off over again still now ' +
   'get got make made take put go going want need needs use using used like please tell say know think ' +
   'thanks hi hello ok okay yes right thing things way able possible whether one two three many much ' +
   'long back around already even ever never both each few other own same such only see find ' +
   'thanks s t don doesn isn aren wasn weren won wouldn couldn shouldn didn')
    .split(/\s+/).forEach(function (w) { if (w) STOP[w] = 1; });

  var EQUIV = [
    ['password', ['pin', 'passcode', 'pwd', 'password', 'passwords']],
    ['topup', ['topup', 'recharge', 'recharged', 'deposit', 'addmoney']],
    ['kiosk', ['kiosk', 'kiosks', 'machine', 'machines', 'selfservice']],
    ['lost', ['lost', 'lose', 'losing', 'missing', 'gone', 'stolen', 'theft']],
    ['found', ['found', 'find', 'finding', 'recovered']],
    ['reactivate', ['reactivate', 'reactivated', 'unfreeze', 'unfreez', 'reactivation']],
    ['fee', ['fee', 'fees', 'cost', 'costs', 'price', 'pay', 'paying', 'paid', 'payment']],
    ['replacement', ['replacement', 'replace', 'replaced', 'newcard']],
    ['desk', ['desk', 'desks', 'office', 'counter']],
    ['shower', ['shower', 'showers', 'bath', 'bathroom']],
    ['phone', ['phone', 'mobile', 'smartphone']],
    ['physical', ['physical', 'plastic']],
    ['return', ['return', 'returning', 'handin', 'giveback']],
    ['cancel', ['cancel', 'close', 'closure', 'closed', 'shut', 'terminate']],
    ['balance', ['balance', 'leftover', 'remaining']],
    ['refund', ['refund', 'reimbursement']],
    ['validity', ['valid', 'validity', 'expire', 'expiry', 'expires']],
    ['limit', ['limit', 'limits', 'cap', 'capped', 'maximum', 'max']],
    ['transaction', ['transaction', 'transactions', 'record', 'records', 'history', 'statement', 'bill']],
    ['spend', ['spend', 'spends', 'spending', 'spent', 'expenditure']],
    ['lend', ['lend', 'lending', 'borrow', 'borrowing', 'share', 'sharing']],
    ['dorm', ['dorm', 'dorms', 'dormitory', 'dormitories', 'room']],
    ['graduation', ['graduate', 'graduating', 'graduation', 'leave', 'leaving', 'departure', 'depart', 'arrive', 'arrival']]
  ];
  var CANON = {};
  (function () {
    for (var i = 0; i < EQUIV.length; i++) {
      var cls = EQUIV[i][0];
      for (var j = 0; j < EQUIV[i][1].length; j++) CANON[EQUIV[i][1][j]] = cls;
    }
  })();

  function stem(w) {
    if (w.length > 4 && /ies$/.test(w)) return w.slice(0, -3) + 'y';
    if (w.length > 5 && /ing$/.test(w)) return w.slice(0, -3);
    if (w.length > 4 && /ed$/.test(w) && !/eed$/.test(w)) return w.slice(0, -2);
    if (w.length > 3 && /s$/.test(w) && !/ss$/.test(w)) return w.slice(0, -1);
    return w;
  }

  function canon(w) {
    if (CANON[w]) return CANON[w];
    var s = stem(w);
    if (CANON[s]) return CANON[s];
    return s;
  }

  function tokenize(text) {
    var t = ' ' + str(text).toLowerCase() + ' ';
    for (var p = 0; p < PHRASES.length; p++) t = t.replace(PHRASES[p][0], PHRASES[p][1]);
    t = t.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ');
    var raw = t.split(/\s+/), out = [];
    for (var i = 0; i < raw.length; i++) {
      var w = raw[i];
      if (!w || w.length < 2) continue;
      if (STOP[w]) continue;
      out.push(canon(w));
    }
    return out;
  }

  function tokenSet(text) {
    var s = Object.create(null), list = tokenize(text);
    for (var i = 0; i < list.length; i++) s[list[i]] = 1;
    return s;
  }

  /* phrase-folded text, used by the axis reader so that "I left my card in the
     canteen" is read as a loss and not as the physical act of leaving */
  function folded(text) {
    var t = ' ' + str(text).toLowerCase() + ' ';
    for (var p = 0; p < PHRASES.length; p++) t = t.replace(PHRASES[p][0], PHRASES[p][1]);
    return t;
  }

  /* ================================================================
   * 2. knowledge-base vocabulary (read-only)
   *
   * Used for one question the pool cannot answer: is this place named
   * anywhere in the guide? The cache is a WeakMap so the frozen knowledge
   * base object is never given a property.
   * ================================================================ */
  var vocabCache = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;

  function kbTextOf(kb) {
    var parts = [], cards = arr(kb && kb.cards);
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i] || {};
      parts.push(str(c.topic), arr(c.questions).join(' '), str(c.answer));
    }
    var secs = (kb && kb.sections) ? kb.sections : {};
    for (var k in secs) {
      if (!Object.prototype.hasOwnProperty.call(secs, k)) continue;
      var s = secs[k] || {};
      parts.push(str(s.title));
      var ms = arr(s.methods);
      for (var m = 0; m < ms.length; m++) {
        var mm = ms[m] || {};
        parts.push(str(mm.title), arr(mm.intro).join(' '), arr(mm.prereqs).join(' '),
          arr(mm.result).join(' '), arr(mm.troubleshooting).join(' '));
        var st = arr(mm.steps);
        for (var q = 0; q < st.length; q++) parts.push(str(st[q] && st[q].text));
        var nt = arr(mm.notes), ct = arr(mm.cautions);
        for (var n = 0; n < nt.length; n++) parts.push(str(nt[n] && nt[n].text));
        for (var c2 = 0; c2 < ct.length; c2++) parts.push(str(ct[c2] && ct[c2].text));
      }
    }
    var notes = (kb && kb.notesBySection) ? kb.notesBySection : {};
    for (var k2 in notes) {
      if (!Object.prototype.hasOwnProperty.call(notes, k2)) continue;
      var list = arr(notes[k2]);
      for (var l = 0; l < list.length; l++) parts.push(str(list[l]));
    }
    return parts.join(' \n ');
  }

  function kbVocabulary(kb) {
    if (!kb) return null;
    if (vocabCache) {
      var hit = vocabCache.get(kb);
      if (hit) return hit;
    }
    var set = tokenSet(kbTextOf(kb));
    var v = { tokens: set, has: function (w) { return !!set[canon(w)] || !!set[w]; } };
    if (vocabCache) { try { vocabCache.set(kb, v); } catch (e) { /* frozen host */ } }
    return v;
  }

  function buildIdf(profiles) {
    var df = Object.create(null), n = profiles.length || 1;
    for (var i = 0; i < profiles.length; i++) {
      var set = profiles[i].tokens;
      for (var k in set) if (set[k]) df[k] = (df[k] || 0) + 1;
    }
    return {
      df: df, n: n,
      idf: function (w) { return Math.log((n + 1) / ((df[w] || 0) + 1)) + 1; }
    };
  }

  /* ================================================================
   * 3. axes
   *
   * type 'user_state' : only the user knows the value; guessing changes the
   *                      outcome (which password, which phone, physical or
   *                      virtual, lost or found).
   * type 'channel'    : interchangeable means to the same end (WeChat or
   *                      Alipay balance). Answered with every variant.
   *
   * `cues` decides whether an axis is even in play for a question. Without
   * that gate, two cards that happen to sit on different values of an
   * unrelated axis would trigger a spurious clarification.
   * ================================================================ */
  /* An axis is only worth clarifying when the answer really depends on it.
   * `facets` lists the request shapes where that is true: a "how many
   * passwords are there" question mentions the secret_kind axis but does not
   * depend on which password, so it must not trigger a clarification. */
  var AXES = [
    { id: 'secret_kind', type: 'user_state', label: 'which password',
      facets: ['procedure', 'condition', 'location', 'fee'],
      cues: /\b(password|pin|passcode)\b/,
      values: [
        { v: 'consumption', re: /\b(consumption|payment|pay|spending)\s*(password|pin)\b|\bconsumption\b|\bpin\b[^.]{0,24}\bpay(ing|ment)?\b/ },
        { v: 'inquiry', re: /\b(inquiry|enquiry|query|viewing)\s*(password|pin)\b|\binquiry\b/ }
      ] },
    { id: 'device_platform', type: 'user_state', label: 'which phone',
      facets: ['procedure', 'condition', 'fee'],
      cues: /\b(phone|mobile|iphone|android|smartphone|nfc|huawei|honor|xiaomi|redmi|oppo|vivo|samsung|oneplus|pixel)\b/,
      values: [
        { v: 'iphone', re: /\b(iphone|ios|apple)\b/ },
        { v: 'android', re: /\b(android|huawei|honor|xiaomi|redmi|oppo|vivo|samsung|oneplus|pixel|harmonyos)\b/ }
      ] },
    { id: 'card_form', type: 'user_state', label: 'physical or virtual card',
      facets: ['procedure', 'condition', 'status', 'concept'],
      cues: /\b(physical|virtual|nfc|plastic)\b/,
      values: [
        { v: 'virtual', re: /\b(virtual|nfc)\b/ },
        { v: 'physical', re: /\b(physical|plastic)\b/ }
      ] },
    { id: 'card_state', type: 'user_state', label: 'lost or found',
      facets: ['procedure', 'status', 'concept', 'condition', 'replacement'],
      cues: /\b(lost|lose|missing|gone|stolen|found|damaged|broken|frozen|freeze|reactivate)\b/,
      values: [
        { v: 'found', re: /\b(found|restore|reactivat|unfreez)\b/ },
        { v: 'lost', re: /\b(lost|lose|missing|gone|stolen)\b/ },
        { v: 'damaged', re: /\b(damaged|broken|broke|faulty)\b/ }
      ] },
    { id: 'balance_channel', type: 'channel', label: 'which app',
      facets: ['procedure', 'status', 'concept'],
      cues: /\b(wechat|weixin|alipay)\b/,
      values: [
        { v: 'wechat', re: /\b(wechat|weixin)\b/ },
        { v: 'alipay', re: /\balipay\b/ }
      ] }
  ];

  function axisValuesOf(axis, text) {
    var t = ' ' + str(text).toLowerCase() + ' ', out = [];
    for (var i = 0; i < axis.values.length; i++) if (axis.values[i].re.test(t)) out.push(axis.values[i].v);
    return out;
  }

  /* Which state the user is in now, which one is only background, and which
   * one the requested operation belongs to. A5.1 collapsed card_state to a
   * single value with a fixed precedence (found > damaged > lost); that threw
   * away composite intent, e.g. "I reported it lost but found it - can I still
   * get a replacement?" is about both states at once.
   *
   * The roles are read off explicit wording, not off a priority list:
   *   historical frame : "after reporting it lost", "since I lost it"
   *   current state    : "I found it", "got it back"
   *   actionable state : the state the requested operation belongs to
   *                      (replacement -> lost/damaged, reactivate -> found)
   * If current and actionable are both present but disagree, the question is
   * genuinely composite and the caller must decide what to do with it. */
  var STATE_CUE = {
    found: /\b(found|got it back|recovered|reactivat|unfreez|turn(?:ed)?\s+(?:it\s+|the\s+card\s+)?back\s+on)\b/,
    lost: /\b(lost|lose|losing|missing|stolen|gone)\b/,
    damaged: /\b(damaged|broken|broke|faulty|cracked)\b/
  };
  var HISTORICAL_FRAME = /\b(after|since|because|when)\s+(?:[a-z]+\s+){0,3}(report\w*|los\w*|stol\w*|missing|damag\w*|broke)\b|\b(was|had been|got)\s+(lost|stolen|damaged)\b|\breport\w*\b[^.]{0,24}\b(?:lost|missing|stolen)\b/i;
  var CURRENT_FRAME = /\b(found|got it back|recovered|reactivated|unfroze|turned it back on)\b/i;
  function stateRoles(q) {
    var text = normWs(q);
    var roles = { current: [], historical: [], actionable: [] };
    var hits = [];
    for (var k in STATE_CUE) if (Object.prototype.hasOwnProperty.call(STATE_CUE, k) && STATE_CUE[k].test(text)) hits.push(k);
    if (!hits.length) return null;
    /* A replacement that has already been issued is a fact, and the KB's
     * restore rule branches on exactly that fact (KC-032: a card whose
     * replacement was issued cannot be restored). Saying so pins the question
     * to the found branch instead of leaving it composite. */
    var issued = /\b(replacement|new card)\b[^?]{0,40}\b(already|has been|was|got|received|issued|arrived)\b|\b(already|has been|was|got|received)\b[^?]{0,30}\b(replacement|new card)\b/i.test(text);
    if (issued) {
      roles.current = ['found'];
      roles.historical = hits.filter(function (h) { return h !== 'found'; });
      roles.composite = false;
      roles.hits = hits;
      roles.issuedReplacement = true;
      return roles;
    }
    var historical = HISTORICAL_FRAME.test(text);
    /* the operation decides which state it belongs to */
    if (/\b(replac\w*|new card|new one|another card)\b/i.test(text)) roles.actionable.push('lost');
    if (/\b(reactivat\w*|unfreez\w*|restore|turn\w*\s+(?:it\s+|the\s+card\s+)?back\s+on|use it again)\b/i.test(text)) roles.actionable.push('found');
    if (/\b(report\w*\s+(?:it\s+)?lost|freeze|block the card)\b/i.test(text)) roles.actionable.push('lost');

    if (historical) {
      /* everything except the state the user is in now is background */
      var current = [];
      if (CURRENT_FRAME.test(text)) current.push('found');
      else if (/\b(damaged|broken)\b/i.test(text) && !/\b(lost|stolen|missing)\b/i.test(text)) current.push('damaged');
      roles.historical = hits.filter(function (h) { return current.indexOf(h) === -1; });
      roles.current = current.slice();
    } else {
      roles.current = hits.slice();
    }
    var composite = false;
    if (roles.current.length && roles.actionable.length) {
      var overlap = roles.actionable.filter(function (a) { return roles.current.indexOf(a) !== -1; });
      composite = overlap.length === 0;
    }
    roles.composite = composite;
    roles.hits = hits;
    return roles;
  }

  function queryAxes(q) {
    var out = {}, text = folded(q);
    for (var i = 0; i < AXES.length; i++) {
      var vs = axisValuesOf(AXES[i], text);
      if (vs.length) out[AXES[i].id] = vs;
    }
    /* Preserve every state that is still live. Collapsing to one value is what
     * made composite questions look single-intent; the roles are passed along
     * so the caller can tell "current" from "background" instead of guessing. */
    return out;
  }

  /* Interrogative frame. The same words can ask for a capability or for a
   * procedure: "can I use my phone to take a shower" asks whether it works,
   * while "how do I add the card to my phone" asks for the steps. The frame is
   * read from the question shape, never from a single verb. */
  function detectFrame(q) {
    var t = ' ' + str(q).toLowerCase().replace(/\s+/g, ' ') + ' ';
    var procedural = /\bhow (?:do|can|should|would|could) i\b|\bhow to\b|\bwhat (?:are the )?steps?\b|\bwhat do i do\b|\bwhat should i do\b|\bwhere (?:do|can) i\b/.test(t);
    var feasibility = /\b(?:can|could|may) (?:i|we|you) (?:still )?(?:use|pay|tap|swipe|top ?up|recharge|access|open|check|see|find out)\b|\bdoes [^?]{0,40}\b(?:work|support|accept)\b|\bis [^?]{0,40}\b(?:available|supported|accepted|working|possible)\b|\bare [^?]{0,40}\b(?:available|supported|accepted)\b|\bwill [^?]{0,30}\bwork\b|\bis it possible\b/.test(t);
    if (procedural && !feasibility) return 'procedural';
    if (feasibility && !procedural) return 'feasibility';
    if (feasibility && procedural) return 'mixed';
    return 'factual';
  }

  function axesInPlay(q) {
    var t = ' ' + str(q).toLowerCase() + ' ', out = {};
    for (var i = 0; i < AXES.length; i++) if (AXES[i].cues.test(t)) out[AXES[i].id] = true;
    return out;
  }

  /* which service channel (WeChat / Alipay / kiosk) a text names */
  function channelValues(text) {
    var t = ' ' + str(text).toLowerCase() + ' ', out = [];
    if (/\b(wechat|weixin)\b/.test(t)) out.push('wechat');
    if (/\balipay\b/.test(t)) out.push('alipay');
    if (/\b(kiosk|machine|selfservice)\b/.test(t)) out.push('kiosk');
    return out;
  }

  function cardAxes(title, questions) {
    var out = {};
    for (var i = 0; i < AXES.length; i++) {
      var vs = axisValuesOf(AXES[i], title);
      if (!vs.length && AXES[i].id === 'card_state') vs = axisValuesOf(AXES[i], questions);
      if (vs.length) out[AXES[i].id] = vs;
    }
    return out;
  }

  function axisConflict(qAxes, cAxes) {
    var hits = [];
    for (var i = 0; i < AXES.length; i++) {
      var ax = AXES[i];
      if (ax.type !== 'user_state') continue;
      var qv = qAxes[ax.id], cv = cAxes[ax.id];
      if (!qv || !cv || !qv.length || !cv.length) continue;
      var overlap = false;
      for (var a = 0; a < qv.length; a++) if (cv.indexOf(qv[a]) !== -1) overlap = true;
      if (!overlap) hits.push({ axis: ax.id, query: qv.slice(), card: cv.slice(), label: ax.label });
    }
    return hits;
  }

  /* ================================================================
   * 4. facets
   *
   * `ask`   : cues that put the facet in scope.
   * `probe` : the card text must actually carry the fact - a fee needs a
   *           number, a place needs a place, a procedure needs an action
   *           verb, a phone number needs digits.
   * `order` : priority when several facets are present. The most specific
   *           fact wins over the generic frame ("how much ... pay for a new
   *           one" is a replacement-cost question, not a generic fee one).
   * ================================================================ */
  var FACETS = [
    { id: 'dispute', order: 1, label: 'wrong charge / dispute', title: /dispute|incorrect|charge/,
      ask: [/\bcharged twice\b/, /\bincorrect charge\b/, /\bwrong charge\b/, /\bdispute\b/, /\bdouble[ -]?charged?\b/, /\bovercharg/],
      probe: [/\b(dispute|incorrect charge|official (record|proof)|service staff)\b/i] },
    { id: 'card_price', order: 2, label: 'price of the card itself',
      ask: [/\bpay (anything|something) for the card\b/, /\bthe card itself\b/, /\bhow much does .{0,20}\bcard\b.{0,12}\bcost\b/, /\bfees? for the card\b/],
      probe: [/\b(first|replacement|new)\b[^.]{0,40}\bcard\b[^.]{0,40}\b(free|RMB)\b/i, /\bfirst student card is free\b/i] },
    { id: 'replacement', order: 3, label: 'getting a new card', title: /replac/,
      ask: [/\breplac/, /\bnew (card|one)\b/, /\bneed another\b/, /\bbreak my card\b/, /\bbroken card\b/],
      probe: [/\breplac/i, /\bRMB\s*20\b/i, /\bnew card\b/i] },
    { id: 'refund', order: 3.5, label: 'money back / refund', title: /refund|balance/,
      ask: [/\brefund/, /\bmoney back\b/, /\bleftover money\b/, /\bremaining money\b/, /\bwithdraw\b/],
      probe: [/\brefund/i, /\bremaining balance\b/i, /\bwithdraw/i, /\btransferred to (your|the) bank\b/i, /\bbank account\b/i] },
    { id: 'balance', order: 3.6, label: 'card balance', title: /balance/,
      ask: [/\bbalance\b/, /\bhow much money\b/, /\bmoney is (left|on)\b/,
        /\bhow much (?:do|did) i (?:have|got)\b/, /\bhow much is on\b/],
      probe: [/\bbalance\b/i] },
    { id: 'limit', order: 4, label: 'limit / cap', title: /limit|cap|spend/,
      ask: [/\blimit\b/, /\bcap\b/, /\bmax(?:imum)?\b/, /\bmost i can\b/, /\bhow much .{0,20}at once\b/,
        /\bceiling\b/, /\bhow (?:many times|often)\b/, /\bhow many (?:changes|switches|times)\b/,
        /\bhow much .{0,30}\b(?:can|allowed|move|transferred?|transfer)\b/, /\bset number of\b/, /\bup to how much\b/],
      probe: [/\b(limit|cap|maximum|max|per period|per day)\b/i] },
    { id: 'validity', order: 5, label: 'how long it lasts', title: /valid/,
      ask: [/\bhow long\b(?!\s*(?:must|do|does|should|can|will|would)\b[^?]{0,16}\bwait\b)/, /\bvalid\b/, /\bexpire?\b/, /\bexpiry\b/, /\bgood for\b/,
        /* "how many days does it take to get X" asks for processing time, not
           for how long the card stays valid (A5.1c ND-05 regression) */
        /\bhow many (?:days|months|years)\b(?!\s+(?:does|do|did|will|would|can|should)\s+it\s+take\b)/,
        /\bstill\b[^?]{0,28}\b(?:valid|usable|work|works|active|open|accepted|tap)\b/],
      probe: [/\b(valid|expire|expiry|invalid)\b/i] },
    { id: 'hours', order: 6, label: 'opening hours', title: /hour|kiosk/,
      ask: [/\bwhat time\b/, /\bwhen (?:does|do|is|are|will)\b[^?]{0,28}\b(?:open|close|opens|closes|opening|closing)\b/, /\bopening hours\b/, /\bhours\b/],
      /* A4.1 renders the whole section, so a money range such as "tap an
         amount, from 10 to 200 yuan" is present in the card text. A bare
         "from N to M" is therefore not a time. Every range probe below needs
         a clock marker (colon minutes or am/pm) on at least one side. */
      probe: [/\b\d{1,2}:\d{2}\b/, /\b\d{1,2}\s*(?:am|pm)\b/,
        /\b(?:open daily|opening hours|business hours|office hours)\b/i,
        /\bfrom\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)\s*(?:to|until|-|\u2013)\s*\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i,
        /\bfrom\s+\d{1,2}:\d{2}\s*(?:to|until|-|\u2013)\s*\d{1,2}(?::\d{2})\b/i,
        /\b(?:open|opens|opened|closes?|closed)\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i] },
    { id: 'contact', order: 7, label: 'phone / contact', title: /contact|phone|fee/,
      ask: [/\bwhat(?:'s| is) the (?:phone |telephone |contact |hotline )?number\b/, /\bwhat (?:phone|telephone|contact|hotline) number\b/,
        /\b(?:phone|telephone) number\b[^?]{0,30}\b(?:call|ring|dial|contact)\b/, /\bwhat number\b[^?]{0,24}\b(?:call|ring|dial)\b/,
        /\bhotline\b/, /\bcontact (number|details)\b/, /\bwho (?:do|can|should) i (?:call|contact)\b/,
        /\bnumber (?:can|should|do) i (?:call|ring|dial)\b/],
      probe: [/\b\d{7,8}\b/, /\b(phone|hotline|call)\b/i] },
    { id: 'location', order: 8, label: 'place',
      ask: [/\bwhere\b(?!\s+(?:(?:can|do|should|would|is it that)\s+(?:i\s+)?(?:see|check|find|look|view|pay|top ?up|recharge|spent|spend|get|go)|else)\b)/,
        /\bwhich (office|desk|campus|building|counter|room|floor|hall|window)\b/, /\baddress\b/,
        /\bwhere\s+(?:can|do)\s+i\s+(?:collect|pick\s?up|get)\b/,
        /\bwhat (room|floor|building|campus|address)\b/,
        /\b(?:is|are) there\b[^?]{0,48}\b(?:office|desk|service cent(?:er|re)|kiosk|machine)\b/],
      probe: [/\b(campus(es)?|halls?|buildings?|rooms?|floors?|desks?|counters?|located|address(es)?)\b/i] },
    { id: 'fee', order: 9, label: 'cost / charge',
      ask: [/\bhow much\b(?!\s*(?:money|is on|do i have|i have|is left|is there))/,
        /\bcost\b/, /\bfee[s]?\b/, /\bprice\b/, /\bpay (for|anything)\b/, /\bcharge\b(?!d twice)/],
      probe: [/\bRMB\s*\d/i, /[¥￥]\s*\d/, /\b\d+\s*(yuan|元)\b/i, /\bfee\b/i, /\bcosts?\b/i, /\bfree\b/i] },
    { id: 'condition', order: 10, label: 'requirements / prerequisites',
      ask: [/\bwhat do i need\b/, /\bbefore i can\b/, /\brequirement/, /\bprerequisite/, /\beligible\b/, /\bdo i need\b/, /\bwhat .{0,16}required\b/,
        /\bis (?:that|this) possible\b/, /\bcan i (?:still|undo|reverse)\b/,
        /\bcan i\b[^?]{0,48}\b(?:myself|by myself|online|without|from my|on my|through|via)\b/,
        /\bdo i have to\b/, /\bwill\b[^?]{0,40}\b(?:go through|be accepted|be declined|succeed)\b/,
        /\b(?:am|is|are) i (?:allowed|permitted|able)\b/,
        /\bmay i\b[^?]{0,44}\b(?:hand|lend|give|share|use|tap|pay|swipe)\b/,
        /\bcan (?:my |a |our )?(?:friend|friend's|roommate|classmate|someone|anyone|another person|other people|others)\b[^?]{0,28}\b(?:use|lend|borrow|share|hand|tap|pay|swipe)\b/,
        /\bwhat happens if\b/,
        /\bdoes\b[^?]{0,30}\b(?:allow|permit)\b/],
      probe: [/\b(requirements?|prerequisites?|must|before|eligible|needs?)\b/i] },
    { id: 'procedure', order: 11, label: 'how to do it',
      ask: [/\bhow (do|can|should|would) i\b/, /\bhow to\b/, /\bwhat should i do\b/, /\bwhat do i do\b/, /\bhow can i\b/, /\bsteps?\b/, /\bprocess\b/,
            /\bwhat do i need to do\b/, /\bhow do i get\b/,
            /\bi (?:want|need|have) to (?:change|reset|replace|update|get)\b/,
            /\bwhere (?:can|do) i (?:see|check|find|view|look|look up)\b/,
            /* "can i top up / add / change / reset / report / replace / close"
               still asks for the steps, but bare "can i use X for Y" is a
               capability question and belongs to `status` (see detectFrame) */
            /\bcan i (topup|recharge|pay|add|check|change|reset|report|replace|close|get|put|set)\b/,
            /\bwalk me through\b/, /\btell me how\b/, /\bshow me how\b/, /\bexplain how\b/,
            /\bwhat (?:do|should) i (?:click|tap|press|fill in|fill out|enter|select|choose|bring|type|scan)\b/,
            /\bwhich (?:tab|menu|button|option|page)\b/,
            /\bshould i (?:report|block|freeze|lock|replace|close|apply)\b/,
            /\b(?:go somewhere|in person|come in person|visit (?:a|the) (?:desk|office|cent(?:er|re)))\b/],
      probe: [/\b(tap|choose|select|enter|open|scan|insert|present|sign in|go to|apply|visit|bring)\b/i] },
    { id: 'status', order: 12, label: 'does it work / can I use it',
      ask: [/\bdoes .{0,24}work\b/, /\bis .{0,24}(available|possible|supported)\b/, /\bis it possible\b/, /\bcan i (still )?use\b/,
        /\b(is|are)\b[^?]{0,30}\b(working|operational|in service|open)\b/, /\b(working|open)\s+(right now|now|today|at the moment)\b/,
        /\bcan i (check|see|find out)\b[^?]{0,32}\b(whether|if)\b/],
      probe: [/\b(not supported|supported|works|not work|available|not available|cannot|can not|not possible|possible)\b/i] },
    { id: 'concept', order: 13, label: 'what it is / what it means',
      ask: [/\bwhat is\b/, /\bwhat are\b/, /\bwhat does\b/, /\bwhat do .{0,20}mean\b/, /\bmean\b/, /\bused for\b/, /\bfunctions?\b/, /\bwhat can i use\b/, /\bhow many\b/,
        /\bwhich is which\b/, /\bdifference between\b/, /\bwhere else\b/],
      probe: [/[\s\S]{60,}/] }
  ];
  var FACET_MAP = {};
  (function () { for (var i = 0; i < FACETS.length; i++) FACET_MAP[FACETS[i].id] = FACETS[i]; })();

  /* ================================================================
   * 4b. axis branches, venues and actions
   *
   * Clarification is only justified when the two branches would send the user
   * somewhere different or make them do something different. These two small
   * lexicons are how that is checked without inventing a score.
   * ================================================================ */
  var VENUE_LEX = [
    ['portal', /\b(portal|website|web platform|online platform|yikatong)\b/i],
    ['kiosk', /\b(kiosk|selfservice|self-service|self service|machine)\b/i],
    ['desk', /\b(service desk|desks|counter|service center|service centre|management center|settlement center)\b/i],
    ['wechat', /\b(wechat|weixin|miniprogram|mini program)\b/i],
    ['alipay', /\balipay\b/i],
    ['app', /\b(app|application|wallet)\b/i],
    ['bank', /\b(bank card|bank account|unionpay|agricultural bank)\b/i]
  ];
  /* Every entry matches an inflected stem ("replac" must catch "replace",
     "replacement"; "restore" must catch "restored"). The first pass wrote
     \b(replac|...)\b, which can never match "replace" because a word boundary
     cannot sit between "replac" and "e" - so the lost branch of a replacement
     question was represented by the "report lost" card. CJK branches need no
     boundary at all. */
  var ACTION_LEX = [
    ['reactivate', /\b(reactivat\w*|unfreez\w*|restore\w*|解挂)/i],
    ['replace', /\b(replac\w*|new card|apply card|补卡)/i],
    ['report', /\b(report\w*\s+(?:it\s+)?lost|挂失)/i],
    ['change', /\b(change\w*|reset\w*|modify|modif\w*|修改)/i],
    ['add', /\b(add|adds|adding|added|开通|set ?up)/i],
    ['remove', /\b(remove\w*|delete\w*|退卡)/i],
    ['recharge', /\b(recharge\w*|top ?up|topup)/i],
    ['pay', /\b(pay\w*|payment|consume\w*|spend\w*)/i],
    ['close', /\b(close\w*|closure|销户|cancel\w*)/i],
    ['check', /\b(check\w*|view\w*|query\w*|balance|history)\b/i]
  ];
  /* how two branches must differ before the question is worth asking. This is
     per axis because the axes are not the same kind of thing: a password type
     changes where you go, a phone platform changes which procedure you follow,
     a card state changes which operation applies, and a card form only matters
     when it changes where or how. */
  var AXIS_MATERIAL = {
    secret_kind: 'venue',
    device_platform: 'branch',
    card_state: 'action',
    card_form: 'venue',
    balance_channel: null
  };
  function lexSet(text, lex) {
    var out = [];
    for (var i = 0; i < lex.length; i++) if (lex[i][1].test(text)) out.push(lex[i][0]);
    return out;
  }
  function venueSet(text) { return lexSet(text, VENUE_LEX); }
  function actionSignature(text) { return lexSet(text, ACTION_LEX); }
  function intersect2(a, b) {
    for (var i = 0; i < a.length; i++) if (b.indexOf(a[i]) !== -1) return true;
    return false;
  }
  function sameSet(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (b.indexOf(a[i]) === -1) return false;
    return true;
  }
  function branchDifference(axis, branches) {
    var test = AXIS_MATERIAL[axis.id];
    var detail = [];
    for (var i = 0; i < branches.length; i++) {
      var t = branches[i].profile.fullText || '';
      detail.push({
        value: branches[i].value, knowledgeId: branches[i].knowledgeId,
        venues: venueSet(t), actions: actionSignature(t)
      });
    }
    if (!test) return { material: false, test: 'none', detail: detail };
    if (test === 'branch') {
      /* distinct, physically exclusive values with their own card each: the
         knowledge base itself treats them as separate paths */
      return { material: true, test: 'distinct-branch', detail: detail };
    }
    if (test === 'venue') {
      for (var a = 0; a < detail.length; a++) {
        for (var b = a + 1; b < detail.length; b++) {
          if (!sameSet(detail[a].venues, detail[b].venues)) return { material: true, test: 'venue', detail: detail };
        }
      }
      return { material: false, test: 'venue', detail: detail };
    }
    if (test === 'action') {
      for (var c = 0; c < detail.length; c++) {
        for (var d = c + 1; d < detail.length; d++) {
          if (!sameSet(detail[c].actions, detail[d].actions)) return { material: true, test: 'action', detail: detail };
        }
      }
      return { material: false, test: 'action', detail: detail };
    }
    return { material: false, test: test, detail: detail };
  }
  /* axis value -> the knowledge-base cards that serve only that value. Cached
     on a WeakMap so the frozen knowledge base object is never given a property. */
  var branchCache = (typeof WeakMap !== 'undefined') ? new WeakMap() : null;
  function kbBranchIndex(kb) {
    if (branchCache && branchCache.has(kb)) return branchCache.get(kb);
    var out = {};
    for (var a = 0; a < AXES.length; a++) out[AXES[a].id] = {};
    var cards = arr(kb && kb.cards);
    for (var i = 0; i < cards.length; i++) {
      var c = cards[i] || {};
      var vals = cardAxes(str(c.topic), arr(c.questions).join(' '));
      for (var ax in vals) {
        if (!Object.prototype.hasOwnProperty.call(vals, ax)) continue;
        if (vals[ax].length !== 1) continue;          /* a card serving both is not a branch */
        var v = vals[ax][0];
        if (!out[ax][v]) out[ax][v] = [];
        out[ax][v].push(str(c.id));
      }
    }
    if (branchCache) branchCache.set(kb, out);
    return out;
  }

  /* ---- negation-aware ask matching ----
   * "I have not asked for a new card" is not a request for a new card. A match
   * is ignored when a negation sits immediately before it in the same clause,
   * so a negated mention never becomes a requested scope. */
  var NEGATION_BEFORE = /\b(?:not|never|no|don't|doesn't|didn't|haven't|hasn't|hadn't|without|isn't|aren't|won't|cannot|can't)\b[^.;?]{0,18}$/i;

  function matchAsk(f, text) {
    for (var j = 0; j < f.ask.length; j++) {
      var re = f.ask[j];
      var g = new RegExp(re.source, re.flags.indexOf('g') === -1 ? re.flags + 'g' : re.flags);
      var m;
      if (typeof g.lastIndex !== 'number') g.lastIndex = 0;
      while ((m = g.exec(text)) !== null) {
        var before = text.slice(Math.max(0, m.index - 42), m.index);
        if (!NEGATION_BEFORE.test(before)) return true;
        if (m.index === g.lastIndex) g.lastIndex++;
      }
    }
    return false;
  }

  /* ---- clause decomposition ----
   * A question is split at sentence / sub-clause boundaries; a facet is only
   * requested by a clause that actually asks something (question form or an
   * explicit request). Background statements that merely mention a facet word
   * ("one is asked when I pay above the limit") do not create a requested
   * scope. This keeps `requestedScopes` a decomposition of the question
   * instead of a bag of keywords. */
  var CLAUSE_SPLIT = /[.;?!]+|\s[-\u2013\u2014]\s|\b(?:and|then|also|plus)\b|,\s*/i;
  var CLAUSE_LEAD = /^(?:so|and|but|or|then|ok(?:ay)?|please|hi|hello|excuse me|well)\b[\s,]*/i;
  function splitAskClauses(q) {
    var raw = str(q).split(new RegExp(CLAUSE_SPLIT.source, 'gi'));
    var parts = [];
    for (var i = 0; i < raw.length; i++) {
      var c = raw[i] == null ? '' : String(raw[i]).replace(/^[\s,:-]+|[\s,:-]+$/g, '');
      if (c) parts.push(c);
    }
    /* Keep a coordinated noun phrase or verb phrase together: "Which building
       and floor is it on" must not become "Which building" + a dangling
       fragment, and "lock and report it ..." is one procedural ask. A
       fragment that is not itself a question is folded back into the
       preceding ask clause instead of being dropped. */
    var out = [];
    for (var j = 0; j < parts.length; j++) {
      var part = parts[j];
      if (out.length && !isAskClause(part) && isAskClause(out[out.length - 1]) &&
          part.length <= 70 && !/^(?:i|we|my|our)\b/i.test(part)) {
        out[out.length - 1] = out[out.length - 1] + ' and ' + part;
      } else {
        out.push(part);
      }
    }
    return out;
  }
  function isAskClause(cl) {
    var t = str(cl).replace(CLAUSE_LEAD, '').trim().toLowerCase();
    if (!t) return false;
    if (/^(?:what|which|when|where|how|why|who|whom|whose)\b/.test(t)) return true;
    if (/^(?:do|does|did|can|could|will|would|should|may|might|must|am|is|are|have|has)\s+\w+/i.test(t)) return true;
    if (/\b(?:walk me through|tell me how|show me how|explain how|help me (?:to )?(?:understand|find|get|change|reset))\b/.test(t)) return true;
    return false;
  }

  /* A facet word is not always the thing being asked for. These pruning rules
   * follow the question's shape, not any test fixture:
   *  - `concept` is the generic fallback ("what is ..."); when the clause also
   *    names a concrete facet, the concrete facet is what is being asked (the
   *    subsumption is recorded, never silently dropped);
   *  - "how many times / ceiling / maximum" asks about a limit, not a price;
   *  - "remaining balance paid into ..." asks about a refund, not a balance;
   *  - "where / which counter ... for a new one" asks where, not how to replace;
   *  - "is that possible" asks about a condition, not availability status. */
  var CONCEPT_DEFINITIONAL = /\b(?:difference between|what does .{0,24}mean|mean(?:s|ing)?\b|used for|functions?|what can i use|which is which|where else)\b/i;
  var LIMIT_MARKER = /\b(?:ceiling|cap|maximum|max|limit(?:ed)?|how many times|how many changes|how many switches|at once|at a time|in one|per (?:day|month|week)|set number of|up to)\b/i;
  var PRICE_MARKER = /\b(?:cost|costs|price|fee|fees|charge|charges|pay|pays|paying|yuan|rmb)\b/i;

  function pruneFacetIds(ids, text) {
    var out = ids.slice();
    function drop(id) { var at = out.indexOf(id); if (at !== -1) out.splice(at, 1); }
    if (out.indexOf('concept') !== -1) {
      var hasSpecific = out.some(function (x) { return x !== 'concept'; });
      if (hasSpecific && !CONCEPT_DEFINITIONAL.test(text)) drop('concept');
    }
    if (out.indexOf('limit') !== -1 && out.indexOf('fee') !== -1 && LIMIT_MARKER.test(text) && !PRICE_MARKER.test(text)) {
      drop('fee');
    }
    if (out.indexOf('refund') !== -1 && out.indexOf('balance') !== -1 &&
        /\b(?:remaining|leftover|refund\w*|withdraw\w*|paid into|clos(?:e|ed|ing) (?:my |the )?account)\b/i.test(text)) {
      drop('balance');
    }
    if (out.indexOf('refund') !== -1 && out.indexOf('procedure') !== -1 &&
        /\b(?:what do i fill in|what do i (?:tap|click|enter|fill|put|submit)|how do i (?:cancel|close|apply|submit|fill)|walk me through|what are the steps)\b/i.test(text) &&
        !/\b(?:how much|how long|when (?:will|do|can)|do i get|can i get|will i get|where (?:is|does) the .*go)\b/i.test(text)) {
      drop('refund');
    }
    if (out.indexOf('location') !== -1 && out.indexOf('replacement') !== -1 &&
        /\b(?:where|which (?:counter|office|desk|building|campus|room|window)|what room)\b/i.test(text)) {
      drop('replacement');
    }
    if (out.indexOf('condition') !== -1 && out.indexOf('location') !== -1 &&
        /\bwhich (?:counter|office|desk|building|campus|room|window)\b/i.test(text)) {
      drop('condition');
    }
    if (out.indexOf('condition') !== -1 && out.indexOf('status') !== -1 &&
        /\bis (?:that|this|it) possible\b/i.test(text)) {
      drop('status');
    }
    if (out.indexOf('condition') !== -1 && out.indexOf('validity') !== -1) {
      drop('condition');
    }
    if (out.indexOf('condition') !== -1 && out.indexOf('limit') !== -1 &&
        /\bhow (?:many times|often|long)\b|\bhow many (?:switches|flips|changes|times)\b/i.test(text)) {
      drop('condition');
    }
    if (out.indexOf('status') !== -1 && out.indexOf('location') !== -1 &&
        /\bwhere else\b/i.test(text)) {
      drop('status');
      drop('location');
    }
    if (out.indexOf('status') !== -1 && /\bwhere else\b/i.test(text)) {
      drop('status');
    }
    return out;
  }

  function rawClauseFacetIds(cl) {
    var t = ' ' + str(cl).toLowerCase() + ' ';
    var ids = [];
    for (var i = 0; i < FACETS.length; i++) {
      if (matchAsk(FACETS[i], t)) ids.push(FACETS[i].id);
    }
    var bare = str(cl).replace(CLAUSE_LEAD, '').trim().toLowerCase();
    if (/^how$/.test(bare) && ids.indexOf('procedure') === -1) ids.push('procedure');
    return ids;
  }
  function clauseFacets(cl) {
    return pruneFacetIds(rawClauseFacetIds(cl), ' ' + str(cl).toLowerCase() + ' ');
  }

  function detectFacets(q, frame) {
    var t = ' ' + str(q).toLowerCase() + ' ';
    var clauses = splitAskClauses(q);
    var ids = [];
    function add(id) { if (ids.indexOf(id) === -1) ids.push(id); }
    for (var c = 0; c < clauses.length; c++) {
      if (!isAskClause(clauses[c])) continue;
      var cf = clauseFacets(clauses[c]);
      for (var k = 0; k < cf.length; k++) add(cf[k]);
    }
    if (!ids.length) {
      /* nothing could be attributed to an ask clause: fall back to the whole
       * question, then to the generic concept scope */
      var tf = clauseFacets(q);
      for (var w = 0; w < tf.length; w++) add(tf[w]);
    }
    /* `concept` requested only because of a "what is ..." shape alongside a
       concrete facet is subsumed by the concrete facet (recorded in
       diagnostics.conceptSubsumed), unless the question is definitional. */
    if (ids.length > 1 && ids.indexOf('concept') !== -1 && !CONCEPT_DEFINITIONAL.test(q)) {
      var ci = ids.indexOf('concept');
      ids.splice(ci, 1);
    }
    if (!ids.length) return ['concept'];
    ids.sort(function (a, b) {
      return (FACET_MAP[a] ? FACET_MAP[a].order : 99) - (FACET_MAP[b] ? FACET_MAP[b].order : 99);
    });
    /* The interrogative frame decides which of several detected facets is the
     * primary one. "Can I use my phone to take a shower" mentions both
     * procedure ("use") and status, but it asks whether the thing works, so
     * status leads; "how do I add the card to my phone" asks for steps, so
     * procedure leads. Without this, a single verb could outrank the actual
     * question shape (that is what demoted the right card in T03). */
    function bringToFront(id) {
      var at = ids.indexOf(id);
      if (at > 0) { ids.splice(at, 1); ids.unshift(id); }
    }
    if (frame === 'feasibility' || frame === 'mixed') {
      if (ids.indexOf('status') !== -1) bringToFront('status');
    } else if (frame === 'procedural') {
      /* "where do I see how much money is left" is a procedural frame by its
         cue, but the fact being asked for is the balance; promoting procedure
         there made a kiosk card outrank the balance card. Procedure leads only
         when the question is actually shaped as a request for steps. */
      var stepsAsk = /\bhow (?:do|can|should|would) i\b|\bhow to\b|\bsteps?\b|\bprocess\b|\bwhat (?:do|should) i do\b/.test(t);
      if (stepsAsk && ids.indexOf('procedure') !== -1) bringToFront('procedure');
    }
    return ids;
  }

  function facetSupported(facetId, fullText) {
    var f = FACET_MAP[facetId];
    if (!f) return false;
    for (var i = 0; i < f.probe.length; i++) if (f.probe[i].test(fullText)) return true;
    return false;
  }

  /* ================================================================
   * 5. request kind
   * ================================================================ */
  function detectRequest(q) {
    var t = ' ' + str(q).toLowerCase().replace(/\s+/g, ' ') + ' ';
    var out = { kind: 'fact', cues: [] };
    function hit(re, name) { if (re.test(t)) { out.cues.push(name); return true; } return false; }

    var procedural = /\bhow (do|can|should) i\b|\bwhere (can|do) i\b|\bhow to\b|\bwhat should i do\b|\bwhere .{0,20}(see|check|find|look)\b/.test(t);

    /* "report it lost for me" is a proxy request; "buy lunch for me" is not.
       A proxy request has to be addressed to the assistant / on the user's
       behalf, never a bare "for me" inside a description of what someone
       else does. */
    var proxy = hit(/\bon my behalf\b|\bdo it for me\b|\b(?:can|could|would|will) you\b[^?]{0,40}\bfor me\b|\breport it (?:lost )?for me\b|\b(?:handle|sort|take care of)\b[^?]{0,24}\bfor me\b/, 'proxy');
    /* a value request is about the user's own live number, never about a
       price ("how much do I have to pay") and never about a procedure
       ("where do I see how much is left") */
    var priceContext = /\bpay\b|\bcost\b|\bfee\b|\bcharge\b|\bprice\b/.test(t);
    var howMuch = /\bhow much (money )?(is|do i have|.{0,20}on my card|.{0,20}left)\b/.test(t);
    var timeCue = /\b(right now|currently|at the moment|at this moment)\b/.test(t);
    var moneyWord = /\b(money|balance|yuan|rmb|amount)\b/.test(t);
    var value = !procedural && !priceContext && (howMuch || (timeCue && moneyWord));
    if (value) out.cues.push('value');
    var verification = hit(/^(did|does|has|have|is|are) (my|the)\b/, 'verification')
      || hit(/\b(did|has|have) my .{0,24}(go through|come through|arrive|work|succeed)\b/, 'verification');
    var problem = hit(/\b(isn'?t|is not|doesn'?t|does not|won'?t|can'?t|cannot|not showing|not working|charged twice|double charg|went wrong)\b/, 'problem');

    if (proxy) out.kind = 'proxy';
    else if (value) out.kind = 'value';
    else if (verification) out.kind = 'verification';
    else if (problem) out.kind = 'problem';
    return out;
  }

  /* the user's own money / transaction / account, as opposed to a general
     rule. "How do I check my balance" is a procedure and stays answerable. */
  function personalRecord(q) {
    var t = ' ' + str(q).toLowerCase() + ' ';
    var money = /\b(money|balance|recharge|topup|top up|payment|refund|transaction|charge[sd]?|bill|account)\b/.test(t);
    var mine = /\b(my|our|me|mine|i)\b/.test(t);
    var procedural = /\bhow (do|can|should) i\b|\bwhere (can|do) i\b|\bhow to\b|\bwhat should i do\b|\bwhere .{0,20}(see|check|find|look)\b/.test(t);
    return money && mine && !procedural;
  }

  /* ---- personal live account state (P0-4) ----
   * A static guide cannot know the user's current balance, spending limit
   * threshold, default card, upload count or spending record. These clauses
   * are still part of what the user asked; they are identified here so the
   * coverage layer can materialise them and refuse to answer them from the
   * guide instead of silently pretending the guide answered. */
  var PERSONAL_STATE_CUE = [
    /\bwhat(?:'s| is)\s+my\b[^?]{0,40}\b(?:balance|limit|threshold|amount|credit|spending|default|status|record|history|transactions?)\b/i,
    /\bwhat(?:'s| is)\b[^?]{0,30}\bset to\b[^?]{0,24}\b(?:on|for|in) my (?:account|card)\b/i,
    /\bwhich (?:one|card|of them)\b[^?]{0,30}\b(?:is\s+(?:set\s+as\s+|the\s+)?default|active|in use|currently)\b/i,
    /\bhow many times\b[^?]{0,24}\b(?:have|did|do)\s+i\b/i,
    /\bhow much\b[^?]{0,24}\bdid\s+(?:i|my)\b/i,
    /\bhow much did my\b/i,
    /\b(?:did|have|has)\s+my\b[^?]{0,24}\b(?:go through|arrive|work|succeed|top up|recharge|clear)\b/i,
    /\bwhat(?:'s| is) my\b[^?]{0,24}\bmoney\b/i
  ];
  var PERSONAL_STATE_PROCEDURAL = /\b(?:how (?:do|can|should|would) i|how to|where (?:can|do|should) i|what (?:do|should) i do|where to)\b/i;
  var PERSONAL_STATE_NOUN = /\b(?:spending history|transaction history|payment history|recharge history|top-up history|account status|current (?:limit|balance)|remaining limit|set as default|my transactions|my records|my (?:current |card |available |remaining )?balance)\b/i;

  function personalStateClauses(q) {
    var clauses = splitAskClauses(q);
    var out = [];
    for (var i = 0; i < clauses.length; i++) {
      var c = clauses[i];
      var t = ' ' + c.toLowerCase() + ' ';
      if (PERSONAL_STATE_PROCEDURAL.test(t)) continue;
      var hit = false;
      for (var p = 0; p < PERSONAL_STATE_CUE.length; p++) {
        if (PERSONAL_STATE_CUE[p].test(t)) { hit = true; break; }
      }
      if (!hit && /\b(?:my|our)\b/i.test(t) && PERSONAL_STATE_NOUN.test(t)) hit = true;
      if (hit) out.push({ clauseIndex: i, clause: c });
    }
    return out;
  }

  /* ================================================================
   * 6. onboarding - first issuance / collection, which the guide does not
   * cover. Section 2.3 is titled "Campus Card Applications" but its body
   * enumerates card uses; no card explains how a new student obtains or
   * collects the first card (audit §4).
   * ================================================================ */
  function onboardingRequest(q) {
    var t = ' ' + str(q).toLowerCase() + ' ';
    if (/\b(lost|replacement|replace|damaged|refund|balance|close|closure|password|recharge|topup|top up|broken|snapped)\b/.test(t)) return null;
    /* "print a new card at the kiosk", "I have not asked for a new card" and
       "turn my card back on" are about an existing card, not first issuance. */
    if (/\b(?:print|kiosk|machine|press|tap|click|reactivate|turn .{0,16}back on|missing|report)\b/.test(t)) return null;
    if (/\bapply (for|to get)\b[^?]{0,32}\bfirst (student |campus )?card\b|\bapply (for|to get) (a |my )?(student |campus )?card\b/.test(t)
        && !/\bnew card\b/.test(t)) return 'first_issuance';
    if (/\bapplication\b[^?]{0,24}\bfirst (student |campus )?card\b|\bregister\b[^?]{0,24}\bfirst (student |campus )?card\b/.test(t)) return 'first_issuance';
    if (/\bfirst (student |campus )?card\b/.test(t) && !/\b(?:replace|replacement|new card)\b/.test(t)) return 'first_issuance';
    if (/\bcollect\b[^?]{0,24}\bfirst (student |campus )?card\b|\bpick\s?up\b[^?]{0,24}\bfirst (student |campus )?card\b|\bcard\b[^?]{0,16}\bpickup\b|\bwhen i arrive\b|\bon arrival\b/.test(t)) return 'collection';
    return null;
  }

  /* ================================================================
   * 7. venue test
   *
   * Only a location phrase inside a "can I use it in <place>" question is
   * tested, so a colloquial predicate ("my card is gone") or a time phrase
   * ("at the end") is never mistaken for an uncovered place.
   * ================================================================ */
  var NON_PLACE = { end: 1, least: 1, moment: 1, same: 1, time: 1, first: 1, order: 1, all: 1,
    once: 1, fact: 1, general: 1, total: 1, advance: 1, hand: 1, online: 1, detail: 1, writing: 1,
    person: 1, meantime: 1, night: 1, morning: 1, evening: 1, weekend: 1, day: 1, week: 1 };

  function venueTerms(q) {
    var raw = str(q).toLowerCase();
    if (!/\b(can|may|could)\b[^?]{0,40}\buse\b/.test(raw)) return [];
    var out = [], re = /\b(?:in|at|on|inside)\s+(?:the\s+|a\s+|an\s+|my\s+|our\s+)?([a-z][a-z-]{2,})/g, m;
    while ((m = re.exec(raw)) !== null) {
      var w = m[1];
      if (STOP[w] || NON_PLACE[w]) continue;
      out.push(w);
    }
    return uniq(out);
  }

  /* ================================================================
   * 8. card profile
   * ================================================================ */
  function cardIdentityText(card) {
    var id = card.identity || {};
    return [str(id.title), arr(id.questions).join(' '), str(card.answer)].join(' \n ');
  }

  function cardFullText(card, includeSteps) {
    var parts = [cardIdentityText(card)];
    var refs = arr(card.sectionRefs);
    for (var i = 0; i < refs.length; i++) {
      var r = refs[i] || {};
      parts.push(str(r.title), arr(r.methodTitles).join(' '), arr(r.notes).join(' '));
      var methods = arr(r.methods);
      for (var m = 0; m < methods.length; m++) {
        var mm = methods[m] || {};
        parts.push(str(mm.title), arr(mm.intro).join(' '), arr(mm.prereqs).join(' '),
          arr(mm.result).join(' '), arr(mm.troubleshooting).join(' '));
        if (includeSteps) {
          var st = arr(mm.steps);
          for (var s = 0; s < st.length; s++) parts.push(str(st[s] && st[s].text));
        }
      }
    }
    var notes = arr(card.sectionNotes);
    for (var n = 0; n < notes.length; n++) parts.push(arr(notes[n] && notes[n].notes).join(' '));
    var conds = arr(card.conditions), excs = arr(card.exceptions);
    for (var c = 0; c < conds.length; c++) parts.push(str(conds[c] && conds[c].text));
    for (var e = 0; e < excs.length; e++) parts.push(str(excs[e] && excs[e].text));
    return parts.join(' \n ');
  }

  function evidenceOf(card) {
    var ev = card.evidence || {};
    var sem = ev.semantic || null, faq = ev.faq || null;
    var usableFaq = [], blockedFaq = [], faqList = arr(faq && faq.evidence);
    for (var i = 0; i < faqList.length; i++) {
      if (!faqList[i]) continue;
      if (faqList[i].blocked) blockedFaq.push(faqList[i]); else usableFaq.push(faqList[i]);
    }
    var hasSemantic = !!(sem && sem.matched);
    return {
      semantic: hasSemantic ? {
        rank: isNum(sem.rank) ? sem.rank : null,
        rawScore: round4(sem.rawScore),
        matchedEntry: sem.matchedEntry == null ? null : str(sem.matchedEntry),
        kind: sem.kind == null ? null : str(sem.kind)
      } : null,
      faq: faq ? {
        usableCount: usableFaq.length,
        blockedCount: blockedFaq.length,
        bestUsableRank: isNum(faq.bestUsableRank) ? faq.bestUsableRank : null,
        bestUsableScore: round4(faq.bestUsableScore),
        faqIds: usableFaq.map(function (x) { return str(x.faqId); }),
        blockedIds: blockedFaq.map(function (x) { return str(x.faqId); })
      } : null,
      usableFaq: usableFaq,
      blockedFaq: blockedFaq,
      usable: hasSemantic || usableFaq.length > 0,
      strength: (hasSemantic && usableFaq.length) ? 'dual'
        : (hasSemantic ? 'semantic' : (usableFaq.length ? 'faq' : 'blocked'))
    };
  }

  function profileCard(card, index, qAxes, qTokens, facets, includeSteps) {
    var idText = cardIdentityText(card);
    var fullText = cardFullText(card, includeSteps);
    var identity = tokenSet(idText);
    var questionSet = tokenSet(arr(card.identity && card.identity.questions).join(' \n '));
    var hits = [], missing = [];
    for (var i = 0; i < qTokens.length; i++) {
      if (identity[qTokens[i]]) hits.push(qTokens[i]); else missing.push(qTokens[i]);
    }
    var covered = [];
    for (var f = 0; f < facets.length; f++) if (facetSupported(facets[f], fullText)) covered.push(facets[f]);
    return {
      knowledgeId: str(card.knowledgeId),
      poolIndex: index,
      order: card.order || null,
      title: (card.identity && card.identity.title) || null,
      tokens: identity,
      questionTokens: questionSet,
      termsHit: hits,
      termsMissing: missing,
      facetsCovered: covered,
      /* the operation the card's own name performs - a title-level signature,
         not the whole body, which mentions many neighbouring operations */
      actions: actionSignature((card.identity && card.identity.title) || ''),
      channels: channelValues(idText),
      axes: cardAxes((card.identity && card.identity.title) || '', arr(card.identity && card.identity.questions).join(' ')),
      conflict: axisConflict(qAxes, cardAxes((card.identity && card.identity.title) || '', arr(card.identity && card.identity.questions).join(' '))),
      evidence: evidenceOf(card),
      completeness: card.contentCompleteness ? {
        completenessClass: card.contentCompleteness.completenessClass,
        answerAvailable: card.contentCompleteness.answerAvailable === true,
        stepsAvailable: card.contentCompleteness.stepsAvailable,
        stepsRendered: card.contentCompleteness.stepsRendered,
        sourceSectionsAvailable: card.contentCompleteness.sourceSectionsAvailable,
        hasUnresolvedSources: card.contentCompleteness.hasUnresolvedSources === true,
        missingContent: arr(card.contentCompleteness.missingContent)
      } : null,
      fullText: fullText,
      identityText: idText
    };
  }

  /* unnormalised idf mass: how much of the question's rare vocabulary this
     card's identity (title + canonical questions + answer) explains. Reported
     as a diagnostic; used only to order cards that already pass the same
     facet gate. It never mixes with a cosine or a lexical FAQ score. */
  /* A hit inside the card's own canonical questions (cards[].questions) counts
     double. Those questions are the knowledge base's own phrasings of what the
     card answers ("Where are the Campus Card service desks?"), so they are the
     best lexical statement of the card's scope. A hit in the topic or the
     answer counts once. Everything else is a plain idf mass; no cosine and no
     FAQ score enters this number. */
  var QUESTION_WEIGHT = 2;
  function tokenWeight(profile, w) {
    return profile.questionTokens[w] ? QUESTION_WEIGHT : 1;
  }
  function identitySupport(profile, idf) {
    var sum = 0;
    for (var i = 0; i < profile.termsHit.length; i++) {
      var w = profile.termsHit[i];
      sum += idf.idf(w) * tokenWeight(profile, w);
    }
    return sum;
  }
  function identityCoverage(profile, idf) {
    var got = identitySupport(profile, idf), all = 0;
    for (var j = 0; j < profile.termsMissing.length; j++) all += idf.idf(profile.termsMissing[j]) * QUESTION_WEIGHT;
    all += got;
    return all ? got / all : 0;
  }

  /* ================================================================
   * 9. result construction
   * ================================================================ */
  function emptyResult(status, decision, reason) {
    return {
      version: VERSION,
      status: status,
      decision: decision,
      query: { original: null, intentTypes: [], facets: [], requestKind: null, axes: {}, flags: {} },
      coverage: { requestedScopes: [], coveredScopes: [], uncoveredScopes: [] },
      evidence: { supporting: [], conflicting: [], blocked: [], insufficient: [] },
      selectedKnowledgeIds: [],
      completeness: { sufficientForRequestedTask: false, incompleteReasons: [], contentGaps: [] },
      clarification: { required: false, target: null, question: null, possibleInterpretations: [], distinguishingEvidence: [] },
      partial: { boundaryRequired: false, answerableScope: [], uncoveredScope: [] },
      abstention: { reason: reason || null, missingEvidence: [], recoveryHint: null },
      diagnostics: {
        rulesTriggered: reason ? [reason] : [],
        rulesEvaluated: [],
        excludedEvidence: [],
        decisionReason: reason || '',
        ranking: [],
        thresholds: {}
      }
    };
  }

  function supportingEntry(p, idf, extra) {
    var e = p.evidence;
    var out = {
      knowledgeId: p.knowledgeId,
      title: p.title,
      channel: e.strength,
      source: 'candidate_pool+knowledge_context',
      semantic: e.semantic ? { rank: e.semantic.rank, rawScore: e.semantic.rawScore,
        matchedEntry: e.semantic.matchedEntry } : null,
      faq: e.faq ? { faqIds: e.faq.faqIds.slice(0, 5), bestUsableRank: e.faq.bestUsableRank,
        bestUsableScore: e.faq.bestUsableScore, usableCount: e.faq.usableCount } : null,
      poolRank: p.order && isNum(p.order.rank) ? p.order.rank : null,
      tier: p.order && isNum(p.order.tier) ? p.order.tier : null,
      identitySupport: round4(identitySupport(p, idf)),
      identityCoverage: round4(identityCoverage(p, idf)),
      termsMatched: p.termsHit.slice(0, 8),
      facetsCovered: p.facetsCovered.slice(),
      completenessClass: p.completeness ? p.completeness.completenessClass : null
    };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) out[k] = extra[k];
    return out;
  }

  /* ================================================================
   * 10. main entry
   * ================================================================ */
  function decide(query, candidatePool, knowledgeContext, options) {
    var t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    options = options || {};
    var opt = {
      minSemanticTop1: numOr(options.minSemanticTop1, DEFAULTS.minSemanticTop1),
      firstClassSemanticRank: numOr(options.firstClassSemanticRank, DEFAULTS.firstClassSemanticRank),
      firstClassFaqRank: numOr(options.firstClassFaqRank, DEFAULTS.firstClassFaqRank),
      maxContenders: numOr(options.maxContenders, DEFAULTS.maxContenders),
      contenderWindow: numOr(options.contenderWindow, DEFAULTS.contenderWindow),
      clarifyOnUserStateAmbiguity: boolOr(options.clarifyOnUserStateAmbiguity, DEFAULTS.clarifyOnUserStateAmbiguity),
      useKnowledgeBaseVocabulary: boolOr(options.useKnowledgeBaseVocabulary, DEFAULTS.useKnowledgeBaseVocabulary),
      includeStepTextInProbes: boolOr(options.includeStepTextInProbes, DEFAULTS.includeStepTextInProbes)
    };

    /* ---- R00 ---- */
    if (typeof query !== 'string' || !query.trim()) {
      var bad = emptyResult('invalid_input', 'abstain', 'invalid_query');
      bad.query.original = query == null ? null : str(query);
      bad.diagnostics.rulesEvaluated.push({ rule: 'R00', result: 'fired' });
      return bad;
    }
    if (!candidatePool || typeof candidatePool !== 'object' || !Array.isArray(candidatePool.cards)) {
      var bad2 = emptyResult('invalid_input', 'abstain', 'invalid_candidate_pool');
      bad2.query.original = query;
      bad2.diagnostics.rulesEvaluated.push({ rule: 'R00', result: 'fired' });
      return bad2;
    }

    var q = query;
    var qTokens = uniq(tokenize(q));
    var frame = detectFrame(q);
    var facetsAll = detectFacets(q, frame);
    if (!facetsAll.length) facetsAll = ['concept'];
    var request = detectRequest(q);
    var qAxes = queryAxes(q);
    var roles = stateRoles(q);
    /* background states are dropped, live ones are kept. This is the only
     * place a state is allowed to disappear, and it happens because the
     * sentence framed it as background, not because a priority table says so. */
    if (roles && qAxes.card_state && roles.current.length) qAxes.card_state = roles.current.slice();
    var inPlay = axesInPlay(q);
    var poolCards = candidatePool.cards;
    var ctxCards = arr(knowledgeContext && knowledgeContext.cards);

    var result = emptyResult('ok', 'answer', null);

    /* ---- scope decomposition (P0-1) ----
     * The question is split into ask clauses; every requested facet is traced
     * back to the clause that asked for it. A facet whose ask only appears in
     * a personal-state clause is recorded as a personal-state boundary, not
     * as an answerable facet. `concept` dropped because a concrete facet was
     * asked in the same clause is recorded, never silently discarded. */
    var askClauses = splitAskClauses(q);
    var scopeBasis = [], conceptSubsumed = [];
    for (var sb = 0; sb < askClauses.length; sb++) {
      if (!isAskClause(askClauses[sb])) continue;
      var sbf = clauseFacets(askClauses[sb]);
      var rawF = rawClauseFacetIds(askClauses[sb]);
      if (rawF.indexOf('concept') !== -1 && sbf.indexOf('concept') === -1) {
        conceptSubsumed.push({ clause: askClauses[sb], clauseIndex: sb, kept: sbf.slice() });
      }
      for (var sbj = 0; sbj < sbf.length; sbj++) scopeBasis.push({ facet: sbf[sbj], clause: askClauses[sb], clauseIndex: sb });
    }
    var personalClauses = personalStateClauses(q);
    var personalClauseSet = {};
    for (var pcl = 0; pcl < personalClauses.length; pcl++) personalClauseSet[personalClauses[pcl].clause.toLowerCase()] = true;
    var answerFacets = [], personalFacets = [];
    for (var fai = 0; fai < facetsAll.length; fai++) {
      var fname = facetsAll[fai];
      var asksOfFacet = [];
      for (var sbk = 0; sbk < scopeBasis.length; sbk++) if (scopeBasis[sbk].facet === fname) asksOfFacet.push(scopeBasis[sbk]);
      var onlyPersonal = asksOfFacet.length > 0;
      for (var sbl = 0; sbl < asksOfFacet.length; sbl++) {
        if (!personalClauseSet[asksOfFacet[sbl].clause.toLowerCase()]) { onlyPersonal = false; break; }
      }
      if (onlyPersonal) personalFacets.push(fname); else answerFacets.push(fname);
    }
    var personalOnly = personalClauses.length > 0 && answerFacets.length === 0;
    var personalMixed = personalClauses.length > 0 && answerFacets.length > 0;
    var facets;
    if (personalOnly) facets = personalFacets.length ? personalFacets.slice() : ['concept'];
    else facets = answerFacets.slice();
    if (!facets.length) facets = ['concept'];
    var requestedScopes;
    if (personalOnly) {
      /* P0-4: a live personal-state question is materialised as an explicit
         `personal_state` scope (never as a generic concept scope). */
      requestedScopes = ['personal_state'];
    } else {
      requestedScopes = facets.slice();
      if (personalMixed && requestedScopes.indexOf('personal_state') === -1) requestedScopes.push('personal_state');
    }
    result.coverage.requestedScopes = requestedScopes.slice();

    result.query = {
      original: q,
      intentTypes: facets.slice(),
      facets: facets.slice(),
      requestKind: request.kind,
      requestCues: request.cues.slice(),
      frame: frame,
      axes: qAxes,
      axesInPlay: inPlay,
      flags: {
        personalRecord: personalRecord(q),
        personalState: personalClauses.length > 0,
        onboarding: onboardingRequest(q),
        venues: venueTerms(q)
      }
    };
    result.personalState = personalClauses.length ? {
      clauses: personalClauses.slice(),
      personalOnly: personalOnly,
      mixed: personalMixed
    } : null;
    result.diagnostics.requestedScopes = requestedScopes.slice();
    result.diagnostics.scopeBasis = scopeBasis.slice();
    result.diagnostics.conceptSubsumed = conceptSubsumed.slice();
    result.diagnostics.personalStateClauses = personalClauses.slice();
    if (roles) {
      result.diagnostics.stateRoles = {
        current: roles.current.slice(), historical: roles.historical.slice(),
        actionable: roles.actionable.slice(), composite: roles.composite === true,
        issuedReplacement: roles.issuedReplacement === true
      };
    }
    result.diagnostics.thresholds = {
      minSemanticTop1: opt.minSemanticTop1,
      firstClassSemanticRank: opt.firstClassSemanticRank,
      firstClassFaqRank: opt.firstClassFaqRank
    };
    result.diagnostics.rulesEvaluated.push({ rule: 'R00', result: 'passed' });

    /* ---- R00b: the question carries no content word at all ----
     * Added after the robustness pass found that a degenerate query ("what is
     * it") was being carried by the retrieval score of whatever pool arrived,
     * i.e. the router silently answered a question it could not read. This is
     * an input-shape guard, not a tuned threshold: it fires only when the
     * tokenizer returns zero content tokens, which never happens for any of
     * the 56 frozen questions (verified), so no frozen decision depends on it.
     */
    if (!qTokens.length) {
      result.status = 'invalid_input';
      result.decision = 'abstain';
      result.abstention.reason = 'uninformative_query';
      result.abstention.missingEvidence = [{ scope: 'question', reason: 'no content word survives tokenisation' }];
      result.abstention.recoveryHint = 'Please name the card service you need, for example "how do I top up my card".';
      result.diagnostics.rulesTriggered.push('R00b');
      result.diagnostics.rulesEvaluated.push({ rule: 'R00b', result: 'fired', tokens: 0 });
      result.diagnostics.decisionReason = 'the question has no content word to route on';
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R00b', result: 'passed', tokens: qTokens.length });

    /* ---- R00c: no token the probe vocabulary can read ----
     * Every facet / axis / request probe in this module is written against
     * English. A question that is entirely CJK tokenises to a single opaque
     * string, so every probe returns nothing, facets fall back to "concept",
     * and the ranking degenerates to "whatever the retrieval layer put first".
     * Measured: "我的卡丢了怎么办", "校园卡怎么充值", "补办一张卡要多少钱" and
     * "食堂能用吗" all came back as answer/KC-033 with identical diagnostics.
     * That is a silent wrong answer, so it is refused instead of guessed.
     * No frozen question is affected (all 56 contain Latin content words).
     */
    var latinTokens = 0;
    for (var lt = 0; lt < qTokens.length; lt++) if (/[a-z]/.test(qTokens[lt])) latinTokens++;
    if (!latinTokens) {
      result.status = 'unsupported_language';
      result.decision = 'abstain';
      result.abstention.reason = 'unsupported_language';
      result.abstention.missingEvidence = [{ scope: 'question', reason: 'this policy layer only reads English wording' }];
      result.abstention.recoveryHint = 'Ask in English for now, or call the Campus Card service desk on 65989006.';
      result.diagnostics.rulesTriggered.push('R00c');
      result.diagnostics.rulesEvaluated.push({ rule: 'R00c', result: 'fired', latinTokens: 0 });
      result.diagnostics.decisionReason = 'the question contains no token this layer can interpret';
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R00c', result: 'passed', latinTokens: latinTokens });

    /* ---- R01 / R02 ---- */
    if (candidatePool.available !== true) {
      result.status = 'unavailable';
      result.decision = 'abstain';
      result.abstention.reason = 'retrieval_unavailable';
      result.abstention.recoveryHint = 'Retry once the retrieval engines are reachable.';
      result.diagnostics.rulesTriggered.push('R01');
      result.diagnostics.rulesEvaluated.push({ rule: 'R01', result: 'fired', poolReason: candidatePool.reason || null });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R01', result: 'passed', poolReason: candidatePool.reason || null });
    if (knowledgeContext && knowledgeContext.status && knowledgeContext.status !== 'ok' && ctxCards.length === 0) {
      result.status = knowledgeContext.status === 'unavailable' ? 'unavailable' : 'ok';
      result.decision = 'abstain';
      result.abstention.reason = 'context_unavailable';
      result.abstention.recoveryHint = 'No assembled context for this question; retrieval or assembly failed.';
      result.diagnostics.rulesTriggered.push('R02');
      result.diagnostics.rulesEvaluated.push({ rule: 'R02', result: 'fired', contextStatus: knowledgeContext.status });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R02', result: 'passed' });

    /* ---- profiles ---- */
    var byId = {};
    for (var ci = 0; ci < ctxCards.length; ci++) byId[str(ctxCards[ci].knowledgeId)] = ctxCards[ci];
    var profiles = [];
    for (var p = 0; p < poolCards.length; p++) {
      var pc = poolCards[p] || {};
      var kid = str(pc.knowledgeId);
      var ctxCard = byId[kid];
      if (!ctxCard) {
        result.evidence.insufficient.push({ knowledgeId: kid, reason: 'card_not_in_context',
          poolRank: pc.order && isNum(pc.order.rank) ? pc.order.rank : null });
        continue;
      }
      profiles.push(profileCard(ctxCard, p, qAxes, qTokens, facets, opt.includeStepTextInProbes));
    }
    if (!profiles.length) {
      result.decision = 'abstain';
      result.abstention.reason = 'no_card_in_context';
      result.abstention.recoveryHint = 'Every candidate was dropped during context assembly.';
      result.diagnostics.rulesTriggered.push('R02');
      return finish(result, t0);
    }

    var idf = buildIdf(profiles);
    for (var pi = 0; pi < profiles.length; pi++) {
      profiles[pi].identityScore = identitySupport(profiles[pi], idf);
      profiles[pi].identityCov = identityCoverage(profiles[pi], idf);
    }

    /* ---- R03 ---- */
    var usable = profiles.filter(function (x) { return x.evidence.usable; });
    for (var b = 0; b < profiles.length; b++) {
      if (profiles[b].evidence.usable) continue;
      for (var bf = 0; bf < profiles[b].evidence.blockedFaq.length; bf++) {
        var be = profiles[b].evidence.blockedFaq[bf];
        result.evidence.blocked.push({ knowledgeId: profiles[b].knowledgeId, faqId: str(be.faqId),
          score: round4(be.score), blockedBy: arr(be.blockedBy), reason: 'faq_axis_conflict' });
      }
      if (!profiles[b].evidence.blockedFaq.length) {
        result.evidence.insufficient.push({ knowledgeId: profiles[b].knowledgeId, reason: 'no_usable_evidence' });
      }
    }
    if (!usable.length) {
      result.decision = 'abstain';
      result.abstention.reason = 'no_usable_evidence';
      result.abstention.missingEvidence = [{ scope: 'any_card', reason: 'all candidates are blocked or unsupported' }];
      result.abstention.recoveryHint = 'Ask again with the service name, or call the service hotline 65989006.';
      result.diagnostics.rulesTriggered.push('R03');
      result.diagnostics.rulesEvaluated.push({ rule: 'R03', result: 'fired', usable: 0 });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R03', result: 'passed', usable: usable.length });

    /* ---- axis conflicts are hard negatives, never a positive signal ---- */
    var compatible = [], conflicting = [];
    for (var u = 0; u < usable.length; u++) {
      if (usable[u].conflict.length) {
        conflicting.push(usable[u]);
        result.evidence.conflicting.push({ knowledgeId: usable[u].knowledgeId, reason: 'axis_conflict',
          conflicts: usable[u].conflict,
          note: 'the card is about the other value of a variable the question pins' });
      } else compatible.push(usable[u]);
    }
    if (!compatible.length) compatible = usable;
    result.diagnostics.rulesEvaluated.push({
      rule: 'R-AXIS', result: conflicting.length ? 'filtered' : 'clean',
      excluded: conflicting.map(function (x) { return x.knowledgeId; })
    });

    /* ---- ranking ---- */
    var primaryFacet = facets[0];
    var qChannels = channelValues(q);
    function faqCount(x) { return x.evidence.faq ? x.evidence.faq.usableCount : 0; }
    /* does the card's own topic name the requested facet? "Spending limit" is
       the card for a limit question even if another card mentions a limit in
       passing. */
    function facetTileHit(x, facetId) {
      var f = FACET_MAP[facetId];
      if (!f || !f.title) return false;
      return f.title.test(' ' + str(x.title).toLowerCase() + ' ');
    }
    /* When the question asks "how do I do X" and never mentions a failure, a
     * card titled after the failure ("Wrong dorm room / meter") is a repair
     * path, not the operation being asked about. Such cards are demoted rather
     * than removed, and only in the procedural frame. */
    var troubleAsk = /\b(wrong|incorrect|mistake|error|not|isn'?t|doesn'?t|problem|issue|pending|fail|stuck)\b/i.test(q);
    var demoteTrouble = (frame === 'procedural') && !troubleAsk;
    function troubleCard(x) {
      return /\b(wrong|error|problem|pending|troubleshoot|not showing|issue)\b/i.test(str(x.title)) ? 1 : 0;
    }
    var ranking = compatible.slice().sort(function (a, b2) {
      var af = a.facetsCovered.indexOf(primaryFacet) !== -1 ? 1 : 0;
      var bf2 = b2.facetsCovered.indexOf(primaryFacet) !== -1 ? 1 : 0;
      if (af !== bf2) return bf2 - af;
      if (demoteTrouble) {
        var at2 = troubleCard(a), bt2 = troubleCard(b2);
        if (at2 !== bt2) return at2 - bt2;
      }
      /* if the question names a channel (Alipay / WeChat / kiosk), the card
         that names the same channel is the one being asked about */
      var aq = qChannels.length && a.channels.length ?
        a.channels.filter(function (c) { return qChannels.indexOf(c) !== -1; }).length : 0;
      var bq = qChannels.length && b2.channels.length ?
        b2.channels.filter(function (c) { return qChannels.indexOf(c) !== -1; }).length : 0;
      if (aq !== bq) return bq - aq;
      var at = facetTileHit(a, primaryFacet) ? 1 : 0;
      var bt = facetTileHit(b2, primaryFacet) ? 1 : 0;
      if (at !== bt) return bt - at;
      if (Math.abs(a.identityCov - b2.identityCov) > 1e-9) return b2.identityCov - a.identityCov;
      if (Math.abs(a.identityScore - b2.identityScore) > 1e-9) return b2.identityScore - a.identityScore;
      var as = a.evidence.strength === 'dual' ? 2 : 1;
      var bs = b2.evidence.strength === 'dual' ? 2 : 1;
      if (as !== bs) return bs - as;
      var ar = a.order && isNum(a.order.rank) ? a.order.rank : 999;
      var br = b2.order && isNum(b2.order.rank) ? b2.order.rank : 999;
      if (ar !== br) return ar - br;
      if (faqCount(a) !== faqCount(b2)) return faqCount(b2) - faqCount(a);
      return 0;
    });
    result.diagnostics.profiles = compatible.map(function (x) {
      return { knowledgeId: x.knowledgeId, poolRank: x.order && x.order.rank,
        facetsCovered: x.facetsCovered.slice(), identityCoverage: round4(x.identityCov),
        identitySupport: round4(x.identityScore), termsHit: x.termsHit.slice(),
        faqUsable: faqCount(x), evidence: x.evidence.strength };
    });
    for (var rk = 0; rk < ranking.length && rk < 6; rk++) {
      result.diagnostics.ranking.push({
        knowledgeId: ranking[rk].knowledgeId,
        primaryFacet: ranking[rk].facetsCovered.indexOf(primaryFacet) !== -1,
        identitySupport: round4(ranking[rk].identityScore),
        identityCoverage: round4(ranking[rk].identityCov),
        faqUsable: faqCount(ranking[rk]),
        evidence: ranking[rk].evidence.strength,
        poolRank: ranking[rk].order && ranking[rk].order.rank
      });
    }
    var winner = ranking[0];

    /* ---- R04 off-domain ---- */
    var semCh = candidatePool.channels && candidatePool.channels.semantic;
    var top1 = semCh && isNum(semCh.top1Score) ? semCh.top1Score : null;
    var anyUsableFaq = false;
    for (var fq = 0; fq < profiles.length; fq++) if (profiles[fq].evidence.faq && profiles[fq].evidence.faq.usableCount > 0) anyUsableFaq = true;
    if (top1 != null && top1 < opt.minSemanticTop1 && !anyUsableFaq) {
      result.decision = 'abstain';
      result.abstention.reason = 'off_domain';
      result.abstention.missingEvidence = [{ scope: 'topic', reason: 'retrieval scored the whole question at ' + round4(top1) + ' cosine with no FAQ match' }];
      result.abstention.recoveryHint = 'The guide covers Campus Card services only. Please ask about the card, or call 65989006.';
      result.diagnostics.rulesTriggered.push('R04');
      result.diagnostics.rulesEvaluated.push({ rule: 'R04', result: 'fired', semanticTop1: round4(top1) });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R04', result: 'passed', semanticTop1: round4(top1) });

    /* ---- R05 venue ---- */
    var kb = options.knowledgeBase || (typeof window !== 'undefined' ? (window.CARDJI_KB || null) : null);
    var vocab = (opt.useKnowledgeBaseVocabulary && kb) ? kbVocabulary(kb) : null;
    if (vocab) {
      var venues = result.query.flags.venues, missingVenues = [];
      for (var v = 0; v < venues.length; v++) if (!vocab.has(venues[v])) missingVenues.push(venues[v]);
      if (missingVenues.length) {
        result.decision = 'abstain';
        result.abstention.reason = 'uncovered_venue';
        result.abstention.missingEvidence = missingVenues.map(function (w) {
          return { scope: 'place:' + w, reason: 'this place is not named anywhere in the knowledge base' };
        });
        result.abstention.recoveryHint = 'The guide does not list ' + missingVenues.join(', ') +
          ' as an accepted location. Ask the service desk on 65989006 to confirm.';
        result.diagnostics.rulesTriggered.push('R05');
        result.diagnostics.rulesEvaluated.push({ rule: 'R05', result: 'fired', venues: missingVenues });
        return finish(result, t0);
      }
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R05', result: vocab ? 'passed' : 'skipped_no_kb' });

    /* ---- R06 onboarding ---- */
    var onboard = result.query.flags.onboarding;
    if (onboard) {
      var supportsOnboarding = false;
      for (var oi = 0; oi < compatible.length; oi++) {
        var ttl = compatible[oi].title ? compatible[oi].title.toLowerCase() : '';
        if (/\b(apply|application|obtain|first card|collect)\b/.test(ttl)
            && compatible[oi].completeness && compatible[oi].completeness.stepsAvailable > 0) {
          supportsOnboarding = true; break;
        }
      }
      if (!supportsOnboarding) {
        result.decision = 'abstain';
        result.abstention.reason = 'onboarding_not_covered';
        result.abstention.missingEvidence = [{
          scope: onboard === 'collection' ? 'collecting a first card' : 'applying for a first card',
          reason: 'the guide explains replacement and lost cards but never first issuance or collection'
        }];
        result.abstention.recoveryHint = 'Ask the Campus Card Management Centre (65989006) how to obtain or collect your first card.';
        result.completeness.incompleteReasons.push('knowledge_base_does_not_cover_first_issuance');
        result.diagnostics.rulesTriggered.push('R06');
        result.diagnostics.rulesEvaluated.push({ rule: 'R06', result: 'fired', scope: onboard });
        return finish(result, t0);
      }
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R06', result: onboard ? 'supported' : 'not_applicable' });

    /* ---- R07 / R08 ---- */
    var wantsValue = request.kind === 'value';
    var wantsVerification = request.kind === 'verification';
    var personal = result.query.flags.personalRecord;
    var personalStateOnly = personalOnly && personalClauses.length > 0;
    if (wantsValue || (wantsVerification && personal) || personalStateOnly) {
      var r07 = wantsValue || personalStateOnly;
      result.decision = 'abstain';
      result.abstention.reason = r07 ? 'personal_value_request' : 'personal_record_verification';
      result.abstention.missingEvidence = [{
        scope: 'your own account data',
        reason: 'the guide explains where to look, it does not hold balance, transaction or recharge state'
      }];
      for (var psm = 0; psm < personalClauses.length; psm++) {
        result.abstention.missingEvidence.push({ scope: 'personal_state', reason: 'live account state is not held by the guide', clause: personalClauses[psm].clause });
      }
      result.abstention.recoveryHint = 'Open the Tongji Mobile Portal or Alipay and check there; the assistant has no access to your account.';
      result.diagnostics.rulesTriggered.push(r07 ? 'R07' : 'R08');
      result.diagnostics.rulesEvaluated.push({
        rule: r07 ? 'R07' : 'R08', result: 'fired',
        winnerForReference: winner.knowledgeId,
        whyRefused: 'the knowledge base can describe the procedure, it cannot read the account'
      });
      result.evidence.insufficient.push({ knowledgeId: winner.knowledgeId,
        reason: 'procedure_only_no_account_access', coversWhat: 'how to check it yourself' });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R07', result: 'passed' });
    result.diagnostics.rulesEvaluated.push({ rule: 'R08', result: 'passed' });

    /* ---- R09 ambiguity, grounded in the knowledge base -------------------
     * A5.1 picked its clarification candidates by semantic rank
     * (rank <= firstClassSemanticRank) and then looked for axis conflicts among
     * them. That made the same question flip between answer and clarify
     * depending on how A1 happened to order two near-identical cards (KC-010 was
     * rank 2 under C31 and rank 11 under C13). Retrieval order is not evidence
     * about the question, so it no longer takes part in this decision.
     *
     * Branches now come from the knowledge base: an axis value is a branch when
     * the KB has at least one card that serves only that value. A question is
     * ambiguous when at least two branches are in the pool, at least two of
     * their cards sit in the top of *our own coverage ranking*, the branches
     * differ in a way that changes what the user has to do, and the question
     * does not already pick one. */
    var contenders = ranking.slice(0, Math.max(2, opt.maxContenders));
    var ambiguity = null;
    if (opt.clarifyOnUserStateAmbiguity) {
      var kbForBranches = options.knowledgeBase || (typeof window !== 'undefined' ? (window.CARDJI_KB || null) : null);
      var branchIndex = kbForBranches ? kbBranchIndex(kbForBranches) : null;
      for (var ax = 0; ax < AXES.length; ax++) {
        var axis = AXES[ax];
        if (axis.type !== 'user_state') continue;
        if (!inPlay[axis.id]) continue;
        /* the answer must actually depend on this axis: asking "how many
           passwords are there" mentions the axis without depending on it */
        var facetRelevant = false;
        for (var fr = 0; fr < facets.length; fr++) {
          if (arr(axis.facets).indexOf(facets[fr]) !== -1) facetRelevant = true;
        }
        if (!facetRelevant) {
          result.diagnostics.rulesEvaluated.push({ rule: 'R09', result: 'axis_not_relevant',
            axis: axis.id, facets: facets.slice() });
          continue;
        }
        /* one branch per value, taken from the cards that serve only that value */
        var qActions = actionSignature(q);
        var branches = [], usedCards = {};
        for (var pv = 0; pv < axis.values.length; pv++) {
          var val = axis.values[pv].v;
          var reps = [];
          for (var cp = 0; cp < compatible.length; cp++) {
            var cvals = compatible[cp].axes[axis.id] || [];
            if (cvals.indexOf(val) === -1) continue;
            reps.push({ card: compatible[cp], pure: cvals.length === 1 });
          }
          if (!reps.length) continue;
          var knownInKb = !branchIndex ? true : arr(branchIndex[axis.id] && branchIndex[axis.id][val]).length > 0;
          if (!knownInKb) continue;
          reps.sort(function (x, y) {
            /* The branch representative is the card that would answer *this*
               question if that value turned out to be the right one. Two
               things rank above "purity": performing the operation the user
               asked for, and covering the requested facet. For "should I still
               get a replacement" the lost branch is therefore KC-033 (replace)
               rather than KC-030 (report lost), even though KC-033 also serves
               `damaged` and is not a single-value card. */
            var xa = intersect2(x.card.actions, qActions) ? 1 : 0;
            var ya = intersect2(y.card.actions, qActions) ? 1 : 0;
            if (xa !== ya) return ya - xa;
            var xp = x.card.facetsCovered.indexOf(primaryFacet) !== -1 ? 1 : 0;
            var yp = y.card.facetsCovered.indexOf(primaryFacet) !== -1 ? 1 : 0;
            if (xp !== yp) return yp - xp;
            if (x.pure !== y.pure) return x.pure ? -1 : 1;      /* one-value cards first */
            var xi = ranking.indexOf(x.card), yi = ranking.indexOf(y.card);
            return (xi === -1 ? 999 : xi) - (yi === -1 ? 999 : yi);
          });
          var pick = null;
          for (var rp = 0; rp < reps.length; rp++) {
            if (!usedCards[reps[rp].card.knowledgeId]) { pick = reps[rp]; break; }
          }
          if (!pick) continue;
          usedCards[pick.card.knowledgeId] = 1;
          branches.push({ value: val, profile: pick.card, knowledgeId: pick.card.knowledgeId,
            inKb: branchIndex && branchIndex[axis.id] ? arr(branchIndex[axis.id][val]).length : null });
        }
        if (branches.length < 2) continue;
        /* both branches must be near the top of our own ranking, otherwise the
           "other" reading is not something the guide is really offering here */
        var rankWindow = Math.max(2, opt.contenderWindow);
        var nearTop = branches.filter(function (br) { return ranking.indexOf(br.profile) !== -1 && ranking.indexOf(br.profile) < rankWindow; });
        if (nearTop.length < 2) {
          result.diagnostics.rulesEvaluated.push({ rule: 'R09', result: 'branches_outside_ranking',
            axis: axis.id, branches: branches.map(function (br) { return br.knowledgeId; }),
            window: rankWindow });
          continue;
        }
        /* a value the question already names is not a question any more */
        var pinned = qAxes[axis.id];
        if (pinned && pinned.length) {
          var kept = branches.filter(function (x) { return pinned.indexOf(x.value) !== -1; });
          if (kept.length <= 1) {
            result.diagnostics.rulesEvaluated.push({ rule: 'R09', result: 'pinned_by_question',
              axis: axis.id, pinned: pinned.slice() });
            continue;
          }
          branches = kept;
        }
        var diff = branchDifference(axis, branches);
        if (!diff.material) {
          result.diagnostics.rulesEvaluated.push({ rule: 'R09', result: 'branches_equivalent',
            axis: axis.id, test: diff.test, detail: diff.detail });
          continue;
        }
        ambiguity = { axis: axis, branches: branches, difference: diff };
        break;
      }
    }
    result.diagnostics.ambiguity = ambiguity ? {
      axis: ambiguity.axis.id, axisType: ambiguity.axis.type,
      test: ambiguity.difference.test, detail: ambiguity.difference.detail,
      branches: ambiguity.branches.map(function (x) {
        return { value: x.value, knowledgeId: x.knowledgeId, inKb: x.inKb };
      })
    } : null;
    /* If the question itself contains a word that only one branch uses, the
       question is not ambiguous: that branch is the one being asked about.
       (e.g. "the password for the website" only KC-010 talks about a website.) */
    if (ambiguity) {
      var AXIS_WORDS = { phone: 1, mobile: 1, smartphone: 1, iphone: 1, android: 1, nfc: 1,
        virtual: 1, physical: 1, plastic: 1, password: 1, passwords: 1, pin: 1, passcode: 1,
        lost: 1, found: 1, missing: 1, damaged: 1, card: 1, cards: 1 };
      var exclusive = ambiguity.branches.map(function (br) {
        var others = ambiguity.branches.filter(function (o) { return o !== br; });
        var hits = [];
        for (var ti = 0; ti < qTokens.length; ti++) {
          var w = qTokens[ti];
          if (AXIS_WORDS[w]) continue;   /* the axis word itself never decides */
          if (!br.profile.tokens[w]) continue;
          var inOther = false;
          for (var oi2 = 0; oi2 < others.length; oi2++) if (others[oi2].profile.tokens[w]) inOther = true;
          if (!inOther) hits.push(w);
        }
        return { branch: br, hits: hits };
      });
      var best = null, tie = false;
      for (var ei = 0; ei < exclusive.length; ei++) {
        if (!exclusive[ei].hits.length) continue;
        if (!best || exclusive[ei].hits.length > best.hits.length) { best = exclusive[ei]; tie = false; }
        else if (exclusive[ei].hits.length === best.hits.length) tie = true;
      }
      if (best && !tie) {
        result.diagnostics.rulesEvaluated.push({
          rule: 'R09', result: 'resolved_by_term',
          axis: ambiguity.axis.id, kept: best.branch.knowledgeId, terms: best.hits
        });
        var keepId = best.branch.knowledgeId;
        ranking = [best.branch.profile].concat(ranking.filter(function (x) { return x.knowledgeId !== keepId; }));
        winner = ranking[0];
        ambiguity = null;
        result.diagnostics.ambiguity = null;
      }
    }
    if (ambiguity) {
      result.decision = 'clarify';
      result.clarification = {
        required: true,
        target: ambiguity.axis.label,
        question: clarifyQuestion(ambiguity.axis, q),
        possibleInterpretations: ambiguity.branches.map(function (x) {
          return { value: x.value, knowledgeId: x.knowledgeId, title: x.profile.title };
        }),
        distinguishingEvidence: ambiguity.branches.map(function (x) {
          return { knowledgeId: x.knowledgeId, value: x.value,
            semanticRank: x.profile.evidence.semantic ? x.profile.evidence.semantic.rank : null,
            faqIds: x.profile.evidence.faq ? x.profile.evidence.faq.faqIds : [] };
        }),
        axisType: ambiguity.axis.type
      };
      result.coverage = {
        requestedScopes: facets.slice(),
        coveredScopes: [],
        uncoveredScopes: [ambiguity.axis.label]
      };
      result.completeness.incompleteReasons.push('two different procedures depend on a value the question does not fix');
      result.diagnostics.rulesTriggered.push('R09');
      result.diagnostics.rulesEvaluated.push({
        rule: 'R09', result: 'fired', axis: ambiguity.axis.id,
        differenceTest: ambiguity.difference.test,
        values: ambiguity.branches.map(function (x) { return x.value; }),
        contenders: ambiguity.branches.map(function (x) { return x.knowledgeId; })
      });
      result.evidence.supporting = ambiguity.branches.map(function (x) { return supportingEntry(x.profile, idf); });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R09', result: 'passed', contenders: contenders.length });

    /* ---- R09b: a necessary scope the question never pins down ----
     * R09 proves ambiguity from two KB branch cards near the top of the
     * ranking. Some requests cannot be answered completely even when only one
     * card is obviously relevant ("change my password" - which one?; "my card
     * is not working" - where / which card form / what error?). Those miss a
     * value only the user knows, so the router must not pretend the request
     * is fully identified. Conservative: fires only on the request shape and
     * never when the question already narrows the value. */
    if (!ambiguity) {
      var needClarify = missingClarification(q);
      if (needClarify) {
        result.decision = 'clarify';
        result.clarification = {
          required: true,
          target: needClarify.target,
          question: needClarify.question,
          possibleInterpretations: [],
          distinguishingEvidence: []
        };
        result.coverage = {
          requestedScopes: facets.slice(),
          coveredScopes: [],
          uncoveredScopes: [needClarify.target]
        };
        result.completeness.incompleteReasons.push(needClarify.target);
        result.diagnostics.rulesTriggered.push('R09b');
        result.diagnostics.rulesEvaluated.push({ rule: 'R09b', result: 'fired', target: needClarify.target });
        return finish(result, t0);
      }
      result.diagnostics.rulesEvaluated.push({ rule: 'R09b', result: 'passed' });
    }

    /* ---- winner fixed; multi-variant only across a pure channel axis ---- */
    result.selectedKnowledgeIds = [winner.knowledgeId];
    var variantIds = [];
    for (var ch = 0; ch < ranking.length; ch++) {
      var cand = ranking[ch];
      if (cand.knowledgeId === winner.knowledgeId) continue;
      var identicalUserState = true;
      for (var ax2 = 0; ax2 < AXES.length; ax2++) {
        if (AXES[ax2].type !== 'user_state') continue;
        var v1 = winner.axes[AXES[ax2].id] || [], v2 = cand.axes[AXES[ax2].id] || [];
        if (v1.join('|') !== v2.join('|')) { identicalUserState = false; break; }
      }
      if (!identicalUserState) continue;
      /* the variant must perform the same operation through another channel:
         "check balance in WeChat" and "check balance in Alipay" are one answer
         with two doors, while "Alipay recharge pending" is a different job */
      if (!sameSet(actionSignature(str(winner.title)), actionSignature(str(cand.title)))) continue;
      var differsOnChannel = false;
      for (var ax3 = 0; ax3 < AXES.length; ax3++) {
        if (AXES[ax3].type !== 'channel') continue;
        var w1 = winner.axes[AXES[ax3].id] || [], w2 = cand.axes[AXES[ax3].id] || [];
        /* both cards must actually name a different value of the same channel;
           a card that names no channel at all is not a variant of one that does */
        if (w1.length && w2.length && w1[0] !== w2[0]) differsOnChannel = true;
      }
      if (differsOnChannel) {
        /* if the question names one channel, the other one is not a variant of
           the answer - it is a different door the user did not ask about */
        var pinnedChannel = qAxes.balance_channel || [];
        var candChannel = [];
        for (var ax4 = 0; ax4 < AXES.length; ax4++) {
          if (AXES[ax4].type !== 'channel') continue;
          candChannel = candChannel.concat(cand.axes[AXES[ax4].id] || []);
        }
        if (pinnedChannel.length && !intersect2(pinnedChannel, candChannel)) continue;
        variantIds.push(cand.knowledgeId); result.selectedKnowledgeIds.push(cand.knowledgeId);
      }
    }
    result.evidence.supporting = result.selectedKnowledgeIds.map(function (k) {
      var pr = winner;
      for (var i2 = 0; i2 < ranking.length; i2++) if (ranking[i2].knowledgeId === k) pr = ranking[i2];
      return supportingEntry(pr, idf);
    });
    result.diagnostics.variants = variantIds;

    /* ---- facet coverage, across every selected card ----------------------
     * A5.1 only ever asked whether the winner covered the *primary* facet, so a
     * question with two demands could never be reported as half-answered: the
     * secondary demand was simply not looked at (R13 was unreachable by
     * construction). Coverage is now the union over the selected cards, and a
     * secondary demand may pull in one more card that actually covers it.
     * A card may only join if it is compatible, covers the missing facet in its
     * own text, and shares at least one content word with the question - a card
     * that merely mentions the word is not evidence. */
    var coveredUnion = [];
    for (var cu = 0; cu < winner.facetsCovered.length; cu++) {
      if (facets.indexOf(winner.facetsCovered[cu]) !== -1 && coveredUnion.indexOf(winner.facetsCovered[cu]) === -1) {
        coveredUnion.push(winner.facetsCovered[cu]);
      }
    }
    var fillerIds = [];
    var fillerAnchors = [];
    for (var fa = 0; fa < qTokens.length; fa++) if (!GENERIC[qTokens[fa]]) fillerAnchors.push(qTokens[fa]);
    for (var fi = 0; fi < facets.length; fi++) {
      if (coveredUnion.indexOf(facets[fi]) !== -1) continue;
      for (var ri = 0; ri < ranking.length && result.selectedKnowledgeIds.length < 3; ri++) {
        var rc = ranking[ri];
        if (result.selectedKnowledgeIds.indexOf(rc.knowledgeId) !== -1) continue;
        if (rc.facetsCovered.indexOf(facets[fi]) === -1) continue;
        if (!rc.termsHit.length) continue;
        if (rc.conflict && rc.conflict.length) continue;
        var wantPlaces = placeMentions(q), havePlaces = placeMentions(rc.fullText || '');
        var placeOk = true;
        for (var wp = 0; wp < wantPlaces.length; wp++) {
          if (wantPlaces[wp] === 'campus') continue;
          if (havePlaces.indexOf(wantPlaces[wp]) === -1) placeOk = false;
        }
        if (!placeOk) continue;
        /* Same idea one level up: a card whose title names a different
           channel cannot fill a facet the question asked about another one.
           "what are the utility desk office hours" must not be filled with
           the kiosk's hours just because both cards mention a dormitory. */
        var wantVen = venueMentions(q), haveVen = venueMentions(str(rc.title));
        if (wantVen.length && haveVen.length && !intersect2(wantVen, haveVen)) continue;
        if (!facetEvidenceNear(facets[fi], rc.fullText, fillerAnchors)) continue;
        result.selectedKnowledgeIds.push(rc.knowledgeId);
        fillerIds.push(rc.knowledgeId);
        coveredUnion.push(facets[fi]);
        result.evidence.supporting = result.selectedKnowledgeIds.map(function (k) {
          var pr = winner;
          for (var i3 = 0; i3 < ranking.length; i3++) if (ranking[i3].knowledgeId === k) pr = ranking[i3];
          return supportingEntry(pr, idf);
        });
        break;
      }
    }
    var uncovered = [];
    for (var uf = 0; uf < facets.length; uf++) if (coveredUnion.indexOf(facets[uf]) === -1) uncovered.push(facets[uf]);
    result.diagnostics.fillers = fillerIds;
    result.coverage = {
      requestedScopes: facets.slice(),
      coveredScopes: coveredUnion.slice(),
      uncoveredScopes: uncovered.slice()
    };
    var cc = winner.completeness;
    result.completeness.contentGaps = cc ? cc.missingContent.slice() : [];
    result.completeness.stepsPresent = cc ? cc.stepsAvailable : null;
    result.completeness.completenessClass = cc ? cc.completenessClass : null;

    /* ---- R15 personal-state boundary (P0-4) ----
     * One part of the question is answerable from the guide, another part asks
     * for the user's live account state. The guide may answer only the first
     * part; A5.1b materialises the personal-state clauses as uncovered
     * `personal_state` scopes and A5.1c keeps the decision partial. */
    if (personalMixed) {
      result.decision = 'partial';
      result.partial = {
        boundaryRequired: true,
        answerableScope: coveredScopeLabels(result.coverage.coveredScopes, winner),
        uncoveredScope: personalClauses.map(function (p) { return p.clause; })
      };
      result.completeness.incompleteReasons.push('part of the question asks for the user\'s live personal account state');
      result.diagnostics.rulesTriggered.push('R15');
      result.diagnostics.rulesEvaluated.push({ rule: 'R15', result: 'fired', clauses: personalClauses.length });
      return finish(result, t0);
    }

    /* ---- R10..R13 ---- */
    if (request.kind === 'proxy') {
      result.decision = 'partial';
      result.partial = {
        boundaryRequired: true,
        answerableScope: ['how to do it yourself, step by step'],
        uncoveredScope: ['doing it on your behalf (no account access, no proxy action)']
      };
      result.completeness.incompleteReasons.push('the assistant can explain but cannot act on the account');
      result.diagnostics.rulesTriggered.push('R10');
      result.diagnostics.rulesEvaluated.push({ rule: 'R10', result: 'fired', requestKind: request.kind });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R10', result: 'passed' });

    if (request.kind === 'problem' && personal) {
      result.decision = 'partial';
      result.partial = {
        boundaryRequired: true,
        answerableScope: coveredScopeLabels(result.coverage.coveredScopes, winner),
        uncoveredScope: ['whether this specific transaction / recharge is correct - that needs your account record']
      };
      result.completeness.incompleteReasons.push('general cause explained; the individual record cannot be inspected');
      result.diagnostics.rulesTriggered.push('R11');
      result.diagnostics.rulesEvaluated.push({ rule: 'R11', result: 'fired', requestKind: request.kind });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R11', result: 'passed' });

    var gap = gapMarkerOf(winner, facets, qTokens);
    if (gap && gap.relevant) {
      result.decision = 'partial';
      result.partial = {
        boundaryRequired: true,
        answerableScope: coveredScopeLabels(result.coverage.coveredScopes, winner),
        uncoveredScope: [gap.scope]
      };
      result.completeness.incompleteReasons.push(gap.reason);
      result.diagnostics.rulesTriggered.push('R12');
      result.diagnostics.rulesEvaluated.push({ rule: 'R12', result: 'fired', marker: gap.marker });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R12', result: 'passed' });

    if (result.coverage.uncoveredScopes.length) {
      result.decision = 'partial';
      result.partial = {
        boundaryRequired: true,
        answerableScope: coveredScopeLabels(result.coverage.coveredScopes, winner),
        uncoveredScope: result.coverage.uncoveredScopes.map(function (f) {
          return 'the guide does not state the ' + (FACET_MAP[f] ? FACET_MAP[f].label : f) + ' for this card';
        })
      };
      result.completeness.incompleteReasons.push('requested facet not found in the selected card');
      result.diagnostics.rulesTriggered.push('R13');
      result.diagnostics.rulesEvaluated.push({ rule: 'R13', result: 'fired', uncovered: result.coverage.uncoveredScopes });
      return finish(result, t0);
    }
    result.diagnostics.rulesEvaluated.push({ rule: 'R13', result: 'passed' });

    result.decision = 'answer';
    result.completeness.sufficientForRequestedTask = true;
    result.diagnostics.rulesTriggered.push('R14');
    result.diagnostics.rulesEvaluated.push({ rule: 'R14', result: 'fired' });
    return finish(result, t0);
  }

  function coveredScopeLabels(coveredScopes, winner) {
    var out = [];
    for (var i = 0; i < coveredScopes.length; i++) {
      var f = coveredScopes[i];
      if (FACET_MAP[f]) out.push(FACET_MAP[f].label);
    }
    if (!out.length) out.push('the general description of ' + ((winner && winner.title) || (winner && winner.knowledgeId) || 'the card'));
    return out;
  }

  function missingClarification(q) {
    var t = ' ' + str(q).toLowerCase().replace(/\s+/g, ' ') + ' ';
    var asksChangePw = /\b(?:change|reset|modify|forgot|forget|new|recover)\b[^?]{0,24}\b(?:password|pin|passcode)\b/.test(t)
      || /\b(?:password|pin|passcode)\b[^?]{0,24}\b(?:change|changed|reset|modify|forgot|new|recover)\b/.test(t);
    var namesPwType = /\b(?:consumption|payment|inquiry|enquiry|query|initial)\b/.test(t);
    if (asksChangePw && !namesPwType) {
      return {
        target: 'which password (consumption, inquiry or initial)',
        question: 'Which password do you mean - the consumption (payment) password, the inquiry password, or the initial password? They are changed in different places.'
      };
    }
    var cardFails = /\b(?:my |the )?(?:campus )?card\b[^?]{0,24}\b(?:is not working|isn't working|not working|doesn't work|does not work|stopped working|not functioning)\b/.test(t)
      || /\b(?:my |the )?(?:campus )?card\b[^?]{0,24}\b(?:won't|will not|can't|cannot)\s+(?:be used|work|tap|scan|swipe)\b/.test(t);
    var narrowed = /\b(?:canteen|library|gate|photocopier|kiosk|machine|shower|dorm|nfc|phone|password|pin|tap|scan|swipe|balance|top ?up|recharge|online|portal|wechat|alipay|damaged|broken|lost|frozen|blocked|error|message|declined)\b/.test(t);
    if (cardFails && !narrowed) {
      return {
        target: 'how the card fails (where, which card form, what error)',
        question: 'Where and how does the card fail - at a canteen reader, a campus gate, a library self-service machine, or on your phone? Is it the physical card or the virtual card, and does any message appear?'
      };
    }
    return null;
  }

  function clarifyQuestion(axis, q) {
    if (axis.id === 'secret_kind') {
      return 'Which password do you want to change - the consumption (payment) password or the inquiry password? They are changed in different places.';
    }
    if (axis.id === 'device_platform') {
      return 'Which phone are you adding the card to - an iPhone or an Android phone? The setup steps are different.';
    }
    if (axis.id === 'card_form') {
      return 'Are you asking about the physical Campus Card or the NFC virtual card on your phone?';
    }
    if (axis.id === 'card_state') {
      return 'Is the card lost, or do you have it back and want to reactivate it?';
    }
    return 'Could you confirm the ' + axis.label + '? Two different procedures depend on it.';
  }

  /* The knowledge base sometimes says, in its own words, that it does not
   * hold the thing being asked about. That sentence is evidence of a gap, not
   * evidence of an answer, so it turns an otherwise complete card into a
   * partial answer.
   *
   * A5.1 matched five fixed phrases and ignored what the question was about, so
   * a self-declared gap in an unrelated corner of the card would have demoted
   * any answer. The marker must now (a) use one of the gap phrasings, (b) be
   * a sentence in the winning card, and (c) share a content word with the
   * question or with the requested facet, otherwise it is not about this
   * question at all. */
  var GAP_MARKERS = [
    /\b(?:does not|doesn't|do not|did not) (?:specify|state|explain|list|mention)\b/i,
    /\b(?:is|are) not (?:specified|stated|documented)\b/i,
    /\bno formal\b/i,
    /\bnot specified\b/i,
    /* "Live machine status is not available." */
    /\b(status|information|details|data|record|records|list|number|figure|figures)\b[^.]{0,48}\b(?:is|are)\s+not\s+(?:publicly\s+)?available\b/i,
    /* "the exact date must be checked in the latest university notice" */
    /\bmust be checked in the latest\b/i,
    /\bcheck the latest (?:university )?notice\b/i
  ];
  function gapSentence(text) {
    var t = String(text || '');
    for (var i = 0; i < GAP_MARKERS.length; i++) {
      var m = t.match(GAP_MARKERS[i]);
      if (!m) continue;
      var at = m.index;
      var from = t.lastIndexOf('.', at);
      var to = t.indexOf('.', at + m[0].length);
      var sentence = t.slice(from === -1 ? 0 : from + 1, to === -1 ? t.length : to + 1);
      return { marker: normWs(m[0]), sentence: normWs(sentence) };
    }
    return null;
  }
  function facetLabelTokens(facetIds) {
    var out = [];
    for (var i = 0; i < facetIds.length; i++) {
      var f = FACET_MAP[facetIds[i]];
      if (f) out = out.concat(tokenize(f.label));
    }
    return out;
  }
  /* Named places. A filler card that answers a different place is worse than
     saying the place is not covered: "library opening hours" must not be
     answered with "kiosk opening hours". */
  var PLACE_LEX = ['library', 'canteen', 'cafeteria', 'supermarket', 'bakery', 'dorm',
    'dormitory', 'pool', 'swimming', 'gym', 'laboratory', 'lab', 'hall', 'building',
    'siping', 'jiading', 'huxi', 'hubei', 'zhangwu', 'campus'];
  function placeMentions(text) {
    var t = ' ' + str(text).toLowerCase() + ' ', out = [];
    for (var i = 0; i < PLACE_LEX.length; i++) {
      if (new RegExp('\\b' + PLACE_LEX[i] + '\\b').test(t)) out.push(PLACE_LEX[i]);
    }
    return out;
  }
  /* Channel words, read wherever they appear (VENUE_LEX itself only matches the
     compound forms "service desk" / "self-service", which is right for titles
     but blind to "the utility desk office hours"). Used to stop a card that
     answers a different channel from filling a facet. */
  var VENUE_WORDS = [
    ['portal', /\b(portal|website|web platform|online platform|yikatong)\b/i],
    ['kiosk', /\b(kiosk|kiosks|selfservice|self-service|self service|machine|machines)\b/i],
    ['desk', /\b(desk|desks|counter|counters|office)\b/i],
    ['wechat', /\b(wechat|weixin|mini ?program)\b/i],
    ['alipay', /\balipay\b/i],
    ['app', /\b(app|application|wallet)\b/i],
    ['bank', /\b(bank card|bank account|unionpay|agricultural bank)\b/i]
  ];
  function venueMentions(text) {
    var out = [];
    for (var i = 0; i < VENUE_WORDS.length; i++) if (VENUE_WORDS[i][1].test(str(text))) out.push(VENUE_WORDS[i][0]);
    return out;
  }
  /* A card-level "covers the facet" test is too coarse to hand a facet to a
     supporting card: KC-003 states the *computer lab* hours, KC-041 the *kiosk*
     hours, and either would "cover" a question about the utility desk hours.
     For a supporting card the fact has to sit in a sentence that is about the
     same thing the question is about, so the sentence carrying the facet probe
     must also contain one of the question's own content words. */
  function facetEvidenceNear(facetId, fullText, anchors) {
    var f = FACET_MAP[facetId];
    if (!f || !anchors || !anchors.length) return false;
    var sentences = str(fullText).split(/[.!?\u3002\uFF01\uFF1F]\s*/);
    for (var s = 0; s < sentences.length; s++) {
      if (!sentences[s]) continue;
      var hit = false;
      for (var p = 0; p < f.probe.length; p++) {
        f.probe[p].lastIndex = 0;
        if (f.probe[p].test(sentences[s])) { hit = true; break; }
      }
      if (!hit) continue;
      var toks = tokenize(sentences[s]);
      for (var a = 0; a < anchors.length; a++) if (toks.indexOf(anchors[a]) !== -1) return true;
    }
    return false;
  }

  /* words that appear in almost every question and in almost every card; they
     cannot make a gap sentence "about" this question */
  var GENERIC = { machine: 1, machines: 1, card: 1, cards: 1, account: 1, accounts: 1,
    campu: 1, campus: 1, service: 1, services: 1, guide: 1, online: 1, information: 1,
    info: 1, detail: 1, details: 1, data: 1, list: 1, number: 1, numbers: 1,
    thing: 1, things: 1, get: 1, want: 1, need: 1,
    kiosk: 1, desk: 1, portal: 1, wechat: 1, alipay: 1, app: 1, selfservice: 1 };
  function gapMarkerOf(winner, facets, qTokens) {
    var gap = gapSentence(winner.fullText || '');
    if (!gap) return null;
    var gapTokens = tokenize(gap.sentence);
    var wanted = {};
    for (var i = 0; i < gapTokens.length; i++) wanted[gapTokens[i]] = 1;
    var specific = [];
    for (var qt = 0; qt < (qTokens || []).length; qt++) {
      if (!GENERIC[qTokens[qt]]) specific.push(qTokens[qt]);
    }
    var probes = specific.concat(facetLabelTokens(facets || []));
    /* the facet's own name counts: a gap sentence that says "status is not
       available" is about a status question even with no shared content word.
       `wanted` is keyed by stemmed tokens, so the facet id has to go through
       the same tokenizer - "status" is stored as "statu". */
    for (var fid = 0; fid < (facets || []).length; fid++) {
      if (facets[fid] === 'procedure' || facets[fid] === 'concept') continue;
      var fTok = tokenize(str(facets[fid]));
      for (var fk = 0; fk < fTok.length; fk++) probes.push(fTok[fk]);
    }
    var shared = [];
    for (var p = 0; p < probes.length; p++) {
      if (wanted[probes[p]] && shared.indexOf(probes[p]) === -1) shared.push(probes[p]);
    }
    if (!shared.length) {
      return { marker: gap.marker, sentence: gap.sentence, relevant: false, shared: [] };
    }
    return {
      marker: gap.marker, sentence: gap.sentence, relevant: true, shared: shared,
      scope: 'the guide states it does not cover: ' + gap.sentence,
      reason: 'the winning card declares this detail missing'
    };
  }

  function finish(result, t0) {
    /* Every early exit still reports which facet the question asked for, so a
       caller can tell "we read the question and found nothing" from "we never
       read it". Purely additive: it never changes a decision. */
    if (result.coverage && result.coverage.requestedScopes &&
        !result.coverage.requestedScopes.length &&
        result.query && result.query.facets && result.query.facets.length) {
      result.coverage.requestedScopes = result.query.facets.slice();
    }
    result.diagnostics.decisionReason = reasonText(result);
    result.diagnostics.timing = {
      totalMs: Math.round((((typeof performance !== 'undefined' && performance.now)
        ? performance.now() : Date.now()) - t0) * 100) / 100
    };
    return result;
  }

  function reasonText(result) {
    var d = result.decision, id = result.selectedKnowledgeIds.join(',');
    if (d === 'answer') return 'coverage satisfied for the requested facet; answering from ' + id;
    if (d === 'partial') return 'partial: ' + result.partial.answerableScope.join('; ') +
      ' | uncovered: ' + result.partial.uncoveredScope.join('; ');
    if (d === 'clarify') return 'clarify: ' + (result.clarification.question || '');
    return 'abstain: ' + (result.abstention.reason || 'unspecified');
  }

  window.CardjiAnswerPolicy = {
    version: VERSION,
    decide: decide,
    defaults: DEFAULTS,
    debug: {
      tokenize: tokenize,
      detectFacets: detectFacets,
      detectRequest: detectRequest,
      queryAxes: queryAxes,
      cardAxes: cardAxes,
      axesInPlay: axesInPlay,
      identitySupport: identitySupport,
      facetSupported: facetSupported,
      cardFullText: cardFullText,
      cardIdentityText: cardIdentityText
    }
  };
})();
