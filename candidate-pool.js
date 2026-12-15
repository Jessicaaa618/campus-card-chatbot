'use strict';
/* ==================================================================
 * CardJi A3 - candidate pool (retrieval layer only).
 *
 * Joins the two retrieval channels into one card-level pool:
 *   A1  window.CardjiSemantic.matchTopK()      -> semantic card candidates
 *   A2  window.CardjiKB.matchFAQCandidates()   -> labeled-question evidence
 *
 * This module retrieves and organises evidence. It does NOT decide:
 * no tier (high/medium/low), no answer, no abstain, no clarification, no
 * card choice, no production wiring. index.html does not load this file.
 *
 * Two hard rules, from the A3 brief:
 *   1. Scores are never combined. Cosine similarity and lexical overlap
 *      are different mechanisms, so they stay in separate fields with their
 *      own source. There is deliberately no `score` field on a card.
 *   2. A card appears once, keyed by knowledgeId, but every piece of
 *      evidence that reached it is kept.
 *
 * Return shape (all fields measured from the two real interfaces):
 *   { query, available, partial, reason,
 *     channels: { semantic:{...}, faq:{...} },
 *     cards: [ { knowledgeId, sources:{semantic,faq}, evidenceSummary,
 *                flags, order } ],
 *     faqEvidence: [ ...A2 candidates, verbatim... ],
 *     counts: {...}, flags: {...}, timing: {...} }
 * ================================================================== */
