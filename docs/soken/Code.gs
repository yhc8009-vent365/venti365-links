/**
 * 소켄(SOKEN) 예약·배차 백엔드 — Google Apps Script
 * 시트: 예약 / 기사 / 정산
 * 배포: 웹앱(모든 사용자) → URL을 앱의 API_BASE 에 넣는다.
 */
const SS_ID = ''; // 비우면 이 스크립트에 바인딩된 스프레드시트 사용
const SHEET_BOOK = '예약';
const SHEET_DRV  = '기사';
const SHEET_SET  = '정산';
const SHEET_INQ  = '문의';
const NOTIFY_EMAIL = 'yhc8009@gmail.com';   // 문의 알림 받을 메일

const HEAD_BOOK = ['id','접수일시','보호자','연락처','어르신','구간','지역','출발','도착','날짜','시간','시간수','운임','수수료','예약금','동행범위','이동상태','메모','기사','상태','수정일시'];
const HEAD_DRV  = ['이름','연락처','차량','차량번호','권역','가입일','상태'];
const DAILY_LIMIT = 2;
const HEAD_SET  = ['월','예약건수','운임합계','수수료합계','기사회원권','기관이용료','총수익','비고'];
const HEAD_INQ  = ['일시','성함','연락처','내용','상태'];

function ss_(){
  // 1) 코드에 ID를 적었으면 그 문서
  if (SS_ID) return SpreadsheetApp.openById(SS_ID);
  // 2) 스크립트 속성에 저장된 ID
  const props = PropertiesService.getScriptProperties();
  const saved = props.getProperty('SS_ID');
  if (saved) { try { return SpreadsheetApp.openById(saved); } catch (e) {} }
  // 3) 없으면 새로 만들고 ID를 저장 (독립 스크립트에서도 동작)
  const ss = SpreadsheetApp.create('소켄 운영장부');
  props.setProperty('SS_ID', ss.getId());
  try {
    DriveApp.getFileById(ss.getId()).moveTo(DriveApp.getFolderById(DriveApp.getRootFolder().getId()));
  } catch (e) {}
  return ss;
}

function setupOnce(){
  // 최초 1회 실행: 시트 3개와 헤더 생성 + ID 반환
  const ss = ss_();
  sheet_(SHEET_BOOK, HEAD_BOOK);
  sheet_(SHEET_DRV, HEAD_DRV);
  sheet_(SHEET_SET, HEAD_SET);
  return { ok:true, spreadsheetId: ss.getId(), url: ss.getUrl() };
}

function sheet_(name, head){
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh){ sh = ss.insertSheet(name); sh.appendRow(head); sh.setFrozenRows(1); }
  if (sh.getLastRow() === 0) sh.appendRow(head);
  return sh;
}

function doGet(e){
  const action = (e && e.parameter && e.parameter.action) || 'list';
  try {
    if (action === 'list') return json_({ ok:true, bookings: readAll_(SHEET_BOOK, HEAD_BOOK), drivers: readAll_(SHEET_DRV, HEAD_DRV), inquiries: readAll_(SHEET_INQ, HEAD_INQ) });
    if (action === 'stats') return json_({ ok:true, stats: stats_() });
    return json_({ ok:false, error:'unknown action' });
  } catch (err) { return json_({ ok:false, error:String(err) }); }
}

function doPost(e){
  let body = {};
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok:false, error:'bad json' }); }
  const action = body.action, p = body.payload || {};
  try {
    if (action === 'createBooking') return json_(createBooking_(p));
    if (action === 'registerDriver') return json_(registerDriver_(p));
    if (action === 'approveDriver') return json_(approveDriver_(p));
    if (action === 'inquiry') return json_(inquiry_(p));
    if (action === 'acceptJob') return json_(acceptJob_(p));
    if (action === 'updateStatus') return json_(updateStatus_(p));
    if (action === 'cancelBooking') return json_(updateStatus_({ id:p.id, status:'취소' }));
    return json_({ ok:false, error:'unknown action' });
  } catch (err) { return json_({ ok:false, error:String(err) }); }
}

