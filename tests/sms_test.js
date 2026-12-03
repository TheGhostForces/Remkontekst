'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { sendSms } = require('../server/sms');

test('SMS.ru receives a POST and returns the accepted message ID', async () => {
  const phone = '79990000000';
  const text = 'Код подтверждения акта: 1234';
  const messageId = await sendSms(phone, text, async (url, options) => {
    assert.equal(url, 'https://sms.ru/sms/send');
    assert.equal(options.method, 'POST');
    assert.equal(options.body.get('to'), phone);
    assert.equal(options.body.get('msg'), text);
    assert.equal(options.body.get('json'), '1');
    return new Response(JSON.stringify({status_code:100,sms:{[phone]:{status_code:100,sms_id:'test-id'}}}));
  });
  assert.equal(messageId, 'test-id');
});

test('recipient rejection cannot unlock signing', async () => {
  const phone = '79990000000';
  await assert.rejects(sendSms(phone, 'Test', async () => new Response(JSON.stringify({
    status_code:100,sms:{[phone]:{status_code:207}},
  }))), /rejected/);
});
