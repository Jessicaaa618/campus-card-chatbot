'use strict';
/* Offline semantic engine.
 * Uses a small embedding model (MiniLM, bundled locally) to encode the
 * user's question into a 384-dim vector, then finds the nearest labeled
 * question in a precomputed index. This matches MEANING, not keywords.
 * No API key, no network, no cost. Falls back silently if the model cannot
 * load or WebAssembly is unavailable.
 */
(function () {
  var modelPromise = null;
  var extractor = null;
  var index = null;
  var ready = false;
  var failed = false;

  function init() {
    if (ready) return Promise.resolve(true);
    if (modelPromise) return modelPromise;
    modelPromise = (async function () {
      try {
        /* The module script that sets window.transformers is deferred; if the
           warm-up fires too early, wait briefly rather than failing forever. */
        if (!window.transformers) {
          for (var w = 0; w < 30 && !window.transformers; w++) {
            await new Promise(function (r) { setTimeout(r, 200); });
          }
        }
        if (!window.transformers) throw new Error('transformers.js not loaded');
        var env = window.transformers.env;
        env.allowLocalModels = true;
        env.allowRemoteModels = false;
        extractor = await window.transformers.pipeline(
          'feature-extraction', './model/', { quantized: true });
        var res = await fetch('./semantic-index.json');
        index = await res.json();
        ready = true;
        failed = false;
        return true;
      } catch (e) {
        failed = true;
        modelPromise = null;   /* allow a later retry */
        return false;
      }
    })();
    return modelPromise;
  }

  function cosine(a, b) {
    var dot = 0, na = 0, nb = 0;
    for (var i = 0; i < a.length; i++) {
      dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i];
    }
    if (!na || !nb) return 0;
    return dot / (Math.sqrt(na) * Math.sqrt(nb));
  }

  /* Returns { level, cards, id, score, q } or null.
     minScore: reject weak matches so unrelated questions say "don't know". */
  async function match(question, minScore) {
    minScore = minScore == null ? 0.52 : minScore;
    var ok = await init();   /* retries even after a transient early failure */
    if (!ok || !ready || !index) return null;
    try {
      var out = await extractor(question, { pooling: 'mean', normalize: true });
      var qv = Array.from(out.data);
      var best = null, bestScore = -1, bestAnswerable = null, bestAnswerableScore = -1;
      var V = index.vectors;
      for (var i = 0; i < V.length; i++) {
        var s = cosine(qv, V[i]);
        if (s > bestScore) { bestScore = s; best = index.texts[i]; }
        /* Track the closest ANSWERABLE (non-low) labeled question separately.
           Some Low entries are worded almost like a how-to question; if an
           answerable match is nearly as close, prefer it. */
        var e = index.texts[i];
        var lv = null;
        if (e.kind === 'faq') {
          var f0 = (window.CARDJI_FAQ || []).find(function (f) { return f.id === e.ref; });
          lv = f0 ? f0.level : null;
        } else {
          lv = 'high';
        }
        if (lv && lv !== 'low' && s > bestAnswerableScore) {
          bestAnswerableScore = s; bestAnswerable = e;
        }
      }
      var chosen = best, chosenScore = bestScore;
      if (best && best.kind === 'faq') {
        var bf = (window.CARDJI_FAQ || []).find(function (f) { return f.id === best.ref; });
        /* Only re-rank a Low result when it is a bare refusal (no authoritative
           custom answer). Labeled answers like "No, on campus only" must win. */
        if (bf && bf.level === 'low' && !(bf.customOnly && bf.customAnswer)
            && bestAnswerable && bestAnswerableScore >= bestScore - 0.08) {
          chosen = bestAnswerable; chosenScore = bestAnswerableScore;
        }
      }
      best = chosen; bestScore = chosenScore;
      if (!best || bestScore < minScore) return { level: 'low', score: bestScore };
      /* FAQ entries carry level/cards; card-question entries map to that card. */
      var faq = (window.CARDJI_FAQ || []).find(function (f) { return f.id === best.ref; });
      if (faq) {
        return {
          level: faq.level, cards: faq.cards || [], id: faq.id,
          score: bestScore, q: best.text, faq: faq
        };
      }
      return {
        level: 'high', cards: [best.ref], id: best.ref,
        score: bestScore, q: best.text
      };
    } catch (e) {
      return null;
    }
  }

  /* ------------------------------------------------------------------
   * A1: index-entry -> knowledge-card mapping
   * Built once per page load (227 entries). Two shapes exist in the index:
   *   kind:'card'  ref:'KC-xxx' -> that card only
   *   kind:'faq'   ref:'Qxxx'   -> faq.cards (may be empty, may be >1)
   * FAQ entries without a `cards` list carry no knowledgeId: they stay
   * usable as entry-level evidence but never become card candidates, and no
   * knowledgeId is invented for them.
   * ------------------------------------------------------------------ */
  var entryMapCache = null;
  var faqByIdCache = null;
  var entryUnmappedCount = 0;

  function buildFaqById() {
    if (faqByIdCache) return faqByIdCache;
    var m = new Map();
    var list = window.CARDJI_FAQ || [];
    for (var i = 0; i < list.length; i++) m.set(list[i].id, list[i]);
    faqByIdCache = m;
    return m;
  }

  function buildEntryMap() {
    if (entryMapCache && entryMapCache.length === index.texts.length) return entryMapCache;
    var byId = buildFaqById();
    var out = [];
    var unmapped = 0;
    for (var i = 0; i < index.texts.length; i++) {
      var t = index.texts[i];
      var e = {
        entryIndex: i,
        kind: t.kind,        /* 'faq' | 'card' */
        ref: t.ref,          /* 'Qxxx' | 'KC-xxx' */
        text: t.text,
        knowledgeIds: [],
        level: null,         /* FAQ level, evidence metadata only */
        customOnly: false    /* FAQ with an authoritative customAnswer */
      };
      if (t.kind === 'faq') {
        var f = byId.get(t.ref) || null;
        if (f) {
          e.level = f.level || null;
          e.customOnly = !!(f.customOnly && f.customAnswer);
          if (f.cards && f.cards.length) e.knowledgeIds = f.cards.slice();
        }
        if (!e.knowledgeIds.length) unmapped++;
      } else {
        e.knowledgeIds = [t.ref];
      }
      out.push(e);
    }
    entryUnmappedCount = unmapped;
    entryMapCache = out;
    return out;
  }

  /* Scores every index entry against one query vector (no re-embedding). */
  function scoreEntries(qv) {
    var V = index.vectors;
    var scored = new Array(V.length);
    for (var i = 0; i < V.length; i++) scored[i] = { i: i, s: cosine(qv, V[i]) };
    /* Tie-break on index position so output is deterministic. */
    scored.sort(function (a, b) { return b.s - a.s || a.i - b.i; });
    return scored;
  }

  /* ------------------------------------------------------------------
   * A1: card-level Top-K candidate retrieval.
   * Returns candidates keyed by knowledgeId (not by index entry), so one
   * card appears once no matter how many FAQ/card entries point at it.
   * No decision (high/medium/low/abstain/clarify) is taken here; only
   * retrieval evidence leaves this function.
   *
   * options:
   *   topK          number of cards to return (default 5)
   *   minScore      optional floor, experiment only (default: no floor)
   *   evidenceLimit max retained entry matches per card (default 5)
   * ------------------------------------------------------------------ */
  async function matchTopK(question, options) {
    options = options || {};
    var topK = Math.floor(options.topK == null ? 5 : options.topK);
    if (!(topK >= 1)) topK = 5;
    var minScore = (typeof options.minScore === 'number' && isFinite(options.minScore))
      ? options.minScore : null;
    var evidenceLimit = Math.floor(options.evidenceLimit == null ? 5 : options.evidenceLimit);
    if (!(evidenceLimit >= 1)) evidenceLimit = 1;

    var ok = false;
    try { ok = await init(); } catch (e0) { ok = false; }
    if (!ok || !ready || !index || !extractor) {
      return {
        query: question, source: 'semantic', available: false,
        reason: 'model_unavailable', candidates: [],
        top1Score: null, top2Score: null, margin: null
      };
    }

    try {
      var outV = await extractor(question, { pooling: 'mean', normalize: true });
      var qv = Array.from(outV.data);
      var map = buildEntryMap();
      var scored = scoreEntries(qv);

      /* Aggregate entries into cards; entries arrive best-first, so the
         first time a card is seen its score is that card's rawScore. */
      var cards = new Map();
      var mappedScored = 0;
      var bestUnmapped = null;
      for (var r = 0; r < scored.length; r++) {
        var s = scored[r].s;
        if (minScore !== null && s < minScore) break;
        var e = map[scored[r].i];
        if (!e.knowledgeIds.length) {
          if (bestUnmapped === null) bestUnmapped = s;
          continue;
        }
        mappedScored++;
        for (var k = 0; k < e.knowledgeIds.length; k++) {
          var kid = e.knowledgeIds[k];
          var c = cards.get(kid);
          if (!c) {
            c = {
              knowledgeId: kid, rawScore: s, entryRank: r + 1,
              matchedEntry: e.text, kind: e.kind, evidence: []
            };
            cards.set(kid, c);
          } else if (s > c.rawScore) {
            /* Defensive: keeps max score even if ordering ever changes. */
            c.rawScore = s; c.entryRank = r + 1;
            c.matchedEntry = e.text; c.kind = e.kind;
          }
          if (c.evidence.length < evidenceLimit) {
            var seen = false;
            for (var q = 0; q < c.evidence.length; q++) {
              if (c.evidence[q].entryIndex === scored[r].i) { seen = true; break; }
            }
            if (!seen) {
              c.evidence.push({
                kind: e.kind, ref: e.ref, question: e.text,
                rawScore: s, entryRank: r + 1,
                entryIndex: scored[r].i, level: e.level
              });
            }
          }
        }
      }

      var list = Array.from(cards.values());
      list.sort(function (a, b) {
        return b.rawScore - a.rawScore
          || a.entryRank - b.entryRank
          || (a.knowledgeId < b.knowledgeId ? -1 : (a.knowledgeId > b.knowledgeId ? 1 : 0));
      });

      var top1 = list.length ? list[0].rawScore : null;
      var top2 = list.length > 1 ? list[1].rawScore : null;
      /* Margin is card-level: computed after de-duplication, full precision. */
      var margin = list.length > 1 ? (top1 - top2) : null;

      var candidates = [];
      for (var n = 0; n < Math.min(topK, list.length); n++) {
        var cc = list[n];
        candidates.push({
          knowledgeId: cc.knowledgeId,
          rawScore: cc.rawScore,
          rank: n + 1,
          matchedEntry: cc.matchedEntry,
          kind: cc.kind,
          entryRank: cc.entryRank,
          evidence: cc.evidence
        });
      }

      return {
        query: question, source: 'semantic', available: true,
        reason: candidates.length ? null : 'no_valid_candidates',
        candidates: candidates,
        top1Score: top1, top2Score: top2, margin: margin,
        stats: {
          indexEntries: scored.length,
          mappedEntriesScored: mappedScored,
          unmappedEntries: entryUnmappedCount,
          distinctCards: list.length,
          bestUnmappedScore: bestUnmapped
        }
      };
    } catch (e) {
      /* Never leak internals (paths, stack) to the UI. */
      return {
        query: question, source: 'semantic', available: false,
        reason: 'retrieval_error', candidates: [],
        top1Score: null, top2Score: null, margin: null,
        error: (e && e.name) ? String(e.name) : 'error'
      };
    }
  }

  window.CardjiSemantic = {
    init: init, match: match,
    matchTopK: matchTopK,          /* A1: card-level candidates, not wired to production */
    isReady: function () { return ready; },
    hasFailed: function () { return failed; }
  };
})();
