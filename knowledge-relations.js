/* ==================================================================
 * CardJi knowledge-relations.js  (Phase A4.1)
 *
 * Explicit, human-verified map between a knowledge card's `sources`
 * entry and the section records that actually carry that content.
 *
 * WHY THIS FILE EXISTS
 *   Five cards cite a section number that has no record in
 *   CARDJI_KB.sections: Section 1.1, 1.2, 6.1 and 8.  Section 6.2 /
 *   6.3 / 3.4 / 3.2 exist but their operational steps live in
 *   subsections.  Numbering alone is not evidence, so every relation
 *   below is either quoted from the knowledge base text or left
 *   explicitly unresolved.
 *
 * CONTRACT
 *   relationType
 *     explicit   the raw data states the relation (not used here: no
 *                card cites a subsection directly)
 *     verified   checked against section titles / overview sentences /
 *                tables in knowledge-data.js; safe for context
 *     inferred   numbering or title kinship only, never checked against
 *                a sentence; diagnostics only
 *     unresolved the cited section body does not exist anywhere
 *   inclusion
 *     context          may be rendered as knowledge content
 *     diagnostics_only never rendered; reported for human review
 *   attachment
 *     sections  relatedSectionIds are section records
 *     notes     relatedNoteSectionIds are notesBySection buckets
 *
 * This file never mutates CARDJI_KB.  It is data, read by
 * knowledge-context.js at build time.
 * ================================================================== */
