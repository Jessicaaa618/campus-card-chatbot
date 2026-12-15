/* decision-reconciler.js — Phase A5.1c Decision-Coverage Reconciliation
 *
 * Pure-function module. It combines the A5.1a router decision (`baseDecision`)
 * with the A5.1b evidence coverage output (`coverageResult`) into a single
 * reconciled decision plus an explicit per-scope answer contract for A5.2.
 *
 * Design constraints (from the A5.1c brief):
 *   - does not mutate its inputs; no I/O, no network, no LLM, no retrieval;
 *   - does not modify or re-run answer-policy.js / evidence-coverage.js;
 *   - does not merge semantic / FAQ / evidence scores into a confidence value;
 *   - never treats partially_covered as covered, never bypasses clarify;
 *   - keeps baseDecision untouched inside the output;
 *   - when the inputs cannot be reconciled safely it keeps a conservative
 *     result and records the reason in `diagnostics`.
 *
 * Exposed as:
 *   window.CardjiDecisionReconciler = { version, reconcile, debug }
 *   module.exports = api (CommonJS)
 */
(function () {
  'use strict';

  var VERSION = 'a5.1c';

  /* Router abstention reasons that are retrieval/coverage gates. Only these
   * may be relaxed when the evidence layer finds directly covered scopes. */
  var RETRIEVAL_GATE_REASONS = {
    off_domain: true,
    no_card_in_context: true,
    no_usable_evidence: true
  };

  /* Router abstention reasons that are policy guards. Evidence coverage can
   * never override them (invalid query, language, missing venue, personal
   * account state, transient retrieval failure). */
  var GUARD_REASONS = {
    uninformative_query: true,
    unsupported_language: true,
    retrieval_unavailable: true,
    context_unavailable: true,
    uncovered_venue: true,
    onboarding_not_covered: true,
    personal_value_request: true,
    personal_record_verification: true
  };

  /* Reasons that mean "the knowledge base / pipeline has no usable card" —
   * in-domain questions whose evidence is missing rather than mismatched. */
  var MISSING_REASONS = {
    no_cards_retrieved: true,
    card_not_in_context: true,
    knowledge_base_declares_gap: true,
    personal_state_unavailable: true,
    no_fact_for_scope: true,
    asked_object_absent: true,
    subject_not_stated: true
  };

  /* Reasons that mean "a card was available but its facts did not support the
   * requested scope" (mismatch / unverified relation / compact / budget). */
  var INSUFFICIENT_REASONS = {
    relation_unresolved: true,
    source_truncated: true,
    topic_mismatch: true,
    state_mismatch: true,
    condition_mismatch: true,
    venue_mismatch: true,
    place_mismatch: true,
    entity_mismatch: true,
    channel_mismatch: true,
    attribute_missing: true,
    source_omitted_by_compact: true,
    dropped_by_budget: true
  };

  function str(v) { return v == null ? '' : String(v); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function uniqPush(list, v) {
    if (v == null || v === '') return;
    if (list.indexOf(v) === -1) list.push(v);
  }
  function copyObj(o) {
    var out = {};
    if (!o || typeof o !== 'object') return out;
    for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
    return out;
  }

  /* Per-scope facts extracted from the coverage result. Nothing here is
   * invented: facet, clause, status and reasons come straight from
   * `coverageResult.scopes` / `scopeCoverage`; evidenceIds are re-checked
   * against `supportingEvidence`. */
  function buildScopeView(cov) {
    var scopes = arr(cov.scopes);
    var covs = arr(cov.scopeCoverage);
    var sup = arr(cov.supportingEvidence);

    var supById = {};
    var evidenceDroppedUnverified = 0;
    for (var s = 0; s < sup.length; s++) {
      var e = sup[s];
      if (!e || !e.evidenceId) continue;
      var status = str(e.relationshipStatus);
      /* defensive: inferred / unresolved / truncated must never become a
       * support item even if an upstream change lets one through */
      if (status === 'inferred' || status === 'unresolved' || status === 'none') {
        evidenceDroppedUnverified++;
        continue;
      }
      /* answer-level evidence from a card with an unresolved source relation
       * cannot support a scope on its own */
      if (e.cardUnresolved === true && (str(e.sourceType) === 'answer' || status === 'card_answer')) {
        evidenceDroppedUnverified++;
        continue;
      }
      if (str(e.sourceCompleteness) === 'truncated' || str(e.sourceCompleteness) === 'compact_omitted') {
        evidenceDroppedUnverified++;
        continue;
      }
      if (!e.knowledgeId || !str(e.text).trim()) {
        evidenceDroppedUnverified++;
        continue;
      }
      supById[(e.scopeId || '') + '|' + e.evidenceId] = e;
      if (!supById[e.evidenceId]) supById[e.evidenceId] = e;
    }

    var metaByScope = {};
    for (var m = 0; m < scopes.length; m++) {
      var sc = scopes[m];
      if (sc && sc.scopeId) metaByScope[sc.scopeId] = sc;
    }

    var out = [];
    for (var i = 0; i < covs.length; i++) {
      var cv = covs[i];
      if (!cv) continue;
      var meta = metaByScope[cv.scopeId] || {};
      var status2 = str(cv.status) || 'uncovered';
      var reasons = arr(cv.reasons).slice();
      var evIds = [];
      var ids = arr(cv.evidenceIds);
      for (var j = 0; j < ids.length; j++) {
        var ev = supById[(cv.scopeId || '') + '|' + ids[j]] || supById[ids[j]];
        if (!ev) { evidenceDroppedUnverified++; continue; }
        /* evidence must have been produced for this same scope */
        if (ev.scopeId && cv.scopeId && ev.scopeId !== cv.scopeId) continue;
        if (ev.facet && cv.facet && ev.facet !== cv.facet) continue;
        uniqPush(evIds, ev.evidenceId);
        supById[(cv.scopeId || '') + '|' + ev.evidenceId] = ev;
      }
      /* a "covered" verdict without a verifiable evidence unit cannot be
       * used as an answerable scope */
      if (status2 === 'covered' && !evIds.length) {
        status2 = 'uncovered';
        reasons = ['evidence_unverified'];
      }
      /* a scope that coverage could not materialise from an ask clause (or
       * that coverage still marks as a whole-question fallback) must never
       * be treated as a covered/partial scope, whatever status it carried */
      if (meta.materialized === false || cv.materialized === false || str(meta.spanSource) === 'whole_question_fallback') {
        status2 = 'uncovered';
        reasons = ['scope_not_materialized'];
        evIds = [];
      }
      /* the user's live personal state is never answerable from the guide */
      if (str(cv.facet || meta.facet) === 'personal_state' || meta.personalState === true) {
        status2 = 'uncovered';
        reasons = ['personal_state_unavailable'];
        evIds = [];
      }
      out.push({
        scopeId: cv.scopeId || ('S' + (i + 1)),
        facet: cv.facet || meta.facet || '',
        clause: str(meta.clause),
        order: i,
        status: status2,
        reasons: reasons,
        evidenceIds: evIds,
        rawEvidenceIds: arr(cv.evidenceIds).slice(),
        conflictingEvidenceIds: arr(cv.conflictingEvidenceIds).slice(),
        insufficientEvidenceIds: arr(cv.insufficientEvidenceIds).slice(),
        attributeMissing: !!cv.attributeMissing,
        detail: cv.detail == null ? null : cv.detail
      });
    }

    return {
      scopes: out,
      supById: supById,
      evidenceDroppedUnverified: evidenceDroppedUnverified
    };
  }

  function countStatus(scopes) {
    var c = { total: scopes.length, covered: 0, partiallyCovered: 0, uncovered: 0, conflicting: 0 };
    for (var i = 0; i < scopes.length; i++) {
      var s = scopes[i].status;
      if (s === 'covered') c.covered++;
      else if (s === 'partially_covered') c.partiallyCovered++;
      else if (s === 'conflicting') c.conflicting++;
      else c.uncovered++;
    }
    return c;
  }

  function reasonsUnion(scopes) {
    var all = [];
    for (var i = 0; i < scopes.length; i++) {
      for (var j = 0; j < scopes[i].reasons.length; j++) uniqPush(all, scopes[i].reasons[j]);
    }
    return all;
  }

  function hasReason(scopes, predicate) {
    for (var i = 0; i < scopes.length; i++) {
      for (var j = 0; j < scopes[i].reasons.length; j++) {
        if (predicate(scopes[i].reasons[j])) return true;
      }
    }
    return false;
  }

  /* Classify an abstention into the four categories required by the brief.
   * Priority: conflict > declared gap / personal state > out-of-domain >
   * retrieved-but-insufficient > in-domain-knowledge-missing. */
  function abstentionCategory(base, scopes, cov) {
    var dom = cov && cov.domainRelevance ? str(cov.domainRelevance.domain) : '';
    var all = reasonsUnion(scopes);
    var anyConflict = false;
    for (var i = 0; i < scopes.length; i++) if (scopes[i].status === 'conflicting') { anyConflict = true; break; }
    if (anyConflict) return 'conflicting_evidence';

    var hasGap = false;
    for (var g = 0; g < all.length; g++) {
      if (all[g] === 'knowledge_base_declares_gap' || all[g] === 'personal_state_unavailable') { hasGap = true; break; }
    }

    var baseReason = base && base.abstention ? str(base.abstention.reason) : '';

    if (dom === 'out_of_domain') return 'out_of_domain';
    if (baseReason === 'off_domain' && dom !== 'in_domain') return 'out_of_domain';
    if (baseReason === 'uncovered_venue' || baseReason === 'onboarding_not_covered') return 'in_domain_knowledge_missing';

    var anyInsufficient = false;
    var anyMissing = false;
    for (var r = 0; r < all.length; r++) {
      if (INSUFFICIENT_REASONS[all[r]]) anyInsufficient = true;
      if (MISSING_REASONS[all[r]]) anyMissing = true;
    }
    /* R12 = router itself matched a knowledge-gap marker in a retrieved card.
     * It is direct in-domain gap evidence, so it outranks a weaker
     * mismatch reason emitted by the coverage layer for the same scope. */
    var baseRules = base && base.diagnostics && Array.isArray(base.diagnostics.rulesTriggered)
      ? base.diagnostics.rulesTriggered : [];
    var r12 = baseRules.indexOf('R12') !== -1;
    if (hasGap || r12) return 'in_domain_knowledge_missing';
    if (anyInsufficient) return 'retrieved_insufficient_evidence';
    if (anyMissing) return 'in_domain_knowledge_missing';

    /* no scope-level reasons at all (e.g. empty/uncovered without codes) */
    if (baseReason === 'off_domain') return 'out_of_domain';
    if (baseReason === 'personal_value_request' || baseReason === 'personal_record_verification') return 'in_domain_knowledge_missing';
    return 'retrieved_insufficient_evidence';
  }

  /* Pure evidence-layer verdict, ignoring the router decision. */
  function coverageDecisionOf(scopes, counts, dom) {
    if (!scopes.length) return { decision: 'unusable', reason: 'no_scopes' };
    if (counts.conflicting > 0) {
      if (counts.covered > 0 || counts.partiallyCovered > 0) return { decision: 'partial', reason: 'some_supported_but_conflict_elsewhere' };
      return { decision: 'abstain', reason: 'conflicting_evidence' };
    }
    if (counts.covered === counts.total && counts.total > 0) {
      return { decision: 'answer', reason: 'all_scopes_covered' };
    }
    if (counts.covered > 0) return { decision: 'partial', reason: 'some_scopes_covered' };
    if (counts.partiallyCovered > 0) return { decision: 'partial', reason: 'only_partially_covered' };
    if (dom === 'out_of_domain') return { decision: 'abstain', reason: 'out_of_domain' };
    return { decision: 'abstain', reason: 'no_scope_covered' };
  }

  /* Build the output scope arrays for a final decision. */
  function buildScopeBuckets(finalDecision, view, base, abstentionCat) {
    var scopes = view.scopes;
    var answerable = [], partially = [], clarify = [], blocked = [];

    function pub(s, extra) {
      var o = copyObj(extra || {});
      o.scopeId = s.scopeId;
      o.facet = s.facet;
      o.clause = s.clause;
      o.coverageStatus = s.status;
      o.reasons = s.reasons.slice();
      return o;
    }

    if (finalDecision === 'answer') {
      for (var i = 0; i < scopes.length; i++) {
        var s = scopes[i];
        if (s.status === 'covered') {
          answerable.push(pub(s, { evidenceIds: s.evidenceIds.slice() }));
        }
      }
      return { answerable: answerable, partially: partially, clarify: clarify, blocked: blocked };
    }

    if (finalDecision === 'partial') {
      for (var i2 = 0; i2 < scopes.length; i2++) {
        var s2 = scopes[i2];
        if (s2.status === 'covered') {
          answerable.push(pub(s2, { evidenceIds: s2.evidenceIds.slice() }));
        } else if (s2.status === 'partially_covered') {
          partially.push(pub(s2, {
            evidenceIds: s2.evidenceIds.slice(),
            missing: 'requested attribute or completeness not fully supported',
            detail: s2.detail
          }));
        } else {
          blocked.push(pub(s2, {
            status: 'blocked',
            blockedReason: s2.status === 'conflicting' ? 'conflicting_evidence' : s2.reasons[0] || 'no_supporting_evidence',
            evidenceIds: []
          }));
        }
      }
      /* Preserve a router partial boundary that coverage scopes cannot express
       * (R10 proxy / R11 personal record / R12 declared gap). */
      var boundary = baseBoundaryEntries(base);
      for (var b = 0; b < boundary.length; b++) blocked.push(boundary[b]);
      return { answerable: answerable, partially: partially, clarify: clarify, blocked: blocked };
    }

    if (finalDecision === 'clarify') {
      var target = base && base.clarification ? base.clarification.target : null;
      for (var i3 = 0; i3 < scopes.length; i3++) {
        clarify.push(pub(scopes[i3], {
          clarificationTarget: target,
          evidenceIds: []
        }));
      }
      /* base requested facets that the coverage layer did not materialise as
       * scopes still need clarification (e.g. unresolved ambiguity target) */
      var req = base && base.coverage ? arr(base.coverage.requestedScopes) : [];
      var seen = {};
      for (var q = 0; q < scopes.length; q++) seen[scopes[q].facet] = true;
      for (var r = 0; r < req.length; r++) {
        if (!seen[req[r]]) {
          clarify.push({
            scopeId: null, facet: req[r], clause: '', coverageStatus: 'not_evaluated',
            reasons: ['clarification_required'], clarificationTarget: target, evidenceIds: []
          });
        }
      }
      return { answerable: answerable, partially: partially, clarify: clarify, blocked: blocked };
    }

    /* abstain: every scope is blocked, with the shared category attached */
    for (var i4 = 0; i4 < scopes.length; i4++) {
      blocked.push(pub(scopes[i4], {
        status: 'blocked',
        blockedReason: abstentionCat || (scopes[i4].status === 'conflicting' ? 'conflicting_evidence' : scopes[i4].reasons[0] || 'no_supporting_evidence'),
        category: abstentionCat || null,
        evidenceIds: []
      }));
    }
    if (!scopes.length) {
      var req2 = base && base.coverage ? arr(base.coverage.requestedScopes) : [];
      for (var k = 0; k < req2.length; k++) {
        blocked.push({
          scopeId: null, facet: req2[k], clause: '', coverageStatus: 'not_evaluated',
          status: 'blocked', reasons: [], blockedReason: abstentionCat || 'no_supporting_evidence',
          category: abstentionCat || null, evidenceIds: []
        });
      }
    }
    return { answerable: answerable, partially: partially, clarify: clarify, blocked: blocked };
  }

  function baseBoundaryEntries(base) {
    var out = [];
    if (!base || base.decision !== 'partial' || !base.partial) return out;
    var rules = base.diagnostics && arr(base.diagnostics.rulesTriggered);
    var preserve = false;
    for (var i = 0; i < rules.length; i++) {
      if (rules[i] === 'R10' || rules[i] === 'R11' || rules[i] === 'R12') preserve = true;
    }
    if (!preserve) return out;
    var unc = arr(base.partial.uncoveredScope);
    for (var j = 0; j < unc.length; j++) {
      out.push({
        scopeId: 'BASE-BOUNDARY-' + (j + 1),
        facet: null,
        clause: '',
        coverageStatus: 'not_a_facet_boundary',
        status: 'blocked',
        reasons: ['base_partial_boundary_preserved'],
        blockedReason: str(unc[j]),
        boundarySource: 'baseDecision.partial.uncoveredScope',
        evidenceIds: []
      });
    }
    return out;
  }

  function baseRuleList(base) {
    var out = [];
    if (base && base.diagnostics) {
      var r = arr(base.diagnostics.rulesTriggered);
      for (var i = 0; i < r.length; i++) uniqPush(out, r[i]);
    }
    return out;
  }

  function hasAnyRule(list, names) {
    for (var i = 0; i < list.length; i++) if (names.indexOf(list[i]) !== -1) return true;
    return false;
  }

  /* ------------------------------------------------------------------ *
   * reconcile(input, options?)
   * ------------------------------------------------------------------ */
  function reconcile(input, options) {
    options = options || {};
    input = input || {};
    var base = input.baseDecision || null;
    var cov = input.coverageResult || null;

    var trace = [];
    var reasons = [];
    function note(code, detail) {
      uniqPush(reasons, code);
      if (detail) trace.push({ code: code, detail: detail });
      else trace.push({ code: code });
    }

    if (!base || typeof base.decision !== 'string') {
      return {
        version: VERSION,
        status: 'invalid_input',
        baseDecision: base,
        coverageDecision: { decision: 'unusable', reason: 'no_base_decision' },
        finalDecision: 'abstain',
        decisionChanges: { changed: false, from: null, to: 'abstain', rule: 'invalid_input', reason: 'baseDecision missing', scopeBoundaryChanged: false },
        reasons: ['invalid_input'],
        abstentionCategory: 'retrieved_insufficient_evidence',
        answerableScopes: [],
        partiallyAnswerableScopes: [],
        clarifyScopes: [],
        blockedScopes: [],
        supportingEvidence: [],
        diagnostics: { coverageUsable: false, error: 'baseDecision missing' }
      };
    }

    var baseDec = base.decision;
    var baseRules = baseRuleList(base);
    var baseReason = base.abstention ? str(base.abstention.reason) : '';
    var dom = cov && cov.domainRelevance ? str(cov.domainRelevance.domain) : '';
    var coverageUsable = !!(
      cov &&
      cov.status === 'ok' &&
      Array.isArray(cov.scopeCoverage) &&
      cov.scopeCoverage.length > 0 &&
      Array.isArray(cov.scopes)
    );

    /* ---- unusable coverage: preserve base conservatively, say so ---- */
    if (!coverageUsable) {
      var covDec0 = { decision: 'unusable', reason: 'coverage_not_usable' };
      note('coverage_unusable_base_preserved', cov ? ('status=' + str(cov.status) + ', scopeCoverage=' + arr(cov && cov.scopeCoverage).length) : 'coverageResult missing');
      var buckets0 = { answerable: [], partially: [], clarify: [], blocked: [] };
      if (baseDec === 'clarify') {
        var target0 = base.clarification ? base.clarification.target : null;
        var req0 = arr(base.coverage && base.coverage.requestedScopes);
        for (var r0 = 0; r0 < req0.length; r0++) {
          buckets0.clarify.push({ scopeId: null, facet: req0[r0], clause: '', coverageStatus: 'not_evaluated', reasons: ['clarification_required'], clarificationTarget: target0, evidenceIds: [] });
        }
      }
      return {
        version: VERSION,
        status: 'ok',
        baseDecision: base,
        coverageDecision: covDec0,
        finalDecision: baseDec,
        decisionChanges: { changed: false, from: baseDec, to: baseDec, rule: 'coverage_unusable_base_preserved', reason: 'coverageResult not usable; base decision preserved without evidence verification', scopeBoundaryChanged: false },
        reasons: reasons,
        abstentionCategory: baseDec === 'abstain' ? abstentionCategory(base, [], cov || {}) : null,
        answerableScopes: buckets0.answerable,
        partiallyAnswerableScopes: buckets0.partially,
        clarifyScopes: buckets0.clarify,
        blockedScopes: buckets0.blocked,
        supportingEvidence: [],
        diagnostics: {
          reconcilerVersion: VERSION,
          coverageUsable: false,
          coverageStatus: cov ? cov.status : null,
          baseDecision: baseDec,
          baseRules: baseRules,
          scopeCounts: { total: 0, covered: 0, partiallyCovered: 0, uncovered: 0, conflicting: 0 },
          domain: { domain: dom || null, gateApplied: false, overriddenBy: null },
          baseReason: baseReason || null,
          preservedBase: true,
          decisionTrace: trace,
          warning: 'A5.2 must treat coverageUsable=false as no scope-level authorization and must not invent answerableScopes.'
        }
      };
    }

    /* ---- scope completeness audit (P0-3 defensive check) ----
     * `scopeCoverage.length > 0` is not enough: every requested scope must
     * have been materialised from an ask clause. A missing requested scope
     * can never be answered or silently promoted. */
    var reqScopes = arr(cov.requestedScopes);
    var matSet = {};
    for (var mi = 0; mi < arr(cov.scopes).length; mi++) {
      var ms = cov.scopes[mi];
      if (!ms || !ms.facet) continue;
      if (ms.materialized === false || str(ms.spanSource) === 'whole_question_fallback') continue;
      matSet[ms.facet] = true;
    }
    var metaOnly = { concept: true };
    var missingReq = [];
    for (var ri = 0; ri < reqScopes.length; ri++) {
      var rf = reqScopes[ri];
      if (metaOnly[rf] && reqScopes.length > 1) continue;
      if (!matSet[rf]) uniqPush(missingReq, rf);
    }
    var diagMissing = arr(cov.missingRequestedScopes);
    for (var dm = 0; dm < diagMissing.length; dm++) uniqPush(missingReq, diagMissing[dm]);
    var scopeIncomplete = missingReq.length > 0;
    var scopeIntegrity = {
      requestedScopes: reqScopes.slice(),
      materializedScopes: Object.keys(matSet),
      missingRequestedScopes: missingReq.slice(),
      incomplete: scopeIncomplete
    };

    var view = buildScopeView(cov);
    var scopes = view.scopes;
    var counts = countStatus(scopes);
    var covDec = coverageDecisionOf(scopes, counts, dom);

    /* ---- reconcile ---- */
    var finalDec = baseDec;
    var rule = 'no_change';
    var changeReason = 'base decision kept';
    var scopeBoundaryChanged = false;
    var abstentionCat = null;
    var domainGate = { applied: false, overriddenBy: null };

    var C = counts.covered;
    var P = counts.partiallyCovered;
    var U = counts.uncovered;
    var X = counts.conflicting;

    if (baseDec === 'answer') {
      if (dom === 'out_of_domain') {
        finalDec = 'abstain';
        abstentionCat = 'out_of_domain';
        rule = 'answer_to_abstain_out_of_domain';
        changeReason = 'domain relevance is out_of_domain; coverage cannot justify an answer';
        domainGate.applied = true;
        note('domain_out_of_domain_preserved', 'out_of_domain kept despite covered scopes');
      } else if (scopeIncomplete) {
        note('requested_scope_unmaterialized', missingReq.join(', '));
        if (C > 0 || P > 0) {
          finalDec = 'partial'; rule = 'answer_to_partial_unmaterialized_scope';
          changeReason = 'requested scope(s) not materialised from the question: ' + missingReq.join(', ');
          scopeBoundaryChanged = true;
        } else {
          finalDec = 'abstain';
          abstentionCat = abstentionCategory(base, scopes, cov);
          rule = 'answer_to_abstain_unmaterialized_scope';
          changeReason = 'requested scope(s) not materialised and no scope has sufficient evidence (' + abstentionCat + ')';
        }
      } else if (X > 0) {
        if (C > 0 || P > 0) {
          finalDec = 'partial'; rule = 'answer_to_partial_conflict';
          changeReason = 'some scopes have support, at least one scope has conflicting evidence';
        } else {
          finalDec = 'abstain'; rule = 'answer_to_abstain_conflict';
          changeReason = 'no scope supported and conflicting evidence present';
        }
        abstentionCat = finalDec === 'abstain' ? 'conflicting_evidence' : null;
      } else if (C === counts.total && counts.total > 0 && !scopeIncomplete) {
        finalDec = 'answer'; rule = 'answer_confirmed_complete';
        changeReason = 'all requested scopes covered with direct, traceable evidence';
        if (dom === 'out_of_domain') {
          domainGate.overriddenBy = 'covered_scopes';
          note('domain_signal_overridden_by_evidence', 'domainRelevance=out_of_domain but every scope is covered');
        }
      } else if (C > 0 || P > 0) {
        finalDec = 'partial'; rule = (C > 0) ? 'answer_to_partial_evidence_gap' : 'answer_to_partial_partial_only';
        changeReason = (C > 0)
          ? 'router claimed full coverage but evidence leaves ' + (counts.total - C) + ' scope(s) not fully covered'
          : 'only partially covered evidence; full answer downgraded to partial';
        if (dom === 'out_of_domain') {
          domainGate.overriddenBy = 'partially_supported_scopes';
          note('domain_signal_overridden_by_partial_evidence', 'domainRelevance=out_of_domain but some scope has supporting evidence');
        }
      } else {
        finalDec = 'abstain';
        abstentionCat = abstentionCategory(base, scopes, cov);
        rule = 'answer_to_abstain_uncovered';
        changeReason = 'no requested scope has sufficient evidence (' + abstentionCat + ')';
        if (dom === 'out_of_domain') { domainGate.applied = true; }
      }
    } else if (baseDec === 'partial') {
      var baseHasPatchedBoundary = hasAnyRule(baseRules, ['R10', 'R11', 'R12']);
      if (X > 0) {
        if (C > 0 || P > 0) {
          finalDec = 'partial'; rule = 'partial_kept_conflict_blocked';
          changeReason = 'supported scopes stay answerable; conflicting scopes blocked';
        } else {
          finalDec = 'abstain'; abstentionCat = 'conflicting_evidence';
          rule = 'partial_to_abstain_conflict';
          changeReason = 'no scope supported and conflicting evidence present';
        }
      } else if (scopeIncomplete) {
        finalDec = 'partial'; rule = 'partial_kept_unmaterialized_scope';
        changeReason = 'requested scope(s) not materialised from the question: ' + missingReq.join(', ');
        note('requested_scope_unmaterialized', missingReq.join(', '));
      } else if (C === counts.total && counts.total > 0) {
        if (baseHasPatchedBoundary) {
          finalDec = 'partial'; rule = 'partial_kept_base_boundary_preserved';
          changeReason = 'router boundary (' + baseRules.join(',') + ') is not a facet scope; evidence cannot remove it';
        } else if (hasAnyRule(baseRules, ['R13']) && dom !== 'out_of_domain') {
          finalDec = 'answer'; rule = 'partial_to_answer_evidence_complete';
          changeReason = 'router R13 said a facet was uncovered at card level; evidence coverage shows all scopes directly covered';
        } else {
          finalDec = 'partial'; rule = 'partial_kept_unknown_boundary';
          changeReason = 'evidence is complete but the router partial boundary cannot be verified as facet-level';
        }
      } else if (C > 0 || P > 0) {
        finalDec = 'partial'; rule = 'partial_reconciled_scope_boundary';
        changeReason = 'partial boundary rebuilt from evidence'; scopeBoundaryChanged = true;
      } else {
        finalDec = 'abstain';
        abstentionCat = abstentionCategory(base, scopes, cov);
        rule = 'partial_to_abstain_no_supported_scope';
        changeReason = 'no scope has supported evidence (' + abstentionCat + ')';
        if (dom === 'out_of_domain') domainGate.applied = true;
      }
    } else if (baseDec === 'clarify') {
      finalDec = 'clarify'; rule = 'clarify_preserved';
      changeReason = 'router found an ambiguity that evidence coverage cannot resolve';
      if (covDec.decision === 'answer') note('clarify_preserved_despite_coverage', 'all scopes covered but ambiguity still needs clarification');
      else if (covDec.decision === 'abstain') note('clarify_preserved_with_uncovered_evidence', 'clarification kept; evidence not sufficient for any scope');
      else note('clarify_preserved_with_partial_evidence', 'clarification kept; some scopes covered');
    } else if (baseDec === 'abstain') {
      var isGate = !!RETRIEVAL_GATE_REASONS[baseReason];
      var isGuard = !!GUARD_REASONS[baseReason];
      if (isGate && dom !== 'out_of_domain' && C > 0) {
        if (C === counts.total && X === 0 && P === 0 && U === 0 && !scopeIncomplete) {
          finalDec = 'answer'; rule = 'abstain_to_answer_evidence_complete';
          changeReason = 'router abstained at a retrieval gate; evidence directly covers every scope';
        } else {
          finalDec = 'partial'; rule = 'abstain_to_partial_evidence';
          changeReason = 'router abstained at a retrieval gate; evidence directly covers ' + C + ' of ' + counts.total + ' scope(s)';
        }
        scopeBoundaryChanged = true;
        note('abstain_relaxed_by_evidence', 'baseReason=' + baseReason + ', covered=' + C + '/' + counts.total);
      } else {
        finalDec = 'abstain';
        abstentionCat = abstentionCategory(base, scopes, cov);
        if (isGuard) {
          rule = 'abstain_guard_preserved';
          changeReason = 'router guard reason "' + baseReason + '" is not overridable by evidence';
        } else if (isGate && dom === 'out_of_domain') {
          rule = 'abstain_domain_preserved';
          changeReason = 'out-of-domain signal kept; no evidence-based upgrade';
          domainGate.applied = true;
        } else {
          rule = 'abstain_confirmed_by_evidence';
          changeReason = 'router abstention confirmed by coverage (' + abstentionCat + ')';
        }
      }
    } else {
      /* unknown decision label from upstream: keep base, flag */
      finalDec = baseDec;
      rule = 'unknown_base_decision_preserved';
      changeReason = 'unrecognised base decision label';
      note('unknown_base_decision', baseDec);
    }

    /* abstain category for any path that ended in abstain */
    if (finalDec === 'abstain' && !abstentionCat) {
      abstentionCat = abstentionCategory(base, scopes, cov);
    }

    /* ---- buckets ---- */
    var buckets = buildScopeBuckets(finalDec, view, base, abstentionCat);

    /* ---- supporting evidence: only evidence attached to answerable scopes ---- */
    var supporting = [];
    var supSeen = {};
    for (var a = 0; a < buckets.answerable.length; a++) {
      var ids = buckets.answerable[a].evidenceIds || [];
      for (var b = 0; b < ids.length; b++) {
        var skey = (buckets.answerable[a].scopeId || '') + '|' + ids[b];
        if (supSeen[skey]) continue;
        var ev = view.supById[skey] || view.supById[ids[b]];
        if (!ev) continue;
        supSeen[skey] = true;
        var copy = copyObj(ev);
        copy.scopeId = buckets.answerable[a].scopeId;
        copy.facet = buckets.answerable[a].facet;
        supporting.push(copy);
      }
    }

    var changed = baseDec !== finalDec;
    if (changed) note(rule, changeReason);

    var alignment = {
      base: baseDec,
      coverage: covDec.decision,
      final: finalDec,
      baseCoverageAligned: (baseDec === 'answer' && covDec.decision === 'answer') ||
        (baseDec === 'partial' && (covDec.decision === 'partial' || covDec.decision === 'abstain')) ||
        (baseDec === 'clarify') ||
        (baseDec === 'abstain' && covDec.decision === 'abstain')
    };

    return {
      version: VERSION,
      status: 'ok',
      baseDecision: base,
      coverageDecision: {
        decision: covDec.decision,
        reason: covDec.reason,
        scopeCounts: counts,
        overallCoverage: cov.overallCoverage ? copyObj(cov.overallCoverage) : null,
        domainRelevance: cov.domainRelevance ? {
          domain: cov.domainRelevance.domain || null,
          basis: cov.domainRelevance.basis || null
        } : null
      },
      finalDecision: finalDec,
      decisionChanges: {
        changed: changed,
        from: baseDec,
        to: finalDec,
        rule: rule,
        reason: changeReason,
        scopeBoundaryChanged: scopeBoundaryChanged
      },
      reasons: reasons,
      abstentionCategory: finalDec === 'abstain' ? abstentionCat : null,
      answerableScopes: buckets.answerable,
      partiallyAnswerableScopes: buckets.partially,
      clarifyScopes: buckets.clarify,
      blockedScopes: buckets.blocked,
      supportingEvidence: supporting,
      diagnostics: {
        reconcilerVersion: VERSION,
        coverageUsable: true,
        coverageStatus: cov.status,
        baseDecision: baseDec,
        baseRules: baseRules,
        baseReason: baseReason || null,
        coverageDecision: covDec.decision,
        coverageVerdict: covDec.reason,
        scopeCounts: counts,
        domain: {
          domain: dom || null,
          basis: cov.domainRelevance ? (cov.domainRelevance.basis || null) : null,
          gateApplied: domainGate.applied,
          overriddenBy: domainGate.overriddenBy
        },
        evidenceDroppedUnverified: view.evidenceDroppedUnverified,
        scopeIntegrity: scopeIntegrity,
        baseBoundaryPreserved: finalDec === 'partial' ? baseBoundaryEntries(base).map(function (x) { return x.blockedReason; }) : [],
        decisionTrace: trace,
        alignment: alignment,
        upstreamNote: 'evidence-coverage.js a5.1b known defects (concept over-match, card-holder entity gap, invalid 60-days probe) are not modified by this reconciler; see Phase 0 audit.'
      }
    };
  }

  var api = {
    version: VERSION,
    reconcile: reconcile,
    debug: {
      coverageDecisionOf: coverageDecisionOf,
      abstentionCategory: abstentionCategory,
      buildScopeView: function (cov) { return buildScopeView(cov); }
    }
  };

  if (typeof window !== 'undefined') window.CardjiDecisionReconciler = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
