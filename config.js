'use strict';
/* Build-time configuration for CardJi.
 *
 * If you provide an AI key here, every visitor to this site can use the
 * model-powered semantic understanding (the chatbot reads the question's
 * MEANING instead of guessing from keywords).
 *
 * SECURITY WARNING: Anything in a static website's JavaScript is visible to
 * anyone who opens the site. A key placed here CAN be seen and copied by
 * visitors, and used on your account. Only put a key here if you accept that
 * risk. Safer alternative: leave this empty and let each student paste their
 * own key in the Settings panel (that key stays in their own browser only).
 */
window.CARDJI_CONFIG = {
  aiKey: '',                              // e.g. 'sk-xxxxxxxx'  (leave '' to disable)
  aiBase: 'https://agi.tongji.edu.cn/v1', // OpenAI-compatible endpoint
  aiModel: 'DeepSeek-V4.1-Flash'
};