function createBooking_(p){
  const sh = sheet_(SHEET_BOOK, HEAD_BOOK);
  const id = 'B' + Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyMMddHHmmss') + Math.floor(Math.random()*90+10);
  const row = [id, now_(), p.guardian||'', p.phone||'', p.elder||'', p.area||'', p.region||'', p.from||'', p.to||'',
               p.date||'', p.time||'', p.hours||'', p.fare||0, p.fee||0, p.fee||0,
               p.assist||'', (p.needs||[]).join('/'), p.memo||'', '', '접수', now_()];
  sh.appendRow(row);
  const r = sh.getLastRow();
  sh.getRange(r, 10, 1, 2).setNumberFormat('@');   // 날짜·시간은 글자로 고정
  sh.getRange(r, 10).setValue(String(p.date||''));
  sh.getRange(r, 11).setValue(String(p.time||''));
  return { ok:true, id:id };
}

function ensureDrvHeader_(sh){
  const head = sh.getRange(1,1,1,Math.max(sh.getLastColumn(),1)).getValues()[0].map(String);
  if (head.indexOf('차량번호') === -1){
    sh.insertColumnAfter(3);
    sh.getRange(1,4).setValue('차량번호');
  }
}

function registerDriver_(p){
  const sh = sheet_(SHEET_DRV, HEAD_DRV);
  ensureDrvHeader_(sh);
  const phone = String(p.phone||'').replace(/\D/g,'');
  const data = sh.getDataRange().getValues();
  for (let i=1;i<data.length;i++){
    if (String(data[i][1]).replace(/\D/g,'') === phone){
      sh.getRange(i+1, 4).setValue(p.carNo||'');
      return { ok:true, id:i, dup:true };
    }
  }
  sh.appendRow([p.name||'', p.phone||'', p.car||'', p.carNo||'', p.zone||'', now_(), '승인대기']);
  return { ok:true };
}

function drvStatusCol_(sh){
  const head = sh.getRange(1,1,1,Math.max(sh.getLastColumn(),1)).getValues()[0].map(String);
  const i = head.indexOf('상태');
  return i >= 0 ? i+1 : 7;
}

function driverStatus_(name){
  const sh = sheet_(SHEET_DRV, HEAD_DRV);
  ensureDrvHeader_(sh);
  const col = drvStatusCol_(sh);
  const data = sh.getDataRange().getValues();
  for (let i=1;i<data.length;i++){
    if (String(data[i][0]||'') === String(name||'')) return String(data[i][col-1]||'');
  }
  return '';
}

function inquiry_(p){
  const sh = sheet_(SHEET_INQ, HEAD_INQ);
  const name = String(p.name||''), phone = String(p.phone||''), msg = String(p.msg||'');
  sh.appendRow([now_(), "'"+name, "'"+phone, msg, '신규']);
  try {
    MailApp.sendEmail({
      to: NOTIFY_EMAIL,
      subject: '[소켄] 새 문의 — ' + name + ' ' + phone,
      body: '일시: ' + now_() + '\n성함: ' + name + '\n연락처: ' + phone + '\n\n' + msg
    });
  } catch (e) {}
  return { ok:true };
}

function approveDriver_(p){
  const sh = sheet_(SHEET_DRV, HEAD_DRV);
  ensureDrvHeader_(sh);
  const col = drvStatusCol_(sh);
  const phone = String(p.phone||'').replace(/\D/g,'');
  const name = String(p.name||'');
  const data = sh.getDataRange().getValues();
  for (let i=1;i<data.length;i++){
    const samePhone = phone && String(data[i][1]||'').replace(/\D/g,'') === phone;
    const sameName = name && String(data[i][0]||'') === name;
    if (samePhone || sameName){
      sh.getRange(i+1, col).setValue(p.status||'승인');
      return { ok:true, name:String(data[i][0]||'') };
    }
  }
  return { ok:false, error:'기사를 찾을 수 없습니다' };
}

