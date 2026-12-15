'use strict';
/* ==================================================================
 * CardJi A4 - knowledge context assembly.
 *
 * Input : one A3 candidate pool (window.CardjiPool.buildCandidatePool)
 * Output: a structured, traceable, LLM-ready generation context.
 *
 * This module assembles. It does NOT decide: no card choice, no answer,
 * no abstain, no clarification, no confidence score. index.html does not
 * load this file and nothing in A1/A2/A3 is touched.
 *
 * Rules taken from the A4 brief:
 *   1. Every card is traced back to window.CARDJI_KB by id. Text is copied
 *      verbatim; nothing is paraphrased and nothing outside the knowledge
 *      base is written.
 *   2. Method and step order is preserved. Steps are never merged across
 *      methods and never renumbered.
 *   3. Semantic cosine and FAQ lexical scores stay in separate fields.
 *      They are never added, averaged or renormalised.
 *   4. A FAQ with no card produces no card. A multi-card FAQ keeps all of
 *      its knowledgeIds. Blocked evidence is kept, never used as a positive
 *      answer source.
 *   5. When the character budget is tight the context is compressed by
 *      structure (method list before step text, no mid-step cuts) and every
 *      loss is reported in per-card `truncations`, `budget.droppedByBudget`
 *      and `status`.
 *
 * Field mapping (verified against knowledge-data.js: 42 cards / 38 sections
 * / 43 methods / 150 steps):
 *   knowledgeId        <- cards[].id
 *   title              <- cards[].topic        (the data has no `title`)
 *   description        <- absent in the data   (therefore not emitted)
 *   answer             <- cards[].answer
 *   card phrasings     <- cards[].questions
 *   sources            <- cards[].sources      ("Section 4.2")
 *   methods / steps    <- Kb.sections[num].methods[].{steps,prereqs,...}
 *   conditions         <- methods[].prereqs
 *   exceptions         <- methods[].cautions + methods[].troubleshooting
 *   relatedInformation <- section ids/titles, image paths, tables
 *
 * A4.1 additions
 *   - Optional relation data (window.CARDJI_RELATIONS / knowledge-relations.js)
 *     resolves a cited section that has no record in CARDJI_KB.sections.
 *     Only relationType explicit|verified with inclusion "context" is ever
 *     rendered; inferred and unresolved relations are diagnostics only.
 *   - includeSubsections now defaults to false: a parent section no longer
 *     pulls its children by numbering alone. Verified expansions come from
 *     the relation data instead.
 *   - notesBySection[<resolved section id>] is rendered as "Section notes",
 *     labelled as notes, never merged into steps.
 *   - Every card carries `contentCompleteness` with a classified
 *     `missingContent[]`; the context carries `counts.completeness`.
 *
 * Return shape:
 *   { version, status, available, reason, mode, query, budget,
 *     cards: [ { knowledgeId, order, identity, contentLevel, answer,
 *                sectionRefs, sections, sectionNotes, sectionResolution,
 *                contentCompleteness, conditions, exceptions,
 *                relatedInformation, evidence, flags, truncations,
 *                dataGaps } ],
 *     auxiliaryFaq: { noCard, multiCard, blocked, customOnly },
 *     channels, counts, diagnostics, text, timing }
 * ================================================================== */