(function () {
  'use strict';

  var VERSION = 'a4.1';
  var SOURCE_FILE = 'knowledge-data.js';

  /* ---------------------------------------------------------------- *
   * Verified: Section 6.1 -> 6.1.1 / 6.1.2 / 6.1.3
   * ---------------------------------------------------------------- */
  var KC030 = {
    id: 'REL-KC-030-6.1',
    knowledgeId: 'KC-030',
    sourceRef: 'Section 6.1',
    sourceSectionId: '6.1',
    attachment: 'sections',
    scope: 'replacement',
    relatedSectionIds: ['6.1.1', '6.1.2', '6.1.3'],
    relatedNoteSectionIds: [],
    relationType: 'verified',
    inclusion: 'context',
    verificationStatus: 'verified_by_content',
    verificationReason:
      'Section 6.1 has no section record. Its three subsections carry exactly the four routes the '
      + 'card names, and the raw data itself groups those routes under the key 6.1.',
    evidence: [
      'card answer: "You can use a kiosk, the Campus Card Service Portal, the WeChat Mini Program or a service desk."',
      '6.1.1 "Using a Kiosk"; 6.1.2 "Through the Online Portal or WeChat Mini Program" (methods: "Through the Online Portal", "Through the WeChat Mini Program"); 6.1.3 "At a Service Desk".',
      'bySectionChannel["6.1"] = { Kiosk, Online portal, WeChat Mini Program }: the screenshots of exactly these routes are filed under 6.1.',
      'notesBySection has keys 6.1.1 and 6.1.2 but no 6.1, i.e. the section body was split, not renamed.',
      'all three subsections end with the same outcome: the card is reported lost and its balance frozen.'
    ],
    unresolved: 'Section 6.1 has no heading, no intro and no prerequisite text of its own; only the three branch procedures survive.'
  };

  /* ---------------------------------------------------------------- *
   * Verified: Section 6.2 -> 6.2.1 / 6.2.2 / 6.2.3
   * ---------------------------------------------------------------- */
  var KC032 = {
    id: 'REL-KC-032-6.2',
    knowledgeId: 'KC-032',
    sourceRef: 'Section 6.2',
    sourceSectionId: '6.2',
    attachment: 'sections',
    scope: 'expansion',
    relatedSectionIds: ['6.2.1', '6.2.2', '6.2.3'],
    relatedNoteSectionIds: [],
    relationType: 'verified',
    inclusion: 'context',
    verificationStatus: 'verified_by_content',
    verificationReason:
      'The 6.2 overview states that the steps of each method follow below, and the three subsections '
      + 'are those three methods.',
    evidence: [
      '6.2 intro: "You can restore your Campus Card through the Online Portal, the WeChat Mini Program, or at a Campus Card service desk. The steps for each method are provided below."',
      '6.2.1 "Through the Online Portal", 6.2.2 "Through the WeChat Mini Program", 6.2.3 "At a Service Desk".'
    ],
    unresolved: null
  };

  /* ---------------------------------------------------------------- *
   * Verified: Section 6.3 -> 6.3.1 / 6.3.2
   * ---------------------------------------------------------------- */
  var KC033 = {
    id: 'REL-KC-033-6.3',
    knowledgeId: 'KC-033',
    sourceRef: 'Section 6.3',
    sourceSectionId: '6.3',
    attachment: 'sections',
    scope: 'expansion',
    relatedSectionIds: ['6.3.1', '6.3.2'],
    relatedNoteSectionIds: [],
    relationType: 'verified',
    inclusion: 'context',
    verificationStatus: 'verified_by_content',
    verificationReason:
      'The 6.3 overview names the two application routes and says both are described below; the two '
      + 'subsections are those routes.',
    evidence: [
      '6.3 intro: "You can apply for a replacement at either a self-service card machine or a Campus Card service desk. ... The two application methods are described below."',
      '6.3.1 "At a Self-Service Card Machine", 6.3.2 "At a Service Desk".',
      '6.3.2 carries Table 6.3-1, the campus desk list with phone numbers, which is the table the 6.3 overview refers to.'
    ],
    unresolved: null
  };

  /* ---------------------------------------------------------------- *
   * Inferred: Section 3.4 -> 3.4.1 / 3.4.2 / 3.4.3
   * ---------------------------------------------------------------- */
  function nfc(kid) {
    return {
      id: 'REL-' + kid + '-3.4',
      knowledgeId: kid,
      sourceRef: 'Section 3.4',
      sourceSectionId: '3.4',
      attachment: 'sections',
      scope: 'expansion',
      relatedSectionIds: ['3.4.1', '3.4.2', '3.4.3'],
      relatedNoteSectionIds: [],
      relationType: 'inferred',
      inclusion: 'diagnostics_only',
      verificationStatus: 'numbering_and_title_only',
      verificationReason:
        'No sentence in the 3.4 overview points to the subsections. The only links are the number '
        + 'prefix, the title "Set Up and Use" against "Add to iPhone / Add to Android / Remove or '
        + 'Re-Add", and the fact that all 3.4 family screenshots sit under bySectionChannel["3.4"] as '
        + 'a single "General" bucket. Kept out of the context; neither card asks how to add the card.',
      evidence: [
        '3.4 intro is four paragraphs about what the NFC card is and where it works; it contains no cross-reference to 3.4.1-3.4.3.',
        'bySectionChannel["3.4"] = { General: [image18..image33] } - one bucket, no per-subsection channels.',
        'KC-013 asks "What is the NFC Virtual Campus Card?" and KC-014 asks about switching physical/virtual, so neither needs the add/remove procedures.'
      ],
      unresolved: 'Whether 3.4 is meant to own the add/remove procedures is unconfirmed; the overview does not say so.'
    };
  }

  /* ---------------------------------------------------------------- *
   * Verified association, deliberately not attached: 3.2 -> 3.2.1 / 3.2.2
   * ---------------------------------------------------------------- */
  var KC008 = {
    id: 'REL-KC-008-3.2',
    knowledgeId: 'KC-008',
    sourceRef: 'Section 3.2',
    sourceSectionId: '3.2',
    attachment: 'sections',
    scope: 'expansion',
    relatedSectionIds: ['3.2.1', '3.2.2'],
    relatedNoteSectionIds: [],
    relationType: 'verified',
    inclusion: 'diagnostics_only',
    verificationStatus: 'verified_by_content',
    verificationReason:
      '3.2 names the two change routes ("through the Campus Card Service Portal or in person") and '
      + '3.2.1/3.2.2 are those two change procedures. The association is verified but not attached: '
      + 'KC-008 asks what the passwords are and where they are used, not how to change them.',
    evidence: [
      '3.2 intro: "You can change your Campus Card password through the Campus Card Service Portal or in person."',
      '3.2.1 "Change Your Consumption Password" (only in person, at a kiosk/desk/representative), 3.2.2 "Change Your Inquiry Password" (portal).',
      'KC-008 questions: "What are the different Campus Card passwords?", "What is the inquiry password used for?"'
    ],
    unresolved: null
  };

  /* ---------------------------------------------------------------- *
   * Unresolved: Section 1.1 and 1.2
   * ---------------------------------------------------------------- */
  function noSection(kid, ref, num) {
    return {
      id: 'REL-' + kid + '-' + num,
      knowledgeId: kid,
      sourceRef: ref,
      sourceSectionId: num,
      attachment: 'sections',
      scope: 'replacement',
      relatedSectionIds: [],
      relatedNoteSectionIds: [],
      relationType: 'unresolved',
      inclusion: 'diagnostics_only',
      verificationStatus: 'absent_from_source',
      verificationReason:
        'No section record, no subsection, no notesBySection bucket and no screenshot channel exists '
        + 'for this number. The cited content survives only in the card answer itself.',
      evidence: [
        'CARDJI_KB.sections has no key "' + num + '"; no key starts with "' + num + '." either.',
        'notesBySection and bySectionChannel have no key "' + num + '".',
        'the phrase "Faculty and Staff Card" appears twice in the whole knowledge-data.js file: in the KC-002 answer and in its own question, so the material is not stored elsewhere.'
      ],
      unresolved: 'The section text is missing from the extract; only the card answer paraphrases it.'
    };
  }

  /* ---------------------------------------------------------------- *
   * Unresolved body + inferred notes: Section 8
   * ---------------------------------------------------------------- */
  function sectionEight(kid, noteList) {
    return [
      {
        id: 'REL-' + kid + '-8-body',
        knowledgeId: kid,
        sourceRef: 'Section 8',
        sourceSectionId: '8',
        attachment: 'sections',
        scope: 'replacement',
        relatedSectionIds: [],
        relatedNoteSectionIds: [],
        relationType: 'unresolved',
        inclusion: 'diagnostics_only',
        verificationStatus: 'absent_from_source',
        verificationReason:
          'No section record exists for 8. The data only holds a notes bucket under that key, and a '
          + 'notes bucket is not a section body.',
        evidence: [
          'CARDJI_KB.sections has no key "8"; no key starts with "8.".',
          'notesBySection["8"] exists with 6 notes; bySectionChannel has no key "8".',
          'the six notes contain no campus desk locations and no phone numbers, which is what the cards citing Section 8 are about.'
        ],
        unresolved: 'The Section 8 body (fees appendix / desk list) is missing from the extract.'
      },
      {
        id: 'REL-' + kid + '-8-notes',
        knowledgeId: kid,
        sourceRef: 'Section 8',
        sourceSectionId: '8',
        attachment: 'notes',
        scope: 'notes',
        relatedSectionIds: [],
        relatedNoteSectionIds: ['8'],
        relationType: 'inferred',
        inclusion: 'diagnostics_only',
        verificationStatus: 'identifier_only',
        verificationReason:
          'The bucket is keyed "8", the same identifier the card cites, but its six notes span four '
          + 'unrelated topics and two of them are near-duplicates. Identifier match only, so it stays '
          + 'out of the context until the bucket is curated.',
        evidence: noteList,
        unresolved: 'Which of the six notes belongs to which card is unconfirmed.'
      }
    ];
  }

  var RELATIONS = [
    KC030, KC032, KC033,
    nfc('KC-013'), nfc('KC-014'),
    KC008,
    noSection('KC-001', 'Section 1.1', '1.1'),
    noSection('KC-001', 'Section 1.2', '1.2'),
    noSection('KC-002', 'Section 1.1', '1.1')
  ]
    .concat(sectionEight('KC-033', [
      'Caution: the kiosk takes the money straight from your bank card; check the amount on screen and keep the receipt - about recharge, not fees.',
      'Note: searching in English does not return the Mini Program (appears twice, once with a printed-copy hint) - about the Mini Program, not Section 8.',
      'Note: the red lock icon appears only when the Campus Card has been reported lost - about a lost card, not fees.',
      'Note: the replacement card is issued immediately but may take a moment - about replacement, relevant to KC-033.',
      'Note: the ¥20 card-making fee also applies to replacements at a service desk and the balance is transferred - the only fee-related note.'
    ]))
    .concat(sectionEight('KC-040', [
      'Only "the ¥20 card-making fee also applies to replacements at a service desk" concerns fees.',
      'No note contains a campus desk address or phone number; those three rows live in Table 6.1-1 / 6.2-3 / 6.3-1 (sections 6.1.3, 6.2.3, 6.3.2), not under 8.',
      'The remaining notes concern kiosk recharge, Mini Program search (twice) and the lost-card lock icon.'
    ]))
    .concat(sectionEight('KC-041', [
      'The kiosk caution ("the kiosk takes the money straight from your bank card") is the only note touching kiosks; it is about recharge, not locations or hours.',
      'Kiosk locations and hours in the card answer are not repeated in any note.',
      'The remaining notes concern the Mini Program (twice), the lost-card lock icon, replacement issuance and the ¥20 fee.'
    ]))
    .concat(sectionEight('KC-042', [
      'The kiosk caution mentions the bank card being charged, but states no restriction on which bank cards work.',
      'The Agricultural Bank of China restriction and hotline in the card answer appear in no note.',
      'The remaining notes concern the Mini Program (twice), the lost-card lock icon, replacement issuance and the ¥20 fee.'
    ]));

  /* index: knowledgeId -> sourceSectionId -> [records] */
  var byCard = {};
  for (var i = 0; i < RELATIONS.length; i++) {
    var r = RELATIONS[i];
    if (!byCard[r.knowledgeId]) byCard[r.knowledgeId] = {};
    var bySection = byCard[r.knowledgeId];
    if (!bySection[r.sourceSectionId]) bySection[r.sourceSectionId] = [];
    bySection[r.sourceSectionId].push(r);
  }

  function forCard(knowledgeId) {
    return byCard[String(knowledgeId)] || null;
  }

  function forSource(knowledgeId, sectionId) {
    var c = forCard(knowledgeId);
    if (!c) return null;
    return c[String(sectionId)] || null;
  }

  /* first record of a given aspect, in declaration order */
  function pick(records, attachment) {
    if (!records) return null;
    for (var k = 0; k < records.length; k++) {
      if (!attachment || records[k].attachment === attachment) return records[k];
    }
    return null;
  }

  var API = {
    version: VERSION,
    sourceFile: SOURCE_FILE,
    all: RELATIONS,
    byKnowledgeId: byCard,
    forCard: forCard,
    forSource: forSource,
    pick: pick,
    /* counts for the audit report */
    summary: {
      total: RELATIONS.length,
      cards: Object.keys(byCard).length,
      byType: (function () {
        var t = {};
        for (var a = 0; a < RELATIONS.length; a++) {
          t[RELATIONS[a].relationType] = (t[RELATIONS[a].relationType] || 0) + 1;
        }
        return t;
      })(),
      byInclusion: (function () {
        var t = {};
        for (var b = 0; b < RELATIONS.length; b++) {
          t[RELATIONS[b].inclusion] = (t[RELATIONS[b].inclusion] || 0) + 1;
        }
        return t;
      })()
    }
  };

  if (typeof window !== 'undefined') {
    window.CardjiRelations = API;
    /* plain alias, consistent with CARDJI_KB / CARDJI_FAQ naming */
    window.CARDJI_RELATIONS = API;
  }
})();