function acceptJob_(p){
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { ok:false, error:'잠시 후 다시 시도해 주세요' };
  try {
    const dstat = driverStatus_(p.driver);
    if (dstat && dstat !== '승인') {
      return { ok:false, error:'관리자 승인 후 배차할 수 있습니다 (현재: '+dstat+')' };
    }
    const sh = sheet_(SHEET_BOOK, HEAD_BOOK);
    const data = sh.getDataRange().getValues();
    for (let i=1;i<data.length;i++){
      if (data[i][0] === p.id){
        const st = String(data[i][19]||'');
        if (st === '완료' || st === '취소') return { ok:false, error:'이미 종료된 예약' };
        if (st === '배차' && String(data[i][18]||'') !== String(p.driver||'')) {
          return { ok:false, error:'이미 다른 기사가 수락했습니다' };
        }
        const dayKey = String(data[i][9]||'');
        let used = 0;
        for (let k=1;k<data.length;k++){
          const stk = String(data[k][19]||'');
          if (String(data[k][18]||'') === String(p.driver||'') && String(data[k][9]||'') === dayKey
              && (stk === '배차' || stk === '완료') && String(data[k][0]) !== String(p.id)) used++;
        }
        if (used >= DAILY_LIMIT) return { ok:false, error:'해당 날짜는 '+DAILY_LIMIT+'건까지만 배차할 수 있습니다' };
        sh.getRange(i+1, 19).setValue(p.driver||'');
        sh.getRange(i+1, 20).setValue('배차');
        sh.getRange(i+1, 21).setValue(now_());
        return { ok:true, remaining: Math.max(0, DAILY_LIMIT - (used+1)) };
      }
    }
    return { ok:false, error:'not found' };
  } finally { lock.releaseLock(); }
}

function updateStatus_(p){
  const sh = sheet_(SHEET_BOOK, HEAD_BOOK);
  const data = sh.getDataRange().getValues();
  for (let i=1;i<data.length;i++){
    if (data[i][0] === p.id){
      sh.getRange(i+1, 20).setValue(p.status||'');
      if (p.driver) sh.getRange(i+1, 19).setValue(p.driver);
      sh.getRange(i+1, 21).setValue(now_());
      return { ok:true };
    }
  }
  return { ok:false, error:'not found' };
}

function stats_(){
  const sh = sheet_(SHEET_BOOK, HEAD_BOOK);
  const data = sh.getDataRange().getValues().slice(1);
  const month = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM');
  let cnt=0, fare=0, fee=0, done=0;
  data.forEach(r=>{
    const d = String(r[1]||'');
    if (d.indexOf(month) === 0){
      cnt++; fare += Number(r[12]||0); fee += Number(r[13]||0);
      if (r[19] === '완료') done++;
    }
  });
  return { month:month, count:cnt, done:done, fare:fare, fee:fee };
}

function readAll_(name, head){
  const sh = sheet_(name, head);
  const v = sh.getDataRange().getValues();
  if (v.length < 2) return [];
  const h = v[0];
  return v.slice(1).map(row=>{
    const o = {};
    h.forEach((k,i)=>{
      let x = row[i];
      if (x instanceof Date){
        if (k === '날짜') x = Utilities.formatDate(x, 'Asia/Seoul', 'yyyy-MM-dd');
        else if (k === '시간') x = Utilities.formatDate(x, 'Asia/Seoul', 'HH:mm');
        else x = Utilities.formatDate(x, 'Asia/Seoul', 'yyyy-MM-dd HH:mm');
      }
      o[k] = x;
    });
    return o;
  });
}

function now_(){ return Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyy-MM-dd HH:mm'); }
function json_(obj){
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
