'use strict';
const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');

const secret = process.env.SESSION_SECRET || randomBytes(32);
const demoMode = process.env.DEMO_SMS === '1';

function phoneForSms(raw) {
  const digits = String(raw || '').replace(/\D/g,'');
  if (digits.length === 10 && !String(raw).trim().startsWith('+')) return '7' + digits;
  if (digits.length === 11 && digits.startsWith('8') && !String(raw).trim().startsWith('+')) return '7' + digits.slice(1);
  return /^[1-9]\d{9,14}$/.test(digits) ? digits : null;
}

function codeDigest(nonce, draftHash, phone, code) {
  return createHmac('sha256', secret).update(JSON.stringify([nonce, draftHash, phone, code])).digest('hex');
}

function matchesCode(challenge, draftHash, phone, code) {
  const actual = Buffer.from(codeDigest(challenge.nonce, draftHash, phone, String(code || '').trim()), 'hex');
  return timingSafeEqual(actual, Buffer.from(challenge.code_digest, 'hex'));
}

async function sendSms(phone, message, transport = fetch) {
  const params = new URLSearchParams({api_id: process.env.SMS_RU_API_ID || '', to:phone, msg:message, json:'1'});
  if (process.env.SMS_RU_FROM) params.set('from', process.env.SMS_RU_FROM);
  const response = await transport('https://sms.ru/sms/send', {
    method:'POST', body:params, signal:AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('SMS gateway HTTP failure');
  const body = await response.json();
  const recipient = body.sms?.[phone];
  if (body.status_code !== 100 || recipient?.status_code !== 100 || !recipient.sms_id) throw new Error('SMS gateway rejected message');
  return recipient.sms_id;
}

module.exports = { demoMode, phoneForSms, codeDigest, matchesCode, sendSms };
