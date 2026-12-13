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

  window.CardjiSemantic = {
    init: init, match: match,
    isReady: function () { return ready; },
    hasFailed: function () { return failed; }
  };
})();
