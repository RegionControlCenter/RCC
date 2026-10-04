'use strict';

const { timingSafeEqual } = require('node:crypto');

function equalSecret(actual, expected) {
  const left = Buffer.from(String(actual || ''));
  const right = Buffer.from(String(expected || ''));
  return left.length > 0 && left.length === right.length && timingSafeEqual(left, right);
}

function inboundMessage(update, chatId) {
  if (!Number.isSafeInteger(update?.update_id)) throw { code: 400, msg: 'invalid Telegram update' };
  const message = update.message;
  if (!message || String(message.chat?.id) !== String(chatId)) return null;
  if (!Number.isSafeInteger(message.message_id) || !Number.isSafeInteger(message.from?.id)) return null;
  const body = String(message.text || '').trim();
  if (!body || body.length > 4000) return null;
  return {
    direction: 'inbound',
    chat_id: String(chatId),
    sender_id: String(message.from.id),
    body,
    provider_event_id: String(update.update_id),
    provider_message_id: String(message.message_id),
    status: 'received',
  };
}

function replyText(value) {
  const body = String(value || '').trim();
  if (!body || body.length > 4000) throw { code: 400, msg: 'reply must be 1-4000 characters' };
  return body;
}

module.exports = { equalSecret, inboundMessage, replyText };
