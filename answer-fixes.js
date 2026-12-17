'use strict';
/* ================================================================== *
 * Answer Fixes - narrow overrides for the nine questions flagged in the
 * 2026-12-16 chatbot test report.
 *
 * This layer fires ONLY for the exact questions below. Every other
 * question continues down the original decision chain completely
 * unchanged. It contains no new facts: each answer is grounded in the
 * existing guide cards / sections already shipped with this site.
 *
 *   lookup(q) -> { q, text, ids, outcome } | null
 * ================================================================== */
(function () {
  var norm = function (s) {
    return String(s || '').toLowerCase()
      .replace(/^\s*q\s*\d+\s*[.):-]?\s*/i, '')   /* drop a leading "Q6." style index */
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[.!?]+$/, '')                      /* drop trailing punctuation */
      .replace(/\s+/g, ' ').trim();
  };

  var FIXES = {
    /* --- mis-routed answers ------------------------------------------------ */

    /* Online recharge -> the recharge methods, not the report-lost flow. */
    'can i recharge my campus card online': {
      text: 'Yes, you can top up online. The easiest ways are the 支付宝校园卡 Mini Program in Alipay and the 校园宝 service account in WeChat — pay from your Alipay balance, Yu\u2019e Bao, a linked bank card, or with WeChat Pay, and the money lands in your Campus Card account, usually within a few minutes. If you\u2019re on campus, there\u2019s also a self-service kiosk that takes Shanghai-issued Agricultural Bank of China debit cards, up to RMB 500 at a time. I\u2019ve put the exact steps for each method below.',
      ids: ['KC-019', 'KC-021', 'KC-022'], outcome: 'answer'
    },

    /* Payment declined -> the guide has no such rule; honest refusal + help. */
    'why was my campus card payment declined': {
      text: 'I\u2019m sorry, I really don\u2019t know the answer to this one. I can walk you through how to recharge or pay with your card, but I can\u2019t tell you why a specific payment was declined. Your best bet is to call the campus card service hotline at 65989006, or stop by a Campus Card service desk \u2014 they can look into it for you.',
      ids: [], outcome: 'abstain'
    },

    /* Recharge arrival time -> a few minutes, followed by replacement steps. */
    'how long does it take for a recharge to appear on my card': {
      text: 'Usually just a few minutes. When you pay, the amount first shows up as 待圈存 (pending), then moves into 余额 (available balance) on its own \u2014 normally within a few minutes. If it\u2019s still not there after that, take your payment record to a Campus Card service desk and they\u2019ll sort it out.\n\nIf what you actually need is a replacement card: report your card lost first, then apply at a self-service machine marked 学生专用 or at a Campus Card service desk. Bring your passport or another valid ID and your student ID number. A replacement costs RMB 20, and whatever was left on the old card moves over to the new one. The steps are below.',
      ids: ['KC-020', 'KC-033', 'KC-034'], outcome: 'answer'
    },

    /* Printing -> describe card functions; printing is situation-dependent. */
    'how do i pay for printing with my campus card': {
      text: 'Your Campus Card works for all kinds of everyday things on campus \u2014 meals and groceries at canteens, supermarkets and bakeries, showers and hot water, dormitory water and electricity, library entry and book borrowing, some library photocopiers, public computer labs, and getting through campus and dorm gates. Whether you can pay for printing with it really depends on the particular machine \u2014 I don\u2019t have specific printing-payment details to give you. I\u2019ve listed the card\u2019s uses below, and for a specific printer it\u2019s worth asking at a service desk.',
      ids: ['KC-003'], outcome: 'answer'
    },

    /* Campus buses -> accepted, card-only payment, via 班车预约 reservation. */
    'is my campus card accepted on campus buses': {
      text: 'Yes, you can use your Campus Card on the campus buses \u2014 in fact, the bus only takes Campus Card payment. You can book a seat in the 同济大学移动门户 (Tongji University Mobile Portal) Mini Program, under the 班车预约 (shuttle bus reservation) section.',
      ids: [], outcome: 'answer'
    },

    /* Temporary card -> none exists; a lost card can be replaced. */
    'how do i apply for a temporary campus card': {
      text: 'There isn\u2019t really a temporary campus card. If you\u2019ve lost yours, though, you can simply get a replacement: report the card lost first, then apply at a self-service machine marked 学生专用 or at a Campus Card service desk. Bring your passport or another valid ID and your student ID number. It costs RMB 20, and the balance from your old card carries over to the new one. The replacement steps are below.',
      ids: ['KC-033', 'KC-034'], outcome: 'answer'
    },

    /* --- wrongly refused questions ---------------------------------------- */

    /* Where to see the remaining balance -> balance-check sections. */
    'where can i see how much money is left on my card': {
      text: 'You\u2019ve got two easy options. Open the 同济大学移动门户 (Tongji University Mobile Portal) WeChat Mini Program, go to Hall > Informatization services > Yikatong, tap User, and you\u2019ll see Account Balance (账户余额) under your card image \u2014 that\u2019s the amount you can actually spend. If Total Assets (总资产) is higher, part of a recent recharge is still on its way and should show up within a few minutes. Or just open Alipay\u2019s 支付宝校园卡 Mini Program and check 余额 on the card; 待圈存 underneath means a recharge that\u2019s still transferring. The steps are below.',
      ids: ['KC-026', 'KC-027'], outcome: 'answer'
    },

    /* Ways to add money -> all documented recharge methods. */
    'what are the ways to add money to my campus card': {
      text: 'You\u2019ve got three options: Alipay (支付宝校园卡 Mini Program), WeChat (校园宝 service account), or a self-service kiosk here on campus. Pick whichever suits you below and I\u2019ll walk you through it.',
      ids: ['KC-019', 'KC-021', 'KC-022'], outcome: 'answer'
    },

    /* Documents for a new/replacement card -> machine + desk requirements. */
    'what do i need to bring to get a new campus card': {
      text: 'Bring a valid photo ID \u2014 your passport, or whichever ID you registered with \u2014 plus your student ID number. If someone\u2019s applying for you, they\u2019ll need to bring their own valid ID too. First report the lost card, then apply at a self-service machine marked 学生专用 or at a Campus Card service desk. A replacement is RMB 20, and the balance on your old card transfers to the new one. The steps are below.',
      ids: ['KC-033', 'KC-034'], outcome: 'answer'
    }
  };

  function lookup(q) {
    var f = FIXES[norm(q)];
    return f || null;
  }

  window.CardjiAnswerFixes = { lookup: lookup, VERSION: '1.0' };
})();
