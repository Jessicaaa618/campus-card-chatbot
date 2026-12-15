'use strict';
/* Browser-side knowledge retrieval for the standalone (backend-free) build.
 * Reads data from window.CARDJI_KB (see knowledge-data.js). No Node/fs deps.
 * Exposes window.CardjiKB with the same matching semantics as cards.js. */
(function () {
  var KB = window.CARDJI_KB || { cards: [], sections: {}, bySectionChannel: {}, notesBySection: {} };
  var CARDS = KB.cards || [];
  var SECTIONS = KB.sections || {};
  var IMAGE_BY_SECTION_CHANNEL = KB.bySectionChannel || {};
  /* Human-labeled question bank from 问题预测分类.docx (UG-QAS standard). */
  var FAQ = window.CARDJI_FAQ || [];

  var STOP = new Set(['a','an','the','is','are','do','does','can','i','my','me','to','of','on','in','for','how','what','where','when','with','and','or','it','this','that','get','got','please']);
  var PHRASES = [
    [/\btop[ -]?ups?\b/g, 'top up'],
    [/\brecharg(?:e|ing|ed)\b/g, 'recharge top up'],
    [/\b(?:no|without|zero|low|not enough|insufficient)\s+money\b/g, 'recharge top up'],
    [/\bmoney\b.{0,12}\b(?:run(?:ning)? out|gone|finished|left)\b/g, 'recharge top up'],
    [/\b(?:card|balance)\b.{0,12}\bempty\b|\bempty\b.{0,12}\b(?:card|balance)\b/g, 'recharge top up'],
    [/\bput (?:some )?money (?:on|in|into) (?:it|my card|the card)\b/g, 'recharge top up'],
    [/\badd (?:some )?money\b/g, 'recharge top up'],
    [/\bplastic\b/g, 'card'],
    [/\b(?:vanished|went missing|can'?t find it|lost it)\b/g, 'lost'],
    [/\bfind (?:my )?card\b/g, 'found restore'],
    [/\bget a new (?:one|card)\b/g, 'replacement'],
    [/\b(?:canteen|dining hall|food court)\b/g, 'canteen'],
    [/\b(?:how much|what'?s the (?:cost|price))\b/g, 'cost fee'],
    [/\b(?:open|opening) (?:hours|times)\b/g, 'hours open close'],
    /* colloquial / slang normalizations */
    [/\bwanna\b|\bwan na\b|\bwant to\b|\bwant a\b/g, 'want'],
    [/\b(?:a )?new (?:one|card)\b/g, 'replacement'],
    [/\bget (?:me )?a (?:new|another) (?:one|card)\b/g, 'replacement'],
    [/\bneed (?:a )?(?:new|another)\b/g, 'want replacement'],
    [/\boriginal card\b/g, 'card'],
    [/\btop[ -]?up\b/g, 'top up']
  ];
  function normalizePhrases(text) {
    var s = String(text).toLowerCase();
    for (var i = 0; i < PHRASES.length; i++) s = s.replace(PHRASES[i][0], PHRASES[i][1]);
    return s;
  }
  function tokens(text) {
    return normalizePhrases(text)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .split(/\s+/)
      .filter(function (w) { return w && !STOP.has(w); });
  }
  function bigrams(text) {
    var w = tokens(text), out = [];
    for (var i = 0; i < w.length - 1; i++) out.push(w[i] + '_' + w[i + 1]);
    return out;
  }
  function scoreQuestion(question, card) {
    var q = tokens(question);
    if (!q.length) return 0;
    var qSet = new Set(q), qBi = new Set(bigrams(question)), best = 0;
    for (var i = 0; i < card.questions.length; i++) {
      var ex = card.questions[i];
      var e = tokens(ex);
      if (!e.length) continue;
      var eSet = new Set(e), overlap = 0;
      eSet.forEach(function (w) { if (qSet.has(w)) overlap++; });
      var jaccard = overlap / (qSet.size + eSet.size - overlap);
      var eBi = new Set(bigrams(ex)), biOverlap = 0;
      eBi.forEach(function (b) { if (qBi.has(b)) biOverlap++; });
      var biScore = qBi.size && eBi.size ? biOverlap / Math.max(qBi.size, eBi.size) : 0;
      var normQ = q.join(' '), normE = e.join(' ');
      var exact = normQ === normE ? 1 : 0;
      var contained = (normQ.indexOf(normE) >= 0 || normE.indexOf(normQ) >= 0) ? 0.9 : 0;
      var skip = ['campus','report','reporting','card','lost','find','found','make','does','what','when','where','they','your'];
      var decisive = e.filter(function (w) { return w.length > 3 && skip.indexOf(w) === -1; });
      var covered = decisive.filter(function (w) { return qSet.has(w); }).length;
      var coverage = decisive.length ? covered / decisive.length : 1;
      var s = Math.max(jaccard, biScore * 0.9, exact, contained);
      if (!exact && !contained) s = s * (0.4 + 0.6 * coverage);
      if (s > best) best = s;
    }
    var topicOverlap = tokens(card.topic).filter(function (w) { return qSet.has(w); }).length;
    return Math.min(1, best + topicOverlap * 0.03);
  }
  function strongIntent(question) {
    var t = question.toLowerCase();
    var lost = /\b(lost|lose|missing|stolen|went missing|vanished)\b/.test(t)
      || /(?:can'?t|cannot|can\s+not|unable\s+to|could\s*n'?t)\s+find/.test(t)
      || /\b(find\s+my\s+card|card\s+(?:is\s+)?gone|card\s+disappeared)\b/.test(t);
    var troubleshooting = /\b(code|verification|password|pin|reject|error|wrong|fail|decline|not receive|didn'?t receive|did not receive)\b/.test(t);
    var restore = /\b(found|find it|turned up|recover|restore|unfreeze|reactivat|got it back)\b/.test(t);
    var replace = /\b(replace|replacement|new card|damaged|broken)\b/.test(t)
      || /\b(cost|fee|price)\b/.test(t) && !/left|balance/.test(t);
    /* Explicitly asking for a NEW/replacement card overrides a plain "lost".
       e.g. "my card is lost, I want a new one" => replacement, not just report-lost. */
    var wantsNew = /\b(replace|replacement|new (?:one|card)|another (?:one|card)|get a new|need a new|want a new)\b/.test(t);
    /* "No money / out of balance" is a recharge intent, not a balance check. */
    var noMoney = /\b(?:no|zero|low|not enough|insufficient|run(?:ning)? out of)\s+(?:any\s+)?money\b/.test(t)
      || /\b(?:money|balance|funds)\b.{0,14}\b(?:gone|finished|used up|ran out|run out|empty|zero)\b/.test(t)
      || /\b(?:card|balance)\b.{0,12}\bempty\b/.test(t)
      || /\bcard\b.{0,16}\bno money\b/.test(t)
      || /\bout of (?:money|funds|balance)\b/.test(t);
    var wantsAdd = /\b(add|put|top ?up|recharge|deposit)\b/.test(t);
    /* "What can the card do / what is it for" = card functions (KC-003),
       NOT card types (KC-002). These phrasings lose all content words to
       stop-word filtering, so handle them as an explicit intent. */
    var functions = /\b(?:what|how)\b.{0,24}\b(?:can|could|does|is|be)\b.{0,20}\bcard\b.{0,16}\b(?:do|for|used)\b/.test(t)
      || /\bwhat\b.{0,20}\b(?:can|could)\b.{0,20}\bdo\b.{0,20}\bcard\b/.test(t)
      || /\bwhat\b.{0,16}\bcard\b.{0,10}\bfor\b/.test(t)
      || /\bcard\b.{0,16}\b(?:functions?|features|uses|purpose|capabilities)\b/.test(t)
      || /\b(?:what|where)\b.{0,16}\bcard\b.{0,16}\baccepted\b/.test(t)
      || /\bcan it be used for\b/.test(t);
    /* Replacement intent wins over plain lost-reporting. */
    if (wantsNew && !restore) return 'KC-033';
    if (lost && !troubleshooting && !restore && !replace && !wantsNew) return 'KC-030';
    if (restore && !wantsNew) return 'KC-032';
    if (noMoney && !lost && !replace && !/balance\s+(?:check|enquiry|inquiry)/.test(t)) return 'KC-019';
    if (wantsAdd && !lost && !replace && !restore) return 'KC-019';
    if (functions && !lost && !noMoney && !wantsAdd) return 'KC-003';
    /* Card types / kinds (KC-002), distinct from what the card does. */
    var types = /\b(?:what|how many|which)\b.{0,16}\b(?:types?|kinds?|sorts?)\b.{0,16}\bcards?\b/.test(t)
      || /\btypes?\s+of\s+(?:campus\s+)?cards?\b/.test(t)
      || /\b(?:green|blue|yellow|red)\s+(?:student\s+)?card\b/.test(t);
    if (types && !functions && !lost && !noMoney) return 'KC-002';
    /* Spending/consumption limit (KC-012): "the most money I can use once",
       "how much can I spend at once", "daily limit". Distinct from a
       replacement fee and from recharging an empty card. */
    var limit = /\b(spending|consumption|daily|payment|transaction)\s+limit\b/.test(t)
      || /\blimit\b.{0,24}\b(spend|spending|use|consume|purchase|day|per|once|time)\b/.test(t)
      || /\b(max|maximum|most|highest)\b.{0,24}\b(money|amount|spend|spending|use|consume)\b/.test(t)
      || /\bhow much\b.{0,20}\b(can|could)\b.{0,14}\b(i|we)\b.{0,14}\b(spend|use|pay|consume)\b/.test(t)
      || /\b(spend|use)\b.{0,24}\b(at once|per (?:day|time|use|meal)|in one go|daily|each time)\b/.test(t);
    if (limit && !replace && !lost && !noMoney && !restore) return 'KC-012';
    /* Virtual/mobile card used for shower -> the guide says NFC virtual card
       is NOT supported there (physical card needed). */
    if (/\b(phone|mobile|virtual|nfc)\b/.test(t) && /\b(shower|bath|hot water)\b/.test(t)) return 'KC-013';
    return null;
  }
  function classifyRelevance(question, opts) {
    opts = opts || {};
    var HIGH = opts.high != null ? Number(opts.high) : 0.62;
    var MED = opts.medium != null ? Number(opts.medium) : 0.28;
    var forced = strongIntent(question);
    if (forced) return { tier: 'high', score: 1, forced: true, cards: [forced] };
    var ranked = CARDS.map(function (c) { return { id: c.id, score: scoreQuestion(question, c) }; })
      .sort(function (a, b) { return b.score - a.score; });
    var top = ranked[0] || { id: null, score: 0 };
    if (top.score >= HIGH) return { tier: 'high', score: top.score, cards: [top.id] };
    var candidates = ranked.filter(function (r) { return r.score >= MED; }).slice(0, 4).map(function (r) { return r.id; });
    if (top.score >= MED) return { tier: 'medium', score: top.score, cards: candidates };

    /* Loose fallback: colloquial questions lose most words to stop-word
       filtering. Compare the normalized question's words against each card's
       full text (questions + answer + topic). Require >=2 matched words (or
       1 decisive word) so gibberish still falls through to LOW. */
    var qWords = tokens(question);
    if (qWords.length >= 2) {
      var qSet = new Set(qWords), loose = [];
      CARDS.forEach(function (c) {
        var hay = tokens((c.questions || []).join(' ') + ' ' + (c.answer || '') + ' ' + (c.topic || ''));
        var hSet = new Set(hay), hit = 0;
        qSet.forEach(function (w) { if (hSet.has(w)) hit++; });
        if (hit) loose.push({ id: c.id, hit: hit, ratio: hit / qSet.size });
      });
      loose.sort(function (a, b) { return (b.hit - a.hit) || (b.ratio - a.ratio); });
      var bestLoose = loose[0];
      if (bestLoose && bestLoose.hit >= 2) {
        var near = loose.filter(function (x) { return x.hit >= bestLoose.hit - 1; }).slice(0, 4).map(function (x) { return x.id; });
        return { tier: 'medium', score: 0.3, cards: near, loose: true };
      }
    }
    return { tier: 'low', score: top.score, cards: [] };
  }
  function cardById(id) { return CARDS.find(function (c) { return c.id === id; }) || null; }
  function cardSectionNums(card) {
    return (card.sources || []).map(function (s) {
      var m = String(s).match(/(\d+(?:\.\d+)*)/); return m ? m[1] : null;
    }).filter(Boolean);
  }
  /* Flatten the structured section tree of a card into renderable methods.
     A card source like "Section 6.1" is a parent container: expand it and all
     child sections (6.1.1, 6.1.2 ...) and their methods. */
  function sectionsForCardIds(ids) {
    var out = [], seen = {};
    function cmp(a, b) {
      var pa = a.split('.').map(Number), pb = b.split('.').map(Number);
      for (var i = 0; i < Math.max(pa.length, pb.length); i++) {
        if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
      }
      return 0;
    }
    (ids || []).forEach(function (id) {
      var card = cardById(id); if (!card) return;
      cardSectionNums(card).forEach(function (sec) {
        var keys = Object.keys(SECTIONS).filter(function (k) { return k === sec || k.indexOf(sec + '.') === 0; });
        keys.sort(cmp);
        keys.forEach(function (k) {
          var S = SECTIONS[k]; if (!S) return;
          var methods = S.methods || [S];
          methods.forEach(function (m, mi) {
            var tag = k + (methods.length > 1 ? '.' + (mi + 1) : '');
            if (seen[tag]) return;
            var has = (m.steps && m.steps.length) || (m.tables && m.tables.length) ||
              (m.intro && m.intro.length) || (m.prereqs && m.prereqs.length) ||
              (m.notes && m.notes.length) || (m.cautions && m.cautions.length) ||
              (m.troubleshooting && m.troubleshooting.length);
            if (!has) return;
            seen[tag] = true;
            out.push(Object.assign({}, m, { num: tag, sectionNum: k, channelTitle: m.title || S.title }));
          });
        });
      });
    });
    var nums = out.map(function (s) { return s.sectionNum || s.num; });
    return out.filter(function (s) {
      var base = s.sectionNum || s.num;
      return !nums.some(function (n) { return n !== base && n.indexOf(base + '.') === 0; });
    });
  }
  /* Images grouped by channel for a structured section. */
  function imageGroupsForSections(sections) {
    var groups = [], byChannel = {};
    /* The channel-image map is keyed at chapter level (e.g. "3.1"), while a
       section may carry a full number ("3.1.2"). Walk up the dotted number
       until a chapter key is found. Fall back to images embedded in the
       section content when no channel map exists. */
    function parentKeys(num) {
      var parts = String(num || '').split('.'), out = [];
      for (var n = parts.length; n >= 1; n--) out.push(parts.slice(0, n).join('.'));
      return out;
    }
    function collectEmbedded(node, acc) {
      if (!node) return;
      if (typeof node === 'string') {
        (node.match(/guide_images\/[\w.-]+\.(?:jpg|jpeg|png|webp)/g) || []).forEach(function (u) {
          if (acc.indexOf(u) === -1) acc.push(u);
        });
      } else if (Array.isArray(node)) {
        node.forEach(function (x) { collectEmbedded(x, acc); });
      } else if (typeof node === 'object') {
        Object.keys(node).forEach(function (k) {
          if (k === 'images' || k === 'src') collectEmbedded(node[k], acc);
          else if (node[k] && typeof node[k] === 'object') collectEmbedded(node[k], acc);
        });
      }
    }
    (sections || []).forEach(function (s) {
      var secNum = s.sectionNum || s.num || '';
      var map = null;
      parentKeys(secNum).some(function (k) {
        if (IMAGE_BY_SECTION_CHANNEL[k]) { map = IMAGE_BY_SECTION_CHANNEL[k]; return true; }
        return false;
      });
      var title = s.channelTitle || s.title || '';
      var added = false;
      if (map) {
        var chs = Object.keys(map);
        var match = null;
        for (var i = 0; i < chs.length; i++) {
          if (title && (title.indexOf(chs[i]) >= 0 || chs[i].indexOf(title) >= 0)) { match = chs[i]; break; }
        }
        var use = match ? [match] : chs;
        use.forEach(function (ch) {
          byChannel[ch] = byChannel[ch] || [];
          (map[ch] || []).forEach(function (u) {
            if (byChannel[ch].indexOf(u) === -1) byChannel[ch].push(u);
          });
          if ((map[ch] || []).length) added = true;
        });
      }
      if (!added) {
        var embedded = [];
        collectEmbedded(s, embedded);
        if (embedded.length) {
          var ch2 = title || 'Steps';
          byChannel[ch2] = byChannel[ch2] || [];
          embedded.forEach(function (u) { if (byChannel[ch2].indexOf(u) === -1) byChannel[ch2].push(u); });
        }
      }
    });
    Object.keys(byChannel).forEach(function (ch) {
      if (byChannel[ch].length) groups.push({ channel: ch, images: byChannel[ch].slice(0, 4) });
    });
    return groups;
  }
  /* Suggested questions = the candidate cards' own example phrasings. */
  function suggestionsFor(ids, limit) {
    limit = limit || 6; var out = [];
    (ids || []).forEach(function (id) {
      var c = cardById(id); if (!c) return;
      (c.questions || []).forEach(function (q) {
        if (out.indexOf(q) === -1 && out.length < limit) out.push(q);
      });
    });
    return out;
  }
  /* Context text fed to the model for a medium-tier question. */
  function contextForCards(ids) {
    return (ids || []).map(function (id) {
      var c = cardById(id);
      return c ? ('[' + c.id + '] ' + c.topic + '\nQ: ' + c.questions.join(' / ') + '\nA: ' + c.answer) : '';
    }).filter(Boolean).join('\n\n');
  }

  /* ---- follow-up detection (browser port of the backend logic) ---- */
  var FOLLOWUP_WORDS = /^(how|what|why|when|where|then|next|now|and|but|so|ok|okay|yes|yeah|sure|more|detail|details|step|steps|info|information|explain|again|really|else|please|tell|show|give|can|could|would|do|does|did|is|it|that|this|same|those|these|them|there|about|with|for|to|of|in|on|at)$/i;
  /* Only phrases that point back to prior text, NOT real question openers
     like "how to ..." / "how do I ..." which carry their own topic. */
  var FOLLOWUP_CUES = /\b(more detail|more details|detailed|tell me more|more info|more steps|the steps|next step|second step|first step|explain more|as above|same one|that one|that step|and then|go on|continue please)\b/i;
  function isFollowup(q) {
    var s = String(q || '').trim();
    if (!s) return false;
    var words = s.replace(/[^\p{L}\p{N}]+/gu, ' ').split(/\s+/).filter(Boolean);
    if (FOLLOWUP_CUES.test(s)) return true;
    if (words.length >= 1 && words.length <= 5 && words.every(function (w) { return FOLLOWUP_WORDS.test(w); })) return true;
    if (/^(怎么弄|怎么办|如何|为啥|为什么|怎么做|然后呢|具体呢|详细|步骤|继续|那你|再说说|说详细点)/.test(s)) return true;
    return false;
  }
  /* Extract card ids from previously cited answers (meta.cards or [Source: ...]). */
  function cardsFromHistory(history) {
    var out = [];
    (history || []).slice().reverse().forEach(function (m) {
      if (!m || m.role !== 'assistant') return;
      var ids = (m.meta && m.meta.cards) || [];
      if (!ids.length && typeof m.content === 'string') {
        var mm = m.content.match(/\[Source:\s*([^\]]+)\]/i);
        if (mm) ids = mm[1].split(',').map(function (x) { return x.trim(); });
      }
      (ids || []).forEach(function (id) { if (id && out.indexOf(id) === -1) out.push(id); });
    });
    return out;
  }
  /* Whether a follow-up question is about the same topic as the history cards. */
  function relatedToHistory(question, historyCards, threshold) {
    threshold = threshold || 0.32;
    if (!historyCards || !historyCards.length) return false;
    /* A genuine follow-up ("how ?", "tell me more", "the second step")
       points back to prior context and should inherit. */
    if (isFollowup(question)) return true;
    /* Otherwise require strong lexical/semantic overlap with a prior card.
       Bare pronouns alone must NOT trigger inheritance - they are too vague
       and would hijack real new questions like "how to topup". */
    var best = 0;
    historyCards.forEach(function (id) {
      var c = cardById(id); if (!c) return;
      (c.questions || []).forEach(function (ex) {
        var s = scoreQuestion(question, { id: id, questions: [ex], answer: c.answer });
        if (s > best) best = s;
      });
    });
    return best >= threshold;
  }

  /* A short conversational lead-in that first acknowledges the user's
     concrete situation, then points to the steps shown below. Keeps answers
     feeling like a dialogue rather than a pasted manual. */
  function leadIn(question) {
    var t = String(question || '').toLowerCase();
    var lost = /\b(lost|lose|missing|stolen|went missing|vanished|gone|disappeared)\b/.test(t)
      || /(?:can'?t|cannot|can\s+not|unable\s+to|could\s*n'?t)\s+find/.test(t)
      || /\bfind\s+my\s+card\b/.test(t);
    var restore = /\b(found|find it|turned up|recover|restore|unfreeze|reactivat|got it back|unblock)\b/.test(t);
    var replace = /\b(replace|replacement|new card|damaged|broken)\b/.test(t);
    var fee = /\b(how much|cost|fee|price|charge)\b/.test(t);
    var topup = /\b(top up|topup|recharge|add money|put money|deposit)\b/.test(t)
      || /\b(?:no|zero|low|not enough|insufficient|run(?:ning)? out of)\s+(?:any\s+)?money\b/.test(t)
      || /\bmoney\b.{0,14}\b(gone|finished|used up|ran out|run out|left)\b/.test(t)
      || /\b(?:card|balance)\b.{0,12}\bempty\b|\bout of (?:money|funds)\b/.test(t);
    var balance = /\b(balance|how much (?:money|is) (?:on|in|left)|left on|remaining)\b/.test(t)
      || /\bhow much\b.{0,12}\bleft\b/.test(t);
    var password = /\b(password|pin|passcode)\b/.test(t);
    var virtual = /\b(virtual card|digital card|mobile card)\b/.test(t);
    var close = /\b(close|cancel|deactivate|terminate)\s+(?:my\s+)?(?:account|card)\b/.test(t);
    var login = /\b(log ?in|sign ?in|login|portal account)\b/.test(t);
    var desk = /\b(service desk|office|address|contact|phone number)\b/.test(t);
    var functions = /\b(?:what|how)\b.{0,24}\b(?:can|could|does|is|be)\b.{0,20}\bcard\b.{0,16}\b(?:do|for|used)\b/.test(t)
      || /\bwhat\b.{0,20}\b(?:can|could)\b.{0,20}\bdo\b.{0,20}\bcard\b/.test(t)
      || /\bwhat\b.{0,16}\bcard\b.{0,10}\bfor\b/.test(t)
      || /\bcard\b.{0,16}\b(functions?|features|uses|purpose)\b/.test(t)
      || /\b(?:what|where)\b.{0,16}\bcard\b.{0,16}\baccepted\b/.test(t);
    var types = /\b(?:what|how many|which)\b.{0,16}\b(types?|kinds?|sorts?)\b.{0,16}\bcards?\b/.test(t)
      || /\btypes?\s+of\s+(?:campus\s+)?cards?\b/.test(t)
      || /\b(?:green|blue|yellow|red)\s+(?:student\s+)?card\b/.test(t);
    var limit = /\b(spending|consumption|daily|payment|transaction)\s+limit\b/.test(t)
      || /\b(max|maximum|most|highest)\b.{0,24}\b(money|amount|spend|spending|use|consume)\b/.test(t)
      || /\bhow much\b.{0,20}\b(can|could)\b.{0,14}\b(i|we)\b.{0,14}\b(spend|use|pay|consume)\b/.test(t)
      || /\b(spend|use)\b.{0,24}\b(at once|per (?:day|time|use|meal)|in one go|daily|each time)\b/.test(t);
    if (functions && !lost && !topup && !balance) return 'Your Campus Card is both an ID and a payment card. Here is what you can use it for:';
    if (types && !functions) return 'Tongji issues several types of campus cards:';
    if (limit && !lost && !replace && !topup && !balance) return 'Here is the spending limit for your Campus Card:';
    if (lost && !restore && !fee && !replace) return "I'm sorry — if you can't find your card, report it lost first to protect your balance. You can do it in several ways. Open a method below for the exact steps:";
    if (restore && lost) return 'Glad you found it! If you had reported it lost, you can restore it. Here are the ways:';
    if (replace || fee) return 'You can get a replacement card and check the fee. Here are the options:';
    if (topup) return 'You can add money to your card in several ways. Open a method below for the exact steps:';
    if (balance) return 'You can check your balance in several ways. Here is how:';
    if (password) return 'You can change or reset your password. Here are the options:';
    if (virtual) return 'You can set up and use a virtual card. Here is how:';
    if (close) return 'You can close your campus card account. Here is how:';
    if (login) return 'You can sign in to the campus card portal. Here is how:';
    if (desk) return 'Here are the service desk locations and contacts:';
    return "Here's how — open a method below for the full steps:";
  }

  /* Turn section titles into short friendly method names for the text answer. */
  function friendlyMethods(sections) {
    var out = [], seen = {};
    (sections || []).forEach(function (s) {
      var title = String(s.channelTitle || s.title || '');
      var name = title
        .replace(/^(recharge|top ?up)\s+(via|through|at|in|using|with)\s+/i, '')
        .replace(/^(using|through|at|via|in)\s+(the\s+)?/i, '')
        .replace(/^change (your |the )?/i, '')
        .replace(/\bmini program\b/i, 'Mini Program')
        .replace(/\bon-?campus\b\s*/i, '')
        .replace(/\bservice card\b/i, 'card')
        .trim();
      if (!name) name = title.trim();
      name = name.replace(/^(a|an|the)\s+/i, '').trim();
      if (/^kiosk$/i.test(name)) name = 'Kiosk';
      if (/^self.?card machine$/i.test(name)) name = 'Self-service machine';
      if (name && !seen[name.toLowerCase()]) { seen[name.toLowerCase()] = 1; out.push(name); }
    });
    return out.slice(0, 5);
  }

  /* ---- Rules from 问题预测分类.docx (UG-QAS standard) ----
     SAFETY: a question that asks the bot to READ personal account data,
     check real-time/system status, or PERFORM an action on the user's behalf
     is LOW even when it strongly matches a guide topic. The guide cannot
     support a reliable answer. */
  function safetyLow(q) {
    var t = String(q || '').toLowerCase();
    var patterns = [
      // perform an action for the user
      /\bcan you\b.{0,40}\b(for me|on my behalf|reset|fix|freeze|refund|report|close|cancel|check whether|tell me whether)\b/,
      /\b(you|bot)\b.{0,20}\b(reset|fix|freeze|refund|close|cancel|perform|do it)\b.{0,20}\bfor me\b/,
      // personal current data / status
      /\b(what is|what's|tell me)\b.{0,20}\bmy\b.{0,16}\b(current|actual)\b/,
      /\bmy\b.{0,10}\b(current|actual)\b.{0,18}\b(balance|password|status|permission|refund|report)\b/,
      /\b(has|have|was|were|is|did)\b.{0,10}\bmy\b.{0,24}\b(processed|been processed|closed|activated|gone through|been charged|paid|used|active now)\b/,
      /\bdid i\b.{0,20}\b(pay|use|charge|spend)\b/,
      /\bwhen exactly\b.{0,30}\b(refund|credited|processed)\b/,
      // real-time status / location / device
      /\b(right now|at the moment|currently|today|open now|working today|active now)\b/,
      /\bclosest to me\b|\bnearest\b.{0,10}\bto me\b/,
      // personal disputes / failures requiring backend
      /\b(charged twice|refund one|why was i charged|someone used my card|denied entry|after i meet all the requirements)\b/,
      /\b(closure failed|still fail|doesn'?t work|still missing)\b.{0,30}\b(why|what should|can you)\b/,
      // personal dorm access state: the guide cannot diagnose why one specific
      // entry failed - it depends on the user's housing permission / backend.
      /\b(can'?t|cannot|unable to|couldn'?t|denied|fail(?:ed|ing)?|blocked)\b.{0,24}\b(enter|get into|access|get in)\b.{0,16}\b(dorm|dormitory|hall|residence)\b/,
      /\b(can'?t|cannot|unable to|couldn'?t)\b.{0,16}\b(dorm|dormitory)\b.{0,24}\b(why|access|permission|active)\b/
    ];
    for (var i = 0; i < patterns.length; i++) if (patterns[i].test(t)) return true;
    /* "my <thing>" + personal-state verbs without a "how do I ..." method ask. */
    if (/\bmy (balance|password|account|card|report|refund)\b/.test(t) && !/^(how|what can|where can|can i use)/.test(t)) {
      if (/\b(what|check|know|tell|current|has|when|did|why)\b/.test(t) && !/how (do|can|can i)/.test(t)) return true;
    }
    return false;
  }

  /* Hard safety: a personal dorm-access fault. The guide cannot diagnose why
     one specific entry failed - it depends on housing permission / backend.
     Unlike soft safety rules this overrides a Medium FAQ match. */
  function dormAccessFault(q) {
    var t = String(q || '').toLowerCase();
    return /\b(can'?t|cannot|unable to|couldn'?t|denied|fail(?:ed|ing)?|blocked)\b.{0,24}\b(enter|get into|access|get in)\b.{0,16}\b(dorm|dormitory|hall|residence)\b/.test(t)
      || /\b(can'?t|cannot|unable to|couldn'?t)\b.{0,16}\b(dorm|dormitory)\b.{0,24}\b(why|access|permission|active)\b/.test(t);
  }

  /* A "how do I / where can I ..." question asks for the METHOD, not for
     personal data - it must not be forced to LOW by the safety rule. */
  function isMethodQuestion(q) {
    return /^(how (do|can|could) i|where can i|what can i use|what are|how much does|can i (use|add|pay|recharge|get|report|close|change|check))/i.test(String(q || '').trim());
  }

  /* Semantic overrides: some phrasings share keywords with a labeled question
     but ask something different. Word-overlap alone picks the wrong entry
     (e.g. "which office handles campus card" -> guide-scope Q001). Resolve the
     clear intent first, before lexical similarity. */
  function semanticOverride(q) {
    var t = String(q || '').toLowerCase();
    var place = /\b(where|which office|which building|off.?campus|on campus|in person|at the office|service desk|service center|service centre|help desk|go to|location|contact)\b/.test(t);
    var password = /\b(password|pin|passcode)\b/.test(t);
    var help = /\b(help|assist|support|question|problem|enquir|contact)\b/.test(t);
    /* Distinguish "phone number / how to contact" (location intent) from
       "my phone / phone payment / add to phone" (device context). */
    var deviceContext = /\b(my phone|your phone|phone to pay|use .*phone|add .*phone|phone cannot|phone still|on (my |the )?phone|virtual card)\b/.test(t);
    var phone = !deviceContext && /\b(phone number|hotline|contact|reach|call)\b/.test(t);
    var item = null;
    var functionById = function (id) { return FAQ.find(function (x) { return x.id === id; }) || null; };
    /* Where can I change my password IN PERSON / at a desk => Q096 (offline
       locations), never "how do I change password" (TRICK-3). */
    if (password && place && /\b(where|which|office|desk|in person|on campus|go to)\b/.test(t)) {
      item = functionById('Q096');
      if (item) return wrap(item, 1);
    }
    /* Contact the Service Center / hotline / phone number => Q094 (before the
       generic help rule, so "how can I contact ... Service Center" is High). */
    if (/\b(contact|hotline|phone number|reach|call)\b/.test(t) && /\b(service center|service centre|card service|number|hotline)\b/.test(t) && !deviceContext && !password) {
      item = functionById('Q094');
      if (item) return wrap(item, 0.9);
    }
    /* General "where can I get help / which office handles the card" => Q095. */
    if (place && (help || (/\boffice\b/.test(t) && !password))) {
      item = functionById('Q095');
      if (item) return wrap(item, 1);
    }
    return null;
  }
  function wrap(item, score) {
    return { score: score, level: item.level, section: item.section, q: item.q,
      rationale: item.rationale, chapter: item.chapter, id: item.id,
      strategy: item.strategy, faqCards: item.cards || null,
      customAnswer: item.customAnswer || null, customOnly: !!item.customOnly, noCards: !!item.noCards };
  }

  /* Match a user question against the human-labeled FAQ bank. Returns the
     best level + section when a close labeled question exists. */
  function faqMatch(q, minScore) {
    if (!FAQ.length) return null;
    var override = semanticOverride(q);
    if (override) return override;
    minScore = minScore || 0.34;
    var qw = new Set(tokens(q));
    if (!qw.size) return null;
    var best = null;
    FAQ.forEach(function (item) {
      var ew = new Set(tokens(item.q));
      if (!ew.size) return;
      var overlap = 0;
      ew.forEach(function (w) { if (qw.has(w)) overlap++; });
      var jac = overlap / (qw.size + ew.size - overlap);
      var contained = overlap / Math.min(qw.size, ew.size);
      var s = Math.max(jac, contained * 0.82);
      if (s > (best ? best.score : 0)) best = { score: s, level: item.level, section: item.section, q: item.q, rationale: item.rationale, chapter: item.chapter, id: item.id, strategy: item.strategy, faqCards: item.cards || null, customAnswer: item.customAnswer || null, customOnly: !!item.customOnly, noCards: !!item.noCards };
    });
    return best && best.score >= minScore ? best : null;
  }

  /* ==================================================================
   * A2: FAQ candidate retrieval - an independent evidence channel.
   *
   * faqMatch() above stays untouched: it answers "which labeled question is
   * closest, and what tier does that imply". matchFAQCandidates() answers a
   * different question: "which labeled questions are credible expressions of
   * what the user asked, what cards do they point at, and where is the
   * evidence weak or ambiguous". No tier, no final answer, no card choice.
   *
   * Three defects of the lexical score are addressed:
   *   1. contained = overlap / min(|q|,|e|) reaches 1.0 for a one-word
   *      fragment of a long question ("password" ~ "How can I change my
   *      inquiry password?"), so s = 0.82 without evidence.
   *   2. No inflection folding: "used" never meets "use", so a wrong entry
   *      that happens to repeat the surface form wins.
   *   3. Word overlap cannot tell "change" from "reset", "lost" from "found",
   *      "top up" from "check balance" - the intent axis is what separates
   *      the near-duplicate entries in this bank.
   * Raw legacy scores are kept alongside the adjusted ones so both can be
   * compared; FAQ `level` is carried as annotation metadata only.
   * ================================================================== */

  /* Conservative inflection folding, applied to query AND entry, so it can
     only ever create a symmetric match. */
  var A2_IRREGULAR = {
    lost: 'lose', losing: 'lose', found: 'find', paid: 'pay', spent: 'spend',
    broke: 'break', broken: 'break', taken: 'take', made: 'make', left: 'leave',
    went: 'go', gone: 'go', done: 'do', seen: 'see', gave: 'give',
    has: 'have', had: 'have', was: 'be', were: 'be', is: 'be', are: 'be', am: 'be',
    /* Short roots the suffix rules cannot reach ("use" is 3 chars, so the
       trailing-e rule does not fire and "used" only strips to 4 chars). */
    use: 'use', used: 'use', using: 'use', uses: 'use',
    apply: 'apply', applied: 'apply', applying: 'apply', applies: 'apply',
    pay: 'pay', paying: 'pay', pays: 'pay',
    buy: 'buy', bought: 'buy', buying: 'buy',
    try: 'try', tried: 'try', trying: 'try'
  };
  function a2fold(w) {
    if (A2_IRREGULAR[w]) return A2_IRREGULAR[w];
    var b = w;
    if (b.length > 4 && /ies$/.test(b)) b = b.slice(0, -3) + 'y';
    else if (b.length > 4 && /(ches|shes|sses|xes|zes)$/.test(b)) b = b.slice(0, -2);
    else if (b.length > 3 && /s$/.test(b) && !/ss$/.test(b)) b = b.slice(0, -1);
    else if (b.length > 5 && /ing$/.test(b)) {
      b = b.slice(0, -3);
      if (/([bdgklmnprstvz])\1$/.test(b)) b = b.slice(0, -1);
    } else if (b.length > 4 && /ed$/.test(b)) {
      b = b.slice(0, -2);
      if (/([bdgklmnprstvz])\1$/.test(b)) b = b.slice(0, -1);
    }
    if (b.length > 3 && /e$/.test(b)) b = b.slice(0, -1);
    return b;
  }
  function a2tokenize(text) {
    var raw = tokens(text), arr = [], set = new Set();
    for (var i = 0; i < raw.length; i++) {
      var w = a2fold(raw[i]);
      if (!w) continue;
      arr.push(w);
      if (!set.has(w)) set.add(w);
    }
    /* Canonical intent tokens: "payment password" and the bank's
       "consumption password" are the same thing, but share no word. Adding
       the axis value as a token lets the two meet without a synonym table.
       A one-word question gets none: one word plus its own axis label is not
       two pieces of evidence. */
    if (set.size >= 2) {
      var ax = a2axes(text);
      for (var k in ax) {
        if (!Object.prototype.hasOwnProperty.call(ax, k)) continue;
        var t = 'ax:' + k + '=' + ax[k];
        if (!set.has(t)) { set.add(t); arr.push(t); }
      }
    }
    return { arr: arr, set: set };
  }

  /* Intent axes: the distinctions this bank actually contains near-duplicate
     entries for. A value is only taken when the question states it; an axis
     left unset on either side never conflicts. Values that lead to the same
     answer are put in the same `groups` class, so "change" and "reset" a
     password do not fight each other while "check my password" does. */
  var A2_AXES = [
    { id: 'password_op',
      groups: { reset: 'modify', change: 'modify', check: 'read' },
      values: [
        ['reset', /\breset|forgot|forgotten|forget\b/],
        ['change', /\b(change|changing|changed|modify|update)\b/],
        ['check', /\b(check|know|see|find out|look up|what'?s|what is)\b[^.]{0,24}\b(password|pin)\b/]
      ] },
    { id: 'secret_kind',
      values: [
        ['payment_password', /\b(payment|pay|consume|consumption)\s+(password|pin)\b|\bpayment password\b/],
        ['inquiry_pin', /\b(inquiry|inquiry|enquiry|query|viewing)\s+(password|pin)\b|\binquiry password\b/]
      ] },
    { id: 'card_state',
      values: [
        ['reactivate', /\breactivat|re-activat|unfreez|un-freez|turn\s+\w*\s*back on|enable again|resume\b/],
        ['freeze', /\bfreez|suspend|deactivat|lock(ed)?\b/],
        ['found', /\bfound|find it|turned up|recovered|got it back|get it back\b/],
        ['lost', /\blost|losing|\blose\b|missing|gone|stolen|can'?t find\b/],
        ['damaged', /\bdamag|broken|\bbroke\b|not working\b/]
      ] },
    { id: 'money_op',
      values: [
        ['refund', /\brefund|charged twice|double charge|money back|overcharg/],
        ['balance', /\bbalance|how much .{0,16}\b(on|left)|remaining|left on\b/],
        ['transaction', /\btransaction|record|history|statement|spent|spending\b/],
        ['topup', /\btop ?up|recharge|add money|put money|deposit\b/]
      ] },
    { id: 'issuance',
      values: [
        ['collect', /\bcollect|pick up|pick it up\b/],
        ['replace', /\breplace|replacement|another card|new card|new one\b/],
        ['apply', /\bapply|application|register for|sign up\b/],
        ['activate', /\bactivat/]
      ] },
    /* soft: the two values are both "about using the card", so a mismatch is
       worth reporting but not worth hiding the candidate. */
    { id: 'usage_mode', soft: true,
      values: [
        /* "what ... card ... for" is the functions question and must win
           before the generic "can ... use" pattern grabs it. */
        ['functions', /\bwhat\b[^.]{0,24}\bcard\b[^.]{0,16}\b(for|do|used)\b|\bfunctions?\b|\bwhat can i use\b/],
        ['use_at', /\b(can|may|could)\b[^.]{0,24}\buse\b|\baccepted\b|\buse it (at|for|in)\b|\bpay (at|for|in)\b/]
      ] },
    { id: 'channel',
      values: [
        ['iphone', /\biphone|\bios\b|\bapple\b/],
        ['android', /\bandroid|samsung|huawei|xiaomi|oppo|vivo|harmony/],
        ['physical', /\bphysical|plastic|real card\b/]
      ] },
    { id: 'fee_type',
      values: [
        ['replacement_fee', /\b(replace|replacement|new card|new one|another)\b[^.]{0,32}\b(fee|cost|charge|price|free)\b|\b(fee|cost|charge|price)\b[^.]{0,24}\b(replace|replacement)\b/],
        ['application_fee', /\b(apply|application|register|new student|first card)\b[^.]{0,32}\b(fee|cost|charge|price|free)\b|\b(fee|cost|charge|price)\b[^.]{0,24}\b(apply|application)\b/]
      ] },
    { id: 'op_mode',
      groups: { method: 'ask', whether: 'ask', place: 'where', request: 'delegate' },
      values: [
        ['request', /\b(can|could|would) you\b[^.]{0,40}\b(for me|reset|fix|freeze|refund|report|check|cancel|close|do it)\b/],
        ['place', /\b(where|which office|which building|office|service (center|centre|desk)|in person|go to|location|address|place on campus)\b/],
        ['method', /\bhow (do|can|should|could) i\b|\bhow to\b|\bwhat do i\b|\bwhat should i\b/],
        ['whether', /\bis it possible\b|\bam i able\b|\bdo i need\b/]
      ] }
  ];
  function a2axes(text) {
    var t = String(text || '').toLowerCase(), out = {};
    for (var i = 0; i < A2_AXES.length; i++) {
      var ax = A2_AXES[i];
      for (var j = 0; j < ax.values.length; j++) {
        if (ax.values[j][1].test(t)) { out[ax.id] = ax.values[j][0]; break; }
      }
    }
    return out;
  }
  function a2conflicts(qa, ea) {
    var out = [];
    for (var i = 0; i < A2_AXES.length; i++) {
      var ax = A2_AXES[i];
      var qv = qa[ax.id], ev = ea[ax.id];
      if (!qv || !ev) continue;
      var qg = (ax.groups && ax.groups[qv]) || qv;
      var eg = (ax.groups && ax.groups[ev]) || ev;
      if (qg !== eg) out.push({ axis: ax.id, question: qv, faq: ev, soft: !!ax.soft });
    }
    return out;
  }

  /* Pre-built once per page load: 117 entries, token sets + axes + card map. */
  var a2IndexCache = null;
  function a2Index() {
    if (a2IndexCache && a2IndexCache.length === FAQ.length) return a2IndexCache;
    var out = [];
    for (var i = 0; i < FAQ.length; i++) {
      var f = FAQ[i];
      var tk = a2tokenize(f.q || '');
      var cards = (f.cards || []).slice();
      out.push({
        faqId: f.id, question: f.q, tokens: tk, axes: a2axes(f.q || ''),
        level: f.level || null, section: f.section || null, chapter: f.chapter == null ? null : f.chapter,
        knowledgeIds: cards, noCards: cards.length === 0, multiCard: cards.length > 1,
        customAnswer: f.customAnswer || null, customOnly: !!f.customOnly,
        rationale: f.rationale || null
      });
    }
    a2IndexCache = out;
    return out;
  }

  function a2score(qt, et) {
    var qn = qt.set.size, en = et.set.size;
    if (!qn || !en) return null;
    var overlap = 0;
    et.set.forEach(function (w) { if (qt.set.has(w)) overlap++; });
    if (!overlap) return null;
    var jac = overlap / (qn + en - overlap);
    var covQ = overlap / qn;                       /* how much of the query is explained */
    var covE = overlap / en;                       /* how much of the entry is explained */
    var contLegacy = overlap / Math.min(qn, en);   /* shipped formula */
    var exact = qn === en && overlap === qn;
    /* Fragment guard. The shipped formula is overlap / min(|q|,|e|), so it
       reaches 1.0 whenever one side is a subset of the other: "password" is
       a "containment" of "How can I change my inquiry password?", and so is
       the short generic entry inside a longer specific question. Both are
       one-sided evidence. Requiring the overlap to be explained in both
       directions keeps the signal and drops the artefact. */
    var contA2 = exact ? 1 : covQ * covE;
    var sLegacy = Math.max(jac, contLegacy * 0.82);
    var sAdj = exact ? 1 : Math.max(jac, contA2 * 0.82);
    return {
      qn: qn, en: en, overlap: overlap,
      jaccard: jac, coverageQuery: covQ, coverageEntry: covE,
      containmentLegacy: contLegacy, containmentA2: contA2,
      rawScore: sLegacy, adjustedScore: sAdj, exact: exact,
      branchLegacy: jac >= contLegacy * 0.82 ? 'jaccard' : 'contained',
      branchA2: jac >= contA2 * 0.82 ? 'jaccard' : 'contained'
    };
  }

  /* FAQ candidate retrieval. Returns evidence only.
   *
   * options:
   *   topK        max candidates (default 5)
   *   minScore    optional floor on adjustedScore (default: no floor)
   *   minRawScore optional floor on rawScore, for legacy comparison
   *   includeBlocked keep intent-conflicting candidates at the tail (default true)
   */
  function matchFAQCandidates(question, options) {
    options = options || {};
    var topK = Math.floor(options.topK == null ? 5 : options.topK);
    if (!(topK >= 1)) topK = 5;
    var minScore = (typeof options.minScore === 'number' && isFinite(options.minScore)) ? options.minScore : null;
    var minRaw = (typeof options.minRawScore === 'number' && isFinite(options.minRawScore)) ? options.minRawScore : null;
    var includeBlocked = options.includeBlocked !== false;

    var base = {
      query: '', source: 'faq',
      available: true, reason: null, candidates: [],
      top1Score: null, top2Score: null, margin: null
    };
    var result;
    try {
      /* Everything, including reading the argument, sits inside the guard so
         a bad caller input becomes retrieval_error instead of a throw. */
      base.query = question == null ? '' : String(question);
      if (!FAQ.length) {
        base.available = false; base.reason = 'data_unavailable';
        return base;
      }
      var q = base.query;
      if (!q.trim()) { base.reason = 'no_candidates'; return base; }
      var idx = a2Index();
      var qt = a2tokenize(q);
      var qAxes = a2axes(q);
      var scored = [];
      for (var i = 0; i < idx.length; i++) {
        var e = idx[i];
        var sc = a2score(qt, e.tokens);
        if (!sc) continue;
        if (minScore != null && sc.adjustedScore < minScore) continue;
        if (minRaw != null && sc.rawScore < minRaw) continue;
        var conf = a2conflicts(qAxes, e.axes);
        var hard = false;
        for (var ci = 0; ci < conf.length; ci++) if (!conf[ci].soft) hard = true;
        scored.push({
          entry: e, score: sc, levelMeta: e.level,
          conflict: conf, blocked: hard
        });
      }
      /* Order: usable evidence first, then by adjusted score; the legacy raw
         score and entry id make the order deterministic on ties. */
      scored.sort(function (a, b) {
        if (a.blocked !== b.blocked) return a.blocked ? 1 : -1;
        return (b.score.adjustedScore - a.score.adjustedScore)
          || (b.score.coverageQuery - a.score.coverageQuery)
          || (b.score.rawScore - a.score.rawScore)
          || (a.entry.faqId < b.entry.faqId ? -1 : 1);
      });
      var kept = includeBlocked ? scored : scored.filter(function (x) { return !x.blocked; });
      kept = kept.slice(0, topK);
      var out = [];
      for (var k = 0; k < kept.length; k++) {
        var it = kept[k];
        out.push({
          faqId: it.entry.faqId,
          rank: k + 1,
          score: it.score.adjustedScore,
          rawScore: it.score.rawScore,
          exact: it.score.exact,
          question: it.entry.question,
          level: it.entry.level,               /* annotation, not confidence */
          section: it.entry.section,
          chapter: it.entry.chapter,
          knowledgeIds: it.entry.knowledgeIds.slice(),
          multiCard: it.entry.multiCard,
          noCards: it.entry.noCards,
          customAnswer: it.entry.customAnswer,
          customOnly: it.entry.customOnly,
          blocked: it.blocked,
          blockedBy: it.conflict,
          evidence: {
            qn: it.score.qn, en: it.score.en, overlap: it.score.overlap,
            jaccard: it.score.jaccard, coverageQuery: it.score.coverageQuery,
            coverageEntry: it.score.coverageEntry,
            containmentLegacy: it.score.containmentLegacy,
            containmentA2: it.score.containmentA2,
            branchLegacy: it.score.branchLegacy, branchA2: it.score.branchA2
          }
        });
      }
      result = base;
      result.candidates = out;
      var usable = out.filter(function (c) { return !c.blocked; });
      if (usable.length) {
        result.top1Score = usable[0].score;
        result.top2Score = usable.length > 1 ? usable[1].score : null;
        result.margin = usable.length > 1 ? usable[0].score - usable[1].score : null;
      } else {
        result.reason = 'no_usable_candidates';
      }
      var tie = false;
      for (var m = 1; m < usable.length; m++) {
        if (Math.abs(usable[m].score - usable[0].score) < 1e-9) { tie = true; break; }
      }
      result.ambiguous = !!(usable.length && (tie || usable[0].multiCard));
      result.ambiguity = usable.length ? {
        tie: tie,
        multiCard: usable[0].multiCard,
        noCards: usable[0].noCards,
        intentConflict: usable[0].blockedBy.length > 0
      } : null;
      result.stats = {
        faqTotal: FAQ.length, scanned: idx.length, matched: scored.length,
        returned: out.length,
        blocked: out.filter(function (c) { return c.blocked; }).length,
        noCards: out.filter(function (c) { return c.noCards; }).length,
        multiCard: out.filter(function (c) { return c.multiCard; }).length,
        minScore: minScore
      };
      if (!out.length) result.reason = 'no_candidates';
      return result;
    } catch (err) {
      return {
        query: base.query, source: 'faq', available: false, reason: 'retrieval_error',
        error: (err && err.name) || 'Error', candidates: [],
        top1Score: null, top2Score: null, margin: null
      };
    }
  }

  window.CardjiKB = {
    CARDS: CARDS,
    classifyRelevance: classifyRelevance,
    safetyLow: safetyLow,
    dormAccessFault: dormAccessFault,
    isMethodQuestion: isMethodQuestion,
    faqMatch: faqMatch,
    matchFAQCandidates: matchFAQCandidates,
    FAQ: FAQ,
    friendlyMethods: friendlyMethods,
    scoreQuestion: scoreQuestion,
    cardById: cardById,
    leadIn: leadIn,
    isFollowup: isFollowup,
    cardsFromHistory: cardsFromHistory,
    relatedToHistory: relatedToHistory,
    sectionsForCardIds: sectionsForCardIds,
    imageGroupsForSections: imageGroupsForSections,
    suggestionsFor: suggestionsFor,
    contextForCards: contextForCards,
    expandIntentGroups: function (ids, q) {
      /* Virtual card + shower: keep the single overview card (KC-013) which
         states showers are not supported by NFC; do not expand to iPhone /
         Android setup methods. */
      if (/\b(phone|mobile|virtual|nfc)\b/i.test(q || '') && /\b(shower|bath|hot water)\b/i.test(q || '')
          && (ids || []).indexOf('KC-013') !== -1) return ['KC-013'];
      var CHANNEL = {
        '4': [['KC-019', /alipay|支付宝/i], ['KC-021', /wechat|微信/i], ['KC-022', /kiosk|machine|自助/i]],
        '5.2': [['KC-026', /wechat|微信/i], ['KC-027', /alipay|支付宝/i]],
        '3.4': [['KC-015', /iphone|ios/i], ['KC-016', /android|安卓/i], ['KC-017', /remov|删除|移除/i]],
        '7': [['KC-036', /online|线上/i], ['KC-037', /in.?person|现场|柜台/i], ['KC-038', /batch|批量/i]]
      };
      var GROUPS = {
        '3.1': ['KC-006','KC-007'], '3.2': ['KC-009','KC-010'], '3.4': ['KC-015','KC-016','KC-017'],
        '4': ['KC-019','KC-021','KC-022'], '5.2': ['KC-026','KC-027'], '6.1': ['KC-030'],
        '6.2': ['KC-032'], '6.3': ['KC-034','KC-033'], '7': ['KC-036','KC-037','KC-038']
      };
      var out = [];
      (ids || []).forEach(function (id) {
        var card = cardById(id); if (!card) return;
        var secs = cardSectionNums(card);
        var matched = false;
        for (var i = 0; i < secs.length && !matched; i++) {
          var parts = String(secs[i]).split('.');
          var keys = [parts.slice(0, 2).join('.'), parts[0]];
          for (var j = 0; j < keys.length; j++) {
            var g = GROUPS[keys[j]];
            if (!g) continue;
            var named = (CHANNEL[keys[j]] || []).filter(function (m) { return m[1].test(q || ''); });
            if (named.length === 1 && g.indexOf(named[0][0]) !== -1) { out.push(named[0][0]); }
            else g.forEach(function (x) { if (out.indexOf(x) === -1) out.push(x); });
            matched = true; break;
          }
        }
        if (!matched && out.indexOf(id) === -1) out.push(id);
      });
      return out;
    }
  };
})();