(function () {
  var VERSION = 'a3.1';

  var DEFAULTS = {
    semanticTopK: 10,        /* cards requested from A1 */
    faqTopK: 10,             /* labeled questions requested from A2 */
    maxCards: 20,            /* cap on the merged, de-duplicated pool */
    faqEvidenceLimit: 10,    /* FAQ evidence entries kept per card */
    semanticEvidenceLimit: 5 /* index-entry evidence kept per card in A1 */
  };

  function nowMs() {
    return (typeof performance !== 'undefined' && performance.now)
      ? performance.now() : Date.now();
  }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function str(x) { return x == null ? '' : String(x); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function intOr(v, d, min) {
    var n = Math.floor(v == null ? d : v);
    if (!isFinite(n) || n < min) n = d;
    return n;
  }
  function cloneConflicts(list) {
    var out = [];
    for (var i = 0; i < arr(list).length; i++) {
      var c = list[i] || {};
      out.push({ axis: c.axis == null ? null : String(c.axis),
        question: c.question == null ? null : String(c.question),
        faq: c.faq == null ? null : String(c.faq),
        soft: !!c.soft });
    }
    return out;
  }

  /* ---------------- channel normalisation ----------------
   * A channel result is normalised into the same envelope whatever the
   * engine did: a throw, a missing engine, an unavailable model or an
   * empty candidate list must all be distinguishable, never collapsed
   * into "no candidates". */

  function failedChannel(reason, err) {
    return { called: true, available: false, reason: reason,
      error: err ? String((err && err.name) || 'error') : null,
      candidates: [], top1Score: null, top2Score: null, margin: null,
      invalid: 0, stats: null };
  }

  function normalizeSemantic(res, err) {
    if (err) return failedChannel('retrieval_error', err);
    if (!res || typeof res !== 'object') return failedChannel('engine_missing', null);
    var cands = arr(res.candidates), kept = [], invalid = 0;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!c || typeof c.knowledgeId !== 'string' || !c.knowledgeId
          || !isNum(c.rawScore) || !isNum(c.rank)) { invalid++; continue; }
      kept.push({
        knowledgeId: c.knowledgeId,
        rawScore: c.rawScore,
        rank: c.rank,
        matchedEntry: c.matchedEntry == null ? null : String(c.matchedEntry),
        kind: c.kind == null ? null : String(c.kind),
        entryRank: isNum(c.entryRank) ? c.entryRank : null,
        evidence: arr(c.evidence).map(function (e) {
          return { kind: e && e.kind != null ? String(e.kind) : null,
            ref: e && e.ref != null ? String(e.ref) : null,
            question: e && e.question != null ? String(e.question) : null,
            rawScore: e && isNum(e.rawScore) ? e.rawScore : null,
            entryRank: e && isNum(e.entryRank) ? e.entryRank : null,
            level: e && e.level != null ? String(e.level) : null };
        })
      });
    }
    return {
      called: true,
      available: res.available === true,
      reason: res.reason == null ? null : String(res.reason),
      error: res.error == null ? null : String(res.error),
      candidates: kept,
      top1Score: isNum(res.top1Score) ? res.top1Score : null,
      top2Score: isNum(res.top2Score) ? res.top2Score : null,
      margin: isNum(res.margin) ? res.margin : null,
      invalid: invalid,
      stats: res.stats && typeof res.stats === 'object' ? res.stats : null
    };
  }

  function normalizeFaq(res, err) {
    if (err) return failedChannel('retrieval_error', err);
    if (!res || typeof res !== 'object') return failedChannel('engine_missing', null);
    var cands = arr(res.candidates), kept = [], invalid = 0;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!c || typeof c.faqId !== 'string' || !c.faqId
          || !isNum(c.score) || !isNum(c.rank)) { invalid++; continue; }
      var kids = arr(c.knowledgeIds).filter(function (k) {
        return typeof k === 'string' && k;
      });
      kept.push({
        faqId: c.faqId,
        rank: c.rank,
        /* lexical score, kept separate from any cosine value */
        score: c.score,
        rawScore: isNum(c.rawScore) ? c.rawScore : null,
        exact: !!c.exact,
        question: c.question == null ? null : String(c.question),
        level: c.level == null ? null : String(c.level),   /* annotation only */
        section: c.section == null ? null : String(c.section),
        chapter: c.chapter == null ? null : c.chapter,
        knowledgeIds: kids,
        multiCard: !!c.multiCard || kids.length > 1,
        noCards: !!c.noCards || kids.length === 0,
        customAnswer: c.customAnswer == null ? null : String(c.customAnswer),
        customOnly: !!c.customOnly,
        blocked: c.blocked === true,
        blockedBy: cloneConflicts(c.blockedBy),
        evidence: c.evidence && typeof c.evidence === 'object' ? c.evidence : null
      });
    }
    return {
      called: true,
      available: res.available === true,
      reason: res.reason == null ? null : String(res.reason),
      error: res.error == null ? null : String(res.error),
      candidates: kept,
      top1Score: isNum(res.top1Score) ? res.top1Score : null,
      top2Score: isNum(res.top2Score) ? res.top2Score : null,
      margin: isNum(res.margin) ? res.margin : null,
      ambiguous: res.ambiguous === true,
      ambiguity: res.ambiguity && typeof res.ambiguity === 'object' ? res.ambiguity : null,
      invalid: invalid,
      stats: res.stats && typeof res.stats === 'object' ? res.stats : null
    };
  }

  /* ---------------- card assembly ---------------- */

  function newCard(kid) {
    return {
      knowledgeId: kid,
      sources: { semantic: null, faq: null },
      evidenceSummary: null,
      flags: null,
      order: null
    };
  }

  function finalizeCard(card) {
    var sem = card.sources.semantic;
    var fq = card.sources.faq;
    var ev = arr(fq && fq.evidence);
    var usable = ev.filter(function (e) { return !e.blocked; });
    var blocked = ev.filter(function (e) { return e.blocked; });
    var faqIds = [], multiIds = [], blockedIds = [], levels = {};
    for (var i = 0; i < ev.length; i++) {
      if (faqIds.indexOf(ev[i].faqId) === -1) faqIds.push(ev[i].faqId);
      if (ev[i].multiCard && multiIds.indexOf(ev[i].faqId) === -1) multiIds.push(ev[i].faqId);
      if (ev[i].blocked && blockedIds.indexOf(ev[i].faqId) === -1) blockedIds.push(ev[i].faqId);
      if (ev[i].level) levels[ev[i].level] = (levels[ev[i].level] || 0) + 1;
    }
    if (fq) {
      /* Best usable evidence drives the display order; blocked evidence is
         never treated as positive but is never dropped either. */
      fq.usableCount = usable.length;
      fq.blockedCount = blocked.length;
      fq.bestUsableRank = usable.length ? usable[0].rank : null;
      fq.bestUsableScore = usable.length ? usable[0].score : null;
      fq.bestRank = ev.length ? ev[0].rank : null;
      fq.bestScore = ev.length ? ev[0].score : null;
    }
    card.evidenceSummary = {
      semanticEvidenceCount: sem ? arr(sem.evidence).length : 0,
      faqEvidenceCount: ev.length,
      faqIds: faqIds,
      multiCardFaqIds: multiIds,
      blockedFaqIds: blockedIds,
      levelCounts: levels
    };
    card.flags = {
      semanticOnly: !!sem && !fq,
      faqOnly: !sem && !!fq,
      bothSources: !!sem && !!fq,
      anyBlockedFaq: blockedIds.length > 0,
      allFaqBlocked: !!fq && ev.length > 0 && usable.length === 0,
      hasMultiCardEvidence: multiIds.length > 0,
      hasCustomAnswerEvidence: ev.some(function (e) { return e.customOnly; })
    };
    return card;
  }

  /* Display order only - explicitly NOT a confidence score.
     Tier 1: card has an A1 semantic rank (ordered by that rank).
     Tier 2: card arrived only through FAQ, with at least one non-blocked
             labeled question (ordered by that question's A2 rank).
     Tier 3: card arrived only through blocked FAQ evidence.
     Cross-source cards stay in tier 1 so no card is ranked by a mixture. */
  function tierOf(card) {
    if (card.sources.semantic) return 1;
    if (card.sources.faq && card.sources.faq.usableCount > 0) return 2;
    return 3;
  }

  function compareCards(a, b) {
    if (a.order.tier !== b.order.tier) return a.order.tier - b.order.tier;
    if (a.order.tier === 1) {
      var d = a.sources.semantic.rank - b.sources.semantic.rank;
      if (d) return d;
    } else if (a.order.tier === 2) {
      var d2 = a.sources.faq.bestUsableRank - b.sources.faq.bestUsableRank;
      if (d2) return d2;
      var d3 = b.sources.faq.bestUsableScore - a.sources.faq.bestUsableScore;
      if (d3) return d3;
    } else {
      var d4 = a.sources.faq.bestRank - b.sources.faq.bestRank;
      if (d4) return d4;
    }
    return a.knowledgeId < b.knowledgeId ? -1 : (a.knowledgeId > b.knowledgeId ? 1 : 0);
  }

  /* ---------------- main entry ---------------- */

  async function buildCandidatePool(question, options) {
    options = options || {};
    var t0 = nowMs();
    var q = question == null ? '' : String(question);
    var opt = {
      semanticTopK: intOr(options.semanticTopK, DEFAULTS.semanticTopK, 1),
      faqTopK: intOr(options.faqTopK, DEFAULTS.faqTopK, 1),
      maxCards: intOr(options.maxCards, DEFAULTS.maxCards, 1),
      faqEvidenceLimit: intOr(options.faqEvidenceLimit, DEFAULTS.faqEvidenceLimit, 1),
      semanticEvidenceLimit: intOr(options.semanticEvidenceLimit, DEFAULTS.semanticEvidenceLimit, 1)
    };

    var semEngine = options.semanticEngine ||
      (typeof window !== 'undefined' ? window.CardjiSemantic : null);
    var faqEngine = options.faqEngine ||
      (typeof window !== 'undefined' ? window.CardjiKB : null);

    /* Start the semantic call first: it is the only async/expensive one, and
       the FAQ channel is pure lexical, so both run without waiting for each
       other. Each call is independently guarded. */
    var tSemStart = nowMs();
    var semP;
    if (!semEngine || typeof semEngine.matchTopK !== 'function') {
      semP = Promise.resolve(failedChannel('engine_missing', null));
    } else {
      var semOpt = {};
      var so = options.semanticOptions || {};
      for (var sk in so) if (Object.prototype.hasOwnProperty.call(so, sk)) semOpt[sk] = so[sk];
      semOpt.topK = opt.semanticTopK;
      if (semOpt.evidenceLimit == null) semOpt.evidenceLimit = opt.semanticEvidenceLimit;
      semP = Promise.resolve()
        .then(function () { return semEngine.matchTopK(q, semOpt); })
        .then(function (r) { return normalizeSemantic(r, null); },
              function (e) { return normalizeSemantic(null, e); });
    }

    var faqRes;
    var tFaq = nowMs();
    if (!faqEngine || typeof faqEngine.matchFAQCandidates !== 'function') {
      faqRes = failedChannel('engine_missing', null);
    } else {
      try {
        var fqOpt = {};
        var fo = options.faqOptions || {};
        for (var fk in fo) if (Object.prototype.hasOwnProperty.call(fo, fk)) fqOpt[fk] = fo[fk];
        fqOpt.topK = opt.faqTopK;
        faqRes = normalizeFaq(faqEngine.matchFAQCandidates(q, fqOpt), null);
      } catch (e2) {
        faqRes = normalizeFaq(null, e2);
      }
    }
    var tFaqEnd = nowMs();

    var semRes = await semP;
    var tSemEnd = nowMs();

    /* ---- merge: semantic first, so its rank defines tier 1 ---- */
    var byId = new Map();
    var order = [];
    var semSlot = 0, faqSlot = 0, semDup = 0;

    function cardFor(kid) {
      var c = byId.get(kid);
      if (!c) { c = newCard(kid); byId.set(kid, c); order.push(c); }
      return c;
    }

    for (var i = 0; i < semRes.candidates.length; i++) {
      var sc = semRes.candidates[i];
      semSlot++;
      var card = cardFor(sc.knowledgeId);
      if (card.sources.semantic) {
        semDup++;                         /* defensive: A1 already de-dupes */
        if (sc.rank >= card.sources.semantic.rank) continue;
      }
      card.sources.semantic = {
        matched: true, rank: sc.rank, rawScore: sc.rawScore,
        matchedEntry: sc.matchedEntry, kind: sc.kind, entryRank: sc.entryRank,
        evidence: sc.evidence
      };
    }

    var faqEvidence = [];
    var mappedSlots = 0, evTruncated = 0;
    for (var j = 0; j < faqRes.candidates.length; j++) {
      var fc = faqRes.candidates[j];
      faqEvidence.push(fc);               /* one record per faqId, verbatim */
      var evidenceForCard = {
        faqId: fc.faqId, rank: fc.rank, score: fc.score, rawScore: fc.rawScore,
        level: fc.level, blocked: fc.blocked,
        blockedBy: fc.blockedBy.map(function (x) { return x.axis; }),
        multiCard: fc.multiCard, customOnly: fc.customOnly
      };
      for (var k = 0; k < fc.knowledgeIds.length; k++) {
        var kid = fc.knowledgeIds[k];
        faqSlot++;
        var c2 = cardFor(kid);
        if (!c2.sources.faq) c2.sources.faq = { matched: true, evidence: [] };
        if (c2.sources.faq.evidence.length >= opt.faqEvidenceLimit) { evTruncated++; continue; }
        var dup = false;
        for (var e = 0; e < c2.sources.faq.evidence.length; e++) {
          if (c2.sources.faq.evidence[e].faqId === fc.faqId) { dup = true; break; }
        }
        if (dup) continue;                /* same FAQ counted once per card */
        c2.sources.faq.evidence.push(evidenceForCard);
        mappedSlots++;
      }
    }

    /* ---- finalise, order, cap ---- */
    for (var n = 0; n < order.length; n++) {
      var cc = finalizeCard(order[n]);
      cc.order = { tier: tierOf(cc), tierReason: null, rank: null };
      cc.order.tierReason = cc.order.tier === 1
        ? (cc.sources.faq ? 'semantic+faq' : 'semantic')
        : (cc.order.tier === 2 ? 'faq' : 'faq-blocked-only');
    }
    order.sort(compareCards);
    for (var r = 0; r < order.length; r++) order[r].order.rank = r + 1;

    var kept = order.slice(0, opt.maxCards);
    var dropped = order.slice(opt.maxCards).map(function (c) {
      return { knowledgeId: c.knowledgeId, tier: c.order.tier, rank: c.order.rank,
        semanticRank: c.sources.semantic ? c.sources.semantic.rank : null,
        faqBestRank: c.sources.faq ? c.sources.faq.bestRank : null };
    });

    var cardsFromSemantic = order.filter(function (c) { return !!c.sources.semantic; }).length;
    var cardsFaqOnly = order.filter(function (c) { return !c.sources.semantic && !!c.sources.faq; }).length;
    var cardsBoth = order.filter(function (c) { return !!c.sources.semantic && !!c.sources.faq; }).length;
    var noCardFaq = faqEvidence.filter(function (c) { return c.noCards; }).length;
    var blockedFaq = faqEvidence.filter(function (c) { return c.blocked; }).length;
    var multiCardFaq = faqEvidence.filter(function (c) { return c.multiCard; }).length;

    var semAvailable = semRes.available === true;
    var faqAvailable = faqRes.available === true;
    var hasCards = kept.length > 0;
    var onlyNoCardEvidence = !hasCards && faqEvidence.length > 0
      && faqEvidence.every(function (c) { return c.noCards; });

    var reason = null;
    if (!semAvailable && !faqAvailable) reason = 'both_channels_unavailable';
    else if (!hasCards && onlyNoCardEvidence) reason = 'only_no_card_evidence';
    else if (!hasCards) reason = 'no_card_candidates';

    return {
      version: VERSION,
      query: q,
      available: semAvailable || faqAvailable,
      partial: (semAvailable || faqAvailable) && !(semAvailable && faqAvailable),
      reason: reason,
      channels: { semantic: semRes, faq: faqRes },
      cards: kept,
      faqEvidence: faqEvidence,
      counts: {
        semanticCandidates: semRes.candidates.length,
        faqCandidates: faqEvidence.length,
        semanticSlots: semSlot,
        faqCardSlots: faqSlot,
        mergedBeforeDedup: semSlot + faqSlot,
        afterDedup: order.length,
        returned: kept.length,
        truncatedByCap: dropped.length,
        duplicateSlotsCollapsed: (semSlot + faqSlot) - order.length,
        semanticDuplicateSlots: semDup,
        cardsFromSemantic: cardsFromSemantic,
        cardsFaqOnly: cardsFaqOnly,
        cardsBothSources: cardsBoth,
        noCardFaq: noCardFaq,
        blockedFaq: blockedFaq,
        multiCardFaq: multiCardFaq,
        faqEvidenceTruncated: evTruncated,
        invalidSemantic: semRes.invalid,
        invalidFaq: faqRes.invalid
      },
      flags: {
        semanticAvailable: semAvailable,
        faqAvailable: faqAvailable,
        hasCardCandidates: hasCards,
        onlyNoCardEvidence: onlyNoCardEvidence,
        bothChannelsUnavailable: !semAvailable && !faqAvailable,
        semanticOnlyPool: semAvailable && !faqAvailable,
        faqOnlyPool: !semAvailable && faqAvailable,
        capApplied: dropped.length > 0
      },
      limits: opt,
      dropped: dropped,
      timing: {
        faqMs: Math.round((tFaqEnd - tFaq) * 1000) / 1000,
        semanticMs: Math.round((tSemEnd - tSemStart) * 1000) / 1000,
        totalMs: Math.round((nowMs() - t0) * 1000) / 1000,
        /* totalMs < faqMs + semanticMs when the channels overlap */
        overlapped: (tSemEnd - tSemStart) > 0 && (tFaqEnd - tFaq) > 0
      }
    };
  }

  window.CardjiPool = {
    version: VERSION,
    buildCandidatePool: buildCandidatePool,
    defaults: DEFAULTS
  };
})();