(function () {
  var VERSION = 'a4.1';

  var DEFAULTS = {
    maxCards: 20,                 /* cards taken from the pool, in pool order */
    maxFaqEvidencePerCard: 10,    /* per-card FAQ evidence entries kept */
    maxContextChars: 76000,       /* JS string length, not bytes. A4.1 measured
                                     full mode over the 56 frozen pools with
                                     section notes on: mean 54.4k, p90 69.3k,
                                     max 74.0k -> 76000 keeps every card full and
                                     drops nothing. Pass 64000 for the A4 budget
                                     (9 queries then compress). */
    contextMode: 'full',          /* 'full' | 'compact' */
    includeFullSteps: true,       /* false forces compact */
    includeSemanticEvidence: true,
    includeFAQEvidence: true,
    includeNoCardFAQ: true,
    includeBlockedEvidence: true,
    includeQuestions: true,
    includeSubsections: false,    /* A4.1: numbering alone is not evidence; only
                                     relations marked inclusion:'context' expand */
    useRelations: true,           /* read window.CARDJI_RELATIONS (knowledge-relations.js) */
    includeSectionNotes: true,    /* notesBySection[<resolved section id>] */
    dedupeSharedSections: true,   /* a section shared by cards is written once */
    includeTroubleshooting: true,
    includeNotes: true,
    includeCustomAnswer: false    /* canned FAQ answer, never card content */
  };

  function nowMs() {
    return (typeof performance !== 'undefined' && performance.now)
      ? performance.now() : Date.now();
  }
  function str(x) { return x == null ? '' : String(x); }
  function arr(x) { return Array.isArray(x) ? x : []; }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function intOr(v, d, min) {
    var n = Math.floor(v == null ? d : v);
    if (!isFinite(n) || n < min) n = d;
    return n;
  }
  function boolOr(v, d) { return typeof v === 'boolean' ? v : d; }
  function round4(n) { return isNum(n) ? Math.round(n * 10000) / 10000 : null; }
  function indentBlock(text, pad) {
    var lines = str(text).split('\n');
    for (var i = 1; i < lines.length; i++) if (lines[i]) lines[i] = pad + lines[i];
    return lines.join('\n');
  }
  function cloneConflict(c) {
    return { axis: c && c.axis != null ? String(c.axis) : null,
      question: c && c.question != null ? String(c.question) : null,
      faq: c && c.faq != null ? String(c.faq) : null,
      soft: !!(c && c.soft) };
  }
  function axisOf(c) {
    if (c == null) return null;
    return typeof c === 'string' ? c : (c.axis == null ? null : String(c.axis));
  }

  function normalizeOptions(options) {
    var o = options || {};
    var mode = o.contextMode === 'compact' ? 'compact' : 'full';
    var fullSteps = boolOr(o.includeFullSteps, DEFAULTS.includeFullSteps);
    return {
      maxCards: intOr(o.maxCards, DEFAULTS.maxCards, 1),
      maxFaqEvidencePerCard: intOr(o.maxFaqEvidencePerCard, DEFAULTS.maxFaqEvidencePerCard, 1),
      maxContextChars: intOr(o.maxContextChars, DEFAULTS.maxContextChars, 200),
      contextMode: fullSteps ? mode : 'compact',
      includeSemanticEvidence: boolOr(o.includeSemanticEvidence, DEFAULTS.includeSemanticEvidence),
      includeFAQEvidence: boolOr(o.includeFAQEvidence, DEFAULTS.includeFAQEvidence),
      includeNoCardFAQ: boolOr(o.includeNoCardFAQ, DEFAULTS.includeNoCardFAQ),
      includeBlockedEvidence: boolOr(o.includeBlockedEvidence, DEFAULTS.includeBlockedEvidence),
      includeQuestions: boolOr(o.includeQuestions, DEFAULTS.includeQuestions),
      includeSubsections: boolOr(o.includeSubsections, DEFAULTS.includeSubsections),
      useRelations: boolOr(o.useRelations, DEFAULTS.useRelations),
      includeSectionNotes: boolOr(o.includeSectionNotes, DEFAULTS.includeSectionNotes),
      dedupeSharedSections: boolOr(o.dedupeSharedSections, DEFAULTS.dedupeSharedSections),
      includeTroubleshooting: boolOr(o.includeTroubleshooting, DEFAULTS.includeTroubleshooting),
      includeNotes: boolOr(o.includeNotes, DEFAULTS.includeNotes),
      includeCustomAnswer: boolOr(o.includeCustomAnswer, DEFAULTS.includeCustomAnswer)
    };
  }

  /* ---------------- section resolution ---------------- */

  /* "Section 4.2" -> "4.2"; "4.2" -> "4.2"; anything else -> null. */
  function parseSectionRef(ref) {
    var m = /^\s*(?:section\s*)?([0-9]+(?:\.[0-9]+)*)\s*$/i.exec(str(ref));
    return m ? m[1] : null;
  }

  function sectionRank(num) {
    var parts = str(num).split('.');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var n = parseInt(parts[i], 10);
      out.push(isFinite(n) ? n : 0);
    }
    return out;
  }
  function compareSectionNum(a, b) {
    var x = sectionRank(a), y = sectionRank(b);
    var len = Math.max(x.length, y.length);
    for (var i = 0; i < len; i++) {
      var dx = i < x.length ? x[i] : -1, dy = i < y.length ? y[i] : -1;
      if (dx !== dy) return dx - dy;
    }
    return 0;
  }

  function pickRelation(records, attachment) {
    if (!records || !records.length) return null;
    for (var i = 0; i < records.length; i++) {
      if (records[i] && records[i].attachment === attachment) return records[i];
    }
    return null;
  }

  /* A relation may be attached to the context only when the knowledge-base
     side of it was verified. `inferred` and `unresolved` never render. */
  function relationAdmissible(rel) {
    if (!rel) return false;
    if (rel.inclusion !== 'context') return false;
    return rel.relationType === 'explicit' || rel.relationType === 'verified';
  }

  function resolveSections(cardSources, kb, opt, relBySource) {
    var sections = kb && kb.sections;
    var found = [], unresolved = [], seen = {};
    var orphans = [], notesOnly = [], availableSubsections = [];
    var applied = [], rejected = [], noteSources = [];
    var refs = arr(cardSources);

    function attach(sectionId, parent, relType, relId, replaced) {
      if (seen[sectionId]) return false;
      seen[sectionId] = true;
      found.push({ sectionId: sectionId, expanded: !!parent, parent: parent || null,
        relationType: relType, relationId: relId || null, replaced: !!replaced });
      return true;
    }

    for (var i = 0; i < refs.length; i++) {
      var refText = str(refs[i]);
      var num = parseSectionRef(refText);
      if (!num || !sections) { unresolved.push(refText); continue; }

      var records = (opt.useRelations && relBySource) ? (relBySource[num] || null) : null;
      var bodyRel = pickRelation(records, 'sections');
      var noteRel = pickRelation(records, 'notes');
      if (noteRel && noteRel.relatedNoteSectionIds) {
        noteSources.push({ source: refText, relationId: noteRel.id,
          relationType: noteRel.relationType, sectionIds: arr(noteRel.relatedNoteSectionIds),
          admitted: relationAdmissible(noteRel) });
      }

      if (!sections[num]) {
        /* the cited section body does not exist */
        var attachIds = relationAdmissible(bodyRel) ? arr(bodyRel.relatedSectionIds) : [];
        var usable = [];
        for (var a = 0; a < attachIds.length; a++) {
          if (sections[attachIds[a]]) usable.push(attachIds[a]);
        }
        var attachedAny = false;
        for (var b = 0; b < usable.length; b++) {
          if (attach(usable[b], num, bodyRel.relationType, bodyRel.id, true)) attachedAny = true;
        }
        if (attachedAny) {
          applied.push({ source: refText, relationId: bodyRel.id,
            relationType: bodyRel.relationType, scope: bodyRel.scope || 'replacement',
            sections: usable });
        } else {
          unresolved.push(refText);
          /* keep the old diagnostics: what exists nearby, and whether the data
             only kept notes. Reported, never attached automatically. */
          var kids = Object.keys(sections).filter(function (k) {
            return k.indexOf(num + '.') === 0;
          }).sort(compareSectionNum);
          if (kids.length) orphans.push({ source: refText, candidates: kids });
          else if (kb.notesBySection && kb.notesBySection[num]) {
            notesOnly.push({ source: refText, noteCount: arr(kb.notesBySection[num]).length });
          }
          if (bodyRel) {
            rejected.push({ source: refText, relationId: bodyRel.id,
              relationType: bodyRel.relationType,
              reason: relationAdmissible(bodyRel) ? 'relation_has_no_usable_section'
                : 'relation_not_admitted_to_context' });
          }
        }
        continue;
      }

      attach(num, null, 'explicit', null, false);

      var children = Object.keys(sections).filter(function (k) {
        return k.indexOf(num + '.') === 0;
      }).sort(compareSectionNum);
      var expand = [], expansionRel = null, inferredByOption = false;
      if (bodyRel && bodyRel.scope === 'expansion' && relationAdmissible(bodyRel)) {
        expansionRel = bodyRel;
        var want = arr(bodyRel.relatedSectionIds);
        for (var c = 0; c < want.length; c++) if (sections[want[c]]) expand.push(want[c]);
      } else if (opt.includeSubsections) {
        expand = children;
        inferredByOption = true;
      }
      for (var d = 0; d < expand.length; d++) {
        attach(expand[d], num, expansionRel ? expansionRel.relationType : 'inferred',
          expansionRel ? expansionRel.id : null, false);
      }
      if (expansionRel && expand.length) {
        applied.push({ source: refText, relationId: expansionRel.id,
          relationType: expansionRel.relationType, scope: 'expansion', sections: expand });
      } else if (!opt.includeSubsections && children.length) {
        availableSubsections.push({ source: refText, sectionId: num, candidates: children,
          reason: bodyRel ? 'relation_not_admitted_to_context' : 'no_relation_configured' });
      }
      if (bodyRel && bodyRel.inclusion === 'diagnostics_only') {
        rejected.push({ source: refText, relationId: bodyRel.id,
          relationType: bodyRel.relationType, reason: 'relation_not_admitted_to_context' });
      }
      if (inferredByOption) {
        applied.push({ source: refText, relationId: null, relationType: 'inferred',
          scope: 'expansion_by_option', sections: expand });
      }
    }

    found.sort(function (a, b) { return compareSectionNum(a.sectionId, b.sectionId); });
    return { sections: found, unresolved: unresolved, orphans: orphans, notesOnly: notesOnly,
      availableSubsections: availableSubsections, applied: applied, rejected: rejected,
      noteSources: noteSources };
  }

  /* ---------------- verbatim copies ---------------- */

  function copyNote(n) {
    return { kind: n && n.kind != null ? String(n.kind) : null,
      text: str(n && n.text),
      images: arr(n && n.images).map(str) };
  }

  function copyStep(s, opt) {
    return {
      n: isNum(s && s.n) ? s.n : null,
      text: str(s && s.text),
      substeps: arr(s && s.substeps).map(function (ss) { return copyStep(ss, opt); }),
      notes: opt.includeNotes ? arr(s && s.notes).map(copyNote) : [],
      images: arr(s && s.images).map(str)
    };
  }

  function copyMethod(m, opt) {
    return {
      title: str(m && m.title),
      intro: arr(m && m.intro).map(str),
      prereqs: arr(m && m.prereqs).map(str),
      steps: arr(m && m.steps).map(function (s) { return copyStep(s, opt); }),
      result: arr(m && m.result).map(str),
      troubleshooting: opt.includeTroubleshooting ? arr(m && m.troubleshooting).map(str) : [],
      notes: opt.includeNotes ? arr(m && m.notes).map(copyNote) : [],
      cautions: arr(m && m.cautions).map(copyNote),
      tables: arr(m && m.tables).map(function (t) {
        return arr(t).map(function (row) { return arr(row).map(str); });
      })
    };
  }

  /* ---------------- evidence copies ---------------- */

  function copySemantic(sem, opt) {
    if (!sem || !sem.matched) return null;
    return {
      matched: true,
      rank: isNum(sem.rank) ? sem.rank : null,
      /* cosine similarity, MiniLM channel only */
      rawScore: round4(sem.rawScore),
      matchedEntry: sem.matchedEntry == null ? null : str(sem.matchedEntry),
      kind: sem.kind == null ? null : str(sem.kind),
      entryRank: isNum(sem.entryRank) ? sem.entryRank : null,
      evidence: arr(sem.evidence).map(function (e) {
        return { kind: e && e.kind != null ? String(e.kind) : null,
          ref: e && e.ref != null ? String(e.ref) : null,
          question: e && e.question != null ? String(e.question) : null,
          rawScore: round4(e && e.rawScore),
          entryRank: e && isNum(e.entryRank) ? e.entryRank : null,
          level: e && e.level != null ? String(e.level) : null };
      })
    };
  }

  function copyFaqSource(fq, opt) {
    if (!fq || !fq.matched) return null;
    var all = arr(fq.evidence);
    var ev = all.slice(0, opt.maxFaqEvidencePerCard).map(function (e) {
      return {
        faqId: str(e.faqId),
        rank: isNum(e.rank) ? e.rank : null,
        /* lexical score, FAQ channel only */
        score: round4(e.score),
        rawScore: round4(e.rawScore),
        level: e.level == null ? null : str(e.level),
        blocked: e.blocked === true,
        blockedBy: arr(e.blockedBy).map(axisOf).filter(function (x) { return !!x; }),
        multiCard: e.multiCard === true,
        customOnly: e.customOnly === true
      };
    });
    return {
      usableCount: isNum(fq.usableCount) ? fq.usableCount
        : ev.filter(function (e) { return !e.blocked; }).length,
      blockedCount: isNum(fq.blockedCount) ? fq.blockedCount
        : ev.filter(function (e) { return e.blocked; }).length,
      bestUsableRank: isNum(fq.bestUsableRank) ? fq.bestUsableRank : null,
      bestUsableScore: round4(fq.bestUsableScore),
      bestRank: isNum(fq.bestRank) ? fq.bestRank : null,
      bestScore: round4(fq.bestScore),
      evidence: ev,
      evidenceTruncated: all.length > opt.maxFaqEvidencePerCard
    };
  }

  function copyAuxFaq(f, opt) {
    var kids = arr(f.knowledgeIds).map(str).filter(function (x) { return !!x; });
    return {
      faqId: str(f.faqId),
      question: f.question == null ? null : str(f.question),
      rank: isNum(f.rank) ? f.rank : null,
      score: round4(f.score),
      rawScore: round4(f.rawScore),
      level: f.level == null ? null : str(f.level),
      section: f.section == null ? null : str(f.section),
      chapter: isNum(f.chapter) ? f.chapter : null,
      knowledgeIds: kids,
      multiCard: !!f.multiCard || kids.length > 1,
      noCards: !!f.noCards || kids.length === 0,
      customOnly: f.customOnly === true,
      hasCustomAnswer: !!f.customAnswer,
      customAnswer: opt.includeCustomAnswer && f.customAnswer != null ? str(f.customAnswer) : null,
      blocked: f.blocked === true,
      blockedBy: arr(f.blockedBy).map(cloneConflict),
      exact: f.exact === true,
      evidence: f.evidence && typeof f.evidence === 'object' ? f.evidence : null
    };
  }

  /* ---------------- card assembly ---------------- */

  function assembleCard(poolCard, index, kb, kbIndex, opt, diag, relations) {
    var kid = str(poolCard.knowledgeId);
    var rec = kbIndex[kid] || null;
    var card = {
      knowledgeId: kid,
      order: {
        tier: poolCard.order && isNum(poolCard.order.tier) ? poolCard.order.tier : null,
        tierReason: poolCard.order && poolCard.order.tierReason != null
          ? str(poolCard.order.tierReason) : null,
        rank: poolCard.order && isNum(poolCard.order.rank) ? poolCard.order.rank : index + 1
      },
      identity: {
        title: rec ? str(rec.topic) : null,
        questions: rec && opt.includeQuestions ? arr(rec.questions).map(str) : [],
        sources: rec ? arr(rec.sources).map(str) : []
      },
      contentLevel: opt.contextMode,
      answer: rec && rec.answer != null ? str(rec.answer) : null,
      sectionRefs: [],
      sections: [],
      conditions: [],
      exceptions: [],
      relatedInformation: { sectionIds: [], sectionTitles: [], stepCount: 0, imageCount: 0,
        tableCount: 0, methodCount: 0, noteCount: 0 },
      evidence: {
        semantic: opt.includeSemanticEvidence
          ? copySemantic(poolCard.sources && poolCard.sources.semantic, opt) : null,
        faq: opt.includeFAQEvidence
          ? copyFaqSource(poolCard.sources && poolCard.sources.faq, opt) : null,
        semanticRequested: opt.includeSemanticEvidence,
        faqRequested: opt.includeFAQEvidence,
        summary: poolCard.evidenceSummary || null,
        rule: 'semantic cosine and FAQ lexical scores are kept apart; never combined'
      },
      flags: poolCard.flags || null,
      sectionResolution: {
        cited: rec ? arr(rec.sources).length : 0,
        resolved: [],
        unresolved: [],
        appliedRelations: [],
        rejectedRelations: [],
        availableSubsections: [],
        noteSources: []
      },
      sectionNotes: [],
      contentCompleteness: null,
      truncations: [],
      dataGaps: []
    };

    if (!rec) {
      card.dataGaps.push('card_not_in_knowledge_base');
      diag.unknownCards.push(kid);
      card.truncations.push({ field: 'content', reason: 'unknown_knowledge_id' });
      return card;
    }
    if (card.answer == null || card.answer === '') {
      card.dataGaps.push('answer_missing');
      diag.missingAnswer.push(kid);
    }

    var resolved = resolveSections(rec.sources, kb, opt, relations ? relations.bySource(kid) : null);
    card.sectionResolution.appliedRelations = resolved.applied;
    card.sectionResolution.rejectedRelations = resolved.rejected;
    card.sectionResolution.availableSubsections = resolved.availableSubsections;
    card.sectionResolution.noteSources = resolved.noteSources;
    for (var u = 0; u < resolved.unresolved.length; u++) {
      card.dataGaps.push('source_section_not_found:' + resolved.unresolved[u]);
      card.sectionResolution.unresolved.push(resolved.unresolved[u]);
      diag.unresolvedSources.push({ knowledgeId: kid, source: resolved.unresolved[u] });
    }
    for (var ap = 0; ap < resolved.applied.length; ap++) {
      diag.relationApplications.push({ knowledgeId: kid, source: resolved.applied[ap].source,
        relationId: resolved.applied[ap].relationId,
        relationType: resolved.applied[ap].relationType,
        scope: resolved.applied[ap].scope,
        sections: resolved.applied[ap].sections });
    }
    for (var rj = 0; rj < resolved.rejected.length; rj++) {
      diag.relationRejections.push({ knowledgeId: kid, source: resolved.rejected[rj].source,
        relationId: resolved.rejected[rj].relationId,
        relationType: resolved.rejected[rj].relationType,
        reason: resolved.rejected[rj].reason });
    }
    for (var av = 0; av < resolved.availableSubsections.length; av++) {
      diag.unexpandedSubsections.push({ knowledgeId: kid,
        source: resolved.availableSubsections[av].source,
        candidates: resolved.availableSubsections[av].candidates,
        reason: resolved.availableSubsections[av].reason });
    }
    for (var or = 0; or < resolved.orphans.length; or++) {
      card.dataGaps.push('only_subsections_exist:' + resolved.orphans[or].source);
      diag.subsectionOnlyParents.push({ knowledgeId: kid,
        source: resolved.orphans[or].source, candidates: resolved.orphans[or].candidates });
    }
    for (var no = 0; no < resolved.notesOnly.length; no++) {
      card.dataGaps.push('only_section_notes_exist:' + resolved.notesOnly[no].source);
      diag.notesOnlySources.push({ knowledgeId: kid,
        source: resolved.notesOnly[no].source, noteCount: resolved.notesOnly[no].noteCount });
    }
    if (!resolved.sections.length) {
      card.dataGaps.push('no_section_content');
      diag.cardsWithoutSections.push(kid);
    }

    var expandedParents = {};
    for (var s = 0; s < resolved.sections.length; s++) {
      var ref = resolved.sections[s];
      var sec = kb.sections[ref.sectionId];
      var methods = arr(sec.methods).map(function (m) { return copyMethod(m, opt); });
      var noteList = (opt.includeSectionNotes && kb.notesBySection)
        ? arr(kb.notesBySection[ref.sectionId]).map(str) : [];
      var entry = {
        sectionId: ref.sectionId,
        title: str(sec.title),
        parent: ref.parent,
        expanded: ref.expanded,
        relationType: ref.relationType || 'explicit',
        relationId: ref.relationId || null,
        replaced: !!ref.replaced,
        shared: false,
        ofCard: null,
        methodCount: methods.length,
        methodTitles: methods.map(function (m) { return m.title; }),
        noteCount: noteList.length,
        notes: noteList
      };
      if (noteList.length) {
        card.sectionNotes.push({ sectionId: ref.sectionId, notes: noteList });
      }
      card.sectionResolution.resolved.push({ source: ref.sectionId, sectionId: ref.sectionId,
        title: str(sec.title), relationType: entry.relationType, relationId: entry.relationId,
        replaced: entry.replaced, parent: ref.parent, noteCount: noteList.length });
      if (ref.expanded && ref.parent) expandedParents[ref.parent] = true;
      card.sectionRefs.push(entry);
      if (card.contentLevel === 'full') {
        entry.methods = methods;
        card.sections.push(entry);
      }

      /* flattened views: same text, ordered, tagged with its method */
      for (var mi = 0; mi < methods.length; mi++) {
        var m2 = methods[mi];
        for (var p = 0; p < m2.prereqs.length; p++) {
          card.conditions.push({ sectionId: ref.sectionId, method: m2.title, text: m2.prereqs[p] });
        }
        for (var c = 0; c < m2.cautions.length; c++) {
          card.exceptions.push({ sectionId: ref.sectionId, method: m2.title,
            kind: m2.cautions[c].kind || 'caution', text: m2.cautions[c].text });
        }
        for (var tr = 0; tr < m2.troubleshooting.length; tr++) {
          card.exceptions.push({ sectionId: ref.sectionId, method: m2.title,
            kind: 'troubleshooting', text: m2.troubleshooting[tr] });
        }
        for (var st = 0; st < m2.steps.length; st++) {
          card.relatedInformation.stepCount++;
          card.relatedInformation.imageCount += arr(m2.steps[st].images).length;
          for (var sn = 0; sn < m2.steps[st].notes.length; sn++) {
            card.relatedInformation.imageCount += arr(m2.steps[st].notes[sn].images).length;
          }
        }
        card.relatedInformation.tableCount += m2.tables.length;
      }
    }

    card.relatedInformation.sectionIds = card.sectionRefs.map(function (x) { return x.sectionId; });
    card.relatedInformation.sectionTitles = card.sectionRefs.map(function (x) {
      return x.sectionId + ' ' + x.title;
    });
    card.relatedInformation.methodCount = card.sectionRefs.reduce(function (a, x) {
      return a + x.methodCount;
    }, 0);
    card.relatedInformation.noteCount = card.sectionNotes.reduce(function (a, x) {
      return a + x.notes.length;
    }, 0);
    if (Object.keys(expandedParents).length) {
      diag.subsectionExpansions.push({
        knowledgeId: kid,
        parents: Object.keys(expandedParents),
        added: card.sectionRefs.filter(function (x) { return x.expanded; })
          .map(function (x) { return x.sectionId; })
      });
    }
    return card;
  }

  /* ---------------- content completeness ---------------- */

  /* Completeness answers one question per card: how much of what the
     knowledge base holds for this card actually reached the text?
     A missing step is classified, never merged into one "missing" flag:
       steps_absent_in_knowledge_base  the KB itself has no steps
       steps_not_rendered_by_compact   steps exist, compact mode dropped them
       steps_not_rendered_by_budget    the card was dropped for budget
       source_section_missing:<ref>    the cited section does not exist at all
       source_section_body_missing:<ref>  no body, only a notes bucket */
  function computeCompleteness(card, kb, opt) {
    var ri = card.relatedInformation;
    var sr = card.sectionResolution;
    var isDropped = card.contentLevel === 'dropped';
    var isFull = card.contentLevel === 'full';
    var stepsAvailable = ri.stepCount;
    var stepsRendered = 0, methodsRendered = 0, notesRendered = 0;

    if (isFull) {
      for (var i = 0; i < card.sections.length; i++) {
        var s = card.sections[i];
        /* a shared section is written once, under its owner card; its steps
           are still present in the same text, so they count as rendered */
        methodsRendered += arr(s.methods).length;
        notesRendered += arr(s.notes).length;
        for (var m = 0; m < arr(s.methods).length; m++) {
          stepsRendered += arr(s.methods[m].steps).length;
        }
      }
    }

    var answerAvailable = card.answer != null && card.answer !== '';
    var missing = [], losses = [];

    if (!answerAvailable) { missing.push('answer_missing'); losses.push('answer'); }
    if (card.dataGaps.indexOf('card_not_in_knowledge_base') !== -1) {
      missing.push('card_not_in_knowledge_base'); losses.push('card');
    }
    for (var u = 0; u < sr.unresolved.length; u++) {
      var ref = sr.unresolved[u];
      var num = parseSectionRef(ref);
      var notes = (num && kb && kb.notesBySection) ? arr(kb.notesBySection[num]) : [];
      missing.push(notes.length
        ? 'source_section_body_missing:' + ref
        : 'source_section_missing:' + ref);
      losses.push('section:' + ref);
    }
    if (!sr.resolved.length && !missing.length) { missing.push('no_section_content'); losses.push('sections'); }

    if (!stepsAvailable) {
      missing.push('steps_absent_in_knowledge_base');   /* data fact, not a loss */
    } else if (!isDropped && stepsRendered < stepsAvailable) {
      missing.push(isFull ? 'steps_partially_rendered' : 'steps_not_rendered_by_compact');
      losses.push('steps');
    }
    if (isDropped) { missing.push('steps_not_rendered_by_budget'); losses.push('card_dropped'); }

    if (ri.noteCount > 0 && !isFull) { missing.push('section_notes_not_rendered'); losses.push('section_notes'); }

    for (var a = 0; a < sr.availableSubsections.length; a++) {
      missing.push('subsections_not_attached:' + sr.availableSubsections[a].candidates.join(','));
    }
    for (var r = 0; r < sr.rejectedRelations.length; r++) {
      missing.push('relation_not_admitted:' + sr.rejectedRelations[r].relationId);
    }

    var hasInferred = sr.availableSubsections.length > 0;
    for (var q = 0; q < sr.rejectedRelations.length; q++) {
      if (sr.rejectedRelations[q].relationType === 'inferred') hasInferred = true;
    }
    for (var nt = 0; nt < sr.noteSources.length; nt++) {
      var nsrc = sr.noteSources[nt];
      if (nsrc.admitted) continue;
      missing.push('section_notes_not_admitted:' + arr(nsrc.sectionIds).join(','));
      if (nsrc.relationType === 'inferred') hasInferred = true;
    }

    var cls;
    if (isDropped) cls = 'dropped';
    else if (!answerAvailable && !sr.resolved.length) cls = 'empty';
    else if (card.contentLevel === 'compact' && (stepsAvailable > 0 || ri.noteCount > 0)) cls = 'not_expanded';
    else if (losses.length) cls = 'partial';
    else cls = 'complete';

    return {
      answerAvailable: answerAvailable,
      answerChars: card.answer ? card.answer.length : 0,
      sourceRefsCited: sr.cited,
      sourceRefsResolved: sr.cited - sr.unresolved.length,
      sourceSectionsAvailable: sr.resolved.length,
      methodsAvailable: ri.methodCount,
      methodsRendered: methodsRendered,
      stepsAvailable: stepsAvailable,
      stepsRendered: stepsRendered,
      stepsComplete: stepsAvailable > 0 && stepsRendered === stepsAvailable,
      stepsPresent: stepsAvailable > 0,
      conditionsAvailable: card.conditions.length,
      exceptionsAvailable: card.exceptions.length,
      sectionNotesAvailable: ri.noteCount,
      sectionNotesRendered: notesRendered,
      hasUnresolvedSources: sr.unresolved.length > 0,
      hasInferredRelations: hasInferred,
      isCompressed: card.contentLevel === 'compact' && losses.length > 0,
      isDropped: isDropped,
      compactedBy: card.contentLevel === 'compact'
        ? (card.truncations.some(function (t) { return t.reason.indexOf('context_budget') === 0; })
          ? 'budget' : 'mode') : null,
      completenessClass: cls,
      /* losses = what the assembly or the data actually cost this card.
         missingContent also records neutral facts (no steps in the KB,
         subsections not attached) so A5 can see why a card looks thin. */
      losses: losses,
      missingContent: missing
    };
  }

  /* ---------------- text rendering ---------------- */

  function renderStep(step, level, out) {
    var pad = new Array(level + 1).join('  ');
    out.push(pad + (step.n == null ? '-' : step.n + '.') + ' ' + step.text);
    for (var i = 0; i < step.notes.length; i++) {
      var kind = step.notes[i].kind ? '[' + step.notes[i].kind + '] ' : '';
      out.push(pad + '   · ' + kind + indentBlock(step.notes[i].text, pad + '     '));
    }
    for (var j = 0; j < step.substeps.length; j++) renderStep(step.substeps[j], level + 1, out);
  }

  function renderTable(rows, out) {
    for (var i = 0; i < rows.length; i++) out.push('  | ' + rows[i].join(' | ') + ' |');
  }

  function renderMethod(sectionId, m, out) {
    out.push('#### Method: ' + (m.title || '(untitled)') + '  [' + sectionId + ']');
    if (m.intro.length) {
      out.push('Intro:');
      for (var i = 0; i < m.intro.length; i++) out.push('  ' + m.intro[i]);
    }
    if (m.prereqs.length) {
      out.push('Prerequisites:');
      for (var p = 0; p < m.prereqs.length; p++) out.push('  - ' + m.prereqs[p]);
    }
    if (m.steps.length) {
      out.push('Steps (original order):');
      for (var s = 0; s < m.steps.length; s++) renderStep(m.steps[s], 1, out);
    } else {
      out.push('Steps: none recorded for this method in the knowledge base.');
    }
    if (m.result.length) {
      out.push('Result:');
      for (var r = 0; r < m.result.length; r++) out.push('  ' + m.result[r]);
    }
    if (m.troubleshooting.length) {
      out.push('Troubleshooting:');
      for (var t = 0; t < m.troubleshooting.length; t++) out.push('  - ' + m.troubleshooting[t]);
    }
    if (m.notes.length) {
      out.push('Notes:');
      for (var n = 0; n < m.notes.length; n++) out.push('  - ' + m.notes[n].text);
    }
    if (m.cautions.length) {
      out.push('Cautions:');
      for (var c = 0; c < m.cautions.length; c++) out.push('  - ' + m.cautions[c].text);
    }
    for (var tb = 0; tb < m.tables.length; tb++) {
      out.push('Table ' + (tb + 1) + ':');
      renderTable(m.tables[tb], out);
    }
  }

  function renderEvidence(card, out) {
    var sem = card.evidence.semantic;
    var fq = card.evidence.faq;
    if (!card.evidence.semanticRequested && !card.evidence.faqRequested) return;
    out.push('Retrieval evidence (separate channels, no combined score):');
    if (!card.evidence.semanticRequested) out.push('  - semantic: not requested');
    else if (!sem) out.push('  - semantic: no candidate for this card');
    else {
      out.push('  - semantic: rank ' + (sem.rank == null ? '-' : sem.rank)
        + ', cosine ' + (sem.rawScore == null ? '-' : sem.rawScore)
        + (sem.kind ? ', matched ' + sem.kind : '')
        + (sem.entryRank != null ? ' entry rank ' + sem.entryRank : '')
        + (sem.matchedEntry ? ' "' + sem.matchedEntry + '"' : ''));
      for (var i = 0; i < sem.evidence.length; i++) {
        var e = sem.evidence[i];
        out.push('      · ' + (e.kind || 'entry') + ' ' + (e.ref || '-')
          + (e.question ? ' "' + e.question + '"' : '')
          + ' cosine ' + (e.rawScore == null ? '-' : e.rawScore)
          + (e.entryRank != null ? ' entry rank ' + e.entryRank : ''));
      }
    }
    if (!card.evidence.faqRequested) out.push('  - faq: not requested');
    else if (!fq) out.push('  - faq: no labeled question for this card');
    else {
      for (var j = 0; j < fq.evidence.length; j++) {
        var f = fq.evidence[j];
        out.push('  - faq: ' + f.faqId + ' rank ' + (f.rank == null ? '-' : f.rank)
          + ', lexical ' + (f.score == null ? '-' : f.score)
          + ', raw ' + (f.rawScore == null ? '-' : f.rawScore)
          + (f.level ? ', level ' + f.level : '')
          + (f.multiCard ? ', multi-card' : '')
          + (f.customOnly ? ', custom-answer-only' : '')
          + (f.blocked ? ', BLOCKED by ' + (f.blockedBy.join(',') || 'unknown') : ''));
      }
      if (fq.evidenceTruncated) out.push('      (further FAQ evidence truncated at '
        + fq.evidence.length + ' entries; see structured evidence)');
    }
  }

  function renderCard(card, opt, index, out) {
    out.push('## ' + index + '. ' + card.knowledgeId + ' - '
      + (card.identity.title || '(no title in knowledge base)'));
    out.push('retrieval order: tier ' + (card.order.tier == null ? '-' : card.order.tier)
      + (card.order.tierReason ? ' (' + card.order.tierReason + ')' : '')
      + ', pool rank ' + card.order.rank
      + ' | retrieval order only, not an answer decision');
    if (card.identity.sources.length) {
      out.push('sources in knowledge base: ' + card.identity.sources.join('; '));
    }
    for (var ar = 0; ar < card.sectionResolution.appliedRelations.length; ar++) {
      var ap = card.sectionResolution.appliedRelations[ar];
      out.push('section resolution: ' + ap.source + ' -> ' + ap.sections.join(', ')
        + ' [' + (ap.relationType || 'inferred') + ' relation'
        + (ap.relationId ? ' ' + ap.relationId : '') + ', ' + (ap.scope || '') + ']');
    }
    for (var ur = 0; ur < card.sectionResolution.unresolved.length; ur++) {
      var uref = card.sectionResolution.unresolved[ur];
      var noteHit = null;
      for (var ns = 0; ns < card.sectionResolution.noteSources.length; ns++) {
        var nsrc = card.sectionResolution.noteSources[ns];
        if (nsrc.source === uref && nsrc.sectionIds.length) noteHit = nsrc;
      }
      out.push('section resolution: ' + uref + ' has no section record in the knowledge base'
        + (noteHit ? '; only a notes bucket exists for it and is not used here' : ''));
    }
    var cc = card.contentCompleteness;
    if (cc) {
      out.push('content completeness: ' + cc.completenessClass
        + ' | sections ' + cc.sourceSectionsAvailable
        + ' | steps ' + cc.stepsRendered + '/' + cc.stepsAvailable
        + (cc.sectionNotesAvailable
          ? ' | section notes ' + cc.sectionNotesRendered + '/' + cc.sectionNotesAvailable : ''));
    }
    if (card.identity.questions.length) {
      out.push('card phrasings: ' + card.identity.questions.map(function (q) {
        return '"' + q + '"';
      }).join(' / '));
    }

    out.push('### Answer (knowledge card text)');
    out.push(card.answer == null || card.answer === ''
      ? '(the knowledge card has no answer field)' : card.answer);

    if (card.contentLevel === 'compact') {
      out.push('### Conditions and limits');
      if (!card.conditions.length && !card.exceptions.length) {
        out.push('- none recorded in the knowledge base for this card');
      }
      for (var a = 0; a < card.conditions.length; a++) {
        out.push('- (' + card.conditions[a].sectionId + ' / ' + card.conditions[a].method + ') '
          + card.conditions[a].text);
      }
      for (var b = 0; b < card.exceptions.length; b++) {
        out.push('- (' + card.exceptions[b].sectionId + ' / ' + card.exceptions[b].method + ') '
          + card.exceptions[b].text);
      }
      out.push('### Methods (not expanded)');
      for (var r = 0; r < card.sectionRefs.length; r++) {
        var ref = card.sectionRefs[r];
        out.push('- ' + ref.sectionId + ' ' + ref.title
          + (ref.methodTitles.length ? ': ' + ref.methodTitles.join(' / ') : '')
          + ' (' + ref.methodCount + ' method(s))');
      }
      out.push('[compact: step text, results, notes and troubleshooting omitted'
        + (card.relatedInformation.noteCount ? ', section notes omitted' : '') + ']');
    } else if (card.contentLevel === 'full') {
      for (var s = 0; s < card.sections.length; s++) {
        var entry = card.sections[s];
        if (entry.shared) {
          out.push('### Section ' + entry.sectionId + ' ' + entry.title
            + ' - identical content written once, see card ' + entry.ofCard);
          continue;
        }
        out.push('### Section ' + entry.sectionId + ' ' + entry.title
          + (entry.replaced
            ? ' (attached for ' + entry.parent + ' via ' + entry.relationType + ' relation)'
            : (entry.expanded ? ' (subsection of ' + entry.parent + ')' : '')));
        for (var mm = 0; mm < entry.methods.length; mm++) {
          renderMethod(entry.sectionId, entry.methods[mm], out);
        }
        if (entry.notes && entry.notes.length) {
          out.push('Section notes for ' + entry.sectionId
            + ' (recorded as notes in the knowledge base, not as steps):');
          for (var nn = 0; nn < entry.notes.length; nn++) out.push('  - ' + entry.notes[nn]);
        }
      }
      if (!card.sections.length) {
        out.push('### Methods');
        out.push('- none: the card cites '
          + (card.identity.sources.length ? card.identity.sources.join(', ') : 'no section')
          + ', which has no section record in the knowledge base');
      }
    }

    renderEvidence(card, out);
    out.push('');
  }

  function renderAuxFaq(aux, out) {
    if (aux.noCard.length) {
      out.push('[AUXILIARY FAQ EVIDENCE - no knowledge card attached]');
      out.push('These labeled questions resolve to no card. They can describe the user wording or a');
      out.push('possible ambiguity. They are not verified card answers and must not be answered from.');
      for (var i = 0; i < aux.noCard.length; i++) {
        var f = aux.noCard[i];
        out.push('- ' + f.faqId + ' "' + (f.question || '') + '"'
          + ' (section ' + (f.section || '-') + ', level ' + (f.level || '-')
          + ', faq rank ' + (f.rank == null ? '-' : f.rank) + ') - no cards'
          + (f.blocked ? ', BLOCKED by ' + (f.blockedBy.map(axisOf).join(',') || 'unknown') : '')
          + (f.customOnly ? ', custom-answer-only' : ''));
        if (f.customAnswer) out.push('    existing site canned answer (not knowledge card text): '
          + f.customAnswer);
      }
      out.push('');
    }
    if (aux.multiCard.length) {
      out.push('[FAQ EVIDENCE MAPPED TO SEVERAL CARDS]');
      out.push('The mapping itself is ambiguous: every listed card keeps the same evidence.');
      for (var j = 0; j < aux.multiCard.length; j++) {
        var m = aux.multiCard[j];
        out.push('- ' + m.faqId + ' "' + (m.question || '') + '" -> ' + m.knowledgeIds.join(', ')
          + ' (faq rank ' + (m.rank == null ? '-' : m.rank) + ', level ' + (m.level || '-') + ')'
          + (m.blocked ? ', BLOCKED by ' + (m.blockedBy.map(axisOf).join(',') || 'unknown') : ''));
      }
      out.push('');
    }
    if (aux.blocked.length) {
      out.push('[BLOCKED FAQ EVIDENCE - counter-evidence only, never an answer source]');
      for (var k = 0; k < aux.blocked.length; k++) {
        var b = aux.blocked[k];
        var axes = [];
        for (var x = 0; x < b.blockedBy.length; x++) {
          var c = b.blockedBy[x];
          axes.push((c.axis || '?') + ' (' + (c.question || '?') + ' vs ' + (c.faq || '?')
            + (c.soft ? ', soft' : '') + ')');
        }
        out.push('- ' + b.faqId + ' "' + (b.question || '') + '"'
          + (b.noCards ? ' - no cards' : ' -> ' + b.knowledgeIds.join(', '))
          + ' | blocked by ' + (axes.join('; ') || 'unknown'));
      }
      out.push('');
    }
  }

  /* ---------------- main entry ---------------- */

  function buildContext(pool, options) {
    var t0 = nowMs();
    options = options || {};
    var opt = normalizeOptions(options);

    var kb = options.knowledgeBase ||
      (typeof window !== 'undefined' ? window.CARDJI_KB : null);
    var diag = {
      unresolvedSources: [], cardsWithoutSections: [], missingAnswer: [], unknownCards: [],
      cardErrors: [], subsectionExpansions: [],
      subsectionOnlyParents: [], notesOnlySources: [],
      relationApplications: [], relationRejections: [], unexpandedSubsections: [],
      relations: { loaded: false, source: null, version: null, total: 0, notes: null },
      queryNormalization: 'not_provided_by_existing_code',
      images: 'paths kept in structure, omitted from text'
    };

    if (!pool || typeof pool !== 'object') {
      return {
        version: VERSION, status: 'unavailable', available: false,
        reason: 'no_candidate_pool', mode: opt.contextMode,
        query: { original: null, normalized: null, normalization: diag.queryNormalization },
        budget: { maxContextChars: opt.maxContextChars, usedChars: 0,
          remainingChars: opt.maxContextChars, status: 'empty',
          cardsFull: 0, cardsCompact: 0, cardsDropped: 0 },
        droppedByBudget: [], droppedByCap: [],
        cards: [], auxiliaryFaq: { noCard: [], multiCard: [], blocked: [], customOnly: [] },
        channels: null, counts: null, diagnostics: diag, text: '', timing: { totalMs: 0 }      };
    }

    var poolCards = arr(pool.cards);
    var take = Math.min(poolCards.length, opt.maxCards);
    var kbCards = kb && arr(kb.cards) ? arr(kb.cards) : [];
    var kbIndex = {};
    for (var i = 0; i < kbCards.length; i++) {
      if (kbCards[i] && kbCards[i].id != null) kbIndex[str(kbCards[i].id)] = kbCards[i];
    }
    if (!kb || !kb.sections) {
      diag.cardErrors.push({ knowledgeId: null, error: 'knowledge_base_unavailable' });
    }
    diag.knowledgeBase = {
      cards: kbCards.length,
      sections: kb && kb.sections ? Object.keys(kb.sections).length : 0
    };

    /* ---- relation data (never required; absence degrades gracefully) ---- */
    var relApi = null;
    if (opt.useRelations) {
      var rel = options.relations ||
        (typeof window !== 'undefined'
          ? (window.CARDJI_RELATIONS || window.CardjiRelations) : null);
      if (rel && (rel.byKnowledgeId || typeof rel.forSource === 'function')) {
        relApi = {
          bySource: function (kid) {
            if (rel.byKnowledgeId) return rel.byKnowledgeId[kid] || null;
            return null;
          },
          raw: rel
        };
        diag.relations = {
          loaded: true,
          source: options.relations ? 'options.relations' : 'window.CARDJI_RELATIONS',
          version: rel.version == null ? null : str(rel.version),
          total: arr(rel.all).length,
          notes: 'only relationType explicit|verified with inclusion "context" can reach the text'
        };
      } else {
        diag.relations.notes = 'no relation data found; every citation is resolved by section id alone';
      }
    } else {
      diag.relations.notes = 'disabled by option useRelations:false';
    }

    var cards = [];
    for (var c = 0; c < take; c++) {
      var pc = poolCards[c] || {};
      try {
        cards.push(assembleCard(pc, c, kb || {}, kbIndex, opt, diag, relApi));
      } catch (e) {
        diag.cardErrors.push({ knowledgeId: str(pc.knowledgeId),
          error: str((e && e.message) || e) });
        cards.push({
          knowledgeId: str(pc.knowledgeId),
          order: { tier: null, tierReason: null, rank: c + 1 },
          identity: { title: null, questions: [], sources: [] },
          contentLevel: 'compact', answer: null, sectionRefs: [], sections: [],
          conditions: [], exceptions: [],
          relatedInformation: { sectionIds: [], sectionTitles: [], stepCount: 0,
            imageCount: 0, tableCount: 0, methodCount: 0, noteCount: 0 },
          evidence: { semantic: null, faq: null, semanticRequested: false, faqRequested: false,
            summary: null, rule: 'semantic cosine and FAQ lexical scores are kept apart; never combined' },
          flags: null,
          sectionResolution: { cited: 0, resolved: [], unresolved: [], appliedRelations: [],
            rejectedRelations: [], availableSubsections: [], noteSources: [] },
          sectionNotes: [],
          contentCompleteness: null,
          truncations: [{ field: 'content', reason: 'card_assembly_error' }],
          dataGaps: ['card_assembly_error']
        });
      }
    }

    /* ---- auxiliary FAQ evidence (independent of card assembly) ---- */
    var aux = { noCard: [], multiCard: [], blocked: [], customOnly: [] };
    var rawFaq = arr(pool.faqEvidence);
    for (var f = 0; f < rawFaq.length; f++) {
      var af = copyAuxFaq(rawFaq[f], opt);
      if (af.noCards && opt.includeNoCardFAQ) aux.noCard.push(af);
      if (af.multiCard && !af.noCards) aux.multiCard.push(af);
      if (af.blocked && opt.includeBlockedEvidence) aux.blocked.push(af);
      if (af.customOnly) aux.customOnly.push(af);
    }

    var header = [
      '[CARDJI KNOWLEDGE CONTEXT ' + VERSION + ']',
      'query: ' + (pool.query == null ? '' : str(pool.query)),
      'mode: ' + opt.contextMode + ' | cards: ' + cards.length
        + ' | maxContextChars: ' + opt.maxContextChars,
      'The cards below are retrieval candidates in retrieval order. This context does not',
      'choose a card, does not answer, and does not express confidence.',
      ''
    ].join('\n');

    var auxLines = [];
    renderAuxFaq(aux, auxLines);
    var auxText = auxLines.length ? '\n' + auxLines.join('\n') : '';

    /* ---- compile: assign shared-section ownership, then render ---- */
    var blocks = [];
    var usedChars = 0;
    var sharedCount = 0;

    function compile() {
      var owner = {};
      sharedCount = 0;
      for (var a = 0; a < cards.length; a++) {
        for (var r = 0; r < cards[a].sectionRefs.length; r++) {
          cards[a].sectionRefs[r].shared = false;
          cards[a].sectionRefs[r].ofCard = null;
        }
      }
      if (opt.dedupeSharedSections) {
        for (a = 0; a < cards.length; a++) {
          if (cards[a].contentLevel !== 'full') continue;
          for (r = 0; r < cards[a].sectionRefs.length; r++) {
            var ref = cards[a].sectionRefs[r];
            if (owner[ref.sectionId]) {
              ref.shared = true;
              ref.ofCard = owner[ref.sectionId];
              sharedCount++;
            } else {
              owner[ref.sectionId] = cards[a].knowledgeId;
            }
          }
        }
      }
      blocks = [];
      usedChars = header.length + auxText.length;
      for (var b = 0; b < cards.length; b++) {
        /* completeness must follow the card's final level, so it is computed
           here rather than once at assembly time */
        cards[b].contentCompleteness = computeCompleteness(cards[b], kb, opt);
        if (cards[b].contentLevel === 'dropped') { blocks.push(''); continue; }
        var lines = [];
        renderCard(cards[b], opt, blocks.filter(function (x) { return !!x; }).length + 1, lines);
        blocks.push(lines.join('\n'));
        usedChars += blocks[b].length + 2;
      }
      return usedChars;
    }

    compile();

    /* compression ladder: last card first, so the pool head keeps full steps.
       Stage 1 only shrinks whole cards (full -> compact). Cards are never cut
       mid-step, and a compact card still carries conditions, cautions and the
       method list, so no safety fact disappears at this stage. */
    var compressedByBudget = 0, droppedByBudget = 0;
    var dropped = [];
    var idx = cards.length - 1;
    while (usedChars > opt.maxContextChars && idx >= 0) {
      var card2 = cards[idx];
      if (card2.contentLevel === 'full') {
        card2.contentLevel = 'compact';
        card2.truncations.push({ field: 'sections', reason: 'context_budget: step text not expanded' });
        compressedByBudget++;
        compile();
      }
      idx--;
    }

    /* Stage 2: dropping whole cards is the only remaining lever. The first
       card is never dropped: an exceeded budget is reported instead. */
    for (var d = cards.length - 1; d >= 1 && usedChars > opt.maxContextChars; d--) {
      if (cards[d].contentLevel === 'dropped') continue;
      dropped.push({ knowledgeId: cards[d].knowledgeId, rank: cards[d].order.rank,
        tier: cards[d].order.tier, chars: blocks[d].length });
      cards[d].contentLevel = 'dropped';
      cards[d].truncations.push({ field: 'card', reason: 'context_budget: card dropped' });
      droppedByBudget++;
      compile();
    }

    var kept = cards.filter(function (x) { return x.contentLevel !== 'dropped'; });
    var bodyBlocks = blocks.filter(function (x) { return !!x; });
    var text = header + (bodyBlocks.length ? '\n' + bodyBlocks.join('\n\n') : '') + auxText;
    usedChars = text.length;

    var budgetExceeded = usedChars > opt.maxContextChars;
    var budget = {
      maxContextChars: opt.maxContextChars,
      usedChars: usedChars,
      remainingChars: opt.maxContextChars - usedChars,
      status: budgetExceeded ? 'exceeded'
        : (compressedByBudget > 0 ? 'compressed' : 'ok'),
      compressedByBudget: compressedByBudget,
      droppedByBudget: droppedByBudget
    };

    var byLevel = { full: 0, compact: 0, dropped: 0 };
    for (var lv = 0; lv < cards.length; lv++) byLevel[cards[lv].contentLevel]++;

    /* ---- status ---- */
    var status, reason = pool.reason == null ? null : str(pool.reason);
    var cardsWithContent = kept.filter(function (x) {
      return (x.answer != null && x.answer !== '') || x.sectionRefs.length > 0;
    }).length;
    if (!kept.length) {
      status = rawFaq.length ? 'no_card_candidates' : 'empty_pool';
      if (!reason) reason = rawFaq.length ? 'no_card_candidates' : 'empty_pool';
    } else if (!cardsWithContent) {
      status = 'unavailable';
      reason = 'no_card_content';
    } else if (budgetExceeded || droppedByBudget > 0) {
      status = 'over_budget';
      reason = 'context_budget';
    } else if (compressedByBudget > 0) {
      status = 'compressed';
    } else {
      status = 'ok';
    }
    if (diag.cardErrors.length && !kept.length) status = 'unavailable';

    var counts = {
      cardsInPool: poolCards.length,
      cardsConsidered: take,
      cardsInContext: kept.length,
      cardsDroppedByCap: Math.max(0, poolCards.length - take),
      cardsFull: byLevel.full,
      cardsCompact: byLevel.compact,
      cardsDroppedByBudget: byLevel.dropped,
      sectionsInContext: kept.reduce(function (a, x) {
        return a + (x.contentLevel === 'full' ? x.sections.length : 0);
      }, 0),
      sharedSections: sharedCount,
      methodsInContext: kept.reduce(function (a, x) {
        if (x.contentLevel !== 'full') return a;
        return a + x.sections.reduce(function (y, s) {
          return y + (s.methods ? s.methods.length : 0);
        }, 0);
      }, 0),
      /* available = present on the card in the knowledge base
         rendered  = actually written into `text` at the chosen level */
      stepsAvailable: kept.reduce(function (a, x) { return a + x.relatedInformation.stepCount; }, 0),
      stepsRendered: kept.reduce(function (a, x) {
        if (x.contentLevel !== 'full') return a;
        return a + x.sections.reduce(function (y, s) {
          return y + (s.methods || []).reduce(function (z, m) { return z + m.steps.length; }, 0);
        }, 0);
      }, 0),
      conditionsInContext: kept.reduce(function (a, x) { return a + x.conditions.length; }, 0),
      exceptionsInContext: kept.reduce(function (a, x) { return a + x.exceptions.length; }, 0),
      auxiliary: {
        noCard: aux.noCard.length,
        multiCard: aux.multiCard.length,
        blocked: aux.blocked.length,
        customOnly: aux.customOnly.length
      },
      textChars: text.length,
      completeness: (function () {
        var t = { fullCards: 0, compactCards: 0, droppedCards: 0,
          complete: 0, partial: 0, notExpanded: 0, empty: 0,
          cardsWithMissingSections: 0, cardsWithMissingSteps: 0,
          cardsWithUnresolvedSources: 0, cardsWithInferredRelations: 0,
          cardsWithNoteOnlySections: 0, cardsWithUnattachedSubsections: 0,
          cardsWithNoStepsInKb: 0,
          cardsNotExpandedByCompact: 0, cardsDroppedByBudget: 0 };
        for (var ci = 0; ci < cards.length; ci++) {
          var cc = cards[ci].contentCompleteness;
          if (!cc) continue;
          if (cards[ci].contentLevel === 'full') t.fullCards++;
          else if (cards[ci].contentLevel === 'compact') t.compactCards++;
          else t.droppedCards++;
          if (cc.completenessClass === 'complete') t.complete++;
          else if (cc.completenessClass === 'partial') t.partial++;
          else if (cc.completenessClass === 'not_expanded') {
            t.notExpanded++; t.cardsNotExpandedByCompact++;
          } else if (cc.completenessClass === 'empty') t.empty++;
          else if (cc.completenessClass === 'dropped') t.cardsDroppedByBudget++;
          if (cc.hasUnresolvedSources) {
            t.cardsWithMissingSections++; t.cardsWithUnresolvedSources++;
          }
          /* steps that exist but did not reach the text */
          if (cc.stepsPresent && cc.stepsRendered < cc.stepsAvailable) t.cardsWithMissingSteps++;
          /* the knowledge base holds no steps for the sections this card cites */
          if (!cc.stepsPresent && cc.sourceSectionsAvailable) t.cardsWithNoStepsInKb++;
          if (cc.hasInferredRelations) t.cardsWithInferredRelations++;
          for (var mi2 = 0; mi2 < cc.missingContent.length; mi2++) {
            var mc = cc.missingContent[mi2];
            if (mc.indexOf('source_section_body_missing:') === 0) t.cardsWithNoteOnlySections++;
            if (mc.indexOf('subsections_not_attached:') === 0) t.cardsWithUnattachedSubsections++;
          }
        }
        return t;
      })()
    };

    var semCh = pool.channels && pool.channels.semantic;
    var faqCh = pool.channels && pool.channels.faq;
    var channels = pool.channels ? {
      semantic: {
        available: !!(semCh && semCh.available),
        reason: semCh && semCh.reason != null ? str(semCh.reason) : null,
        candidates: arr(semCh && semCh.candidates).length,
        top1Score: round4(semCh && semCh.top1Score),
        margin: round4(semCh && semCh.margin)
      },
      faq: {
        available: !!(faqCh && faqCh.available),
        reason: faqCh && faqCh.reason != null ? str(faqCh.reason) : null,
        candidates: arr(faqCh && faqCh.candidates).length,
        top1Score: round4(faqCh && faqCh.top1Score),
        margin: round4(faqCh && faqCh.margin),
        ambiguous: !!(faqCh && faqCh.ambiguous)
      }
    } : null;

    return {
      version: VERSION,
      status: status,
      available: !!kb && kept.length > 0,
      reason: reason,
      partial: pool.partial === true,
      mode: opt.contextMode,
      query: {
        original: pool.query == null ? null : str(pool.query),
        normalized: null,
        normalization: diag.queryNormalization
      },
      budget: budget,
      droppedByBudget: dropped,
      droppedByCap: arr(pool.dropped),
      cards: kept,
      auxiliaryFaq: aux,
      channels: channels,
      counts: counts,
      diagnostics: diag,
      text: text,
      timing: {
        totalMs: Math.round((nowMs() - t0) * 1000) / 1000,
        assembler: 'synchronous; retrieval time not included'
      }
    };
  }

  window.CardjiContext = {
    version: VERSION,
    buildContext: buildContext,
    defaults: DEFAULTS
  };
})();
