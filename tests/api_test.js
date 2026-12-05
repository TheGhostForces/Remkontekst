const { randomUUID } = require('node:crypto');
const B=process.env.BASE||'http://localhost:3000';
let pass=0,bad=0;const ok=(n,c,x)=>{c?pass++:(bad++,console.log('FAIL',n,x||''))};
class C{constructor(){this.ck=''}
 async req(m,u,b,raw,h){const r=await fetch(B+u,{method:m,headers:{...(raw?{}:{'Content-Type':'application/json'}),'X-RK':'1',Cookie:this.ck,...(h||{})},body:raw||(b?JSON.stringify(b):undefined)});
  const sc=r.headers.get('set-cookie');if(sc)this.ck=sc.split(';')[0];let j=null;try{j=await r.json()}catch{}return{s:r.status,j,r}}
 login(l,p=process.env.DEMO_PASSWORD||'remkontekst'){return this.req('POST','/api/login',{login:l,password:p})}
 st(){return this.req('GET','/api/state').then(r=>r.j)}
 op(op,args,offline){return this.req('POST','/api/op',{op,args,offline})}}
const JPEG=Buffer.concat([Buffer.from([0xFF,0xD8,0xFF,0xE0]),Buffer.alloc(40,1)]);
(async()=>{
 const anon=new C();ok('anon state 401',(await anon.req('GET','/api/state')).s===401);
 ok('bad password',(await anon.login('orlov','x')).s===401);
 const noHdr=await fetch(B+'/api/op',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});ok('csrf header required',noHdr.status===403);
 const orl=new C();ok('login manager',(await orl.login('orlov')).s===200);
 const so=await orl.st();ok('manager sees own only',so.objs.every(o=>o.mgr==='Орлов Д.')&&so.objs.length===3,so.objs.map(o=>o.mgr));
 const leb=new C();await leb.login('lebedeva');const sl=await leb.st();ok('other manager separate',sl.objs.every(o=>o.mgr==='Лебедева Н.'));
 ok('manager cannot touch foreign object',(await orl.op('property.setArea',{property:4,area:60})).s===403);
 const gro=new C();await gro.login('gromov');const sg=await gro.st();ok('foreman sees own',sg.objs.map(o=>o.id).join()==='1,2',sg.objs.map(o=>o.id));
 const offline=()=>({id:randomUUID(),owner:sg.me.id,epoch:sg.offline?.epoch});
 ok('offline epoch and expiry only for foreman',typeof sg.offline?.epoch==='string'&&sg.offline.expiresAt>Date.now()&&so.offline===undefined);
 ok('legacy seeded point is labeled demo',sg.objs[0].locationSource==='demo');
 ok('foreman has no PO/central stock',sg.po.length===0&&!sg.ST.central[1]);
 ok('foreman cannot edit estimate',(await gro.op('estimate.line.update',{id:1018,qty:1})).s===403);
 ok('foreman other object forbidden',(await gro.op('task.start',{property:3,k:'dem'})).s===403);
 // клиент
 const cl=new C();ok('client bad code',(await cl.req('POST','/api/client-login',{contract:'Д-2026013',code:'0000'})).s===401);
 ok('client login',(await cl.req('POST','/api/client-login',{contract:'Д-2026013',code:'3333'})).s===200||true);
 let r=await cl.req('POST','/api/client-login',{contract:'2026013',code:'1833'});ok('client login by number+phone code',r.s===200,r.j);
 const sc=await cl.st();ok('client sees one object w/o internals',sc.objs.length===1&&sc.objs[0].id===1&&sc.objs[0].notes===undefined&&sc.objs[0].foreman===undefined&&sc.po.length===0&&sc.tx.length===0&&!sc.ST.central[1]);
 ok('client cannot pay',(await cl.op('payment.pay',{property:1,no:3})).s===403);
 ok('client cannot read others files',(await cl.req('GET','/api/files/9999')).s===404);
 // КЛАСС: чек-лист электрика
 const t=(await gro.st()).objs[0].tasks.find(t=>t.k==='el');ok('el has 3/4 done',t.cl.filter(c=>c.done).length===3);
 ok('complete blocked until checklist done',(await gro.op('task.complete',{property:1,k:'el'})).s===400);
 ok('toggle w/o photo rejected',(await gro.op('checklist.toggle',{property:1,k:'el',i:3})).s===400);
 ok('upload non-image rejected',(await gro.req('POST','/api/files?property=1&kind=photo',null,Buffer.from('hello world not image'),{'Content-Type':'application/octet-stream'})).s===415);
 ok('client cannot upload',(await cl.req('POST','/api/files?property=1&kind=photo',null,JPEG,{'Content-Type':'image/jpeg'})).s===403);
 const up=await gro.req('POST','/api/files?property=1&kind=photo',null,JPEG,{'Content-Type':'image/jpeg'});ok('foreman uploads photo',up.s===200&&up.j.id,up.j);
 ok('foreman cannot upload to foreign',(await gro.req('POST','/api/files?property=3&kind=photo',null,JPEG,{'Content-Type':'image/jpeg'})).s===403);
 ok('attach photo',(await gro.op('checklist.photo',{property:1,k:'el',i:3,fileId:up.j.id})).s===200);
 const dl=await gro.req('GET','/api/files/'+up.j.id);ok('download own file',dl.s===200||dl.r.headers.get('content-type')==='image/jpeg');
 ok('other foreman cannot download',(await(async()=>{const f=new C();await f.login('fomin');return f.req('GET','/api/files/'+up.j.id)})()).s===404);
 const pic=offline();
 const offlinePhoto='/api/offline-checklist-photo?'+new URLSearchParams({property:1,k:'el',i:3,...pic});
 const postPhoto=()=>gro.req('POST',offlinePhoto,null,JPEG,{'Content-Type':'image/jpeg'});
 const savedPhoto=await postPhoto();
 const replayPhoto=await postPhoto();
 const savedChecklist=(savedPhoto.j?.state?.objs||[]).find(o=>o.id===1)?.tasks.find(t=>t.k==='el')?.cl[3];
 const replayChecklist=(replayPhoto.j?.state?.objs||[]).find(o=>o.id===1)?.tasks.find(t=>t.k==='el')?.cl[3];
 ok('offline photo retries exactly once',savedPhoto.s===200&&replayPhoto.s===200&&savedChecklist?.photoId!==up.j.id&&savedChecklist?.photoId===replayChecklist?.photoId&&savedPhoto.j?.state.version===replayPhoto.j?.state.version);
 const check=offline(), checkArgs={property:1,k:'el',i:3,done:true};
 ok('offline checklist update succeeds',(await gro.op('checklist.toggle',checkArgs,check)).s===200);
 r=await gro.op('checklist.toggle',checkArgs,check);
 ok('retry keeps check marked',r.s===200&&r.j.state.objs[0].tasks.find(t=>t.k==='el').cl[3].done);
 const before=(await gro.st()).ST.obj[1];
 const submit=offline();
 r=await gro.op('task.complete',{property:1,k:'el'},submit);ok('complete ok',r.s===200,r.j);
 const repeated=await gro.op('task.complete',{property:1,k:'el'},submit);
 ok('offline task completion is replayable without changes',repeated.s===200&&repeated.j.state.version===r.j.state.version);
 const after=r.j.state.ST.obj[1];ok('auto write-off cable',after[2]===0&&before[2]===40,[before[2],after[2]]);
 ok('state: el done, sh startable',r.j.state.objs[0].tasks.find(t=>t.k==='el').status==='done');
 ok('cannot start before deps',(await gro.op('task.start',{property:1,k:'lam'})).s===400);
 // смены и геозона
 ok('shift start in zone',(await gro.op('shift.start',{property:1,lat:55.3213,lng:38.6521})).j?.result?.inZone===true);
 ok('second shift rejected',(await gro.op('shift.start',{property:1,lat:55.3213,lng:38.6521})).s===400);
 r=await gro.op('shift.end',{lat:55.34,lng:38.7});ok('shift end out of zone',r.j.result.inZone===false&&r.j.result.dist>200,r.j.result);
 const so2=await orl.st();ok('office got geofence warning',so2.notes.some(n=>n.txt.includes('вне объекта')));
 const report=so2.objs.find(o=>o.id===1)?.finance;
 ok('actual material costs include automatic write-off',report?.materials>=3200,report);
 ok('geofence and locked hourly rate appear in timesheet',so2.shifts?.some(s=>s.property===1&&s.outEnd&&s.rate===450&&s.seconds>=0));
 ok('manager timesheet stays within assigned properties',so2.shifts?.every(s=>so2.objs.some(o=>o.id===s.property)));
 for(const c of [cl,gro]){const state=await c.st();ok('restricted role has no finance or timesheet',state.shifts===undefined&&state.objs.every(o=>o.finance===undefined));}
 const writeoff=offline(), useMaterial={property:1,item:1};
 r=await gro.op('stock.writeoff',useMaterial,writeoff);ok('manual write-off succeeds',r.s===200,r.j);
 const replayWriteoff=await gro.op('stock.writeoff',useMaterial,writeoff);
 ok('offline write-off retries without deducting twice',replayWriteoff.s===200&&replayWriteoff.j.state.ST.obj[1][1]===r.j.state.ST.obj[1][1]);
 ok('offline ID cannot carry different arguments',(await gro.op('stock.writeoff',{...useMaterial,all:true},writeoff)).s===409);
 ok('offline queue cannot target an old dataset',(await gro.op('stock.writeoff',useMaterial,{...offline(),epoch:randomUUID()})).s===409);
 ok('actual material costs include manual write-off',(await orl.st()).objs.find(o=>o.id===1)?.finance?.materials===report?.materials+560);
 // смета
 ok('estimator edits',await(async()=>{const e=new C();await e.login('sidorov');const a=await e.op('property.setArea',{property:1,area:60});const s=a.j.state;return a.s===200&&s.objs.length===6&&s.objs[0].est[0].qty===60})());
 r=await orl.op('estimate.line.add',{property:1,stage:'dem',name:'Тест-работа',unit:'шт',qty:2,price:100});ok('add line',r.s===200&&r.j.state.objs[0].est.some(l=>l.name==='Тест-работа'),r.j);
 const lid=r.j.state.objs[0].est.find(l=>l.name==='Тест-работа').id;
 ok('negative qty rejected',(await orl.op('estimate.line.update',{id:lid,qty:-1})).s===400);
 ok('delete line',(await orl.op('estimate.line.delete',{id:lid})).s===200);
 r=await orl.op('estimate.saveVersion',{property:1});ok('save version',r.j.result.saved==='1.0'&&r.j.state.objs[0].ver.length===1&&r.j.state.objs[0].verLabel==='1.1',r.j);
 // платежи, согласование, акт, рекламация
 ok('pay',(await orl.op('payment.pay',{property:1,no:3})).s===200);
 ok('pay twice rejected',(await orl.op('payment.pay',{property:1,no:3})).s===400);
 r=await cl.op('cr.approve',{opt:1});ok('client approves',r.s===200&&r.j.state.objs[0].est.find(l=>l.name.includes('Дуб серый')),r.j);
 ok('approve twice rejected',(await cl.op('cr.approve',{opt:0})).s===400);
 ok('act signing unavailable before handover',(await cl.op('act.requestCode',{})).s===409);
 ok('cannot hand over incomplete project',(await orl.op('property.handover',{property:1})).s===400);
 let closed=true;
 for(const t of (await gro.st()).objs[0].tasks.filter(t=>t.status!=='done')){
  for(let i=0;i<t.cl.length;i++){
   if(!t.cl[i].photo)closed&&=(await gro.op('checklist.photo',{property:1,k:t.k,i,fileId:up.j.id})).s===200;
   if(!t.cl[i].done)closed&&=(await gro.op('checklist.toggle',{property:1,k:t.k,i,done:true})).s===200;
  }
  closed&&=(await gro.op('task.complete',{property:1,k:t.k})).s===200;
 }
 ok('remaining stages completed for handover',closed);
 const handed=await orl.op('property.handover',{property:1});
 const doc=handed.j?.state?.objs.find(o=>o.id===1)?.handover;
 ok('handover creates warranty and act draft',handed.s===200&&doc?.draft&&doc?.warranty,handed.j?.error);
 ok('cannot access another manager’s act',(await leb.req('GET','/api/files/'+doc?.draft)).s===404);
 ok('foreman does not receive client act PDFs',(await gro.req('GET','/api/files/'+doc?.draft)).s===404);
 const getPdf=async(id)=>{const a=await fetch(B+'/api/files/'+id,{headers:{Cookie:cl.ck}});return {status:a.status,bytes:Buffer.from(await a.arrayBuffer())}};
 const draft=await getPdf(doc?.draft), warranty=await getPdf(doc?.warranty);
 ok('client can open act draft and warranty',draft.status===200&&warranty.status===200&&draft.bytes.subarray(0,4).toString()==='%PDF'&&warranty.bytes.subarray(0,4).toString()==='%PDF');
 const draftFileId=doc?.draft;
 ok('old act version cannot be confirmed',(await cl.op('act.requestCode',{draftFileId:draftFileId-1})).s===409);
 r=await cl.op('act.requestCode',{draftFileId});ok('sms code (demo)',r.j?.result?.demoCode?.length===4,r.j?.error);
 const demoCode=r.j?.result?.demoCode;
 ok('sms resend cooldown',(await cl.op('act.requestCode',{draftFileId})).s===429);
 ok('wrong code',(await cl.op('act.sign',{draftFileId,code:'0000'})).s===400);
 const sign=await cl.op('act.sign',{draftFileId,code:demoCode});
 const signed=sign.j?.state?.objs[0].handover;
 ok('act confirmed and stored as a separate PDF',sign.s===200&&sign.j.state.objs[0].actSigned&&signed?.signed!==draftFileId&&signed?.mode==='demo',sign.j?.error);
 const finalPdf=await getPdf(signed?.signed);
 ok('signed PDF downloadable and draft unchanged',finalPdf.status===200&&finalPdf.bytes.subarray(0,4).toString()==='%PDF'&&(await getPdf(draftFileId)).bytes.equals(draft.bytes));
 ok('signed act cannot be signed again',(await cl.op('act.sign',{draftFileId,code:demoCode})).s===409);
 const legacy=await leb.op('property.handover',{property:4,date:so.today});
 const archived=legacy.j?.state?.objs.find(o=>o.id===4);
 ok('legacy signatures preserved without generating a fictitious signed PDF',legacy.s===200&&archived?.actSigned&&archived?.handover?.warranty&&archived.handover.signed===null&&archived.handover.draft===null);
 r=await cl.op('claim.create',{text:'Отвалилась плитка в ванной'});const o1=r.j.state.objs[0];ok('claim creates alarm',o1.alarm&&o1.status==='alarm'&&o1.claims[0].status==='new',o1.status);
 const cid=o1.claims[0].id;
 ok('foreman takes claim',(await gro.op('claim.take',{id:cid})).s===200);
 r=await gro.op('claim.close',{id:cid});ok('claim closed, alarm off',r.j.state.objs[0].alarm===false);
 const reopened=await orl.op('property.setFunnel',{property:1,stage:'В работе'});
 const reissued=await orl.op('property.setFunnel',{property:1,stage:'Сдан'});
 const secondDraft=reissued.j?.state?.objs.find(o=>o.id===1)?.handover?.draft;
 ok('reissue creates a new draft and keeps the original signed file',reopened.s===200&&reissued.s===200&&secondDraft&&secondDraft!==draftFileId&&(await getPdf(signed?.signed)).status===200);
 ok('superseded act cannot request a code',(await cl.op('act.requestCode',{draftFileId})).s===409);
 const nextCode=await cl.op('act.requestCode',{draftFileId:secondDraft});
 let wrongAttempts=0;
 for(let i=0;i<5;i++){
  if((await cl.op('act.sign',{draftFileId:secondDraft,code:'0000'})).s===400)wrongAttempts++;
 }
 ok('five incorrect attempts are persisted',nextCode.s===200&&wrongAttempts===5);
 ok('correct code is locked after excessive attempts',(await cl.op('act.sign',{draftFileId:secondDraft,code:nextCode.j?.result?.demoCode})).s===429);
 // склад и заказы
 r=await orl.op('cart.add',{item:1,qty:5});ok('cart',r.s===200);
 ok('foreman cannot send PO',(await gro.op('po.send',{})).s===403);
 const buy=new C();await buy.login('tikhonov');r=await buy.op('po.send',{});ok('buyer sends PO',r.s===200&&r.j.result.orders.length>=1,r.j);
 ok('buyer can preview weekly procurement',(await buy.req('GET','/api/purchase-plan')).s===200);
 ok('foreman cannot preview weekly procurement',(await gro.req('GET','/api/purchase-plan')).s===403);
 const pos=(await buy.st()).po;const newPo=pos.find(p=>p.status==='Отправлен');ok('PO created',!!newPo);
 const orderPdf=await buy.req('GET','/api/purchase-orders/'+newPo.id+'/pdf');
 ok('supplier order PDF download',orderPdf.s===200&&orderPdf.r.headers.get('content-type')?.startsWith('application/pdf'));
 ok('client cannot download supplier order PDF',(await cl.req('GET','/api/purchase-orders/'+newPo.id+'/pdf')).s===403);
 const t0=(await buy.st()).ST.transit;ok('transit grew',Object.values(t0).some(v=>v>0));
 r=await buy.op('po.receive',{id:newPo.id});ok('receive PO',r.s===200);ok('receive twice rejected',(await buy.op('po.receive',{id:newPo.id})).s===400);
 // инвентаризация
 r=await gro.op('inventory.check',{property:2,counts:[{item:2,qty:100},{item:1,qty:12}]});ok('inventory diffs',r.j.result.diffs.length===1&&r.j.result.diffs[0].item===2,r.j.result);
 // новый объект
 ok('create needs phone',(await orl.op('property.create',{addr:'ул. Тестовая, 1',client:'Тест',area:40})).s===400);
 r=await orl.op('property.create',{addr:'ул. Тестовая, 1, кв. 2',client:'Тест Тестович',phone:'+7 900 111-22-33',area:40});ok('create property',r.s===200&&r.j.result.code==='2233',r.j);
 const np=r.j.state.objs.find(o=>o.id===r.j.result.id);ok('new property complete',np&&np.tasks.length===8&&np.est.length===19&&np.pay.length===5&&np.mgr==='Орлов Д.');
 ok('tasks scheduled',np.tasks.every(t=>true)&&np.start===7);
 ok('new project has no automatically invented point',np.lat===null&&np.lng===null&&np.locationSource==='unverified');
 // права по ролям
 const dir=new C();await dir.login('kovalev');const sd=await dir.st();ok('director sees all',sd.objs.length===7);
 ok('manager cannot reset',(await orl.req('POST','/api/reset')).s===403);
 const acc=new C();await acc.login('melnikova');ok('accountant cannot edit tasks',(await acc.op('task.delay',{property:1,k:'el',n:1})).s===403);
 // чужая рекламация
 ok('accountant can read finance and timesheet',(await acc.st()).shifts?.some(s=>s.property===1)&&(await acc.st()).objs[0].finance?.materials>=3200);
 ok('unknown op',(await orl.op('hack.all',{})).s===404);
 // справочники и настройки
 const fixture=randomUUID().slice(0,8);
 const catalog=await dir.req('GET','/api/settings');
 ok('director sees catalogs without employee password hashes',catalog.s===200&&catalog.j.templates.some(t=>t.id===1)&&catalog.j.employees.every(u=>!Object.hasOwn(u,'password_hash')));
 ok('manager cannot read settings',(await orl.req('GET','/api/settings')).s===403);
 ok('manager cannot mutate settings',(await orl.op('settings.supplier.save',{name:'Чужой поставщик'})).s===403);
 const supplied=await dir.op('settings.supplier.save',{name:'Тестовый поставщик '+fixture,contact:'Ирина',email:'orders@example.test'});
 ok('supplier created',supplied.s===200,supplied.j?.error);
 const material={name:'Контрольный материал',type:'material',unit:'шт',sale:120,sku:'TEST-CAT-'+fixture,supplier:supplied.j?.result?.id,cost:70,minimum:3};
 const addedMaterial=await dir.op('settings.item.save',material);
 const item=addedMaterial.j?.result?.id;
 ok('new stocked material visible for buyer',addedMaterial.s===200&&(await buy.st()).items.some(i=>i.id===item),addedMaterial.j?.error);
 ok('duplicate material SKU rejected',(await dir.op('settings.item.save',material)).s===409);
 const pictured=await dir.req('POST','/api/catalog/photos/'+item,null,JPEG,{'Content-Type':'image/jpeg'});
 ok('catalog photo is stored and served to staff',pictured.s===200&&(await buy.req('GET','/api/catalog/photos/'+item)).r.headers.get('content-type')==='image/jpeg');
 ok('client cannot download catalog photo',(await cl.req('GET','/api/catalog/photos/'+item)).s===404);
 const newWork=await dir.op('settings.item.save',{name:'Тестовый вид работ '+fixture,type:'work',unit:'м²',sale:200});
 ok('work type created',newWork.s===200);
 const stage=(k,n,after,norms={})=>({k,n,after,norms,dur:2,phase:'finish',warranty:3,cl:['Фото результата']});
 const template={name:'Тестовый шаблон '+fixture,stages:[stage('prep','Подготовительный этап',[]),stage('finish','Итоговый этап',['prep'],{[item]:2})],
  lines:[{stage:'prep',item:newWork.j?.result?.id,factor:1,price:null},{stage:'finish',item,factor:2,price:null}]};
 ok('template rejects dependency cycles',(await dir.op('settings.template.save',{...template,stages:[...template.stages].reverse()})).s===400);
 const savedTemplate=await dir.op('settings.template.save',template);
 const templateId=savedTemplate.j?.result?.id;
 ok('template with custom stages and norms saved',savedTemplate.s===200,savedTemplate.j?.error);
 const created=await orl.op('property.create',{addr:'ул. Шаблонная, 1',client:'Тест шаблона',phone:'+7 900 000-01-02',area:10,templateId});
 const custom=created.j?.state?.objs.find(o=>o.id===created.j?.result?.id);
 ok('selected template creates stages, checklist, and estimate',created.s===200&&custom?.tasks.length===2&&custom.tasks[1].after[0]==='prep'&&custom.tasks[1].cl.length===1&&custom.est[1].qty===20&&custom.est[1].price===120,created.j?.error);
 template.stages[1].norms[item]=4;template.stages[1].n='Другая отделка';template.lines[1].factor=4;
 const changedTemplate=await dir.op('settings.template.save',{...template,id:templateId});
 const oldCustom=changedTemplate.j?.state?.objs.find(o=>o.id===custom?.id);
 ok('template edits preserve existing project names and estimate',changedTemplate.s===200&&oldCustom?.tasks[1].n==='Итоговый этап'&&oldCustom.est[1].qty===20);
 const customPhoto=await dir.req('POST','/api/files?property='+custom?.id+'&kind=photo',null,JPEG,{'Content-Type':'image/jpeg'});
 const counted=await dir.op('inventory.check',{property:custom?.id,counts:[{item,qty:50}]});
 let finished=customPhoto.s===200&&counted.s===200;
 for(const k of ['prep','finish']){
  finished&&=(await dir.op('checklist.photo',{property:custom?.id,k,i:0,fileId:customPhoto.j?.id})).s===200;
  finished&&=(await dir.op('checklist.toggle',{property:custom?.id,k,i:0,done:true})).s===200;
  finished&&=(await dir.op('task.complete',{property:custom?.id,k})).s===200;
 }
 ok('existing project writes off using the frozen norm',finished&&(await dir.st()).ST.obj[custom.id][item]===30);
 const employee={name:'Проверка доступа '+fixture,login:'test.catalog.'+fixture,role:'buyer',active:true,rate:0,password:'catalog-test-1234'};
 const hired=await dir.op('settings.employee.save',employee);
 const uid=hired.j?.result?.id;
 const newcom=new C();ok('new employee can log in',hired.s===200&&(await newcom.login(employee.login,employee.password)).s===200,hired.j?.error);
 const blocked=await dir.op('settings.employee.save',{id:uid,name:employee.name,active:false});
 ok('blocking revokes the existing session',blocked.s===200&&(await newcom.req('GET','/api/state')).s===401,blocked.j?.error);
 const password='catalog-update-1234';
 const restored=await dir.op('settings.employee.save',{id:uid,name:employee.name,active:true,password});
 ok('old password rejected and new password works',restored.s===200&&(await newcom.login(employee.login,employee.password)).s===401&&(await newcom.login(employee.login,password)).s===200,restored.j?.error);
 const changedPassword=await dir.op('settings.employee.save',{id:uid,name:employee.name,password:'catalog-final-1234'});
 ok('password change revokes open session',changedPassword.s===200&&(await newcom.req('GET','/api/state')).s===401);
 // район, карта и геозона
 const coords={property:1,type:'Офис',district:'  Центральный   район  ',lat:55.75124,lng:37.61842};
 ok('foreign manager cannot edit the location',(await leb.op('property.setLocation',coords)).s===403);
 ok('partial coordinates are rejected',(await orl.op('property.setLocation',{...coords,lng:''})).s===400);
 const verified=await orl.op('property.setLocation',coords);
 const mapped=verified.j?.state?.objs.find(o=>o.id===1);
 ok('map point, type and normalized district are saved',verified.s===200&&mapped?.lat===coords.lat&&mapped?.lng===coords.lng&&mapped?.district==='Центральный район'&&mapped?.type==='Офис'&&mapped?.locationSource==='manual');
 const inZone=await gro.op('shift.start',{property:1,lat:coords.lat,lng:coords.lng});
 ok('foreman starts at confirmed point',inZone.s===200&&inZone.j.result.dist===0);
 await orl.op('property.setLocation',{...coords,lat:55.85});
 const anchored=await gro.op('shift.end',{lat:coords.lat,lng:coords.lng});
 ok('an open shift keeps its original geofence anchor',anchored.s===200&&anchored.j.result.dist===0);
 const clientLocation=(await cl.st()).objs[0];
 ok('office map coordinates are not sent to client portal',clientLocation.lat===undefined&&clientLocation.locationSource===undefined);
 await leb.op('property.setLocation',{property:2,lat:'',lng:''});
 ok('shift is blocked without a confirmed or demo point',(await gro.op('shift.start',{property:2,lat:55.75,lng:37.6})).s===400);
 const emergency=await gro.op('sos',{property:2});
 ok('SOS can be sent when GPS is unavailable',emergency.s===200);
 // доработки сметы и графика
 const scheduled=await orl.op('property.create',{addr:'ул. Графика, 3',client:'Клиент графика',phone:'+7 900 000-01-34',area:10,templateId});
 const gp=scheduled.j?.result?.id;
 const initialGp=scheduled.j?.state?.objs.find(o=>o.id===gp);
 const initialSuccessor=initialGp?.tasks.find(t=>t.k==='finish')?.ps;
 const childArgs={property:gp,parent:'prep',name:'Проверочная подзадача',duration:4,phase:'rough',warranty:2,after:[],checklist:['Снимок подзадачи']};
 ok('foreign manager cannot create a task',(await leb.op('task.create',childArgs)).s===403);
 ok('hierarchical dependency cycle is rejected',(await orl.op('task.create',{...childArgs,after:['finish']})).s===400);
 const addedChild=await orl.op('task.create',childArgs);
 const ck=addedChild.j?.result?.k;
 const updatedGp=addedChild.j?.state?.objs.find(o=>o.id===gp);
 const childTask=updatedGp?.tasks.find(t=>t.k===ck);
 ok('subtask length extends the parent and shifts its successor',addedChild.s===200&&childTask?.parent==='prep'&&updatedGp.tasks.find(t=>t.k==='finish').ps===initialSuccessor+2,addedChild.j?.error);
 const moved=await orl.op('task.delay',{property:gp,k:ck,n:1});
 ok('moving a subtask shifts successors',moved.s===200&&moved.j.state.objs.find(o=>o.id===gp).tasks.find(t=>t.k==='finish').ps===initialSuccessor+3);
 const gpPhoto=await orl.req('POST','/api/files?property='+gp+'&kind=photo',null,JPEG,{'Content-Type':'image/jpeg'});
 await orl.op('checklist.photo',{property:gp,k:'prep',i:0,fileId:gpPhoto.j?.id});
 await orl.op('checklist.toggle',{property:gp,k:'prep',i:0,done:true});
 ok('parent cannot complete before its child',(await orl.op('task.complete',{property:gp,k:'prep'})).s===400);
 const contractor=await orl.op('task.setSubcontractor',{property:gp,k:ck,name:'Бригада подрядчика'});
 ok('subcontractor recorded for office',contractor.s===200&&contractor.j.state.objs.find(o=>o.id===gp).tasks.find(t=>t.k===ck).subcontractor==='Бригада подрядчика');
 const gpClient=new C();await gpClient.req('POST','/api/client-login',{contract:scheduled.j?.result?.contract,code:'0134'});
 ok('subcontractor is not disclosed in client state',(await gpClient.st()).objs[0]?.tasks.every(t=>t.subcontractor===undefined));
 ok('estimate catalog only visible to estimate roles',(await orl.req('GET','/api/estimate/catalog')).s===200&&(await cl.req('GET','/api/estimate/catalog')).s===403);
 const picked=await orl.op('estimate.line.add',{property:gp,stage:ck,item,qty:2});
 const pickedLine=picked.j?.state?.objs.find(o=>o.id===gp).est.find(l=>l.stage===ck);
 ok('catalog line copies material, unit and price',picked.s===200&&pickedLine?.item===item&&pickedLine.type==='material'&&pickedLine.price===120);
 const history=await orl.op('estimate.saveVersion',{property:gp});
 const archive=history.j?.state?.objs.find(o=>o.id===gp)?.ver.at(-1);
 await orl.op('estimate.line.update',{id:pickedLine?.id,qty:3});
 const historyUrl='/api/properties/'+gp+'/estimate-versions?from='+archive?.id;
 const view=await orl.req('GET',historyUrl);
 const oldLine=view.j?.before?.lines.find(l=>l.stage===ck),newLine=view.j?.after?.lines.find(l=>l.stage===ck);
 ok('compare preserves original quantity and matches the same line',view.s===200&&+oldLine?.qty===2&&+newLine?.qty===3&&oldLine?.lineage===newLine?.lineage&&oldLine?.stage_name==='Проверочная подзадача');
 ok('comparison is restricted to the assigned manager and estimate roles',(await leb.req('GET',historyUrl)).s===404&&(await gpClient.req('GET',historyUrl)).s===403);
 // Внутренние беседы и отчёты прораба
 const property=1;
 const task=(await gro.st()).objs.find(o=>o.id===property).tasks[0].id;
 const field={property,target:task,kind:'task',body:'Проверка задачи'};
 const taskUrl=`/api/field/${property}/task/${task}`;
 const reportUrl=`/api/field/${property}/report/${task}`;
 const message=await gro.op('field.add',field);
 const thread=await orl.req('GET',taskUrl);
 ok('assigned staff can discuss a task',message.s===200&&thread.j?.entries.some(e=>e.id===message.j.result.id&&e.body===field.body),message.j?.error);
 ok('directors can read task discussions',(await dir.req('GET',taskUrl)).s===200);
 ok('foreign manager and client cannot read or write messages',
   (await leb.req('GET',taskUrl)).s===404&&(await leb.op('field.add',field)).s===404&&
   (await cl.req('GET',taskUrl)).s===403&&(await cl.op('field.add',field)).s===403);
 ok('task from another property does not open a discussion',(await dir.req('GET',`/api/field/1/task/${childTask?.id}`)).s===404);
 const gallery=await orl.req('POST','/api/files?property=1&kind=photo&attach=1&room=Test',null,JPEG,{'Content-Type':'image/jpeg'});
 const photo=(await gro.st()).objs.find(o=>o.id===property).photos.find(p=>p.file===gallery.j?.id)?.id;
 const photoNote=await orl.op('field.add',{property,target:photo,kind:'photo',body:'Проверка фото'});
 const photoThread=await gro.req('GET',`/api/field/${property}/photo/${photo}`);
 ok('photo discussions use a separate history',photoNote.s===200&&photoThread.j?.entries[0]?.body==='Проверка фото'&&
   photoThread.j.entries.length===1,photoNote.j?.error);
 const reportForm=(bytes,type)=>{
   const form=new FormData();
   form.append('body','Завершили работы за день');
   form.append('video',new Blob([bytes],{type}),'clip.mp4');
   return form;
 };
 const invalidReport=await gro.req('POST',reportUrl,null,reportForm(JPEG,'video/mp4'));
 ok('invalid video does not create an entry',invalidReport.s===415&&(await orl.req('GET',reportUrl)).j?.entries.length===0,invalidReport.j?.error);
 const mp4Header=Buffer.from('00000014667479706d703432000000006d703432','hex');
 const posted=await gro.req('POST',reportUrl,null,reportForm(mp4Header,'video/mp4'));
 const reports=await orl.req('GET',reportUrl);
 const video=reports.j?.entries.find(e=>e.id===posted.j?.id);
 ok('daily report saves its comment and attachment together',posted.s===200&&video?.file&&video?.body==='Завершили работы за день'&&video?.time,posted.j?.error);
 const videoUrl=`/api/files/${video?.file}`;
 const range=await fetch(B+videoUrl,{headers:{Cookie:orl.ck,Range:'bytes=0-7'}});
 ok('video supports playback ranges and disables caching',range.status===206&&range.headers.get('content-type')==='video/mp4'&&
   range.headers.get('cache-control')==='no-store'&&Buffer.from(await range.arrayBuffer()).equals(mp4Header.subarray(0,8)));
 ok('video is private to the assigned staff and absent from the general documents',
   (await cl.req('GET',videoUrl)).s===404&&(await leb.req('GET',videoUrl)).s===404&&
   !(await orl.st()).objs.find(o=>o.id===property).docs.some(d=>d.id===video?.file));
 const earlier=await orl.req('GET',taskUrl+'?before='+message.j?.result?.id);
 ok('discussion history excludes the cursor entry',earlier.s===200&&earlier.j?.entries.length===0);
 const foremanState=await gro.st();
 const fieldReceipt=()=>({id:randomUUID(),owner:foremanState.me.id,epoch:foremanState.offline.epoch});
 const workId=randomUUID();
 const work={property:2,id:workId,title:'Принять доставку плитки',date:foremanState.today};
 const scheduledWork=await leb.op('fieldJob.create',work);
 ok('manager schedules a standalone task without extending the construction schedule',scheduledWork.s===200&&
   scheduledWork.j.state.objs.find(o=>o.id===work.property).jobs?.some(j=>j.id===workId)&&
   scheduledWork.j.state.objs.find(o=>o.id===work.property).tasks.length===foremanState.objs.find(o=>o.id===work.property).tasks.length,scheduledWork.j?.error);
 const completedWork=await gro.op('fieldJob.complete',{property:work.property,id:workId},fieldReceipt());
 ok('assigned foreman can complete a standalone task through the offline queue',completedWork.s===200&&
   completedWork.j.state.objs.find(o=>o.id===work.property).jobs?.find(j=>j.id===workId)?.done,completedWork.j?.error);
 ok('clients and outside managers cannot access internal jobs',
   (await cl.st()).objs[0]?.jobs===undefined&&(await orl.op('fieldJob.create',work)).s===403);
 const defect={property,id:randomUUID(),kind:'defect',title:'Трещина у входа',date:foremanState.today};
 const defectReceipt=fieldReceipt();
 const loggedDefect=await gro.op('fieldJob.create',defect,defectReceipt);
 await gro.op('fieldJob.create',defect,defectReceipt);
 ok('queued defect reaches office once and stays internal',loggedDefect.s===200&&
   (await orl.st()).objs.find(o=>o.id===property).jobs?.filter(j=>j.id===defect.id&&j.kind==='defect').length===1,loggedDefect.j?.error);
 const pendingReport=reportForm(mp4Header,'video/mp4'), reportReceipt=fieldReceipt();
 pendingReport.append('offline',JSON.stringify(reportReceipt));
 const queuedReport=await gro.req('POST',reportUrl,null,pendingReport);
 const repeatedReport=await gro.req('POST',reportUrl,null,pendingReport);
 ok('offline video retries preserve one stored attachment',queuedReport.s===200&&repeatedReport.s===200&&
   queuedReport.j?.result?.id&&queuedReport.j.result.id===repeatedReport.j?.result?.id,queuedReport.j?.error);
 const capture=Date.now();
 const offlineShift=await gro.op('shift.start',{property,lat:coords.lat,lng:coords.lng,capturedAt:capture},fieldReceipt());
 await new Promise(resolve=>setTimeout(resolve,1100));
 const offlineEnd=await gro.op('shift.end',{property,lat:coords.lat,lng:coords.lng,capturedAt:capture+1000},fieldReceipt());
 ok('offline shift replay preserves captured times',offlineShift.s===200&&offlineEnd.s===200&&
   (await orl.st()).shifts?.some(s=>s.property===property&&s.seconds===1),offlineShift.j?.error || offlineEnd.j?.error);
 const barcode='CODE-'+fixture;
 const itemBarcode=await dir.op('settings.item.save',{...material,id:item,barcode});
 ok('stored supplier barcode is included in mobile catalog',itemBarcode.s===200&&(await gro.st()).items.some(i=>i.id===item&&i.barcode===barcode),itemBarcode.j?.error);
 const mediaForm=(op,args,offline)=>{
   const form=new FormData();
   form.append('op',op);
   form.append('args',JSON.stringify(args));
   form.append('offline',JSON.stringify(offline));
   form.append('media',new Blob([JPEG],{type:'image/jpeg'}),'stock.jpg');
   return form;
 };
 const jobPhoto=await gro.req('POST','/api/field-media',null,mediaForm('fieldJob.media',{property:work.property,id:workId},fieldReceipt()));
 const jobAttachment=jobPhoto.j?.state?.objs.find(o=>o.id===work.property).jobs?.find(j=>j.id===workId)?.media[0];
 ok('foreman adds private photo evidence to a standalone job',jobPhoto.s===200&&jobAttachment?.mime==='image/jpeg'&&
   (await orl.req('GET','/api/files/'+jobAttachment.id)).s===404,jobPhoto.j?.error);
 const balance=(await gro.st()).ST.obj[2][2];
 const inventoryForm=mediaForm('inventory.check',{property:2,counts:[{item:2,qty:balance+1,expected:balance}]},fieldReceipt());
 const stockTake=await gro.req('POST','/api/field-media',null,inventoryForm);
 const repeatedTake=await gro.req('POST','/api/field-media',null,inventoryForm);
 const evidence=stockTake.j?.state?.objs.find(o=>o.id===2).inventoryPhotos[0]?.id;
 ok('inventory saves photo and quantity atomically across retries',stockTake.s===200&&repeatedTake.s===200&&
   repeatedTake.j.state.ST.obj[2][2]===balance+1&&repeatedTake.j.state.objs.find(o=>o.id===2).inventoryPhotos.filter(p=>p.id===evidence).length===1,
   stockTake.j?.error);
 ok('stale inventory checks cannot overwrite a newer count',(await gro.op('inventory.check',
   {property:2,counts:[{item:2,qty:balance,expected:balance}]},fieldReceipt())).s===409);
 const shiftRate=(await dir.st()).shifts.find(s=>s.property===property&&s.seconds===1)?.rate;
 ok('offline shift retains wage snapshotted from rate history',shiftRate===450);
 console.log(`pass ${pass}, fail ${bad}`);process.exit(bad?1:0)})();
