'use strict';

const webPush = require('web-push');
const { pool } = require('./db');
const officeRoles = ['director','manager','estimator','accountant','buyer'];
const subject = process.env.WEB_PUSH_CONTACT?.trim();
const knownHost = /^(fcm\.googleapis\.com|(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com|(?:[a-z0-9-]+\.)*notify\.windows\.com|(?:[a-z0-9-]+\.)*push\.apple\.com)$/i;
const keyPattern = /^[A-Za-z0-9_-]+$/;
let vapid;
let delivering=false;

async function initializePush(q) {
  if (!subject) return;
  const keys=webPush.generateVAPIDKeys();
  webPush.generateRequestDetails({
    endpoint:'https://fcm.googleapis.com/fcm/send/validate',
  },null,{vapidDetails:{subject,...keys}});
  await q("INSERT INTO app_meta(key,value) VALUES('web_push_keys',$1) ON CONFLICT DO NOTHING",[JSON.stringify(keys)]);
  const [record]=await q("SELECT value FROM app_meta WHERE key='web_push_keys'");
  vapid={subject,...JSON.parse(record.value)};
}

function isOffice(user) {
  return officeRoles.includes(user.role);
}

function publicKey(user) {
  return isOffice(user) ? vapid?.publicKey??null : null;
}

async function saveSubscription(q,user,data) {
  if (!publicKey(user)) return false;
  const endpoint=data?.endpoint;
  const keys=data?.keys;
  if (typeof endpoint!=='string'||endpoint.length>2048||!keys||typeof keys.p256dh!=='string'||
      !keyPattern.test(keys.p256dh)||keys.p256dh.length!==87||typeof keys.auth!=='string'||
      !keyPattern.test(keys.auth)||keys.auth.length!==22) return false;
  let url;
  try { url=new URL(endpoint); } catch { return false; }
  if (url.protocol!=='https:'||url.port||url.username||url.password||url.hash||!knownHost.test(url.hostname)) return false;
  await q(`INSERT INTO push_subscriptions(endpoint,user_id,auth_version,keys) VALUES($1,$2,$3,$4)
    ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,auth_version=excluded.auth_version,keys=excluded.keys`,
  [url.href,user.uid,user.rev??0,JSON.stringify({p256dh:keys.p256dh,auth:keys.auth})]);
  return true;
}

async function removeSubscription(q,user,endpoint) {
  if(typeof endpoint==='string')await q('DELETE FROM push_subscriptions WHERE endpoint=$1 AND user_id=$2',[endpoint,user.uid]);
}

async function queueSos(x) {
  if(!vapid)return;
  await x.q(`INSERT INTO push_deliveries(endpoint) SELECT s.endpoint FROM push_subscriptions s JOIN users u ON u.id=s.user_id
    WHERE u.active AND u.auth_version=s.auth_version AND u.role=ANY($1)`,[officeRoles]);
}

async function deliverPush() {
  if(!vapid||delivering)return;
  delivering=true;
  try {
    await pool.query(`DELETE FROM push_deliveries d WHERE expires_at<=now() OR NOT EXISTS
      (SELECT FROM push_subscriptions s JOIN users u ON u.id=s.user_id
       WHERE s.endpoint=d.endpoint AND u.active AND s.auth_version=u.auth_version AND u.role=ANY($1))`,[officeRoles]);
    const {rows}=await pool.query(`WITH pending AS (
      SELECT id FROM push_deliveries WHERE available_at<=now() AND expires_at>now() ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED
    ) UPDATE push_deliveries d SET available_at=now()+interval '45 seconds',attempts=attempts+1
      FROM pending p,push_subscriptions s WHERE d.id=p.id AND d.endpoint=s.endpoint
      RETURNING d.id,d.endpoint,d.attempts,s.keys`);
    await Promise.all(rows.map(async ({id,endpoint,attempts,keys})=>{
      try {
        await webPush.sendNotification({endpoint,keys},JSON.stringify({title:'SOS · РемКонтекст',body:'Откройте приложение, чтобы увидеть сигнал с объекта.'}),
          {vapidDetails:vapid,timeout:6000,TTL:120,urgency:'high'});
        await pool.query('DELETE FROM push_deliveries WHERE id=$1',[id]);
      } catch(error) {
        if([404,410].includes(error.statusCode))await pool.query('DELETE FROM push_subscriptions WHERE endpoint=$1',[endpoint]);
        else if(attempts>=4)await pool.query('DELETE FROM push_deliveries WHERE id=$1',[id]);
      }
    }));
  } finally { delivering=false; }
}

module.exports={initializePush,publicKey,saveSubscription,removeSubscription,queueSos,deliverPush};
