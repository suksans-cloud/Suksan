


(function(){try{if(localStorage.getItem('mff_theme_v1'))return;var mq=matchMedia('(prefers-color-scheme: dark)');var f=function(){document.documentElement.setAttribute('data-theme',mq.matches?'dark':'navy');var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',mq.matches?'#12151C':'#072340');};f();document.addEventListener('DOMContentLoaded',f);if(mq.addEventListener)mq.addEventListener('change',f);}catch(e){}})();






(function(){
'use strict';

const SHELVES=[
  {key:'reading', title:'หนังสือที่กำลังอ่าน', icon:'📖'},
  {key:'queued', title:'หนังสือที่รออ่าน', icon:'🕒'},
  {key:'finished', title:'หนังสืออ่านจบแล้ว', icon:'✅'},
];

/* ===================== Google Sheets sync — save shelf lists to a
   separate "BookshelfItems" tab in the same spreadsheet ===================== */
const SHEETS_SCOPE='https://www.googleapis.com/auth/spreadsheets';
const DRIVE_SCOPE='https://www.googleapis.com/auth/drive.readonly';
const CACHE_KEY='mff_bookshelf_cache_v1';
const SEARCH_CACHE_KEY='mff_bookshelf_search_cache_v2';
const BOOK_META_CACHE_KEY='mff_bookshelf_meta_cache_v1';
const TAB='BookshelfItems';
const WISH_KEY='mff_wishlist_cache_v1', WISH_DIRTY='mff_sync_dirty_v1_wishlist';
const HEADERS=['ID','Title','Status','DriveFileId','DriveFileName','MimeType','Size','WebViewLink','AddedAt','UpdatedAt','Progress','Borrower','DueDate','FinishedAt','CoverURL','SourceURL','Author','Publisher','PageCount','ISBN','MyRating','InLibrary','Format','Location','Series','SeriesNo','PurchasedAt','Price','Store','Tags','Language','Description'];

let sheetsToken=null, sheetsTokenExpiresAt=0, sheetsClient=null;
let driveToken=null, driveTokenExpiresAt=0, driveClient=null;
let sheetId=localStorage.getItem('google_sheet_id')||'';
let wishes=[], wishYear=new Date().getFullYear();
let books=[]; // {id,title,status,driveFileId,driveFileName,mimeType,size,webViewLink,addedAt,updatedAt}
let view={mode:'home'}; // 'home' | 'search'
let searchResults=[];
let onlineBookResults=[];
let onlineSearchMessage='';
let onlineSearchBusy=false;
let lastBookSearchTerm='';
let searchTimer=null;
let searchRequestId=0;
const BOOK_SEARCH_DEBOUNCE_MS=1300;
let selectedFileIds=new Set();

function getGoogleClientId(){return localStorage.getItem('google_client_id')||'';}
function esc(s){return String(s??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));}
function uuid(){return 'b_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,9);}
function fmtSize(bytes){
  bytes=Number(bytes)||0;
  if(!bytes) return '';
  if(bytes<1024*1024) return Math.round(bytes/1024)+' KB';
  return (bytes/1024/1024).toFixed(1)+' MB';
}
function toast(msg){
  let t=document.getElementById('mffToast');
  if(!t){ t=document.createElement('div'); t.id='mffToast';
    t.style.cssText='position:fixed;left:50%;bottom:30px;transform:translateX(-50%);background:#14211D;color:#fff;padding:10px 16px;border-radius:999px;font-size:12.5px;z-index:6500;opacity:0;transition:opacity .2s;max-width:85vw;text-align:center';
    document.body.appendChild(t);
  }
  t.textContent=msg; t.style.opacity='1';
  clearTimeout(toast._tm); toast._tm=setTimeout(()=>{t.style.opacity='0';},2600);
}

/* ===================== tiny modal helper ===================== */
function modal(title, bodyHtml, buttons){
  closeModal();
  const d=document.createElement('div');
  d.id='mffModal';
  d.style.cssText='position:fixed;inset:0;z-index:5000;background:rgba(20,33,29,.45);display:flex;align-items:flex-end;justify-content:center';
  d.innerHTML=`<div style="width:100%;max-width:460px;max-height:80vh;background:var(--bg);border-radius:22px 22px 0 0;display:flex;flex-direction:column;overflow:hidden">
    <h3 style="margin:0;padding:18px 20px 10px;font-size:16px;flex:none">${esc(title)}</h3>
    <div id="mffModalBody" style="flex:1;min-height:0;overflow-y:auto;padding:0 20px">${bodyHtml}</div>
    <div style="display:flex;gap:10px;flex:none;padding:14px 20px calc(16px + env(safe-area-inset-bottom,0px))" id="mffModalBtns"></div>
  </div>`;
  document.body.appendChild(d);
  const btnWrap=document.getElementById('mffModalBtns');
  buttons.forEach(b=>{
    const btn=document.createElement('button');
    btn.className='mff-btn '+(b.ghost?'mff-btn-ghost':'mff-btn-primary'); btn.style.minWidth='0'; btn.style.flex='1';
    btn.textContent=b.label;
    btn.onclick=b.onClick;
    btnWrap.appendChild(btn);
  });
  d.addEventListener('click',e=>{ if(e.target===d) closeModal(); });
}
function closeModal(){ document.getElementById('mffModal')?.remove(); }

/* ===================== Google Sheets sync (same pattern as other modules) ===================== */
function sheetHeaders(extra){return Object.assign({'Authorization':'Bearer '+sheetsToken},extra||{});}
function ensureSheetsClient(cid){
  if(!window.google?.accounts?.oauth2){toast('Google API ยังโหลดไม่เสร็จ ลองใหม่อีกครั้ง');return null;}
  if(!sheetsClient||sheetsClient._cid!==cid){
    sheetsClient=google.accounts.oauth2.initTokenClient({client_id:cid,scope:SHEETS_SCOPE,callback:async r=>{
      if(r.error){toast('เชื่อมต่อ Google Sheets ไม่สำเร็จ');return;}if(!google.accounts.oauth2.hasGrantedAllScopes(r,'https://www.googleapis.com/auth/spreadsheets')){toast('ยังไม่ได้ติ๊กสิทธิ์ Google Sheets — กรุณาเชื่อมต่อใหม่และอนุญาตทุกช่อง');return;}
      sheetsToken=r.access_token;
      sheetsTokenExpiresAt=Date.now()+Math.max(60,(Number(r.expires_in)||3600)-60)*1000;
      window.MFFGoogleSession?.saveSheetsToken(sheetsToken,sheetsTokenExpiresAt);
      localStorage.setItem('google_sheets_connected','1');
      renderSheetsBanner();
      if(sheetsClient._mffResolve){const rr=sheetsClient._mffResolve;sheetsClient._mffResolve=null;rr(true);}
      render(); toast('เชื่อมต่อ Google Sheets แล้ว • ยังไม่ดึงข้อมูลอัตโนมัติ');
    }});
    sheetsClient._cid=cid;
  }
  return sheetsClient;
}
async function ensureSheetsAccess(interactive=true){
  if(sheetsToken && Date.now()<sheetsTokenExpiresAt) return true;
  const cached=window.MFFGoogleSession?.getSheetsToken();
  if(cached?.token){ sheetsToken=cached.token; sheetsTokenExpiresAt=cached.expiresAt; return true; }
  if(!interactive) return false;
  const cid=getGoogleClientId(); if(!cid||!sheetId) return false;
  const c=ensureSheetsClient(cid); if(!c) return false;
  // No silent OAuth here: navigation/module load must never trigger Google authorization.
  // If the session token is absent/expired, the user must explicitly reconnect from Settings.
  return false;
}
async function sheetsApi(url,opts={}){
  if(!sheetsToken) throw new Error('Google Sheets ยังไม่ได้รับสิทธิ์');
  const r=await fetch(url,Object.assign({headers:sheetHeaders({'Content-Type':'application/json'})},opts));
  if(r.status===401||r.status===403){localStorage.removeItem('google_sheets_connected');window.MFFGoogleSession?.clearSheetsToken();sheetsToken=null;throw new Error('สิทธิ์หมดอายุ กรุณาเชื่อมต่อใหม่');}
  if(!r.ok)throw new Error(await r.text());
  return r.json();
}
async function ensureBookshelfTab(){
  const meta=await sheetsApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}?fields=sheets.properties`);
  const titles=(meta.sheets||[]).map(s=>s.properties.title);
  if(!titles.includes(TAB)){
    await sheetsApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}:batchUpdate`,{method:'POST',body:JSON.stringify({requests:[{addSheet:{properties:{title:TAB}}}]})});
    await sheetsApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${TAB}!A1?valueInputOption=USER_ENTERED`,{method:'PUT',body:JSON.stringify({range:`${TAB}!A1`,majorDimension:'ROWS',values:[HEADERS]})});
  }
}
function mergeById(localList, remoteList){
  const map=new Map();
  remoteList.forEach(r=>map.set(r.id, r));
  localList.forEach(l=>{
    const r=map.get(l.id);
    if(!r){ map.set(l.id, l); return; }
    const lt=Date.parse(l.updatedAt)||0, rt=Date.parse(r.updatedAt)||0;
    map.set(l.id, lt>rt ? l : r);
  });
  return Array.from(map.values());
}
async function pullBooks(force){
  const j=await sheetsApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${TAB}!A:AF`);
  const rows=(j.values||[]).slice(1);
  const remote=rows.filter(r=>r[0]).map(r=>({id:r[0],title:r[1]||'',status:r[2]||'queued',driveFileId:r[3]||'',driveFileName:r[4]||'',mimeType:r[5]||'',size:r[6]||'',webViewLink:r[7]||'',addedAt:r[8]||'',updatedAt:r[9]||'',...bookExtras(r)}));
  if(force){ books=remote; saveCache(); return; }
  const merged=mergeById(books, remote);
  const needsPushBack = JSON.stringify(merged.slice().sort((a,b)=>a.id<b.id?-1:1)) !== JSON.stringify(remote.slice().sort((a,b)=>a.id<b.id?-1:1));
  books=merged;
  saveCache();
  if(needsPushBack) await pushBooks();
}
async function pushBooks(){
  const values=[HEADERS].concat(books.map(b=>[b.id,b.title,b.status,b.driveFileId,b.driveFileName,b.mimeType,b.size,b.webViewLink,b.addedAt,b.updatedAt,b.progress||'',b.borrower||'',b.dueDate||'',b.finishedAt||'',b.cover||'',b.sourceUrl||'',b.author||'',b.publisher||'',b.pages||'',b.isbn||'',b.rating||'',...libCols(b),b.desc||'']));
  await ensureBookshelfTab();
  await sheetsApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${TAB}!A:AF:clear`,{method:'POST',body:'{}'});
  await sheetsApi(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${TAB}!A1?valueInputOption=USER_ENTERED`,{method:'PUT',body:JSON.stringify({range:`${TAB}!A1`,majorDimension:'ROWS',values})});
}
async function syncSave(){
  saveCache();
  try{ localStorage.setItem('mff_sync_dirty_v1_bookshelf','1'); }catch(e){}
  toast('บันทึกในเครื่องแล้ว • กด Smart Sync ที่ Settings เพื่อซิงก์ Google Sheets');
}
/* เขียน localStorage แบบปลอดภัย: ถ้าเต็มให้ล้างแคชค้นหา (ลบได้ ไม่ใช่ข้อมูลจริง) แล้วลองใหม่ ถ้ายังไม่ได้ให้แจ้งเตือนชัดเจน */
function lsSet(key,val){
  try{ localStorage.setItem(key,val); return true; }catch(e){
    try{ localStorage.removeItem(BOOK_META_CACHE_KEY); localStorage.setItem(key,val); toast('พื้นที่ในเครื่องเต็ม — ล้างแคชค้นหาเก่าแล้วบันทึกต่อได้'); return true; }
    catch(e2){ toast('⚠️ พื้นที่จัดเก็บในเครื่องเต็ม บันทึกไม่สำเร็จ — ใช้ปุ่ม “ย้ายไป Drive” หรือลบรูปปกที่อัปโหลดจากเครื่องก่อน'); return false; }
  }
}
function saveCache(){ return lsSet(CACHE_KEY, JSON.stringify(books)); }
function loadCache(){ try{ const raw=localStorage.getItem(CACHE_KEY); if(raw) books=JSON.parse(raw); }catch(e){} }

function renderSheetsBanner(){
  const el=document.getElementById('sheetsBanner');
  const connected = sheetsToken || (localStorage.getItem('google_sheets_connected')==='1' && sheetId);
  if(!connected){
    el.innerHTML=`
      <div class="mff-banner">
        <div><b>ยังไม่เชื่อมต่อ Google Sheets</b>รายชื่อหนังสือจะบันทึกในเครื่องนี้เท่านั้นจนกว่าจะเชื่อมต่อ</div>
        <button id="connectSheetsBtn" type="button">เชื่อมต่อ</button>
      </div>`;
    document.getElementById('connectSheetsBtn').onclick=openConnectSheetsForm;
    return;
  }
  const lastSync=localStorage.getItem('sheet_last_sync_bookshelf');
  el.innerHTML=''; // ซิงก์อัตโนมัติแล้ว ไม่ต้องแสดงแถบสถานะ
}
function openConnectSheetsForm(){
  const cid=localStorage.getItem('google_client_id')||'';
  const sid=sheetId||'';
  const html=`
    <div class="mff-field-row"><div class="lbl">Client ID</div><input id="cfCid" value="${esc(cid)}" placeholder="วาง Google OAuth Client ID"></div>
    <div class="mff-field-row"><div class="lbl">Sheet ID</div><input id="cfSid" value="${esc(sid)}" placeholder="ใช้ Spreadsheet ID เดียวกับโมดูลอื่น"></div>
    <p style="font-size:11.5px;color:var(--ink-soft);padding:0 0 6px">ใช้ Client ID / Sheet ID ชุดเดียวกับโมดูลอื่นได้เลย ข้อมูลจะไปอยู่คนละแท็บ (BookshelfItems)</p>`;
  modal('เชื่อมต่อ Google Sheets', html, [
    {label:'ยกเลิก', ghost:true, onClick:closeModal},
    {label:'เชื่อมต่อ', onClick:async()=>{
      const cid=document.getElementById('cfCid').value.trim();
      const sid=document.getElementById('cfSid').value.trim();
      if(!cid||!sid){ toast('กรุณากรอกให้ครบ'); return; }
      localStorage.setItem('google_client_id',cid);
      sheetId=sid; localStorage.setItem('google_sheet_id',sid);
      closeModal();
      const c=ensureSheetsClient(cid);
      if(c) c.requestAccessToken({prompt:'consent'});
    }}
  ]);
}

/* ===================== Google Drive (read-only search + download) ===================== */
function ensureDriveClient(cid){
  if(!window.google?.accounts?.oauth2){toast('Google API ยังโหลดไม่เสร็จ ลองใหม่อีกครั้ง');return null;}
  if(!driveClient||driveClient._cid!==cid){
    driveClient=google.accounts.oauth2.initTokenClient({client_id:cid,scope:DRIVE_SCOPE,callback:r=>{
      if(r.error){toast('เชื่อมต่อ Google Drive ไม่สำเร็จ');return;}
      driveToken=r.access_token;
      driveTokenExpiresAt=Date.now()+Math.max(60,(Number(r.expires_in)||3600)-60)*1000;
      window.MFFGoogleSession?.saveDriveToken(driveToken,driveTokenExpiresAt);
      localStorage.setItem('google_drive_connected','1');
      if(driveClient._mffResolve){const rr=driveClient._mffResolve;driveClient._mffResolve=null;rr(true);}
    }});
    driveClient._cid=cid;
  }
  return driveClient;
}
async function ensureDriveAccess(promptType){
  if(driveToken && Date.now()<driveTokenExpiresAt) return true;
  const cached=window.MFFGoogleSession?.getDriveToken();
  if(cached?.token){ driveToken=cached.token; driveTokenExpiresAt=cached.expiresAt; return true; }
  const cid=getGoogleClientId();
  if(!cid){ toast('กรุณาเชื่อมต่อ Google Sheets ก่อน (ใช้ Client ID เดียวกัน)'); return false; }
  const c=ensureDriveClient(cid); if(!c) return false;
  // Only an explicit user action should request Drive OAuth.
  if(promptType==='consent'){
    return new Promise(resolve=>{
      c._mffResolve=resolve;
      try{ c.requestAccessToken({prompt:'consent'}); }catch(e){ c._mffResolve=null; resolve(false); }
      setTimeout(()=>{ if(c._mffResolve){ c._mffResolve=null; resolve(!!driveToken); } },8000);
    });
  }
  return false;
}
function fileIconSvg(mimeType){
  if((mimeType||'').includes('pdf')) return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>`;
  if((mimeType||'').includes('image')) return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5-9 9"/></svg>`;
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 13h6M9 17h6"/></svg>`;
}
function normalizeSearchTerm(term){return String(term||'').trim().toLowerCase().replace(/\s+/g,' ');}
function bookCacheKey(file){
  if(file && file.id) return 'drive:'+String(file.id);
  return 'title:'+normalizeSearchTerm(file && (file.title||file.name||''));
}
function loadSearchCache(){try{return JSON.parse(localStorage.getItem(SEARCH_CACHE_KEY)||'{}')||{};}catch(e){return {};}}
function saveSearchCache(cache){try{localStorage.setItem(SEARCH_CACHE_KEY,JSON.stringify(cache));}catch(e){}}
function loadBookMetaCache(){try{return JSON.parse(localStorage.getItem(BOOK_META_CACHE_KEY)||'{}')||{};}catch(e){return {};}}
function saveBookMetaCache(cache){try{localStorage.setItem(BOOK_META_CACHE_KEY,JSON.stringify(cache));}catch(e){}}
function cacheSearchResults(term,results){
  const cache=loadSearchCache();
  const now=new Date().toISOString();
  cache[normalizeSearchTerm(term)]={results:Array.isArray(results)?results:[],fetchedAt:now,version:2};
  (Array.isArray(results)?results:[]).forEach(f=>{
    const k=bookCacheKey(f); if(!k)return;
    const meta=loadBookMetaCache();
    meta[k]=Object.assign({},meta[k]||{},f,{cachedAt:now});
    saveBookMetaCache(meta);
  });
  saveSearchCache(cache);
}
function clearBookSearchCache(){try{localStorage.removeItem(SEARCH_CACHE_KEY);localStorage.removeItem(BOOK_META_CACHE_KEY);}catch(e){} toast('ล้างแคชการค้นหาแล้ว');}
function findSavedBook(term){
  const k=normalizeSearchTerm(term); if(!k)return null;
  return books.find(b=>normalizeSearchTerm(b.title)===k) || books.find(b=>normalizeSearchTerm(b.driveFileName)===k) || null;
}
async function driveQuickSearch(term){
  const q=encodeURIComponent(`name contains '${term.replace(/'/g,"\\'")}' and trashed=false`);
  const url=`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,size,webViewLink)&pageSize=30&supportsAllDrives=true&includeItemsFromAllDrives=true&corpora=allDrives`;
  const r=await fetch(url,{headers:{Authorization:'Bearer '+driveToken}});
  if(r.status===401||r.status===403){ driveToken=null; window.MFFGoogleSession?.clearDriveToken(); throw new Error('สิทธิ์ Drive หมดอายุ กรุณาเชื่อมต่อใหม่'); }
  if(!r.ok) throw new Error(await r.text());
  const j=await r.json();
  return j.files||[];
}

/* ===================== ค้นหาหนังสือออนไลน์: Google Books + Open Library ===================== */
function normalizeExternalBook(b){
  return {
    source:b.source||'catalog', sourceId:b.sourceId||'',
    title:b.title||'', subtitle:b.subtitle||'', authors:b.authors||'',
    publisher:b.publisher||'', published:b.published||'', pages:b.pages||'',
    isbn:b.isbn||'', lang:b.lang||'', desc:b.desc||'',
    cover:(b.cover||'').replace(/^http:/,'https:'), link:b.link||''
  };
}
async function searchThaiOnlineBooks(term){
  const q=String(term||'').trim();
  if(!q) return [];
  const tasks=[
    (async()=>{
      const params=new URLSearchParams({q,printType:'books',maxResults:'12',langRestrict:'th'});
      const key=localStorage.getItem('google_books_api_key')||'';
      if(key) params.set('key',key);
      const r=await fetch('https://www.googleapis.com/books/v1/volumes?'+params.toString());
      if(!r.ok) throw new Error('Google Books HTTP '+r.status);
      const j=await r.json();
      return (j.items||[]).map(it=>{
        const b=normBook(it), v=it.volumeInfo||{};
        return normalizeExternalBook({source:'Google Books',sourceId:it.id,title:b.title,subtitle:b.subtitle,authors:b.authors,
          publisher:b.publisher,published:b.published,pages:b.pages,isbn:((v.industryIdentifiers||[]).find(x=>x.type==='ISBN_13')||(v.industryIdentifiers||[]).find(x=>x.type==='ISBN_10')||{}).identifier||'',
          lang:b.lang,desc:b.desc,cover:b.cover,link:b.link});
      });
    })(),
    (async()=>{
      const fields='title,author_name,first_publish_year,edition_key,isbn,publisher,number_of_pages_median,cover_i,key,language';
      const url='https://openlibrary.org/search.json?'+new URLSearchParams({q:q+' language:tha',fields,limit:'12'});
      const r=await fetch(url);
      if(!r.ok) throw new Error('Open Library HTTP '+r.status);
      const j=await r.json();
      return (j.docs||[]).map(d=>normalizeExternalBook({
        source:'Open Library',sourceId:d.key||'',title:d.title||'',authors:(d.author_name||[]).join(', '),
        publisher:(d.publisher||[]).slice(0,2).join(', '),published:d.first_publish_year||'',
        pages:d.number_of_pages_median||'',isbn:(d.isbn||[]).find(x=>/^978|^979/.test(x))||(d.isbn||[])[0]||'',
        lang:(d.language||[]).join(', '),cover:d.cover_i?'https://covers.openlibrary.org/b/id/'+d.cover_i+'-M.jpg':'',
        link:d.key?'https://openlibrary.org'+d.key:''
      }));
    })()
  ];
  const settled=await Promise.allSettled(tasks);
  let all=settled.flatMap(x=>x.status==='fulfilled'?x.value:[]);
  // Google Books is prioritized for Thai editions; remove duplicate ISBN/title results.
  const seen=new Set();
  all=all.filter(b=>{
    const k=(b.isbn||((b.title||'').toLowerCase()+'|'+(b.authors||'').toLowerCase())).replace(/\s+/g,'');
    if(!k||seen.has(k)) return false; seen.add(k); return true;
  });
  if(!all.length && settled.every(x=>x.status==='rejected')) throw new Error('แหล่งข้อมูลหนังสือออนไลน์ไม่ตอบสนอง');
  return all.slice(0,18);
}
function thaiBookStoreLinks(term){
  const sites=[
    ['SE-ED','se-ed.com'],['นายอินทร์','naiin.com'],['B2S','b2s.co.th'],
    ['MEB','mebmarket.com'],['Chulabook','chulabook.com']
  ];
  return sites.map(([name,domain])=>`<a href="https://www.google.com/search?q=${encodeURIComponent('site:'+domain+' '+String(term||''))}" target="_blank" rel="noopener" class="mbk-store-link">${name} ↗</a>`).join('');
}
function onlineBookCardHtml(b,i){
  const meta=[b.authors,b.publisher,b.published].filter(Boolean).join(' · ');
  return `<article class="mbk-online-card">
    ${b.cover?`<img class="mbk-online-cover" src="${esc(b.cover)}" alt="ปกหนังสือ" loading="lazy" onerror="this.style.display='none'">`:`<div class="mbk-online-cover mbk-online-no-cover">📚</div>`}
    <div class="mbk-online-info"><b>${esc(b.title||'ไม่ระบุชื่อหนังสือ')}</b>
      ${meta?`<div class="mbk-online-meta">${esc(meta)}</div>`:''}
      ${b.isbn?`<div class="mbk-online-meta">ISBN: ${esc(b.isbn)}</div>`:''}
      ${b.pages?`<div class="mbk-online-meta">${esc(b.pages)} หน้า</div>`:''}
      <div class="mbk-online-source">แหล่งข้อมูล: ${esc(b.source)}</div>
      <div class="mbk-online-actions"><button type="button" class="mff-btn mff-btn-primary" data-save-online="${i}">+ เก็บเข้าคลัง</button>
      ${b.link?`<a href="${esc(b.link)}" target="_blank" rel="noopener">รายละเอียด ↗</a>`:''}</div>
    </div></article>`;
}
function bookIdentityText(value){
  return String(value||'').normalize('NFKC').toLocaleLowerCase('th').replace(/[\s\p{P}\p{S}]+/gu,'');
}
function bookIdentityIsbn(value){ return String(value||'').replace(/[^0-9Xx]/g,'').toUpperCase(); }
function mergeOnlineBookInfo(previous, incoming, now){
  const merged=Object.assign({},previous||{});
  Object.entries(incoming||{}).forEach(([key,value])=>{
    if(value!==undefined && value!==null && String(value).trim()!=='') merged[key]=value;
  });
  merged.fetchedAt=now;
  return merged;
}
function saveOnlineBookToWish(index){
  const b=onlineBookResults[index]; if(!b) return;
  const now=new Date().toISOString(), info=loadInfo();
  const isbn=bookIdentityIsbn(b.isbn), title=bookIdentityText(b.title), author=bookIdentityText(b.authors);
  const exists=wishes.find(w=>{
    const old=info[w.id]||{};
    const oldIsbn=bookIdentityIsbn(old.isbn);
    if(isbn && oldIsbn && isbn===oldIsbn) return true;
    const oldTitle=bookIdentityText(w.title||old.title);
    if(!title || !oldTitle || title!==oldTitle) return false;
    const oldAuthor=bookIdentityText(w.author||old.authors);
    return !author || !oldAuthor || author===oldAuthor;
  });
  if(exists){
    info[exists.id]=mergeOnlineBookInfo(info[exists.id],b,now);
    if(!exists.title && b.title) exists.title=b.title;
    if(!exists.author && b.authors) exists.author=b.authors;
    exists.updatedAt=now;
    saveInfo(info); saveWish(); render();
    toast('พบหนังสือเดิมแล้ว อัปเดตข้อมูลและรูปปกให้เรียบร้อย');
    openWishDetail(exists.id); return;
  }
  const id=uuid();
  wishes.push({id,title:b.title,author:b.authors,year:new Date().getFullYear(),status:'want',createdAt:now,updatedAt:now});
  info[id]=mergeOnlineBookInfo({},b,now);
  saveInfo(info); saveWish(); toast('เพิ่มหนังสือพร้อมข้อมูลและรูปปกแล้ว'); render();
}

async function doSearch(term,force=false){
  const requestId=++searchRequestId;
  lastBookSearchTerm=String(term||'');
  const key=normalizeSearchTerm(term);
  if(!key){ searchResults=[]; onlineBookResults=[]; selectedFileIds.clear(); onlineSearchBusy=false; renderSearchView(); return; }
  onlineSearchBusy=true; onlineSearchMessage='กำลังค้นหาฐานข้อมูลหนังสือออนไลน์...';
  searchResults=[]; onlineBookResults=[]; renderSearchView();
  const cache=loadSearchCache();
  const driveTask=(async()=>{
    if(!force && cache[key]?.results){ searchResults=cache[key].results; return; }
    const ok=await ensureDriveAccess();
    if(!ok) return;
    const found=await driveQuickSearch(term);
    if(requestId!==searchRequestId) return;
    searchResults=found; cache[key]={results:found,fetchedAt:new Date().toISOString()}; saveSearchCache(cache);
  })().catch(e=>{ console.warn('Drive search:',e); });
  const onlineTask=(async()=>{
    try{
      const foundOnline=await searchThaiOnlineBooks(term);
      if(requestId!==searchRequestId) return;
      onlineBookResults=foundOnline;
      onlineSearchMessage=onlineBookResults.length?'พบหนังสือจากฐานข้อมูลออนไลน์':'ยังไม่พบในฐานข้อมูลหนังสือออนไลน์';
    }catch(e){ if(requestId===searchRequestId) onlineSearchMessage='ค้นฐานข้อมูลออนไลน์ไม่สำเร็จ • ลองใช้ลิงก์ค้นหาร้านหนังสือไทยด้านล่าง'; }
  })();
  await Promise.all([driveTask,onlineTask]);
  if(requestId!==searchRequestId) return;
  onlineSearchBusy=false;
  renderSearchView();
}
async function downloadDriveFile(file, btnEl){
  btnEl?.classList.add('loading');
  try{
    const ok=await ensureDriveAccess('none');
    if(!ok) throw new Error('ยังไม่ได้เชื่อมต่อ Google Drive');
    const isNative=(file.mimeType||'').startsWith('application/vnd.google-apps.');
    const url=isNative
      ? `https://www.googleapis.com/drive/v3/files/${file.id}/export?mimeType=application/pdf`
      : `https://www.googleapis.com/drive/v3/files/${file.id}?alt=media`;
    const r=await fetch(url,{headers:{Authorization:'Bearer '+driveToken}});
    if(!r.ok) throw new Error('ดาวน์โหลดไม่สำเร็จ');
    const blob=await r.blob();
    const a=document.createElement('a');
    a.href=URL.createObjectURL(blob);
    a.download=isNative ? (file.name+'.pdf') : file.name;
    document.body.appendChild(a); a.click(); a.remove();
    toast('ดาวน์โหลดแล้ว');
  }catch(e){ toast(e.message||'ดาวน์โหลดไม่สำเร็จ'); }
  btnEl?.classList.remove('loading');
}


/* ===================== เปิดอ่าน PDF จาก Google Drive ในแอป ===================== */
function bookDriveId(b){
  if(b&&b.driveFileId) return b.driveFileId;
  const m=/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/.exec((b&&(b.webViewLink||b.sourceUrl))||'');
  return m?m[1]:'';
}
function bookHasFile(b){ return !!bookDriveId(b); }
function closeBookReader(){ document.getElementById('mbkReader')?.remove(); document.documentElement.style.overflow=''; }
function openBookReader(id){
  const b=books.find(x=>x.id===id); if(!b) return;
  const fid=bookDriveId(b); if(!fid){ toast('เล่มนี้ไม่มีไฟล์แนบจาก Google Drive'); return; }
  closeBookReader();
  const view=b.webViewLink&&/^https:\/\/drive\.google\.com\//.test(b.webViewLink)?b.webViewLink:`https://drive.google.com/file/d/${fid}/view`;
  const el=document.createElement('div'); el.id='mbkReader'; el.className='mbk-reader';
  el.innerHTML=`<div class="mbk-reader-bar"><button type="button" class="mbk-reader-x" aria-label="ปิด">✕</button><b>${esc(b.title||'')}</b><a href="${esc(view)}" target="_blank" rel="noopener" class="mbk-reader-act">เปิดใน Drive ↗</a><button type="button" class="mbk-reader-act" id="mbkReaderDl">⬇️</button></div><iframe class="mbk-reader-frame" src="https://drive.google.com/file/d/${encodeURIComponent(fid)}/preview" allow="autoplay" title="อ่าน ${esc(b.title||'')}"></iframe><div class="mbk-reader-hint">ถ้าหน้าอ่านว่างเปล่า ให้กด “เปิดใน Drive ↗” (ต้องล็อกอิน Google ในเบราว์เซอร์เดียวกัน)</div>`;
  document.body.appendChild(el); document.documentElement.style.overflow='hidden';
  el.querySelector('.mbk-reader-x').onclick=closeBookReader;
  el.querySelector('#mbkReaderDl').onclick=e=>downloadDriveFile({id:fid,name:b.driveFileName||b.title||'book.pdf',mimeType:b.mimeType||''},e.currentTarget);
}
document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeBookReader(); });
/* ===================== rendering ===================== */
/* ===================== Wish List ประจำปี: รอซื้อ / ซื้อแล้ว ===================== */
function loadWish(){ try{ const a=JSON.parse(localStorage.getItem(WISH_KEY)||'[]'); wishes=Array.isArray(a)?a:[]; }catch(e){ wishes=[]; } }
function saveWish(){ const ok=lsSet(WISH_KEY,JSON.stringify(wishes)); if(ok){ try{ localStorage.setItem(WISH_DIRTY,'1'); }catch(e){} } return ok; }
function wishRow(w){
  const bought=w.status==='bought';
  /* สถานะรอซื้อ/ซื้อแล้ว ถูกแยกด้วยหัวข้อกลุ่มอยู่แล้ว จึงไม่แสดงป้ายสถานะซ้ำ */
  const meta=[w.author?'โดย '+esc(w.author):'', bought&&w.boughtAt?'ซื้อเมื่อ '+bkFmtDate(String(w.boughtAt).slice(0,10)):''].filter(Boolean).join(' · ');
  return `<div class="mff-book-row mbk-wish-row" data-wid="${esc(w.id)}">
    <div class="b-title" data-wopen="${esc(w.id)}" style="cursor:pointer" role="button" tabindex="0"><b>${esc(w.title)}</b> <span style="color:${(loadInfo()[w.id]||{}).title?'var(--primary-light)':'var(--ink-faint)'};font-size:11px" title="${(loadInfo()[w.id]||{}).title?'มีรายละเอียดแล้ว':'แตะเพื่อดูรายละเอียด'}">${(loadInfo()[w.id]||{}).title?'●':'ℹ︎'}</span>${meta?`<div class="w-meta">${meta}</div>`:''}</div>
    <div class="w-acts">
      <button class="b-edit w-buy${bought?' undo':''}" data-wbuy="${esc(w.id)}" title="${bought?'ย้อนกลับเป็นรอซื้อ':'ทำเครื่องหมายว่าซื้อแล้ว'}" aria-label="${bought?'ย้อนกลับเป็นรอซื้อ':'ทำเครื่องหมายว่าซื้อแล้ว'}">${bought?'↩':'✓'}</button>
      <button class="b-edit" data-wedit="${esc(w.id)}" aria-label="แก้ไข">✎</button>
      <button class="b-del" data-wdel="${esc(w.id)}" aria-label="ลบ">✕</button>
    </div>
  </div>`;
}
function renderWishCard(w){
  const d=loadInfo()[w.id]||{}, cover=d.cover||w.cover||'';
  const bought=w.status==='bought', id=esc(w.id);
  const author=d.authors||w.author||'';
  const meta=[d.publisher||'', d.pages?d.pages+' หน้า':''].filter(Boolean).join(' · ');
  const bmeta=bought&&w.boughtAt?'ซื้อเมื่อ '+bkFmtDate(String(w.boughtAt).slice(0,10)):'';
  const S='class="bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"';
  const icBuy=bought?`<svg ${S}><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>`:`<svg ${S}><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>`;
  const icEdit=`<svg ${S} stroke-width="2.1"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/></svg>`;
  return `<article class="mbk-cover-card mbk-wish-cov" data-wid="${id}">
    <button class="mbk-cover-tap" type="button" data-wopen="${id}" aria-label="รายละเอียด ${esc(w.title)}">
      ${cover?`<img class="mbk-cover-img" src="${esc(cover)}" alt="ปก ${esc(w.title)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'">`:''}
      <span class="mbk-cover-placeholder" style="${cover?'display:none':''}">📚<small>เพิ่มรูปปก</small></span>
    </button>
    <div class="mbk-cover-title">${esc(d.title||w.title)}</div>
    ${author?`<div class="mbk-cover-author">${esc(author)}</div>`:''}
    <div class="mbk-cover-tools"><button type="button" class="w-detail" data-wopen="${id}">รายละเอียด</button><button type="button" class="w-del" data-wdel="${id}" aria-label="ลบ">×</button><button type="button" class="w-buy${bought?' undo':''}" data-wbuy="${id}" aria-label="${bought?'ย้อนกลับเป็นรอซื้อ':'ทำเครื่องหมายว่าซื้อแล้ว'}">${icBuy}<span class="lbl">${bought?'ย้อนกลับ':'ซื้อแล้ว'}</span></button><button type="button" class="w-edit" data-wedit="${id}" aria-label="แก้ไข">${icEdit}<span class="lbl">แก้ไข</span></button></div>
  </article>`;
}
function renderWishGroup(arr,label,mode){
  const bought=label==='หนังสือที่ซื้อแล้ว';
  let body='';
  if(!arr.length) body='<div class="mff-shelf-empty">ยังไม่มีหนังสือในหมวดนี้</div>';
  else body=`<div class="${mode==='grid'?'mbk-shelf-grid':'mbk-shelf-list'}">${arr.map(renderWishCard).join('')}</div>`;
  return `<div class="mbk-hint" style="margin:10px 0 4px;font-weight:700;color:var(--ink-soft);${bought?'border-top:1px dashed var(--line);padding-top:10px':''}">${label} (${arr.length})</div>${body}`;
}
function renderWish(){
  const list=wishes.slice(), want=list.filter(w=>w.status!=='bought'), got=list.filter(w=>w.status==='bought');
  let mode='list';try{mode=localStorage.getItem('mbk_wishlist_view')||'list';}catch(e){}
  return `<div class="mff-shelf" id="wishCard"><div class="mff-shelf-head"><h4>🛒 Wish List <span class="count">${list.length}</span></h4><button class="mff-shelf-add" id="wishAdd">+ เพิ่มเล่มที่อยากซื้อ</button></div>
    <div style="text-align:right;margin:-2px 0 6px"><button type="button" id="bookKeyBtn" style="border:0;background:transparent;color:var(--ink-faint);font-size:11.5px;text-decoration:underline;padding:4px">⚙️ API key ค้นหนังสือ${(()=>{try{return localStorage.getItem('google_books_api_key')?' (ตั้งแล้ว ✓)':''}catch(e){return ''}})()}</button></div>
    <div class="mbk-wish-viewbar"><span class="mbk-hint">เลือกรูปแบบแสดงหนังสือ</span><div class="mbk-view-toggle"><button type="button" data-wview="list" class="${mode==='list'?'active':''}"><svg class="bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg> รายการ</button><button type="button" data-wview="grid" class="${mode==='grid'?'active':''}"><svg class="bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg> ปกหนังสือ</button></div></div>
    ${list.length?`<button type="button" id="wishFetchAll" class="mff-btn mff-btn-ghost" style="width:100%;margin:0 0 10px;min-height:38px;font-size:12.5px">📚 ดึงรายละเอียดหนังสือทุกเล่ม (${list.filter(x=>!(loadInfo()[x.id]||{}).title).length} เล่มที่ยังไม่มี)</button>`:''}
    ${renderWishGroup(want,'หนังสือที่อยากได้',mode)}${renderWishGroup(got,'หนังสือที่ซื้อแล้ว',mode)}</div>`;
}

function openWishModal(id){
  const w=id?wishes.find(x=>x.id===id):null; if(id&&!w) return;
  modal(w?'แก้ไขรายการ':'เพิ่มหนังสือที่อยากซื้อ', `<div class="mbk-form">
    <label>ชื่อเรื่อง<input id="wsT" type="text" placeholder="ชื่อหนังสือ" value="${esc(w?.title||'')}"></label>
    <label>ผู้แต่ง<input id="wsA" type="text" placeholder="ชื่อผู้แต่ง" value="${esc(w?.author||'')}"></label>
    <label>สถานะ<select id="wsS"><option value="want" ${w&&w.status==='bought'?'':'selected'}>หนังสือที่อยากได้</option><option value="bought" ${w&&w.status==='bought'?'selected':''}>หนังสือที่ซื้อแล้ว</option></select></label></div>`, [
    {label:'ยกเลิก', ghost:true, onClick:closeModal},
    {label:'บันทึก', onClick:()=>{
      const title=document.getElementById('wsT').value.trim(); if(!title){ toast('ใส่ชื่อเรื่องก่อน'); return; }
      const author=document.getElementById('wsA').value.trim(), status=document.getElementById('wsS').value;
      const yr=w&&Number(w.year)?Number(w.year):new Date().getFullYear(), now=new Date().toISOString();
      if(w){ w.title=title; w.author=author; w.year=yr;
        if(status==='bought'&&w.status!=='bought') w.boughtAt=now; if(status!=='bought') delete w.boughtAt;
        w.status=status; w.updatedAt=now; }
      else { const nid=uuid(); wishes.push({id:nid,title,author,year:yr,status,boughtAt:status==='bought'?now:'',createdAt:now,updatedAt:now}); setTimeout(()=>prefetchWishInfo(nid),300); }
      saveWish(); closeModal(); render(); toast('บันทึกแล้ว');
    }}
  ]);
}

/* ===== รายละเอียดหนังสือ: ดึงอัตโนมัติจาก Google Books (ไม่เกี่ยวกับราคา) =====
   เก็บแยกจากรายการ Wish List (คีย์ของตัวเอง) เพื่อไม่กระทบการซิงก์ Google Sheets เดิม */
const BOOKINFO_KEY='mff_book_info_v1';
function loadInfo(){ try{ return JSON.parse(localStorage.getItem(BOOKINFO_KEY)||'{}')||{}; }catch(e){ return {}; } }
function saveInfo(m){ return lsSet(BOOKINFO_KEY,JSON.stringify(m)); }
/* ---- ข้อมูลเสริมของ Wish List: ไม่ทับของที่กรอกเอง + ซิงก์ผ่านชีตด้วยฟิลด์ใน wish ---- */
const WISH_INFO_FIELDS=['isbn','publisher','published','pages','desc'];
function infoHasContent(d){ return !!(d&&(d.title||d.manual||d.isbn||d.publisher||d.published||d.pages||d.desc||d.cover||d.authors)); }
function applyFetchedInfo(id,item,replaceIfNotManual){
  const m=loadInfo(), old=m[id]||{};
  if(old.manual||(!replaceIfNotManual&&infoHasContent(old))){
    const o=Object.assign({},old);
    Object.keys(item||{}).forEach(k=>{ if(k==='fetchedAt') return; const v=item[k]; if(v===undefined||v===null||v==='') return; if(o[k]===undefined||o[k]===null||o[k]==='') o[k]=v; });
    if(!o.title) o.title=item.title||''; o.fetchedAt=o.fetchedAt||new Date().toISOString(); m[id]=o;
  } else m[id]=Object.assign({fetchedAt:new Date().toISOString()},item);
  saveInfo(m); syncWishInfo(); return m[id];
}
function syncWishInfo(){
  let wc=false, ic=false; const info=loadInfo();
  wishes.forEach(w=>{
    let d=info[w.id];
    const hasW=WISH_INFO_FIELDS.some(f=>w[f])||w.manual||w.cover;
    if(!d&&hasW){ d=info[w.id]={title:w.title,authors:w.author||'',fetchedAt:new Date().toISOString()}; ic=true; }
    if(!d) return;
    WISH_INFO_FIELDS.forEach(f=>{
      if(d[f]&&!w[f]){ w[f]=d[f]; wc=true; }
      else if(w[f]&&!d[f]){ d[f]=w[f]; ic=true; }
    });
    if(d.manual&&!w.manual){ w.manual=true; wc=true; } else if(w.manual&&!d.manual){ d.manual=true; ic=true; }
    if(w.cover&&!d.cover){ d.cover=w.cover; ic=true; }
    if(d.cover&&!/^data:/i.test(d.cover)&&w.cover!==d.cover){ w.cover=d.cover; wc=true; }
    if(!d.title&&w.title){ d.title=w.title; ic=true; }
  });
  if(ic) saveInfo(info);
  if(wc) saveWish();
}
function normBook(it){
  const v=(it&&it.volumeInfo)||{};
  const img=(v.imageLinks&&(v.imageLinks.thumbnail||v.imageLinks.smallThumbnail))||'';
  return { gid:it.id||'', title:v.title||'', subtitle:v.subtitle||'', authors:(v.authors||[]).join(', '),
    publisher:v.publisher||'', published:v.publishedDate||'', pages:v.pageCount||'', lang:v.language||'',
    desc:String(v.description||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim(),
    cover:img.replace(/^http:/,'https:'), link:v.infoLink||'', isbn:(v.industryIdentifiers||[]).map(z=>z.identifier).join(' / ') };
}
async function searchBooks(title,author,isbn){
  const cleanIsbn=String(isbn||'').replace(/[^0-9Xx]/g,'');
  const q=cleanIsbn?'isbn:'+cleanIsbn:'intitle:'+title+(author?'+inauthor:'+author:'');
  const url='https://www.googleapis.com/books/v1/volumes?printType=books&maxResults=6&q='+encodeURIComponent(q).replace(/%2B/g,'+');
  let key=''; try{ key=localStorage.getItem('google_books_api_key')||''; }catch(e){}
  const full=url+(key?'&key='+encodeURIComponent(key):'');
  let r=null;
  for(let a=0;a<3;a++){
    r=await fetch(full);
    if(r.ok) break;
    if(r.status!==429&&r.status<500) break;
    await new Promise(res=>setTimeout(res,1500*(a+1)));
  }
  if(!r.ok){ const err=new Error(r.status===429?'RATE':'HTTP '+r.status); err.status=r.status; throw err; }
  const j=await r.json(); return (j.items||[]).map(normBook);
}
function bookCardHtml(b,w){
  const row=(k,v)=>v?`<div style="display:flex;gap:10px;padding:6px 0;border-bottom:1px solid var(--line);font-size:13px"><span style="flex:0 0 76px;color:var(--ink-faint)">${k}</span><span style="flex:1;min-width:0;word-break:break-word">${esc(v)}</span></div>`:'';
  const cover=b.cover?`<img src="${esc(b.cover)}" alt="ปก" style="width:92px;height:134px;object-fit:cover;border-radius:10px;box-shadow:0 4px 14px #0003;flex:none" onerror="this.style.display='none'">`:`<div style="width:92px;height:134px;border-radius:10px;background:var(--line);display:grid;place-items:center;font-size:30px;flex:none">📖</div>`;
  return `<div style="display:flex;gap:14px;margin:6px 0 12px">${cover}<div style="min-width:0"><div style="font:700 16px/1.35 Prompt,sans-serif">${esc(b.title||w.title)}</div>${b.subtitle?`<div style="font-size:12px;color:var(--ink-soft);margin-top:2px">${esc(b.subtitle)}</div>`:''}<div style="font-size:13px;color:var(--ink-soft);margin-top:6px">${esc(b.authors||w.author||'ไม่ทราบผู้แต่ง')}</div></div></div>
  ${row('สำนักพิมพ์',b.publisher)}${row('ISBN',b.isbn)}${row('วันที่พิมพ์',b.published)}${row('จำนวนหน้า',b.pages?b.pages+' หน้า':'')}${row('ภาษา',b.lang)}
  <div style="margin:12px 0 4px;font-weight:700;font-size:13px">เนื้อหาโดยย่อ</div>
  <div style="font-size:13px;line-height:1.7;color:var(--ink-soft);max-height:34vh;overflow:auto">${b.desc?esc(b.desc):'ไม่พบเรื่องย่อของเล่มนี้'}</div>
  <a href="https://www.goodreads.com/search?q=${encodeURIComponent((b.title||w.title)+' '+(String(b.authors||w.author||'').split(',')[0]))}" target="_blank" rel="noopener" style="display:inline-block;margin:10px 12px 4px 0;font-size:12px;color:var(--primary)">ดูคะแนน/รีวิวใน Goodreads ↗</a>
  ${b.link?`<a href="${esc(b.link)}" target="_blank" rel="noopener" style="display:inline-block;margin:10px 0 4px;font-size:12px;color:var(--primary)">ดูใน Google Books ↗</a>`:''}`;
}

function editWishInfo(id,done){
  const w=wishes.find(x=>x.id===id); if(!w) return;
  const b=loadInfo()[id]||{};
  const f=(k,l,v,ph)=>`<label style="display:block;font-size:12px;color:var(--ink-soft);margin:8px 0 0">${l}<input id="bi_${k}" type="text" value="${esc(v||'')}" placeholder="${esc(ph||'')}" style="width:100%;box-sizing:border-box;margin-top:3px;padding:10px 12px;border:1px solid var(--line);border-radius:11px;background:var(--surface);color:var(--ink);font:inherit;font-size:14px"></label>`;
  modal('กรอก/แก้ไขรายละเอียดเอง',
   `<div style="padding-bottom:8px">${f('isbn','ISBN (เลขหลังเล่ม ถ้ามี)',b.isbn,'เช่น 9786161234567')}<button type="button" id="bi_fetch" class="mff-btn mff-btn-ghost" style="width:100%;margin:8px 0 2px">🔍 ดึงข้อมูลจาก ISBN</button>
   ${f('authors','ผู้แต่ง',b.authors||w.author)}${f('publisher','สำนักพิมพ์',b.publisher)}${f('published','วันที่พิมพ์/ปีที่พิมพ์',b.published)}${f('pages','จำนวนหน้า',b.pages)}${f('cover','ลิงก์รูปปก (ถ้ามี)',b.cover,'https://...')}
   <div class="mbk-cover-upload-row"><input id="bi_coverFile" type="file" accept="image/*" hidden><button type="button" id="bi_coverUploadBtn" class="mbk-cover-upload-btn">📷 อัปโหลดรูปปกจากเครื่อง</button><span class="mbk-cover-upload-hint">JPG / PNG / WebP</span></div>
   <div id="bi_coverPreview" class="mbk-cover-preview">${b.cover?`<img src="${esc(b.cover)}" alt="ปก">`:'📕<span>ตัวอย่างรูปปกจะแสดงตรงนี้</span>'}</div>
   <label style="display:block;font-size:12px;color:var(--ink-soft);margin:8px 0 0">เนื้อหาโดยย่อ<textarea id="bi_desc" rows="5" style="width:100%;box-sizing:border-box;margin-top:3px;padding:10px 12px;border:1px solid var(--line);border-radius:11px;background:var(--surface);color:var(--ink);font:inherit;font-size:14px">${esc(b.desc||'')}</textarea></label></div>`,
   [{label:'ยกเลิก',ghost:true,onClick:()=>done?done():closeModal()},
    {label:'บันทึก',onClick:()=>{
      const g=k=>document.getElementById('bi_'+k).value.trim();
      const m=loadInfo(); const old=m[id]||{};
      m[id]=Object.assign({},old,{title:old.title||w.title,isbn:g('isbn'),authors:g('authors'),publisher:g('publisher'),published:g('published'),pages:g('pages'),cover:g('cover').replace(/^http:/,'https:'),desc:g('desc'),manual:true,fetchedAt:new Date().toISOString()});
      if(!saveInfo(m)) return; syncWishInfo(); toast('บันทึกรายละเอียดแล้ว'); openWishDetail(id);
    }}]);
  mbkBindCoverUpload('bi_coverFile','bi_coverUploadBtn','bi_cover','bi_coverPreview');
  document.getElementById('bi_fetch').onclick=async()=>{
    const isbn=document.getElementById('bi_isbn').value; if(!isbn.trim()){ toast('ใส่เลข ISBN ก่อน'); return; }
    const btn=document.getElementById('bi_fetch'); btn.textContent='⏳ กำลังค้นหา...';
    try{ const l=await searchBooks('', '', isbn); btn.textContent='🔍 ดึงข้อมูลจาก ISBN';
      if(!l.length){ toast('ไม่พบ ISBN นี้ในฐานข้อมูล'); return; }
      const x=l[0], set=(k,v)=>{ const el=document.getElementById('bi_'+k); if(el&&v&&!el.value.trim()) el.value=v; };
      set('authors',x.authors);set('publisher',x.publisher);set('published',x.published);set('pages',x.pages);set('cover',x.cover);set('desc',x.desc); toast('เติมข้อมูลให้แล้ว ตรวจสอบก่อนบันทึก');
    }catch(e){ btn.textContent='🔍 ดึงข้อมูลจาก ISBN'; toast('ดึงข้อมูลไม่สำเร็จ'); }
  };
}
async function prefetchWishInfo(id){
  try{ const w=wishes.find(x=>x.id===id); if(!w) return;
    const m=loadInfo(); if(infoHasContent(m[id])) return;
    let list=await searchBooks(w.title,w.author); if(!list.length&&w.author) list=await searchBooks(w.title,'');
    if(!list.length) return; applyFetchedInfo(id,list[0],false);
  }catch(e){ if(e&&e.status===429) throw e; }
}


function openBookKeyModal(){
  let cur=''; try{ cur=localStorage.getItem('google_books_api_key')||''; }catch(e){}
  modal('ตั้งค่า API key ของ Google Books',
   `<div style="font-size:13px;line-height:1.7;color:var(--ink-soft);padding-bottom:6px">
    <p style="margin:6px 0">ถ้าเจอข้อความ “ค้นถี่เกินไป (429)” บ่อย การใส่ API key ของตัวเอง (ฟรี) จะได้โควต้าส่วนตัว ไม่ต้องแชร์กับคนอื่น</p>
    <ol style="margin:6px 0 10px;padding-left:20px"><li>เปิด <b>console.cloud.google.com</b> แล้วสร้างโปรเจกต์ (หรือใช้โปรเจกต์ที่มีอยู่)</li><li>ไปที่ APIs &amp; Services › Library ค้นหา <b>Books API</b> แล้วกด Enable</li><li>ไปที่ Credentials › Create credentials › <b>API key</b> แล้วคัดลอกคีย์</li><li>(แนะนำ) กด Restrict key → เลือกเฉพาะ Books API</li></ol>
    <label style="display:block;font-size:12px">API key<input id="bkKey" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(cur)}" placeholder="AIza..." style="width:100%;box-sizing:border-box;margin-top:3px;padding:10px 12px;border:1px solid var(--line);border-radius:11px;background:var(--surface);color:var(--ink);font:inherit;font-size:14px"></label>
    <p style="margin:8px 0 0;font-size:11.5px;color:var(--ink-faint)">คีย์เก็บในเครื่องนี้เท่านั้น ไม่ซิงก์ และไม่ควรแชร์ให้ผู้อื่น</p></div>`,
   [{label:'ยกเลิก',ghost:true,onClick:closeModal},
    {label:'ทดสอบ & บันทึก',onClick:async()=>{
      const v=document.getElementById('bkKey').value.trim();
      if(!v){ try{ localStorage.removeItem('google_books_api_key'); }catch(e){} closeModal(); render(); toast('ลบ API key แล้ว'); return; }
      try{ const r=await fetch('https://www.googleapis.com/books/v1/volumes?maxResults=1&q=intitle:test&key='+encodeURIComponent(v));
        if(!r.ok){ toast(r.status===400||r.status===403?'คีย์ใช้ไม่ได้ (ตรวจว่าเปิด Books API แล้ว)':'ทดสอบไม่สำเร็จ (HTTP '+r.status+')'); return; }
      }catch(e){ toast('ทดสอบไม่สำเร็จ ตรวจสอบอินเทอร์เน็ต'); return; }
      try{ localStorage.setItem('google_books_api_key',v); }catch(e){}
      closeModal(); render(); toast('บันทึก API key แล้ว ✅');
    }}]);
}
let _bulkRun=false;
async function fetchAllWishInfo(){
  if(_bulkRun) return; const todo=wishes.filter(x=>!infoHasContent(loadInfo()[x.id]));
  if(!todo.length){ toast('ทุกเล่มมีรายละเอียดแล้ว'); return; }
  _bulkRun=true; const btn=document.getElementById('wishFetchAll'); let ok=0,i=0;
  for(const w of todo){ i++; if(btn) btn.textContent='⏳ กำลังดึง '+i+'/'+todo.length+' ...';
    const before=infoHasContent(loadInfo()[w.id]);
    try{ await prefetchWishInfo(w.id); }catch(e){ _bulkRun=false; render(); toast('Google จำกัดการค้นชั่วคราว ดึงได้ '+ok+' เล่ม รอสักครู่แล้วกดดึงอีกครั้ง เล่มที่ได้แล้วจะไม่ดึงซ้ำ',); return; }
    if(infoHasContent(loadInfo()[w.id])&&!before) ok++;
    let hk=false; try{ hk=!!localStorage.getItem('google_books_api_key'); }catch(e){}
    await new Promise(r=>setTimeout(r,hk?400:1200)); }
  _bulkRun=false; render(); toast('ดึงสำเร็จ '+ok+' จาก '+todo.length+' เล่ม'+(ok<todo.length?' (เล่มที่ไม่เจอกด “กรอกเอง” ได้)':''));
}
async function openWishDetail(id){
  const w=wishes.find(x=>x.id===id); if(!w) return;
  const info=loadInfo();
  const show=(b,extra)=>modal('รายละเอียดหนังสือ', `<div id="bkDet">${bookCardHtml(b,w)}${extra||''}</div>`, [
    {label:'ปิด', ghost:true, onClick:closeModal},
    {label:'กรอกเอง', ghost:true, onClick:()=>editWishInfo(id)},
    {label:'ค้นหาใหม่', onClick:()=>{
      const d=loadInfo()[id];
      if(infoHasContent(d)) modal('ค้นหาข้อมูลจากเว็บอีกครั้ง?', `<p style="font-size:13.5px;color:var(--ink-soft);margin:14px 0;line-height:1.65">ข้อมูลที่คุณกรอกไว้จะ<b>ไม่ถูกทับ</b> ระบบจะเติมเฉพาะช่องที่ยังว่างจากผลค้นหาเท่านั้น</p>`,[{label:'ยกเลิก',ghost:true,onClick:()=>show(loadInfo()[id])},{label:'ค้นหา',onClick:()=>pick(true)}]);
      else pick(true);
    }}
  ]);
  const pick=async(force)=>{
    modal('รายละเอียดหนังสือ',`<p style="text-align:center;padding:30px 0;color:var(--ink-soft)">⏳ กำลังค้นหา “${esc(w.title)}” ...</p>`,[{label:'ปิด',ghost:true,onClick:closeModal}]);
    let list=[];
    try{ const isb=(loadInfo()[id]||{}).isbn; if(isb) list=await searchBooks('','',isb); if(!list.length) list=await searchBooks(w.title,w.author); if(!list.length&&w.author) list=await searchBooks(w.title,''); }
    catch(e){ modal('รายละเอียดหนังสือ',`<p style="padding:24px 0;color:var(--ink-soft);font-size:13.5px">${e.status===429?'Google Books จำกัดจำนวนครั้งที่ค้นหาชั่วคราว (ค้นถี่เกินไป) รอ 1-2 นาทีแล้วกด “ลองใหม่” หรือกด “กรอกเอง” ได้เลย':'ดึงข้อมูลไม่สำเร็จ ('+esc(e.message)+') ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่'}</p>`,[{label:'ปิด',ghost:true,onClick:closeModal},{label:'กรอกเอง',ghost:true,onClick:()=>editWishInfo(id)},{label:'ลองใหม่',onClick:()=>pick(true)}]); return; }
    if(!list.length){ modal('รายละเอียดหนังสือ',`<p style="padding:24px 0;color:var(--ink-soft);font-size:13.5px">ไม่พบข้อมูลของ “${esc(w.title)}” (หนังสือไทยบางเล่มอาจไม่มีในฐานข้อมูล) ลองแก้ชื่อเรื่องหรือผู้แต่งในปุ่ม ✎ แล้วค้นหาใหม่ หรือกรอกรายละเอียดเอง</p>`,[{label:'ปิด',ghost:true,onClick:closeModal},{label:'กรอกเอง',onClick:()=>editWishInfo(id)}]); return; }
    const choose=i=>{ const nowInfo=applyFetchedInfo(id,list[i],true); const m=loadInfo(); show(m[id]||nowInfo, list.length>1?`<button class="mff-btn mff-btn-ghost" style="width:100%;margin:8px 0" id="bkOther">ไม่ใช่เล่มนี้? เลือกเล่มอื่น (${list.length-1})</button>`:''); const o=document.getElementById('bkOther'); if(o) o.onclick=()=>chooser(); };
    const chooser=()=>{ modal('เลือกเล่มที่ตรง', list.map((b,i)=>`<div data-pk="${i}" style="display:flex;gap:10px;padding:10px 0;border-bottom:1px solid var(--line);cursor:pointer;align-items:center">${b.cover?`<img src="${esc(b.cover)}" style="width:44px;height:64px;object-fit:cover;border-radius:6px">`:'<div style="width:44px;height:64px;background:var(--line);border-radius:6px"></div>'}<div style="min-width:0"><b style="font-size:13.5px">${esc(b.title)}</b><div style="font-size:12px;color:var(--ink-soft)">${esc(b.authors)} ${b.publisher?'· '+esc(b.publisher):''}</div></div></div>`).join(''),[{label:'ย้อนกลับ',ghost:true,onClick:()=>show(loadInfo()[id]||list[0])}]); document.querySelectorAll('[data-pk]').forEach(el=>el.onclick=()=>choose(+el.dataset.pk)); };
    choose(0);
  };
  if(infoHasContent(info[id])){ if(!info[id].title){ info[id].title=w.title; saveInfo(info); } show(info[id]); } else pick(false);
}
function wireWish(){
  document.getElementById('wishAdd')?.addEventListener('click',()=>openWishModal());
  document.querySelectorAll('[data-wview]').forEach(b=>b.addEventListener('click',()=>{try{localStorage.setItem('mbk_wishlist_view',b.dataset.wview);}catch(e){}render();}));
  document.getElementById('wishFetchAll')?.addEventListener('click',fetchAllWishInfo);
  document.getElementById('bookKeyBtn')?.addEventListener('click',openBookKeyModal);
  document.querySelectorAll('[data-wopen]').forEach(b=>{b.addEventListener('click',()=>openWishDetail(b.dataset.wopen));b.addEventListener('keydown',e=>{if(e.key==='Enter')openWishDetail(b.dataset.wopen)});});
  document.querySelectorAll('[data-wedit]').forEach(b=>b.addEventListener('click',()=>openWishModal(b.dataset.wedit)));
  document.querySelectorAll('[data-wbuy]').forEach(b=>b.addEventListener('click',()=>{
    const w=wishes.find(x=>x.id===b.dataset.wbuy); if(!w) return; const now=new Date().toISOString();
    if(w.status==='bought'){ w.status='want'; delete w.boughtAt; toast('ย้ายกลับไปรอซื้อ'); }
    else { w.status='bought'; w.boughtAt=now; toast('ย้ายไปรายการที่ซื้อแล้ว ✅'); }
    w.updatedAt=now; saveWish(); render();
    if(w.status==='bought') setTimeout(()=>askAddToLibrary(w),250);
  }));
  document.querySelectorAll('[data-wdel]').forEach(b=>b.addEventListener('click',()=>{
    const w=wishes.find(x=>x.id===b.dataset.wdel); if(!w) return;
    modal('ลบรายการนี้?', `<p style="font-size:13.5px;color:var(--ink-soft);margin:14px 0">ลบ "<b>${esc(w.title)}</b>" ออกจาก Wish List?</p>`, [
      {label:'ยกเลิก', ghost:true, onClick:closeModal},
      {label:'ลบ', onClick:()=>{ wishes=wishes.filter(x=>x.id!==w.id); try{ const m=loadInfo(); delete m[w.id]; saveInfo(m); }catch(e){} saveWish(); closeModal(); render(); }}
    ]);
  }));
}

function render(){
  try{ syncWishInfo(); }catch(e){}
  const root=document.getElementById('viewRoot');
  if(view.mode==='search'){ renderSearchView(); return; }
  if(bkTab==='library'){ document.getElementById('bookBack')?.remove(); renderLibraryView(); return; }
  root.innerHTML=`
    ${renderBkTabs()}
    <div class="mff-search-wrap">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input id="bookSearch" class="mff-search-input" placeholder="ค้นหาหนังสือ / ผู้แต่ง / ISBN …" autocomplete="off">
      <button type="button" class="mbk-search-submit" id="bookSearchSubmit" aria-label="ค้นหา">ค้นหา</button>
    </div>
    <div class="mbk-discovery-actions">
      <button type="button" id="mbkImportBook" class="mbk-import-primary">+ เพิ่มหนังสือ / นำเข้าปก</button>
      <button type="button" id="mbkBrowseBook" class="mbk-import-secondary">ค้นหาหนังสือออนไลน์ ↗</button>
    </div>
    ${renderGoalCard()}
    ${renderCoverMigrateBar()}
    ${renderWish()}
    ${SHELVES.map(sh=>renderShelf(sh)).join('')}
  `;
  document.getElementById('bookBack')?.remove();
  const input=document.getElementById('bookSearch');
  const submitHomeSearch=()=>{
    clearTimeout(searchTimer);
    const term=input.value.trim();
    if(!term) return;
    view={mode:'search'}; doSearch(term);
  };
  let homeComposing=false;
  const scheduleHomeSearch=()=>{
    clearTimeout(searchTimer); searchRequestId++;
    const term=input.value;
    if(homeComposing||!term.trim()) return;
    searchTimer=setTimeout(()=>{
      if(!homeComposing && term.trim() && input.value===term){ view={mode:'search'}; doSearch(term); }
    },BOOK_SEARCH_DEBOUNCE_MS);
  };
  input.addEventListener('compositionstart',()=>{homeComposing=true;clearTimeout(searchTimer);searchRequestId++;});
  input.addEventListener('compositionend',()=>{homeComposing=false;scheduleHomeSearch();});
  input.addEventListener('input',scheduleHomeSearch);
  input.addEventListener('keydown',e=>{ if(e.key==='Enter' && !e.isComposing){ e.preventDefault(); submitHomeSearch(); } });
  document.getElementById('bookSearchSubmit')?.addEventListener('click',submitHomeSearch);

  document.getElementById('mbkImportBook')?.addEventListener('click',()=>openCoverImportModal('reading'));
  document.getElementById('mbkBrowseBook')?.addEventListener('click',()=>{view={mode:'search'};render();});
  document.getElementById('mbkMigrateCovers')?.addEventListener('click',migrateCoversToDrive);
  wireBkTabs();
  wireShelfEvents();
  wireWish();
}



/* ===================== ห้องสมุดของฉัน (My Library) =====================
   เล่มเดียวกันกับชั้นอ่าน: ติดป้าย inLibrary หรือ status:'library' (อยู่เฉพาะห้องสมุด ไม่ขึ้นชั้นอ่าน)
   ข้อมูล (ชื่อ ผู้แต่ง สำนักพิมพ์ ปก ISBN ไฟล์ PDF) ใช้ร่วมกัน แก้ที่เดียวเปลี่ยนทุกที่ */
const LIB_FORMATS={paper:'เล่มจริง',ebook:'e-book',pdf:'PDF',audio:'หนังสือเสียง'};
const LIB_STATUS={library:'ยังไม่เคยอ่าน',queued:'รออ่าน',reading:'กำลังอ่าน',finished:'อ่านจบแล้ว'};
let bkTab='shelves', libFilter='all', libQuery='', libSort='new';
try{ bkTab=localStorage.getItem('mbk_tab')==='library'?'library':'shelves'; }catch(e){}
function inLib(b){ return !!(b&&(b.inLibrary||b.status==='library')); }
function libCols(b){ return [inLib(b)?'1':'',b.format||'',b.location||'',b.series||'',b.seriesNo||'',b.purchasedAt||'',b.price||'',b.store||'',b.tags||'',b.language||'']; }
function libFromRow(r){ const o={}; if(r[21]==='1'||r[21]===1||String(r[21]).toUpperCase()==='TRUE') o.inLibrary=true; ['format','location','series','seriesNo','purchasedAt','price','store','tags','language'].forEach((k,i)=>{ if(r[22+i]) o[k]=r[22+i]; }); return o; }
function isbnDigits(s){ return String(s||'').replace(/[^0-9Xx]/g,'').toUpperCase(); }
function findLibraryDuplicate(c,ignoreId){
  const ic=isbnDigits(c.isbn), tc=normalizeSearchTerm(String(c.title||'').replace(/\.pdf$/i,'')), ac=normalizeSearchTerm(c.author);
  return books.find(b=>{
    if(b.id===ignoreId||!inLib(b)) return false;
    if(ic&&isbnDigits(b.isbn)===ic) return true;
    const tb=normalizeSearchTerm(String(b.title||'').replace(/\.pdf$/i,'')), ab=normalizeSearchTerm(b.author);
    return !!tc&&tc===tb&&(!ac||!ab||ac===ab);
  });
}
function confirmDuplicate(dup,onYes){
  modal('มีเล่มนี้ในห้องสมุดแล้ว', `<p style="font-size:13.5px;color:var(--ink-soft);margin:14px 0;line-height:1.6">ในห้องสมุดมี “<b>${esc(dup.title)}</b>”${dup.author?' ('+esc(dup.author)+')':''} อยู่แล้ว<br>ต้องการเพิ่มซ้ำอีกเล่มไหม (เช่น มีหลายเล่ม)</p>`,
    [{label:'ยกเลิก',ghost:true,onClick:closeModal},{label:'เพิ่มซ้ำ',onClick:()=>{closeModal();onYes();}}]);
}
async function commitLib(msg){ saveCache(); render(); await syncSave(); if(msg) toast(msg); }
async function toggleLibrary(id){
  const b=books.find(x=>x.id===id); if(!b) return;
  if(b.status==='library'){ toast('เล่มนี้อยู่เฉพาะในห้องสมุด ใช้ปุ่ม × ในห้องสมุดเพื่อลบ'); return; }
  const now=new Date().toISOString();
  if(b.inLibrary){ delete b.inLibrary; b.updatedAt=now; await commitLib('นำออกจากห้องสมุดแล้ว (เล่มยังอยู่บนชั้นอ่าน)'); return; }
  const go=async()=>{ b.inLibrary=true; b.updatedAt=now; await commitLib('เพิ่มเข้าห้องสมุดแล้ว 📚'); };
  const dup=findLibraryDuplicate(b,b.id); if(dup) confirmDuplicate(dup,go); else go();
}
async function libStartReading(id){
  const b=books.find(x=>x.id===id); if(!b) return;
  const rereading=b.status==='finished';
  const doIt=async()=>{ const now=new Date().toISOString(); b.status='reading'; b.inLibrary=true; if(rereading) b.progress=0; else b.progress=Number(b.progress)||0; b.updatedAt=now; await commitLib(rereading?'เริ่มอ่านซ้ำ ย้ายไปชั้น “กำลังอ่าน” แล้ว':'ย้ายไปชั้น “กำลังอ่าน” แล้ว 📖'); };
  if(b.borrower){ modal('เล่มนี้ยืมให้คนอื่นอยู่', `<p style="font-size:13.5px;color:var(--ink-soft);margin:14px 0">“<b>${esc(b.title)}</b>” ยืมให้ ${esc(b.borrower)} อยู่ ยังจะเริ่มอ่านเลยไหม</p>`,[{label:'ยกเลิก',ghost:true,onClick:closeModal},{label:'เริ่มอ่าน',onClick:()=>{closeModal();doIt();}}]); return; }
  doIt();
}
async function libPutBack(id){
  const b=books.find(x=>x.id===id); if(!b) return;
  b.status='library'; b.inLibrary=true; b.updatedAt=new Date().toISOString();
  await commitLib('วางกลับห้องสมุดแล้ว (ออกจากชั้นอ่าน)');
}
function libRemoveAsk(id){
  const b=books.find(x=>x.id===id); if(!b) return;
  const only=b.status==='library';
  modal(only?'ลบหนังสือเล่มนี้?':'นำออกจากห้องสมุด?', `<p style="font-size:13.5px;color:var(--ink-soft);margin:14px 0;line-height:1.6">${only?`“<b>${esc(b.title)}</b>” อยู่เฉพาะในห้องสมุด การลบจะลบเล่มนี้ทั้งหมด`:`“<b>${esc(b.title)}</b>” จะถูกนำออกจากห้องสมุด แต่ยังอยู่บนชั้น “${esc(LIB_STATUS[b.status]||'')}” ตามเดิม`}</p>`,
    [{label:'ยกเลิก',ghost:true,onClick:closeModal},{label:only?'ลบ':'นำออก',onClick:async()=>{ closeModal(); if(only) books=books.filter(x=>x.id!==id); else{ delete b.inLibrary; b.updatedAt=new Date().toISOString(); } await commitLib(only?'ลบแล้ว':'นำออกจากห้องสมุดแล้ว'); }}]);
}
function wishLibBook(w){
  const info=loadInfo()[w.id]||{}, now=new Date().toISOString();
  return {id:uuid(),title:info.title||w.title||'หนังสือ',author:info.authors||w.author||'',publisher:info.publisher||'',pages:info.pages||'',isbn:info.isbn||'',desc:info.desc||w.desc||'',cover:info.cover||w.cover||'',sourceUrl:info.sourceUrl||info.link||'',
    status:'library',inLibrary:true,progress:0,purchasedAt:(w.boughtAt||now).slice(0,10),format:'paper',addedAt:now,updatedAt:now};
}
function wishToLibrary(w){
  const nb=wishLibBook(w);
  const make=async()=>{ books.push(nb); await commitLib('เพิ่ม “'+nb.title+'” เข้าห้องสมุดแล้ว 📚'); };
  const dup=findLibraryDuplicate(nb,''); if(dup) confirmDuplicate(dup,make); else make();
}
function askAddToLibrary(w){
  modal('เพิ่มเข้าห้องสมุดเลยไหม?', `<p style="font-size:13.5px;color:var(--ink-soft);margin:14px 0;line-height:1.6">ซื้อ “<b>${esc(w.title)}</b>” แล้ว<br>ต้องการเพิ่มเข้าห้องสมุดของฉัน พร้อมข้อมูลและรูปปกที่ดึงไว้ไหม</p>`,
    [{label:'ไม่ต้อง',ghost:true,onClick:closeModal},{label:'เพิ่มเข้าห้องสมุด',onClick:()=>{closeModal();wishToLibrary(w);}}]);
}
function renderBkTabs(){
  const n=books.filter(inLib).length;
  return `<div class="mbk-tabs" role="tablist"><button type="button" role="tab" data-bktab="shelves" class="${bkTab==='shelves'?'active':''}">📖 ชั้นอ่าน</button><button type="button" role="tab" data-bktab="library" class="${bkTab==='library'?'active':''}">📚 ห้องสมุด <span class="count">${n}</span></button></div>`;
}
function wireBkTabs(){
  document.querySelectorAll('[data-bktab]').forEach(b=>b.addEventListener('click',()=>{ bkTab=b.dataset.bktab; try{localStorage.setItem('mbk_tab',bkTab);}catch(e){} render(); window.scrollTo(0,0); }));
}
function libMatches(b,q){
  if(!q) return true; const s=normalizeSearchTerm([b.title,b.author,b.publisher,b.isbn,b.tags,b.series,b.location,b.store].join(' '));
  return q.split(' ').every(w=>s.includes(w));
}
function renderLibCard(b){
  const meta=(loadBookMetaCache()['title:'+normalizeSearchTerm(b.title)]||{}), cover=b.cover||meta.cover||'';
  const st=b.status, id=esc(b.id);
  const act= st==='reading' ? `<button type="button" class="l-act ghost" data-lputback="${id}">↩ <span class="lbl">วางกลับ</span></button>`
           : st==='finished' ? `<button type="button" class="l-act" data-lstart="${id}">🔁 <span class="lbl">อ่านซ้ำ</span></button>`
           : `<button type="button" class="l-act" data-lstart="${id}">📖 <span class="lbl">เริ่มอ่าน</span></button>`;
  const badges=[`<span class="mbk-badge st-${st}">${esc(LIB_STATUS[st]||st)}</span>`, b.format&&LIB_FORMATS[b.format]?`<span class="mbk-badge">${esc(LIB_FORMATS[b.format])}</span>`:'', b.borrower?`<span class="mbk-badge warn">ยืมอยู่</span>`:''].join('');
  return `<article class="mbk-cover-card mbk-lib-cov" data-id="${id}">
    <button class="mbk-cover-tap" type="button" data-bookdetail="${id}" aria-label="รายละเอียด ${esc(b.title)}">
      ${cover?`<img class="mbk-cover-img" src="${esc(cover)}" alt="ปก ${esc(b.title)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'">`:''}
      <span class="mbk-cover-placeholder" style="${cover?'display:none':''}">📚<small>เพิ่มรูปปก</small></span>
    </button>
    <button type="button" class="mbk-cover-title" data-bookdetail="${id}" style="display:block;width:100%;padding:0;border:0;background:transparent;text-align:left;cursor:pointer">${esc(b.title)}</button>
    <div class="mbk-cover-author">${esc(b.author||'—')}</div>
    <div class="mbk-cover-author mbk-lib-pub">${esc([b.publisher,b.series?(b.series+(b.seriesNo?' #'+b.seriesNo:'')):''].filter(Boolean).join(' · '))}</div>
    <div class="mbk-badges">${badges}</div>
    <div class="mbk-cover-tools">${act}<button type="button" class="b-detail" data-bookdetail="${id}">รายละเอียด</button><button type="button" class="b-del" data-lrm="${id}" aria-label="ลบ/นำออก">×</button></div>
  </article>`;
}
function renderLibraryView(){
  const root=document.getElementById('viewRoot');
  const all=books.filter(inLib), q=normalizeSearchTerm(libQuery);
  const cnt={unread:all.filter(b=>b.status==='library'||b.status==='queued').length,reading:all.filter(b=>b.status==='reading').length,finished:all.filter(b=>b.status==='finished').length};
  let list=all.filter(b=>libMatches(b,q)&&(libFilter==='all'||(libFilter==='unread'&&(b.status==='library'||b.status==='queued'))||(libFilter==='reading'&&b.status==='reading')||(libFilter==='finished'&&b.status==='finished')));
  const cmp={new:(a,b)=>String(b.addedAt||'').localeCompare(String(a.addedAt||'')),title:(a,b)=>String(a.title).localeCompare(String(b.title),'th'),author:(a,b)=>String(a.author||'~').localeCompare(String(b.author||'~'),'th')}[libSort]||(()=>0);
  list=list.slice().sort(cmp);
  let mode='grid';try{mode=localStorage.getItem('mbk_lib_view')||'grid';}catch(e){}
  const chip=(k,l,n)=>`<button type="button" data-lfilter="${k}" class="${libFilter===k?'active':''}">${l}${n!==undefined?` <small>${n}</small>`:''}</button>`;
  root.innerHTML=`${renderBkTabs()}
    ${renderLibPullBanner()}
    <div class="mff-shelf mbk-lib-shelf">
      <div class="mff-shelf-head"><h4>📚 ห้องสมุดของฉัน <span class="count">${all.length}</span></h4><button class="mff-shelf-add" id="mbkLibAdd">+ เพิ่มหนังสือ</button></div>
      <div class="mbk-toolrow"><button type="button" id="libPullBtn">📥 ดึงจากชั้นอ่าน</button><button type="button" id="libScan">📷 สแกน ISBN</button><button type="button" id="libImport">⬆️ นำเข้า CSV</button><button type="button" id="libExport">⬇️ ส่งออก</button><button type="button" id="libStats">📊 สถิติ</button></div>
      <div class="mbk-lib-stats">มี ${all.length} เล่ม · ยังไม่เคยอ่าน ${cnt.unread} · กำลังอ่าน ${cnt.reading} · อ่านจบ ${cnt.finished}</div>
      <div class="mbk-lib-search"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg><input id="libQ" value="${esc(libQuery)}" placeholder="ค้นหาในห้องสมุด (ชื่อ / ผู้แต่ง / สำนักพิมพ์ / แท็ก)" autocomplete="off"></div>
      <div class="mbk-chips">${chip('all','ทั้งหมด',all.length)}${chip('unread','ยังไม่เคยอ่าน',cnt.unread)}${chip('reading','กำลังอ่าน',cnt.reading)}${chip('finished','อ่านจบ',cnt.finished)}</div>
      <div class="mbk-shelf-viewbar"><select id="libSort" class="mbk-sort" aria-label="เรียงลำดับ"><option value="new" ${libSort==='new'?'selected':''}>เพิ่มล่าสุด</option><option value="title" ${libSort==='title'?'selected':''}>ชื่อเรื่อง ก-ฮ</option><option value="author" ${libSort==='author'?'selected':''}>ผู้แต่ง ก-ฮ</option></select><div class="mbk-view-toggle"><button type="button" data-lview="list" class="${mode==='list'?'active':''}"><svg class="bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg> รายการ</button><button type="button" data-lview="grid" class="${mode==='grid'?'active':''}"><svg class="bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg> ปกหนังสือ</button></div></div>
      ${list.length?`<div class="${mode==='list'?'mbk-shelf-list':'mbk-shelf-grid'}">${list.map(renderLibCard).join('')}</div>`:`<div class="mff-shelf-empty">${all.length?'ไม่พบหนังสือที่ตรงกับตัวกรอง':'ยังไม่มีหนังสือในห้องสมุด — กด “+ เพิ่มหนังสือ” หรือกด 📚 ที่หนังสือในชั้นอ่าน / ซื้อแล้วใน Wish List'}</div>`}
    </div>`;
  wireBkTabs();
  document.getElementById('mbkLibAdd')?.addEventListener('click',()=>openLibraryAddModal());
  document.getElementById('libScan')?.addEventListener('click',scanAddFlow);
  document.getElementById('libPullOpen')?.addEventListener('click',openLibPullModal);
  document.getElementById('libPullBtn')?.addEventListener('click',openLibPullModal);
  document.getElementById('libPullX')?.addEventListener('click',()=>{ try{ localStorage.setItem('mbk_lib_pull_dismiss',libPullSig(libPullCandidates())); }catch(e){} renderLibraryView(); });
  document.getElementById('libImport')?.addEventListener('click',openLibraryImportModal);
  document.getElementById('libExport')?.addEventListener('click',exportLibraryCsv);
  document.getElementById('libStats')?.addEventListener('click',openLibraryStats);
  let comp=false; const qi=document.getElementById('libQ');
  qi?.addEventListener('compositionstart',()=>comp=true); qi?.addEventListener('compositionend',()=>{comp=false;libQuery=qi.value;renderLibraryView();document.getElementById('libQ').focus();});
  qi?.addEventListener('input',()=>{ if(comp) return; libQuery=qi.value; const pos=qi.selectionStart; renderLibraryView(); const n=document.getElementById('libQ'); n.focus(); try{n.setSelectionRange(pos,pos);}catch(e){} });
  document.querySelectorAll('[data-lfilter]').forEach(b=>b.addEventListener('click',()=>{libFilter=b.dataset.lfilter;renderLibraryView();}));
  document.getElementById('libSort')?.addEventListener('change',e=>{libSort=e.target.value;renderLibraryView();});
  document.querySelectorAll('[data-lview]').forEach(b=>b.addEventListener('click',()=>{try{localStorage.setItem('mbk_lib_view',b.dataset.lview);}catch(e){}renderLibraryView();}));
  document.querySelectorAll('[data-lstart]').forEach(b=>b.addEventListener('click',()=>libStartReading(b.dataset.lstart)));
  document.querySelectorAll('[data-lputback]').forEach(b=>b.addEventListener('click',()=>libPutBack(b.dataset.lputback)));
  document.querySelectorAll('[data-lrm]').forEach(b=>b.addEventListener('click',()=>libRemoveAsk(b.dataset.lrm)));
  document.querySelectorAll('[data-edit]').forEach(b=>b.addEventListener('click',()=>openBookModal(b.dataset.edit)));
  document.querySelectorAll('[data-read]').forEach(b=>b.addEventListener('click',()=>openBookReader(b.dataset.read)));
  document.querySelectorAll('[data-bookdetail]').forEach(b=>b.addEventListener('click',()=>openShelfBookDetail(b.dataset.bookdetail)));
}
function openLibraryAddModal(pre){
  pre=pre||{};
  const f=(id,label,ph,extra)=>`<label>${label}<input id="${id}" placeholder="${ph||''}" ${extra||''}></label>`;
  const L=(id,label,ph,extra)=>`<label>${label}<input id="${id}" placeholder="${ph||''}" ${extra||''}></label>`;
  modal('เพิ่มหนังสือเข้าห้องสมุด', `<div class="lf">
    <div class="r2"><button type="button" id="lib_scan" class="lf-btn">📷 สแกน ISBN</button><button type="button" id="lib_find" class="lf-btn">🔎 ดึงข้อมูล / ปก</button></div>
    ${L('lib_title','ชื่อหนังสือ *','ชื่อเรื่อง','value="'+esc(pre.title||'')+'"')}
    ${L('lib_author','ผู้แต่ง','ผู้แต่ง','value="'+esc(pre.authors||pre.author||'')+'"')}
    <div class="r2">${L('lib_publisher','สำนักพิมพ์','สำนักพิมพ์','value="'+esc(pre.publisher||'')+'"')}${L('lib_isbn','ISBN','978…','inputmode="numeric" value="'+esc(pre.isbn||'')+'"')}</div>
    <div class="r2">${L('lib_pages','จำนวนหน้า','หน้า','type="number" inputmode="numeric" value="'+esc(pre.pages||'')+'"')}${L('lib_language','ภาษา','ไทย / EN')}</div>
    ${L('lib_cover','URL รูปปก','https://…','value="'+esc(pre.cover||'')+'"')}
    <div class="lf-cover"><div><input id="lib_coverFile" type="file" accept="image/*" hidden><button type="button" id="lib_coverUploadBtn" class="lf-btn">📷 อัปโหลดรูปปกจากเครื่อง</button><span class="lf-hint">JPG / PNG / WebP</span></div><div id="lib_coverPreview" class="lf-thumb">${pre.cover?`<img src="${esc(pre.cover)}" alt="ปก">`:'📕'}</div></div>
    <div class="r2"><label>รูปแบบ<select id="lib_format">${Object.entries(LIB_FORMATS).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label>${L('lib_location','ตำแหน่งเก็บ','ตู้ A ชั้น 2')}</div>
    <div class="r2 r21">${L('lib_series','ซีรีส์','ชื่อซีรีส์')}${L('lib_seriesNo','เล่มที่','1')}</div>
    <div class="r2">${L('lib_price','ราคา (บาท)','0','type="number" inputmode="decimal"')}${L('lib_purchasedAt','วันที่ซื้อ','','type="date"')}</div>
    <div class="r2">${L('lib_store','ร้านที่ซื้อ','ร้าน / ออนไลน์')}${L('lib_tags','แท็ก','นิยาย, สืบสวน')}</div>
    <label>เนื้อเรื่องย่อ<textarea id="lib_desc" rows="3" placeholder="เนื้อเรื่องย่อ / โน้ต (ไม่ใส่ก็ได้)">${esc(pre.desc||'')}</textarea></label>
  </div>`, [
    {label:'ยกเลิก',ghost:true,onClick:closeModal},
    {label:'เพิ่มเข้าห้องสมุด',onClick:()=>{
      const v=id=>(document.getElementById(id)?.value||'').trim();
      const title=v('lib_title'); if(!title){ toast('กรุณาใส่ชื่อหนังสือ'); return; }
      const now=new Date().toISOString();
      const nb={id:uuid(),title,author:v('lib_author'),publisher:v('lib_publisher'),pages:v('lib_pages'),isbn:v('lib_isbn'),cover:v('lib_cover'),status:'library',inLibrary:true,progress:0,
        format:v('lib_format'),location:v('lib_location'),language:v('lib_language'),series:v('lib_series'),seriesNo:v('lib_seriesNo'),price:v('lib_price'),purchasedAt:v('lib_purchasedAt'),store:v('lib_store'),tags:v('lib_tags'),desc:v('lib_desc'),addedAt:now,updatedAt:now};
      const add=async()=>{ books.push(nb); closeModal(); bkTab='library'; try{localStorage.setItem('mbk_tab','library');}catch(e){} await commitLib('เพิ่ม “'+title+'” เข้าห้องสมุดแล้ว 📚'); };
      const dup=findLibraryDuplicate(nb,''); if(dup) confirmDuplicate(dup,add); else add();
    }}
  ]);
  mbkBindCoverUpload('lib_coverFile','lib_coverUploadBtn','lib_cover','lib_coverPreview');
  document.getElementById('lib_scan').addEventListener('click',()=>openIsbnScanner(isbn=>{ const el=document.getElementById('lib_isbn'); if(el) el.value=isbn; document.getElementById('lib_find')?.click(); }));
  document.getElementById('lib_find').addEventListener('click',async()=>{
    const term=(document.getElementById('lib_title').value||'').trim()||(document.getElementById('lib_isbn').value||'').trim();
    if(!term){ toast('ใส่ชื่อหนังสือหรือ ISBN ก่อนค้นหา'); return; }
    const btn=document.getElementById('lib_find'); btn.disabled=true; btn.textContent='⏳ กำลังค้นหาข้อมูล...';
    try{ const found=await searchBooks(term,document.getElementById('lib_author').value.trim(),document.getElementById('lib_isbn').value.trim());
      if(!found.length){ toast('ไม่พบข้อมูลหนังสือ ลองค้นด้วยชื่อที่สั้นลงหรือ ISBN'); return; }
      const x=found[0], set=(id,val)=>{const el=document.getElementById(id); if(el&&val&&!el.value) el.value=val;};
      set('lib_title',x.title); set('lib_author',x.authors); set('lib_publisher',x.publisher); set('lib_pages',x.pages); set('lib_isbn',x.isbn); set('lib_cover',x.cover); { const dd=document.getElementById('lib_desc'); if(dd&&!dd.value&&x.desc) dd.value=x.desc; }
      if(x.cover){ document.getElementById('lib_coverPreview').innerHTML=`<img src="${esc(x.cover)}" alt="ปก">`; }
      toast('เติมข้อมูลจากผลค้นหาอันดับแรกแล้ว ตรวจสอบก่อนบันทึก');
    }catch(e){ toast('ค้นหาไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตหรือ API key'); }finally{ btn.disabled=false; btn.textContent='🔎 ดึงข้อมูลและปกจากชื่อ / ISBN'; }
  });
}

/* ===================== เฟส 2: สแกน ISBN / นำเข้า-ส่งออก CSV / สถิติ ===================== */
function stopScanner(){ const o=document.getElementById('mbkScan'); if(o){ try{ o._stream&&o._stream.getTracks().forEach(t=>t.stop()); }catch(e){} o._stop=true; o.remove(); } document.documentElement.style.overflow=''; }
function openIsbnScanner(onIsbn){
  const manual=(msg)=>{
    modal('พิมพ์ ISBN', `<p style="font-size:13px;color:var(--ink-soft);margin:12px 0">${esc(msg)}</p><label class="mbk-form"><span style="font-weight:600;font-size:13px">ISBN (13 หลัก)</span><input id="scanManual" inputmode="numeric" placeholder="978..." style="margin-top:6px"></label>`,
      [{label:'ยกเลิก',ghost:true,onClick:closeModal},{label:'ตกลง',onClick:()=>{ const v=isbnDigits(document.getElementById('scanManual').value); if(v.length<10){ toast('ISBN ไม่ถูกต้อง'); return; } closeModal(); onIsbn(v); }}]);
  };
  if(!('BarcodeDetector' in window)||!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){ manual('เบราว์เซอร์นี้ยังสแกนบาร์โค้ดไม่ได้ (ใช้ Chrome บน Android จะสแกนได้) พิมพ์เลข ISBN แทนได้เลย'); return; }
  stopScanner();
  const el=document.createElement('div'); el.id='mbkScan'; el.className='mbk-reader mbk-scan';
  el.innerHTML=`<div class="mbk-reader-bar"><button type="button" class="mbk-reader-x" aria-label="ปิด">✕</button><b>สแกนบาร์โค้ด ISBN</b><button type="button" class="mbk-reader-act" id="scanTyped">พิมพ์เอง</button></div><div class="mbk-scan-view"><video playsinline muted autoplay></video><div class="mbk-scan-box"></div></div><div class="mbk-reader-hint">เล็งบาร์โค้ดด้านหลังเล่ม (ขึ้นต้น 978 / 979) ให้อยู่ในกรอบ</div>`;
  document.body.appendChild(el); document.documentElement.style.overflow='hidden';
  el.querySelector('.mbk-reader-x').onclick=stopScanner;
  el.querySelector('#scanTyped').onclick=()=>{ stopScanner(); manual('พิมพ์เลข ISBN ที่อยู่ใต้บาร์โค้ด'); };
  (async()=>{
    try{
      const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}},audio:false}); if(el._stop){ stream.getTracks().forEach(t=>t.stop()); return; }
      el._stream=stream; const v=el.querySelector('video'); v.srcObject=stream; await v.play().catch(()=>{});
      const det=new BarcodeDetector({formats:['ean_13','ean_8','upc_a']});
      const loop=async()=>{
        if(el._stop||!document.body.contains(el)) return;
        try{ const r=await det.detect(v); const hit=r.map(x=>String(x.rawValue||'')).find(c=>/^97[89]\d{10}$/.test(c)); if(hit){ stopScanner(); toast('พบ ISBN '+hit); onIsbn(hit); return; } }catch(e){}
        setTimeout(loop,250);
      }; loop();
    }catch(e){ stopScanner(); manual('เปิดกล้องไม่ได้ ('+(e&&e.name||'error')+') พิมพ์เลข ISBN แทนได้เลย'); }
  })();
}
async function scanAddFlow(){
  openIsbnScanner(async isbn=>{
    const dup=findLibraryDuplicate({isbn},''); 
    toast('กำลังดึงข้อมูลหนังสือ...');
    let found=null; try{ const r=await searchBooks('', '', isbn); found=r&&r[0]; }catch(e){}
    if(!found) toast('ไม่พบข้อมูลของ ISBN นี้ กรอกเองต่อได้');
    openLibraryAddModal(Object.assign({isbn},found||{}));
    if(dup) setTimeout(()=>toast('หมายเหตุ: ISBN นี้มีอยู่ในห้องสมุดแล้ว'),1200);
  });
}


/* ---------- ดึงจากชั้นอ่าน + รายการที่ซื้อแล้ว เข้าห้องสมุดทีเดียว (มีหน้าตัวอย่างให้เลือกก่อน) ---------- */
function libPullCandidates(){
  const shelf=books.filter(b=>!inLib(b)&&['reading','queued','finished'].includes(b.status)).map(b=>({kind:'shelf',key:'s:'+b.id,b,dup:!!findLibraryDuplicate(b,b.id)}));
  const bought=wishes.filter(w=>w.status==='bought').map(w=>({kind:'wish',key:'w:'+w.id,w,nb:wishLibBook(w)})).map(x=>(x.dup=!!findLibraryDuplicate(x.nb,''),x)).filter(x=>!x.dup);
  return {shelf,bought,all:shelf.concat(bought)};
}
function libPullSig(c){ return c.all.map(x=>x.key).sort().join(','); }
function renderLibPullBanner(){
  const c=libPullCandidates(); if(!c.all.length) return '';
  let dismissed=''; try{ dismissed=localStorage.getItem('mbk_lib_pull_dismiss')||''; }catch(e){}
  if(dismissed===libPullSig(c)) return '';
  return `<div class="mbk-pull"><div><b>📥 พบ ${c.all.length} เล่มที่ยังไม่อยู่ในห้องสมุด</b><small>${c.shelf.length?`ชั้นอ่าน ${c.shelf.length} เล่ม`:''}${c.shelf.length&&c.bought.length?' · ':''}${c.bought.length?`ซื้อแล้ว ${c.bought.length} เล่ม`:''} — ดูตัวอย่างแล้วเลือกเพิ่มได้</small></div><button type="button" id="libPullOpen">ดูตัวอย่าง</button><button type="button" id="libPullX" class="x" aria-label="ซ่อน">✕</button></div>`;
}
function openLibPullModal(){
  const c=libPullCandidates(); if(!c.all.length){ toast('ไม่มีเล่มใหม่ให้ดึงเข้าห้องสมุด'); return; }
  const cover=x=>x.kind==='shelf'?(x.b.cover||''):(x.nb.cover||'');
  const title=x=>x.kind==='shelf'?x.b.title:x.nb.title;
  const author=x=>x.kind==='shelf'?(x.b.author||''):(x.nb.author||'');
  const tag=x=>x.kind==='shelf'?(LIB_STATUS[x.b.status]||''):'ซื้อแล้ว';
  const item=x=>`<label class="pull-item"><input type="checkbox" data-pk="${esc(x.key)}" ${x.dup?'':'checked'}><span class="pull-cov">${cover(x)?`<img src="${esc(cover(x))}" alt="" loading="lazy" onerror="this.remove()">`:'📕'}</span><span class="pull-txt"><b>${esc(title(x))}</b><small>${esc(author(x)||'—')}</small></span><span class="pull-tag ${x.dup?'dup':''}">${x.dup?'อาจซ้ำ':esc(tag(x))}</span></label>`;
  const group=(label,arr)=>arr.length?`<div class="pull-group"><h5>${label} <span>${arr.length}</span></h5>${arr.map(item).join('')}</div>`:'';
  modal('ดึงเข้าห้องสมุด', `<div class="pull">
      <p class="pull-note">เลือกเล่มที่จะเพิ่มเข้าห้องสมุด — ข้อมูลทั้งหมดของเล่มบนชั้นอ่าน (ชื่อ ผู้แต่ง สำนักพิมพ์ ปก ไฟล์ PDF) จะตามไปด้วย เล่มจากรายการที่ซื้อแล้วจะนำข้อมูลที่ดึงไว้ไปสร้างเป็นเล่มในห้องสมุด ยังไม่มีอะไรถูกเพิ่มจนกว่าจะกดยืนยัน</p>
      <div class="pull-sum"><span>ชั้นอ่าน <b>${c.shelf.length}</b></span><span>ซื้อแล้ว <b>${c.bought.length}</b></span><span>รวม <b id="pullCnt">${c.all.filter(x=>!x.dup).length}</b> ที่เลือก</span><button type="button" id="pullAll">เลือกทั้งหมด</button><button type="button" id="pullNone">ไม่เลือก</button></div>
      ${group('📖 จากชั้นอ่าน',c.shelf)}${group('🛒 จากรายการที่ซื้อแล้ว',c.bought)}
    </div>`,
    [{label:'ยกเลิก',ghost:true,onClick:closeModal},{label:'เพิ่มเข้าห้องสมุด',onClick:async()=>{
      const on=new Set([...document.querySelectorAll('[data-pk]:checked')].map(i=>i.dataset.pk)); if(!on.size){ toast('ยังไม่ได้เลือกหนังสือ'); return; }
      const now=new Date().toISOString(); let n=0;
      c.shelf.forEach(x=>{ if(on.has(x.key)){ x.b.inLibrary=true; x.b.updatedAt=now; n++; } });
      c.bought.forEach(x=>{ if(on.has(x.key)){ books.push(x.nb); n++; } });
      closeModal(); await commitLib('เพิ่ม '+n+' เล่มเข้าห้องสมุดแล้ว 📚');
    }}]);
  const upd=()=>{ const el=document.getElementById('pullCnt'); if(el) el.textContent=document.querySelectorAll('[data-pk]:checked').length; };
  document.querySelectorAll('[data-pk]').forEach(i=>i.addEventListener('change',upd));
  document.getElementById('pullAll')?.addEventListener('click',()=>{ document.querySelectorAll('[data-pk]').forEach(i=>i.checked=true); upd(); });
  document.getElementById('pullNone')?.addEventListener('click',()=>{ document.querySelectorAll('[data-pk]').forEach(i=>i.checked=false); upd(); });
}
/* ---------- CSV ---------- */
function parseCsv(text){
  text=String(text||'').replace(/^\uFEFF/,'');
  const first=text.split(/\r?\n/,1)[0]||''; const delim=(first.match(/\t/g)||[]).length>(first.match(/,/g)||[]).length?'\t':((first.match(/;/g)||[]).length>(first.match(/,/g)||[]).length?';':',');
  const rows=[]; let row=[],cur='',q=false;
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(q){ if(c==='"'){ if(text[i+1]==='"'){cur+='"';i++;} else q=false; } else cur+=c; }
    else if(c==='"') q=true;
    else if(c===delim){ row.push(cur); cur=''; }
    else if(c==='\n'||c==='\r'){ if(c==='\r'&&text[i+1]==='\n') i++; row.push(cur); cur=''; if(row.some(x=>x.trim()!=='')) rows.push(row); row=[]; }
    else cur+=c;
  }
  row.push(cur); if(row.some(x=>x.trim()!=='')) rows.push(row);
  return rows;
}
function csvCell(v){ v=String(v==null?'':v); return /[",\n\r]/.test(v)?'"'+v.replace(/"/g,'""')+'"':v; }
const CSV_COLS=[['title','ชื่อเรื่อง'],['author','ผู้แต่ง'],['publisher','สำนักพิมพ์'],['isbn','ISBN'],['pages','จำนวนหน้า'],['format','รูปแบบ'],['location','ตำแหน่งเก็บ'],['series','ซีรีส์'],['seriesNo','เล่มที่'],['price','ราคา'],['purchasedAt','วันที่ซื้อ'],['store','ร้านที่ซื้อ'],['tags','แท็ก'],['language','ภาษา'],['status','สถานะ'],['cover','URL รูปปก']];
const CSV_SYN={title:['title','ชื่อเรื่อง','ชื่อหนังสือ','ชื่อ','name','book'],author:['author','authors','ผู้แต่ง','ผู้เขียน','นักเขียน'],publisher:['publisher','สำนักพิมพ์','สนพ'],isbn:['isbn','isbn13'],pages:['pages','pagecount','จำนวนหน้า','หน้า'],format:['format','รูปแบบ','ประเภท'],location:['location','ตำแหน่งเก็บ','ตำแหน่ง','ที่เก็บ','ชั้นวาง'],series:['series','ซีรีส์','ซีรีย์'],seriesNo:['seriesno','series no','เล่มที่','เล่ม','ลำดับ'],price:['price','ราคา'],purchasedAt:['purchasedat','วันที่ซื้อ','date','วันที่'],store:['store','ร้านที่ซื้อ','ร้าน','แหล่งที่ซื้อ'],tags:['tags','tag','แท็ก','หมวด','หมวดหมู่'],language:['language','ภาษา'],status:['status','สถานะ'],cover:['cover','coverurl','url รูปปก','รูปปก','ปก','image']};
function csvFormat(v){ v=String(v||'').toLowerCase(); if(/pdf/.test(v)) return 'pdf'; if(/e-?book|อีบุ๊ก|digital|ดิจิทัล/.test(v)) return 'ebook'; if(/audio|เสียง/.test(v)) return 'audio'; if(v) return 'paper'; return ''; }
function csvStatus(v){ v=String(v||'').toLowerCase(); if(/จบ|finish|read\b|done/.test(v)) return 'finished'; if(/กำลัง|reading/.test(v)) return 'reading'; if(/รออ่าน|queue|to-?read/.test(v)) return 'queued'; return 'library'; }
function csvToBooks(rows){
  if(!rows.length) return {items:[],map:{}};
  const head=rows[0].map(h=>String(h).trim().toLowerCase().replace(/\s+/g,' '));
  const idx={}; Object.entries(CSV_SYN).forEach(([k,syn])=>{ const i=head.findIndex(h=>syn.includes(h)); if(i>-1) idx[k]=i; });
  if(idx.title===undefined) return {items:[],map:idx,error:'ไม่พบคอลัมน์ “ชื่อเรื่อง” (title) ในแถวแรกของไฟล์'};
  const now=new Date().toISOString(), items=[];
  rows.slice(1).forEach(r=>{
    const g=k=>idx[k]===undefined?'':String(r[idx[k]]||'').trim(); const title=g('title'); if(!title) return;
    items.push({id:uuid(),title,author:g('author'),publisher:g('publisher'),isbn:g('isbn'),pages:g('pages'),format:csvFormat(g('format')),location:g('location'),series:g('series'),seriesNo:g('seriesNo'),price:g('price'),purchasedAt:g('purchasedAt'),store:g('store'),tags:g('tags'),language:g('language'),cover:g('cover'),
      status:csvStatus(g('status')),inLibrary:true,progress:0,addedAt:now,updatedAt:now});
  });
  return {items,map:idx};
}
function downloadText(name,text,mime){ const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([text],{type:mime||'text/csv;charset=utf-8'})); a.download=name; document.body.appendChild(a); a.click(); setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove();},500); }
function libraryCsv(){
  const head=CSV_COLS.map(c=>c[1]).join(',');
  const lines=books.filter(inLib).map(b=>CSV_COLS.map(([k])=>csvCell(k==='format'?(LIB_FORMATS[b.format]||''):k==='status'?(LIB_STATUS[b.status]||''):k==='cover'?(isDataCover(b.cover)?'':(b.cover||'')):b[k])).join(','));
  return '\uFEFF'+[head].concat(lines).join('\r\n');
}
function exportLibraryCsv(){
  const n=books.filter(inLib).length; if(!n){ toast('ยังไม่มีหนังสือในห้องสมุดให้ส่งออก'); return; }
  downloadText('my-library-'+new Date().toISOString().slice(0,10)+'.csv',libraryCsv()); toast('ส่งออก '+n+' เล่มเป็น CSV แล้ว (เปิดใน Excel / Google Sheets ได้)');
}
function openLibraryImportModal(){
  modal('นำเข้าหนังสือจากไฟล์ CSV', `<div class="mbk-form"><p style="font-size:13px;color:var(--ink-soft);line-height:1.6;margin:10px 0">ใช้ไฟล์ CSV (ถ้าเป็น Excel ให้ “บันทึกเป็น CSV UTF-8” ก่อน) แถวแรกเป็นหัวคอลัมน์ ต้องมี “ชื่อเรื่อง” อย่างน้อย คอลัมน์อื่นเลือกใส่ได้ (ผู้แต่ง สำนักพิมพ์ ISBN จำนวนหน้า รูปแบบ ตำแหน่งเก็บ ซีรีส์ เล่มที่ ราคา วันที่ซื้อ ร้านที่ซื้อ แท็ก ภาษา สถานะ URL รูปปก)</p>
    <button type="button" id="csvTpl" class="mff-btn mff-btn-ghost" style="width:100%;margin:2px 0 8px">📄 ดาวน์โหลดไฟล์ตัวอย่าง</button>
    <input id="csvFile" type="file" accept=".csv,text/csv,text/plain" hidden><button type="button" id="csvPick" class="mbk-cover-upload-btn" style="width:100%">เลือกไฟล์ CSV</button>
    <div id="csvPreview" class="mbk-csv-preview"></div></div>`, [{label:'ปิด',ghost:true,onClick:closeModal},{label:'นำเข้า',onClick:()=>document.getElementById('csvDo')?.click()}]);
  let parsed=null;
  document.getElementById('csvTpl').onclick=()=>downloadText('library-template.csv','\uFEFF'+CSV_COLS.map(c=>c[1]).join(',')+'\r\n'+['ตัวอย่าง: หนังสือของฉัน','ผู้แต่งตัวอย่าง','สำนักพิมพ์ตัวอย่าง','9781234567897','320','เล่มจริง','ตู้ A ชั้น 2','','','250','2026-01-15','ร้านหนังสือ','นิยาย,สืบสวน','ไทย','ยังไม่เคยอ่าน',''].map(csvCell).join(','));
  document.getElementById('csvPick').onclick=()=>document.getElementById('csvFile').click();
  document.getElementById('csvFile').onchange=async e=>{
    const f=e.target.files&&e.target.files[0]; if(!f) return;
    const text=await f.text(); const res=csvToBooks(parseCsv(text)); const box=document.getElementById('csvPreview');
    if(res.error){ box.innerHTML=`<p class="err">${esc(res.error)}</p>`; parsed=null; return; }
    const dups=res.items.filter(b=>findLibraryDuplicate(b,'')).length;
    parsed=res; box.innerHTML=`<p><b>${esc(f.name)}</b><br>พบ ${res.items.length} เล่ม${dups?` · ซ้ำกับที่มีอยู่ ${dups} เล่ม`:''}</p><label class="mbk-check"><input type="checkbox" id="csvSkip" checked> ข้ามเล่มที่ซ้ำ (ISBN หรือชื่อ+ผู้แต่งเดียวกัน)</label><button type="button" id="csvDo" hidden></button><div class="mbk-csv-sample">${res.items.slice(0,3).map(b=>`• ${esc(b.title)}${b.author?' — '+esc(b.author):''}`).join('<br>')}${res.items.length>3?'<br>…':''}</div>`;
    document.getElementById('csvDo').onclick=async()=>{
      if(!parsed||!parsed.items.length){ toast('ยังไม่มีข้อมูลให้นำเข้า'); return; }
      const skip=document.getElementById('csvSkip')?.checked; let added=0, skipped=0;
      parsed.items.forEach(b=>{ if(skip&&findLibraryDuplicate(b,'')){ skipped++; return; } books.push(b); added++; });
      closeModal(); bkTab='library'; try{localStorage.setItem('mbk_tab','library');}catch(e){}
      await commitLib('นำเข้า '+added+' เล่มแล้ว'+(skipped?' (ข้ามที่ซ้ำ '+skipped+')':''));
    };
  };
}

/* ---------- สถิติ ---------- */
function openLibraryStats(){
  const all=books.filter(inLib); if(!all.length){ toast('ยังไม่มีหนังสือในห้องสมุด'); return; }
  const top=(fn,n)=>{ const m={}; all.forEach(b=>{ String(fn(b)||'').split(',').map(s=>s.trim()).filter(Boolean).forEach(k=>{m[k]=(m[k]||0)+1;}); }); return Object.entries(m).sort((a,b)=>b[1]-a[1]).slice(0,n); };
  const bar=(rows)=>{ const mx=Math.max(1,...rows.map(r=>r[1])); return rows.length?rows.map(([k,v])=>`<div class="mbk-stat-row"><span class="k">${esc(k)}</span><span class="b"><i style="width:${Math.round(v/mx*100)}%"></i></span><span class="v">${v}</span></div>`).join(''):'<div class="mbk-stat-empty">ยังไม่มีข้อมูล</div>'; };
  const value=all.reduce((s,b)=>s+(Number(String(b.price||'').replace(/[^0-9.]/g,''))||0),0);
  const st={}; all.forEach(b=>{ const k=LIB_STATUS[b.status]||b.status; st[k]=(st[k]||0)+1; });
  modal('สถิติห้องสมุด', `<div class="mbk-stats"><div class="mbk-stat-big"><div><b>${all.length}</b><span>เล่มทั้งหมด</span></div><div><b>${value?value.toLocaleString('th-TH'):'—'}</b><span>มูลค่า (บาท)</span></div><div><b>${all.filter(b=>b.status==='finished').length}</b><span>อ่านจบแล้ว</span></div></div>
    <h5>สถานะการอ่าน</h5>${bar(Object.entries(st))}<h5>รูปแบบ</h5>${bar(top(b=>LIB_FORMATS[b.format]||'ไม่ระบุ',5))}<h5>สำนักพิมพ์ยอดนิยม</h5>${bar(top(b=>b.publisher,5))}<h5>ผู้แต่งที่มีมากสุด</h5>${bar(top(b=>b.author,5))}<h5>แท็ก</h5>${bar(top(b=>b.tags,6))}</div>`, [{label:'ปิด',ghost:true,onClick:closeModal}]);
}
/* ===================== ความคืบหน้า / การยืม / เป้าหมายการอ่าน ===================== */
const BK_MON=['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
function bookExtras(r){
  const o={};
  if(r[10]!==undefined&&r[10]!=='') o.progress=Number(r[10])||0;
  if(r[11]) o.borrower=r[11];
  if(r[12]) o.dueDate=r[12];
  if(r[13]) o.finishedAt=r[13];
  if(r[14]) o.cover=r[14];
  if(r[15]) o.sourceUrl=r[15];
  if(r[16]) o.author=r[16]; if(r[17]) o.publisher=r[17]; if(r[18]) o.pages=r[18]; if(r[19]) o.isbn=r[19]; if(r[20]) o.rating=Number(r[20])||0;
  Object.assign(o,libFromRow(r)); if(r[31]) o.desc=r[31];
  return o;
}
function bkDaysTo(iso){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso||''); if(!m) return null;
  const d=new Date(+m[1],+m[2]-1,+m[3]), n=new Date(); n.setHours(0,0,0,0);
  return Math.round((d-n)/86400000);
}
function bkFmtDate(iso){
  const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso||''); if(!m) return '';
  return (+m[3])+' '+BK_MON[+m[2]-1]+' '+(+m[1]+543);
}
function bookMetaHtml(b){
  const pr=Math.max(0,Math.min(100,Number(b.progress)||0));
  return (b.status==='reading'||(pr>0&&b.status!=='finished'))?`<div class="mbk-meta"><div class="mbk-prog"><div class="mbk-bar"><i style="width:${pr}%"></i></div><span>อ่านแล้ว ${pr}%</span></div></div>`:'';
}

function renderGoalCard(){
  const yr=new Date().getFullYear();
  let g=null;try{g=window.MFFSettings&&MFFSettings.get('readingGoal',null);}catch(e){}
  const target=(g&&g.year===yr)?Number(g.target)||0:0;
  const done=books.filter(x=>x.status==='finished'&&String(x.finishedAt||'').slice(0,4)===String(yr)).length;
  return `<div class="mbk-goal"><button type="button" id="mbkGoalBtn" class="mbk-goal-set">🎯 ${target?`เป้าหมายอ่าน ${done}/${target} เล่ม`:'ตั้งเป้าหมายการอ่านปีนี้'}</button></div>`;
}

function openGoalModal(){
  const yr=new Date().getFullYear(); let g=null; try{ g=MFFSettings.get('readingGoal',null); }catch(e){}
  const cur=(g&&g.year===yr)?g.target:12;
  modal('เป้าหมายการอ่านปี '+(yr+543), `<div class="mbk-form"><label>อ่านให้จบกี่เล่มในปีนี้<input id="mbkTarget" type="number" inputmode="numeric" min="1" max="999" value="${cur}"></label></div>`, [
    {label:'ยกเลิก', ghost:true, onClick:closeModal},
    {label:'บันทึก', onClick:()=>{
      const t=Math.max(1,parseInt(document.getElementById('mbkTarget').value,10)||0);
      try{ MFFSettings.set('readingGoal',{year:yr,target:t}); }catch(e){}
      closeModal(); render();
    }}
  ]);
}
/* Local cover upload: compress image so it remains safe for Sheets sync */
async function mbkImageFileToDataUrl(file){
  if(!file||!file.type||!file.type.startsWith('image/')) throw new Error('เลือกไฟล์รูปภาพเท่านั้น');
  if(file.size>12*1024*1024) throw new Error('รูปต้นฉบับใหญ่เกิน 12MB');
  const raw=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(new Error('อ่านไฟล์รูปไม่สำเร็จ'));r.readAsDataURL(file);});
  const img=await new Promise((resolve,reject)=>{const i=new Image();i.onload=()=>resolve(i);i.onerror=()=>reject(new Error('เปิดรูปภาพไม่ได้'));i.src=raw;});
  let scale=Math.min(1,720/img.width,1080/img.height),canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.round(img.width*scale));canvas.height=Math.max(1,Math.round(img.height*scale));
  let ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
  let q=.78,out=canvas.toDataURL('image/jpeg',q);
  while(out.length>42000&&q>.38){q-=.08;out=canvas.toDataURL('image/jpeg',q);}
  while(out.length>42000&&canvas.width>240){canvas.width=Math.round(canvas.width*.82);canvas.height=Math.round(canvas.height*.82);ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);out=canvas.toDataURL('image/jpeg',Math.max(.38,q));}
  if(out.length>48000)throw new Error('รูปนี้ยังใหญ่เกินระบบ กรุณาเลือกรูปที่เล็กลง');
  return out;
}

/* ===================== รูปปกเก็บใน Google Drive (แทน data URL ในเซลล์ชีต) =====================
   - อัปโหลดรูปไปโฟลเดอร์ "Suksan Book Covers" ใน Drive ของคุณ (สิทธิ์ drive.file เห็นเฉพาะไฟล์ที่แอปสร้าง)
   - ตั้งให้ "ใครมีลิงก์ดูได้" เฉพาะไฟล์รูปปก เพื่อให้ <img> แสดงได้ทุกเครื่องโดยไม่ต้องล็อกอิน
   - เก็บเป็น URL สั้นๆ ในชีต (CoverURL) ไม่ใช้ data URL ยาวๆ อีก */
const COVER_SCOPE='https://www.googleapis.com/auth/drive.file';
const COVER_FOLDER_NAME='Suksan Book Covers', COVER_FOLDER_KEY='mbk_cover_folder_id_v1';
let coverToken=null, coverTokenExp=0, coverClient=null;
function isDataCover(c){ return /^data:image\//i.test(c||''); }
function coverUrlFromId(id){ return 'https://lh3.googleusercontent.com/d/'+id+'=w600'; }
function dataUrlToBlob(d){ const m=/^data:([^;,]+)(;base64)?,(.*)$/s.exec(d||''); if(!m) throw new Error('รูปไม่ถูกต้อง'); const bin=m[2]?atob(m[3]):decodeURIComponent(m[3]); const u8=new Uint8Array(bin.length); for(let i=0;i<bin.length;i++)u8[i]=bin.charCodeAt(i); return new Blob([u8],{type:m[1]}); }
/* ขอสิทธิ์ drive.file — เรียกจากการกดปุ่มของผู้ใช้เท่านั้น (กัน popup ถูกบล็อก) */
function ensureCoverToken(interactive){
  if(coverToken && Date.now()<coverTokenExp) return Promise.resolve(coverToken);
  if(!interactive) return Promise.resolve(null);
  const cid=getGoogleClientId();
  if(!cid || !window.google?.accounts?.oauth2){ toast('กรุณาเชื่อมต่อ Google ก่อน (Client ID เดียวกับโมดูลอื่น)'); return Promise.resolve(null); }
  return new Promise(resolve=>{
    let done=false; const fin=v=>{ if(!done){ done=true; resolve(v); } };
    try{
      coverClient=google.accounts.oauth2.initTokenClient({client_id:cid,scope:COVER_SCOPE,callback:r=>{
        if(r.error){ fin(null); return; }
        coverToken=r.access_token; coverTokenExp=Date.now()+Math.max(60,(Number(r.expires_in)||3600)-60)*1000; fin(coverToken);
      }});
      coverClient.requestAccessToken({prompt:''});
    }catch(e){ fin(null); }
    setTimeout(()=>fin(coverToken),20000);
  });
}
async function coverApi(url,opts){
  const r=await fetch(url,Object.assign({},opts,{headers:Object.assign({Authorization:'Bearer '+coverToken},(opts&&opts.headers)||{})}));
  if(r.status===401||r.status===403){ coverToken=null; throw new Error('สิทธิ์ Drive ไม่พอหรือหมดอายุ กดอีกครั้งเพื่ออนุญาต'); }
  if(!r.ok) throw new Error('Drive ตอบกลับ '+r.status);
  return r.json();
}
async function ensureCoverFolder(){
  let id=''; try{ id=localStorage.getItem(COVER_FOLDER_KEY)||''; }catch(e){}
  if(id){ try{ const f=await coverApi('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id)+'?fields=id,trashed'); if(f&&!f.trashed) return id; id=''; }catch(e){ if(!coverToken) throw e; id=''; } }
  const q=encodeURIComponent("name='"+COVER_FOLDER_NAME+"' and mimeType='application/vnd.google-apps.folder' and trashed=false");
  const l=await coverApi('https://www.googleapis.com/drive/v3/files?q='+q+'&fields=files(id)&spaces=drive');
  id=(l.files&&l.files[0]&&l.files[0].id)||'';
  if(!id){ const c=await coverApi('https://www.googleapis.com/drive/v3/files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:COVER_FOLDER_NAME,mimeType:'application/vnd.google-apps.folder'})}); id=c.id; }
  try{ localStorage.setItem(COVER_FOLDER_KEY,id); }catch(e){}
  return id;
}
async function uploadCoverBlobToDrive(blob,name){
  const folder=await ensureCoverFolder();
  const meta={name:(name||'cover')+'.jpg',parents:[folder],mimeType:blob.type||'image/jpeg'};
  const form=new FormData(); form.append('metadata',new Blob([JSON.stringify(meta)],{type:'application/json'})); form.append('file',blob);
  const f=await coverApi('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',{method:'POST',body:form});
  await coverApi('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(f.id)+'/permissions?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({role:'reader',type:'anyone'})});
  return coverUrlFromId(f.id);
}
/* ย้ายรูปปกที่เป็น data URL ทั้งหมดไป Drive แล้วแทนด้วย URL */
/* รูปปก Wish List: เก็บใน info map (ในเครื่อง) + สำเนา URL ใน wish.cover เพื่อซิงก์ขึ้นชีต */
function wishCoverOf(w){ const d=loadInfo()[w.id]||{}; return d.cover||w.cover||''; }
function normalizeWishCovers(){
  let changed=false; const info=loadInfo();
  wishes.forEach(w=>{ const c=(info[w.id]||{}).cover||''; if(c&&!isDataCover(c)&&w.cover!==c){ w.cover=c; changed=true; } });
  if(changed){ try{ localStorage.setItem(WISH_KEY,JSON.stringify(wishes)); localStorage.setItem(WISH_DIRTY,'1'); }catch(e){} }
}
function countDataCovers(){ return books.filter(b=>isDataCover(b.cover)).length+wishes.filter(w=>isDataCover(wishCoverOf(w))).length; }
async function migrateCoversToDrive(){
  const targets=books.filter(b=>isDataCover(b.cover));
  const wTargets=wishes.filter(w=>isDataCover(wishCoverOf(w)));
  if(!targets.length&&!wTargets.length){ toast('ไม่มีรูปปกที่ต้องย้าย'); return; }
  const tok=await ensureCoverToken(true); if(!tok){ toast('ยังไม่ได้รับสิทธิ์ Drive — กดอนุญาตแล้วลองใหม่'); return; }
  let ok=0, fail=0; const total=targets.length+wTargets.length;
  for(const b of targets){
    try{ toast('กำลังย้ายรูปปก '+(ok+fail+1)+'/'+total+' ...'); b.cover=await uploadCoverBlobToDrive(dataUrlToBlob(b.cover),'cover-'+b.id); b.updatedAt=new Date().toISOString(); ok++; saveCache(); }
    catch(e){ fail++; if(!coverToken) break; }
  }
  let wOk=0;
  for(const w of wTargets){
    if(!coverToken) break;
    try{ toast('กำลังย้ายรูปปก Wish List '+(ok+wOk+fail+1)+'/'+total+' ...'); const url=await uploadCoverBlobToDrive(dataUrlToBlob(wishCoverOf(w)),'wish-'+w.id); const info=loadInfo(); info[w.id]=Object.assign({},info[w.id],{cover:url}); saveInfo(info); w.cover=url; w.updatedAt=new Date().toISOString(); wOk++; saveWish(); }
    catch(e){ fail++; }
  }
  ok+=wOk;
  if(ok){ await syncSave(); }
  toast(fail?`ย้ายสำเร็จ ${ok} / ไม่สำเร็จ ${fail} เล่ม — ลองกดอีกครั้ง`:`ย้ายรูปปก ${ok} เล่มไป Google Drive แล้ว ✅ กด Smart Sync ที่ Settings เพื่อซิงก์`);
  render();
}
function renderCoverMigrateBar(){
  const n=countDataCovers(); if(!n) return '';
  return `<div class="mbk-migrate"><div><b>☁️ รูปปก ${n} เล่มยังเก็บในเครื่อง/ชีต</b><small>ย้ายไป Google Drive แล้วใช้ลิงก์แทน ซิงก์เร็วขึ้นและรูปไม่หาย</small></div><button type="button" id="mbkMigrateCovers">ย้ายไป Drive</button></div>`;
}
function mbkBindCoverUpload(inputId,buttonId,urlInputId,previewId){
  const input=document.getElementById(inputId),button=document.getElementById(buttonId),url=document.getElementById(urlInputId),preview=document.getElementById(previewId);
  if(!input||!button||!url)return;
  button.addEventListener('click',()=>input.click());
  input.addEventListener('change',async()=>{
    const file=input.files&&input.files[0];if(!file)return;
    button.disabled=true;button.textContent='กำลังเตรียมรูป...';
    try{let data=await mbkImageFileToDataUrl(file),shown=data,viaDrive=false;if(coverToken&&Date.now()<coverTokenExp){try{data=await uploadCoverBlobToDrive(dataUrlToBlob(shown),'cover-'+Date.now());viaDrive=true;}catch(e){}}url.value=data;if(preview)preview.innerHTML=`<img src="${shown}" alt="ตัวอย่างปกที่อัปโหลด">`;toast(viaDrive?'อัปโหลดรูปปกไป Google Drive แล้ว อย่าลืมกดบันทึก':'เพิ่มรูปปกแล้ว (เก็บในเครื่องก่อน) • ใช้ปุ่ม “ย้ายไป Drive” เพื่อเก็บเป็นลิงก์');}
    catch(e){toast(e.message||'อัปโหลดรูปไม่สำเร็จ');}
    finally{button.disabled=false;button.textContent='📷 อัปโหลดรูปปกจากเครื่อง';input.value='';}
  });
}

function openBookModal(id){
  const bk=books.find(x=>x.id===id); if(!bk) return;
  const pr=Math.max(0,Math.min(100,Number(bk.progress)||0));
  modal(bk.title, `<div class="mbk-form lf">
      <label>ชื่อหนังสือ<input id="mbkTitle" value="${esc(bk.title||'')}" placeholder="ชื่อหนังสือ"></label>
      <label>ผู้แต่ง<input id="mbkAuthor" value="${esc(bk.author||'')}" placeholder="ผู้แต่ง"></label>
      <label>URL รูปปก<input id="mbkCover" value="${esc(bk.cover||'')}" placeholder="วาง URL หรืออัปโหลดรูปด้านล่าง"></label>
      <div class="mbk-cover-upload-row"><input id="mbkCoverFile" type="file" accept="image/*" hidden><button type="button" id="mbkCoverUploadBtn" class="mbk-cover-upload-btn">📷 อัปโหลดรูปปกจากเครื่อง</button><span class="mbk-cover-upload-hint">เลือก JPG / PNG / WebP</span></div>
      <div id="mbkEditCoverPreview" class="mbk-cover-preview">${bk.cover?`<img src="${esc(bk.cover)}" alt="ปกหนังสือ" onerror="this.parentNode.textContent='โหลดปกไม่สำเร็จ'">`:'📕<span>ตัวอย่างปกจะแสดงตรงนี้</span>'}</div>
      <label>ลิงก์ร้านค้า<input id="mbkSource" value="${esc(bk.sourceUrl||'')}" placeholder="ลิงก์ร้านค้าหรือแหล่งข้อมูล"></label>
      <button type="button" id="mbkFindMetadata" class="mff-btn mff-btn-ghost" style="width:100%;margin:5px 0 8px">🔎 ค้นหาข้อมูลหนังสือและปก</button>
      <div class="mbk-book-extra"><label>สำนักพิมพ์<input id="mbkPublisher" value="${esc(bk.publisher||'')}" placeholder="สำนักพิมพ์"></label><label>จำนวนหน้า<input id="mbkPages" type="number" value="${esc(bk.pages||'')}" placeholder="จำนวนหน้า"></label><label>ISBN<input id="mbkISBN" value="${esc(bk.isbn||'')}" placeholder="ISBN"></label></div>
      <label>เนื้อเรื่องย่อ / เนื้อหา<textarea id="mbkDesc" rows="5" placeholder="สรุปเนื้อเรื่อง เนื้อหา หรือโน้ตของเล่มนี้">${esc(bk.desc||'')}</textarea></label>
      <label>ชั้นหนังสือ<select id="mbkShelf"><option value="library" ${bk.status==='library'?'selected':''}>📚 ห้องสมุดเท่านั้น (ไม่ขึ้นชั้นอ่าน)</option>${SHELVES.map(s=>`<option value="${s.key}" ${s.key===bk.status?'selected':''}>${s.icon} ${s.title}</option>`).join('')}</select></label>
      <details class="mbk-libfields" ${inLib(bk)?'open':''}><summary>📚 ข้อมูลห้องสมุด</summary><div class="lf">
        <label class="mbk-check"><input type="checkbox" id="mbkInLib" ${inLib(bk)?'checked':''}> อยู่ในห้องสมุดของฉัน</label>
        <div class="r2"><label>รูปแบบ<select id="mbkFormat"><option value="">—</option>${Object.entries(LIB_FORMATS).map(([k,v])=>`<option value="${k}" ${bk.format===k?'selected':''}>${v}</option>`).join('')}</select></label><label>ตำแหน่งเก็บ<input id="mbkLocation" value="${esc(bk.location||'')}" placeholder="ตู้ A ชั้น 2"></label></div>
        <div class="r2 r21"><label>ซีรีส์<input id="mbkSeries" value="${esc(bk.series||'')}"></label><label>เล่มที่<input id="mbkSeriesNo" value="${esc(bk.seriesNo||'')}"></label></div>
        <div class="r2"><label>ราคา (บาท)<input id="mbkPrice" type="number" inputmode="decimal" value="${esc(bk.price||'')}"></label><label>วันที่ซื้อ<input id="mbkPurchasedAt" type="date" value="${esc(bk.purchasedAt||'')}"></label></div>
        <div class="r2"><label>ร้านที่ซื้อ<input id="mbkStore" value="${esc(bk.store||'')}"></label><label>ภาษา<input id="mbkLanguage" value="${esc(bk.language||'')}" placeholder="ไทย / EN"></label></div>
        <label>แท็ก<input id="mbkTags" value="${esc(bk.tags||'')}" placeholder="นิยาย, สืบสวน"></label>
      </div></details>
      <label>ความคืบหน้าการอ่าน <b id="mbkPctLbl">${pr}%</b><input id="mbkPct" type="range" min="0" max="100" step="5" value="${pr}"></label>
      <label>คะแนนรีวิวของคุณ<select id="mbkRating"><option value="0" ${!bk.rating?'selected':''}>ยังไม่ให้คะแนน</option>${[1,2,3,4,5].map(n=>`<option value="${n}" ${Number(bk.rating)===n?'selected':''}>${'★'.repeat(n)}${'☆'.repeat(5-n)} · ${n}/5</option>`).join('')}</select></label>

    </div>`, [
    {label:'ยกเลิก', ghost:true, onClick:closeModal},
    {label:'บันทึก', onClick:async()=>{
      const now=new Date().toISOString(), shelf=document.getElementById('mbkShelf').value;
      bk.title=document.getElementById('mbkTitle').value.trim()||'หนังสือ (ยังไม่ได้กรอกชื่อ)';
      bk.author=document.getElementById('mbkAuthor').value.trim();
      bk.cover=document.getElementById('mbkCover').value.trim();
      bk.sourceUrl=document.getElementById('mbkSource').value.trim();
      bk.publisher=document.getElementById('mbkPublisher').value.trim(); bk.pages=document.getElementById('mbkPages').value.trim(); bk.isbn=document.getElementById('mbkISBN').value.trim(); bk.desc=(document.getElementById('mbkDesc')?.value||'').trim(); bk.rating=Number(document.getElementById('mbkRating').value)||0; bk.author=document.getElementById('mbkAuthor').value.trim()||bk.author;
      bk.webViewLink=bk.sourceUrl||bk.webViewLink;
      let progress=parseInt(document.getElementById('mbkPct').value,10)||0;
      if(shelf!==bk.status){
        if(shelf==='finished'){ progress=100; bk.finishedAt=now; }
        else if(bk.status==='finished'){ delete bk.finishedAt; }
      }
      bk.status=shelf; bk.progress=progress;
      const gv=id=>(document.getElementById(id)?.value||'').trim();
      bk.format=gv('mbkFormat'); bk.location=gv('mbkLocation'); bk.language=gv('mbkLanguage'); bk.series=gv('mbkSeries'); bk.seriesNo=gv('mbkSeriesNo'); bk.price=gv('mbkPrice'); bk.purchasedAt=gv('mbkPurchasedAt'); bk.store=gv('mbkStore'); bk.tags=gv('mbkTags');
      if(shelf==='library'||document.getElementById('mbkInLib')?.checked) bk.inLibrary=true; else delete bk.inLibrary;
      bk.updatedAt=now; closeModal(); render(); await syncSave();
    }}
  ]);
  mbkBindCoverUpload('mbkCoverFile','mbkCoverUploadBtn','mbkCover','mbkEditCoverPreview');
  document.getElementById('mbkCover').addEventListener('input',e=>{const v=e.target.value.trim(),pv=document.getElementById('mbkEditCoverPreview');if(!pv)return;if(v&&(/^(https:\/\/|data:image\/)/i.test(v)))pv.innerHTML=`<img src="${esc(v)}" alt="ตัวอย่างปก" onerror="this.parentNode.textContent='โหลดภาพตัวอย่างไม่ได้'">`;else pv.innerHTML='📕<span>ตัวอย่างปกจะแสดงตรงนี้</span>';});
  document.getElementById('mbkFindMetadata').addEventListener('click',async()=>{
    const term=(document.getElementById('mbkTitle').value||bk.driveFileName||bk.title||'').replace(/\.pdf$/i,'').trim();
    if(!term){toast('ใส่ชื่อหนังสือหรือชื่อไฟล์ก่อนค้นหา');return;}
    const btn=document.getElementById('mbkFindMetadata');btn.disabled=true;btn.textContent='⏳ กำลังค้นหาข้อมูล...';
    try{const found=await searchBooks(term,document.getElementById('mbkAuthor').value.trim(),document.getElementById('mbkISBN').value.trim());
      if(!found.length){toast('ไม่พบข้อมูลหนังสือ ลองค้นด้วยชื่อที่สั้นลงหรือ ISBN');return;}
      const fill=x=>{const set=(id,v)=>{const el=document.getElementById(id);if(el&&v)el.value=v;};set('mbkTitle',x.title);set('mbkAuthor',x.authors);set('mbkCover',x.cover);set('mbkPublisher',x.publisher);set('mbkPages',x.pages);set('mbkISBN',x.isbn);set('mbkSource',x.link);const dEl=document.getElementById('mbkDesc');if(dEl&&!dEl.value&&x.desc)dEl.value=x.desc;};
      fill(found[0]);
      toast(found.length>1?'เติมข้อมูลจากผลค้นหาอันดับแรกแล้ว ('+found.length+' ผล) ตรวจสอบชื่อและแก้ไขได้ก่อนบันทึก':'เติมข้อมูลและรูปปกแล้ว ตรวจสอบก่อนบันทึก');
    }catch(e){toast('ค้นหาไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตหรือ API key');}finally{btn.disabled=false;btn.textContent='🔎 ค้นหาข้อมูลหนังสือและปก';}
  });
  const pct=document.getElementById('mbkPct'), lbl=document.getElementById('mbkPctLbl');
  pct.addEventListener('input',()=>{ lbl.textContent=pct.value+'%'; });

}

function openShelfBookDetail(id,skipLookup){
  const b=books.find(x=>x.id===id); if(!b) return;
  const cache=loadBookMetaCache(), meta=cache['title:'+normalizeSearchTerm(b.title)]||{};
  if(!skipLookup&&!meta.desc&&!meta.publisher&&!meta.isbn&&!b.description&&!b.desc){
    modal('รายละเอียดหนังสือ',`<p style="padding:24px 0;text-align:center;color:var(--ink-soft)">กำลังค้นหารายละเอียดของ “${esc(b.title)}” …</p>`,[{label:'ปิด',ghost:true,onClick:closeModal}]);
    searchBooks(b.title,b.author||'').then(list=>{
      if(list&&list.length) cacheSearchResults(b.title,list);
      openShelfBookDetail(id,true);
    }).catch(()=>openShelfBookDetail(id,true));
    return;
  }
  const info={title:meta.title||b.title,subtitle:meta.subtitle||'',authors:meta.authors||b.author||'ไม่ทราบผู้แต่ง',
    publisher:meta.publisher||b.publisher||'',isbn:meta.isbn||b.isbn||'',published:meta.published||'',
    pages:meta.pages||b.pages||'',lang:meta.lang||'',desc:meta.desc||b.description||b.desc||'',
    cover:b.cover||meta.cover||'',link:meta.link||b.sourceUrl||''};
  const status=({reading:'กำลังอ่าน',queued:'รออ่าน',finished:'อ่านจบแล้ว',library:'ยังไม่เคยอ่าน'}[b.status]||b.status||'ยังไม่ระบุ');
  const body=bookCardHtml(info,{title:b.title,author:b.author||''})+
    `<div style="margin:10px 0;padding:9px 11px;border-radius:10px;background:var(--bg);font-size:12px;color:var(--ink-soft)">สถานะ: <b>${esc(status)}</b>${b.progress!=null?` · อ่านแล้ว ${Math.max(0,Math.min(100,Number(b.progress)||0))}%`:''}</div>`;
  const actions=[{label:'ปิด',ghost:true,onClick:closeModal},{label:'แก้ไข',ghost:true,onClick:()=>{closeModal();openBookModal(id);}}];
  if(bookHasFile(b)) actions.push({label:'📖 อ่าน',onClick:()=>{closeModal();openBookReader(id);}});
  modal('รายละเอียดหนังสือ',`<div id="bkDet">${body}</div>`,actions);
}

function renderShelf(sh){
  const list=books.filter(b=>b.status===sh.key);
  let mode='grid';try{mode=localStorage.getItem('mbk_shelf_view_'+sh.key)||'grid';}catch(e){}
  const cards=list.map(b=>{
    const meta=(loadBookMetaCache()['title:'+normalizeSearchTerm(b.title)]||{});
    const cover=b.cover||meta.cover||'';
    return `<article class="mbk-cover-card" data-id="${esc(b.id)}">
      <button class="mbk-cover-tap" type="button" data-bookdetail="${esc(b.id)}" aria-label="รายละเอียด ${esc(b.title)}">
        ${cover?`<img class="mbk-cover-img" src="${esc(cover)}" alt="ปก ${esc(b.title)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'">`:''}
        <span class="mbk-cover-placeholder" style="${cover?'display:none':''}">📚<small>เพิ่มรูปปก</small></span>
      </button>
      <div class="mbk-cover-title">${esc(b.title)}</div>
      ${b.author?`<div class="mbk-cover-author">${esc(b.author)}</div>`:''}
      ${(b.publisher||b.pages)?`<div class="mbk-cover-author">${esc(b.publisher||'')}${b.pages?' · '+esc(b.pages)+' หน้า':''}</div>`:''}
      ${b.rating?`<div class="mbk-cover-author" style="color:#d99b20">${'★'.repeat(Number(b.rating))}${'☆'.repeat(5-Number(b.rating))} ${b.rating}/5</div>`:''}
      ${bookMetaHtml(b)}
      <div class="mbk-cover-tools${bookHasFile(b)?' has-file':''}">${bookHasFile(b)?`<button type="button" class="b-read" data-read="${esc(b.id)}">📖 <span class="lbl">อ่าน</span></button><button type="button" class="b-dl" data-dlbook="${esc(b.id)}" aria-label="ดาวน์โหลดไฟล์">⬇️</button>`:''}<button type="button" class="b-detail" data-edit="${esc(b.id)}" aria-label="รายละเอียด"><span class="lbl">รายละเอียด</span><svg class="ico-d bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/></svg></button><button type="button" class="b-lib${inLib(b)?' on':''}" data-lib="${esc(b.id)}" aria-label="${inLib(b)?'นำออกจากห้องสมุด':'เพิ่มเข้าห้องสมุด'}" title="${inLib(b)?'อยู่ในห้องสมุดแล้ว (กดเพื่อนำออก)':'เพิ่มเข้าห้องสมุด'}">📚</button><button type="button" class="b-del" data-del="${esc(b.id)}" aria-label="ลบ">×</button></div>
    </article>`;
  }).join('');
  return `<div class="mff-shelf mbk-goodreads-shelf" data-shelf="${sh.key}">
    <div class="mff-shelf-head"><h4>${sh.icon} ${sh.title} <span class="count">${list.length}</span></h4><button class="mff-shelf-add" data-addmanual="${sh.key}">+ เพิ่มหนังสือ</button></div>
    <div class="mbk-shelf-viewbar"><div class="mbk-view-toggle"><button type="button" data-shelf-view="${sh.key}" data-mode="list" class="${mode==='list'?'active':''}"><svg class="bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01"/></svg> รายการ</button><button type="button" data-shelf-view="${sh.key}" data-mode="grid" class="${mode==='grid'?'active':''}"><svg class="bkic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/></svg> ปกหนังสือ</button></div></div>
    ${list.length?`<div class="${mode==='list'?'mbk-shelf-list':'mbk-shelf-grid'}">${cards}</div>`:`<div class="mff-shelf-empty">ยังไม่มีหนังสือในหมวดนี้ — เพิ่มจากร้านค้า หรือเพิ่มรูปปกได้เลย</div>`}
  </div>`;
}

function wireShelfEvents(){
  document.querySelectorAll('[data-shelf-view]').forEach(b=>b.addEventListener('click',()=>{try{localStorage.setItem('mbk_shelf_view_'+b.dataset.shelfView,b.dataset.mode);}catch(e){}render();}));
  document.getElementById('mbkGoalBtn')?.addEventListener('click',openGoalModal);
  document.querySelectorAll('[data-edit]').forEach(btn=>btn.addEventListener('click',()=>openBookModal(btn.dataset.edit)));
  // ปกหนังสือในชั้นอ่านทั้ง 3 หมวดต้องเปิดรายละเอียด ไม่ใช่เปิดตัวอ่าน
  document.querySelectorAll('[data-bookdetail]').forEach(btn=>btn.addEventListener('click',()=>openShelfBookDetail(btn.dataset.bookdetail)));
  document.querySelectorAll('[data-read]').forEach(btn=>btn.addEventListener('click',()=>openBookReader(btn.dataset.read)));
  document.querySelectorAll('[data-lib]').forEach(btn=>btn.addEventListener('click',()=>toggleLibrary(btn.dataset.lib)));
  document.querySelectorAll('[data-dlbook]').forEach(btn=>btn.addEventListener('click',()=>{const b=books.find(x=>x.id===btn.dataset.dlbook);if(b)downloadDriveFile({id:bookDriveId(b),name:b.driveFileName||b.title||'book.pdf',mimeType:b.mimeType||''},btn);}));
  document.querySelectorAll('[data-addmanual]').forEach(btn=>{
    btn.addEventListener('click',()=>openManualAddModal(btn.dataset.addmanual));
  });
  document.querySelectorAll('[data-del]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const id=btn.dataset.del;
      const b=books.find(x=>x.id===id);
      modal('ลบหนังสือเล่มนี้?', `<p style="font-size:13.5px;color:var(--ink-soft);margin:14px 0">ต้องการลบ "<b>${esc(b?.title||'')}</b>" ออกจากชั้นหนังสือใช่ไหม</p>`, [
        {label:'ยกเลิก', ghost:true, onClick:closeModal},
        {label:'ลบ', onClick:async()=>{
          books=books.filter(x=>x.id!==id);
          closeModal(); render();
          await syncSave();
        }}
      ]);
    });
  });
}

function openCoverImportModal(shelfKey){
  const body=`<div class="lf">
    <p class="mbk-import-help">ค้นหาหนังสือจากเว็บทั่วโลกแล้ววางลิงก์สินค้า/แหล่งที่มา หรือเพิ่มรูปปกเองได้ ระบบจะเก็บปกไว้แม้ยังกรอกข้อมูลไม่ครบ</p>
    <div class="mbk-market-buttons one">
      <button type="button" id="mbkWebFind">🌐 ค้นหาจากเว็บภายนอก ↗</button>
    </div>
    <label class="mbk-import-label">ลิงก์สินค้าหรือแหล่งที่มา (ถ้ามี)<input id="mbkSourceUrl" placeholder="วางลิงก์สินค้าหนังสือ"></label>
    <label class="mbk-import-label">ลิงก์รูปปกโดยตรง<input id="mbkCoverUrl" inputmode="url" placeholder="วาง URL รูปปก หรืออัปโหลดจากเครื่อง"></label>
    <div class="mbk-cover-upload-row"><input id="mbkImportCoverFile" type="file" accept="image/*" hidden><button type="button" id="mbkImportCoverUploadBtn" class="mbk-cover-upload-btn">📷 อัปโหลดรูปปกจากเครื่อง</button><span class="mbk-cover-upload-hint">JPG / PNG / WebP</span></div>
    <div id="mbkCoverPreview" class="mbk-cover-preview">📕<span>ตัวอย่างรูปปกจะแสดงตรงนี้</span></div>
    <label class="mbk-import-label">ชื่อหนังสือ<input id="mbkImportTitle" placeholder="ยังไม่ทราบก็เว้นไว้ได้"></label>
    <label class="mbk-import-label">ผู้แต่ง<input id="mbkImportAuthor" placeholder="ผู้แต่ง (ถ้าทราบ)"></label>
    <label class="mbk-import-label">เนื้อหาโดยย่อ<textarea id="mbkImportDesc" rows="4" placeholder="เนื้อเรื่องย่อ / โน้ตเพิ่มเติม (ไม่ใส่ก็ได้)"></textarea></label>
    <label class="mbk-import-label">เลือกชั้นหนังสือ<select id="mbkImportShelf"><option value="wish" ${shelfKey==='wish'?'selected':''}>🛒 Wish List</option>${SHELVES.map(s=>`<option value="${s.key}" ${s.key===shelfKey?'selected':''}>${s.icon} ${s.title}</option>`).join('')}</select></label>
    <p class="mbk-import-note">หมายเหตุ: หน้าร้านค้าออนไลน์มักป้องกันการอ่านข้อมูลอัตโนมัติจากเว็บแอปโดยตรง หากดึงรายละเอียดไม่ได้ ให้วาง URL รูปปกโดยตรง และกรอกชื่อเองได้</p></div>`;
  modal('เพิ่มหนังสือจากร้านค้า / รูปปก',body,[
    {label:'ยกเลิก',ghost:true,onClick:closeModal},
    {label:'บันทึกหนังสือ',onClick:async()=>{
      const title=document.getElementById('mbkImportTitle').value.trim();
      const cover=document.getElementById('mbkCoverUrl').value.trim();
      const sourceUrl=document.getElementById('mbkSourceUrl').value.trim();
      const author=document.getElementById('mbkImportAuthor').value.trim();
      const desc=(document.getElementById('mbkImportDesc')?.value||'').trim();
      if(!title&&!cover&&!sourceUrl){toast('ใส่ชื่อหนังสือ รูปปก หรือลิงก์อย่างน้อย 1 อย่าง');return;}
      const now=new Date().toISOString(), id=uuid();
      if(document.getElementById('mbkImportShelf').value==='wish'){
        wishes.push({id,title:title||'หนังสือ (ยังไม่ได้กรอกชื่อ)',author,year:new Date().getFullYear(),status:'want',createdAt:now,updatedAt:now,...(desc?{desc}:{})});
        const info=loadInfo(); info[id]={title:title||'หนังสือ (ยังไม่ได้กรอกชื่อ)',authors:author,cover,sourceUrl,desc,manual:true,fetchedAt:now}; saveInfo(info); syncWishInfo();
        saveWish(); closeModal(); render(); toast(cover?'เพิ่มเข้า Wish List พร้อมรูปปกแล้ว':'เพิ่มเข้า Wish List แล้ว'); return;
      }
      books.push({id,title:title||'หนังสือ (ยังไม่ได้กรอกชื่อ)',author,status:document.getElementById('mbkImportShelf').value,
        driveFileId:'',driveFileName:'',mimeType:'image/cover',size:'',webViewLink:sourceUrl,sourceUrl,cover,desc,
        addedAt:now,updatedAt:now});
      closeModal();render();await syncSave();toast(cover?'เพิ่มหนังสือพร้อมรูปปกแล้ว':'เพิ่มรายการหนังสือแล้ว');
    }}
  ]);
  const coverInput=document.getElementById('mbkCoverUrl'), preview=document.getElementById('mbkCoverPreview');
  mbkBindCoverUpload('mbkImportCoverFile','mbkImportCoverUploadBtn','mbkCoverUrl','mbkCoverPreview');
  coverInput.addEventListener('input',()=>{
    const u=coverInput.value.trim();
    if(/^https:\/\/\S+/i.test(u)){preview.innerHTML=`<img src="${esc(u)}" alt="ตัวอย่างปก" onerror="this.parentNode.textContent='โหลดภาพตัวอย่างไม่ได้ ตรวจสอบ URL รูปภาพ'">`;}
    else preview.innerHTML='📕<span>วาง URL รูปปกแบบ https://</span>';
  });
  document.getElementById('mbkWebFind').onclick=()=>{
    const term=document.getElementById('mbkImportTitle').value.trim()||'หนังสือ';
    window.open('https://www.google.com/search?q='+encodeURIComponent(term+' หนังสือ'),'_blank','noopener');
  };
}

function openManualAddModal(shelfKey){
  const picked=new Map();
  const shelfOpts=SHELVES.map(s=>`<option value="${s.key}" ${s.key===shelfKey?'selected':''}>${s.icon} ${s.title}</option>`).join('')+`<option value="library" ${shelfKey==='library'?'selected':''}>📚 ห้องสมุดเท่านั้น</option>`;
  const html=`
    <div class="mff-search-wrap" style="margin:14px 0 0">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input id="manualSearch" class="mff-search-input" placeholder="พิมพ์ชื่อหนังสือเพื่อค้นหาใน Drive..." autocomplete="off">
    </div>
    <div id="manualStatus" style="font-size:11.5px;color:var(--ink-soft);padding:8px 2px 0">พิมพ์เพื่อค้นหาไฟล์จริงจาก Google Drive — เลือกได้หลายไฟล์ แล้วกดเพิ่มทีเดียว</div>
    <div id="pickedChips" class="mbk-pickchips"></div>
    <div id="manualResults" style="padding:6px 0 4px"></div>
    <div class="mbk-pickbar"><div id="pickInfo" class="info">ยังไม่ได้เลือกไฟล์</div><div class="row"><select id="pickShelf" aria-label="เลือกชั้นหนังสือ">${shelfOpts}</select><button type="button" id="pickAdd" disabled>เพิ่ม</button></div></div>
    <div style="border-top:1px solid var(--line);margin-top:6px;padding-top:10px 0 0">
      <button type="button" id="manualFallbackBtn" style="width:100%;text-align:left;background:none;border:0;color:var(--primary);font-size:12px;font-weight:600;cursor:pointer;padding:10px 0">
        ไม่เจอไฟล์ที่ต้องการ? เพิ่มแค่ชื่อหนังสือเอง (ไม่ผูกไฟล์) →
      </button>
    </div>
  `;
  modal('เพิ่มหนังสือ', html, [{label:'ยกเลิก', ghost:true, onClick:closeModal}]);

  const input=document.getElementById('manualSearch');
  const statusEl=document.getElementById('manualStatus');
  const resultsEl=document.getElementById('manualResults');
  const chipsEl=document.getElementById('pickedChips');
  let timer=null, files=[];

  const refreshBar=()=>{
    const n=picked.size, info=document.getElementById('pickInfo'), btn=document.getElementById('pickAdd');
    info.textContent=n?`เลือกแล้ว ${n} ไฟล์`:'ยังไม่ได้เลือกไฟล์'; btn.disabled=!n; btn.textContent=n?`เพิ่ม ${n} ไฟล์`:'เพิ่ม';
    chipsEl.innerHTML=[...picked.values()].map(f=>`<span class="chip" data-unpick="${esc(f.id)}">${esc(String(f.name).replace(/\.pdf$/i,''))} ✕</span>`).join('');
    chipsEl.querySelectorAll('[data-unpick]').forEach(c=>c.addEventListener('click',()=>{ picked.delete(c.dataset.unpick); refreshBar(); paint(); }));
  };
  const paint=()=>{
    resultsEl.innerHTML=files.map(f=>{ const on=picked.has(f.id); return `
      <div class="mff-file-row mbk-pickrow ${on?'on':''}" data-pickfile="${esc(f.id)}">
        <div class="mff-file-icon" style="width:34px;height:34px">${fileIconSvg(f.mimeType)}</div>
        <div class="mff-file-meta"><div class="fn" style="font-size:12.5px">${esc(f.name)}</div><div class="fs">${fmtSize(f.size)}</div></div>
        <span class="mbk-tog ${on?'on':''}" aria-hidden="true">${on?'✓':'+'}</span>
      </div>`; }).join('');
    resultsEl.querySelectorAll('[data-pickfile]').forEach(row=>row.addEventListener('click',()=>{
      const f=files.find(x=>x.id===row.dataset.pickfile); if(!f) return;
      if(picked.has(f.id)) picked.delete(f.id); else picked.set(f.id,f);
      refreshBar(); paint();
    }));
  };

  async function runSearch(term){
    if(!term.trim()){ files=[]; resultsEl.innerHTML=''; statusEl.textContent='พิมพ์เพื่อค้นหาไฟล์จริงจาก Google Drive — เลือกได้หลายไฟล์ แล้วกดเพิ่มทีเดียว'; return; }
    const ok=await ensureDriveAccess();
    if(!ok){ statusEl.textContent='ยังไม่ได้เชื่อมต่อ Google Drive'; closeModal(); renderDriveConnectPrompt(); return; }
    statusEl.textContent='กำลังค้นหา...';
    try{
      files=await driveQuickSearch(term);
      statusEl.textContent=files.length?`พบ ${files.length} รายการ — แตะเพื่อเลือก (ค้นคำอื่นต่อได้ ไฟล์ที่เลือกไว้ไม่หาย)`:'ไม่พบไฟล์ที่ตรงกับคำค้นหา';
      paint();
    }catch(e){ statusEl.textContent='ค้นหาไม่สำเร็จ: '+e.message; }
  }

  input.addEventListener('input',()=>{ clearTimeout(timer); const term=input.value; timer=setTimeout(()=>{ if(input.value===term) runSearch(term); },BOOK_SEARCH_DEBOUNCE_MS); });
  input.addEventListener('keydown',e=>{ if(e.key==='Enter'){ clearTimeout(timer); runSearch(input.value); } });

  document.getElementById('pickAdd').addEventListener('click',async()=>{
    if(!picked.size) return;
    const status=document.getElementById('pickShelf').value, now=new Date().toISOString(); let added=0, skipped=0;
    picked.forEach(f=>{
      const exists=books.find(b=>b.driveFileId===f.id || normalizeSearchTerm(b.title)===normalizeSearchTerm(f.name));
      if(exists){ skipped++; return; }
      books.push({id:uuid(), title:f.name, status, driveFileId:f.id, driveFileName:f.name, mimeType:f.mimeType||'', size:f.size||'', webViewLink:f.webViewLink||'', addedAt:now, updatedAt:now});
      added++;
    });
    const label=status==='library'?'ห้องสมุด':((SHELVES.find(s=>s.key===status)||{}).title||'');
    closeModal(); render();
    toast(added?`เพิ่ม ${added} เล่มเข้า “${label}” แล้ว${skipped?` (ข้ามที่มีอยู่แล้ว ${skipped})`:''}`:'หนังสือที่เลือกมีอยู่ใน My Books แล้วทั้งหมด');
    if(added) await syncSave();
  });
  document.getElementById('manualFallbackBtn').addEventListener('click',()=>{
    const title=(input.value||'').trim();
    openManualTitleOnlyModal(document.getElementById('pickShelf').value==='library'?'library':document.getElementById('pickShelf').value, title);
  });
}

function openManualTitleOnlyModal(shelfKey, prefill){
  const html=`<div class="mff-field-row" style="padding-top:14px"><div class="lbl">ชื่อหนังสือ</div><input id="manualTitle" placeholder="พิมพ์ชื่อหนังสือ" value="${esc(prefill||'')}"></div>
  <p style="font-size:11.5px;color:var(--ink-faint);padding:0 0 6px">เพิ่มแบบนี้จะไม่มีไฟล์ผูกไว้ เปิดอ่าน/ดาวน์โหลดไม่ได้ เหมาะกับหนังสือเล่มจริงที่ไม่ได้อยู่ใน Drive</p>`;
  modal('เพิ่มชื่อหนังสือ (ไม่ผูกไฟล์)', html, [
    {label:'ยกเลิก', ghost:true, onClick:closeModal},
    {label:'บันทึก', onClick:async()=>{
      const title=document.getElementById('manualTitle').value.trim();
      if(!title){ toast('กรุณากรอกชื่อหนังสือ'); return; }
      const now=new Date().toISOString();
      books.push({id:uuid(), title, status:shelfKey, driveFileId:'', driveFileName:'', mimeType:'', size:'', webViewLink:'', addedAt:now, updatedAt:now});
      closeModal(); render();
      await syncSave();
    }}
  ]);
}

/* ===================== search results view (separate page) ===================== */
function renderDriveConnectPrompt(){
  modal('เชื่อมต่อ Google Drive', `
    <p style="font-size:13px;color:var(--ink-soft);padding:14px 0 0;line-height:1.7">
      ต้องขอสิทธิ์เข้าถึง Google Drive (แบบอ่านอย่างเดียว) เพื่อค้นหาไฟล์หนังสือในไดรฟ์หลักที่รวมทุกบัญชีไว้แล้ว
    </p>`, [
    {label:'ยกเลิก', ghost:true, onClick:closeModal},
    {label:'เชื่อมต่อ Drive', onClick:async()=>{ closeModal(); const ok=await ensureDriveAccess('consent'); if(ok){ const term=document.getElementById('searchInput2')?.value||''; doSearch(term); } }}
  ]);
}

function renderSearchView(){
  const root=document.getElementById('viewRoot');
  const selCount=selectedFileIds.size;
  root.innerHTML=`
    <div class="mff-back-row">
      <a href="#" id="bookBack">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M15 5 8 12l7 7"/></svg>
        กลับหน้าหลัก
      </a>
    </div>
    <div class="mff-search-wrap">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>
      <input id="searchInput2" class="mff-search-input" placeholder="ค้นหาหนังสือ / ผู้แต่ง / ISBN …" autocomplete="off">
      <button type="button" class="mbk-search-submit" id="searchSubmit2" aria-label="ค้นหา">ค้นหา</button>
    </div>
    <div class="mff-search-status" id="searchStatus" style="display:flex;justify-content:space-between;align-items:center;gap:8px"><span>${searchResults.length?`พบ ${searchResults.length} รายการ${selCount?` • เลือกไว้ ${selCount} เล่ม`:''}`:'พิมพ์ชื่อหนังสือเพื่อค้นหา'}</span><button type="button" id="refreshBookSearch" style="border:1px solid var(--line);background:var(--surface);border-radius:9px;padding:5px 8px;font:inherit;font-size:11px;color:var(--primary)">↻ อัปเดตข้อมูล</button></div>
    ${(onlineBookResults.length||onlineSearchBusy)?`<section class="mbk-online-search">
      ${onlineSearchBusy?'<div class="mbk-online-status">⏳ กำลังค้นหา...</div>':''}
      <div class="mbk-online-results">${onlineBookResults.map(onlineBookCardHtml).join('')}</div>
    </section>`:''}
    <div class="mff-file-list" style="padding-bottom:${selCount?90:30}px">
      ${searchResults.map(f=>{
        const picked=selectedFileIds.has(f.id);
        return `
        <div class="mff-file-row mff-drv" data-fileid="${esc(f.id)}" style="${picked?'border-color:var(--invest);background:var(--invest-soft)':''}">
          <div class="mff-file-icon">${fileIconSvg(f.mimeType)}</div>
          <div class="mff-file-meta">
            <div class="fn">${f.webViewLink?`<a href="${esc(f.webViewLink)}" target="_blank" rel="noopener">${esc(f.name)}</a>`:esc(f.name)}</div>
            <div class="fs">${fmtSize(f.size)}</div>
          </div>
          <button class="mff-file-dl mff-drv-open" data-open="${esc(f.webViewLink||'')}" title="เปิดดู" aria-label="เปิดดู">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5"/></svg>
          </button>
          <button class="mff-file-dl" data-dl="${esc(f.id)}" aria-label="ดาวน์โหลด">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>
          </button>
          <button class="mff-file-dl mff-drv-sel" style="background:${picked?'var(--invest)':'var(--surface)'};color:${picked?'#fff':'var(--invest)'};border:1.5px solid var(--invest)" data-select="${esc(f.id)}" aria-label="เลือก">
            ${picked
              ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="M5 13l4 4L19 7"/></svg>`
              : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 5v14M5 12h14"/></svg>`}
          </button>
        </div>`;}).join('')}
    </div>
    ${selCount?`
    <div style="position:fixed;left:50%;bottom:0;transform:translateX(-50%);width:100%;max-width:460px;background:var(--bg);border-top:0;padding:12px 20px calc(12px + env(safe-area-inset-bottom,0px));box-shadow:0 -8px 24px rgba(15,91,77,.12);z-index:40">
      <button class="mff-btn mff-btn-primary" id="assignSelectedBtn" style="width:100%">เพิ่ม ${selCount} เล่มที่เลือกเข้าชั้นหนังสือ</button>
    </div>`:''}
  `;
  document.getElementById('bookBack').addEventListener('click',e=>{ e.preventDefault(); view={mode:'home'}; render(); });
  document.getElementById('refreshBookSearch').addEventListener('click',()=>doSearch(document.getElementById('searchInput2').value,true));
  const input2=document.getElementById('searchInput2');
  input2.value=lastBookSearchTerm || document.getElementById('bookSearch')?.value || input2.value;
  const submitSearch2=()=>{ clearTimeout(searchTimer); const term=input2.value.trim(); if(term) doSearch(term); };
  let resultComposing=false;
  const scheduleResultSearch=()=>{
    clearTimeout(searchTimer); searchRequestId++;
    const term=input2.value;
    if(resultComposing||!term.trim()) return;
    searchTimer=setTimeout(()=>{ if(!resultComposing && term.trim() && input2.value===term) doSearch(term); },BOOK_SEARCH_DEBOUNCE_MS);
  };
  input2.addEventListener('compositionstart',()=>{resultComposing=true;clearTimeout(searchTimer);searchRequestId++;});
  input2.addEventListener('compositionend',()=>{resultComposing=false;scheduleResultSearch();});
  input2.addEventListener('input',scheduleResultSearch);
  input2.addEventListener('keydown',e=>{ if(e.key==='Enter' && !e.isComposing){ e.preventDefault(); submitSearch2(); } });
  document.getElementById('searchSubmit2')?.addEventListener('click',submitSearch2);

  root.querySelectorAll('[data-save-online]').forEach(btn=>{
    btn.addEventListener('click',()=>saveOnlineBookToWish(Number(btn.dataset.saveOnline)));
  });
  root.querySelectorAll('[data-open]').forEach(btn=>{
    btn.addEventListener('click',()=>{ if(btn.dataset.open) window.open(btn.dataset.open,'_blank','noopener'); else toast('ไม่มีลิงก์เปิดดูสำหรับไฟล์นี้'); });
  });
  root.querySelectorAll('[data-dl]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const f=searchResults.find(x=>x.id===btn.dataset.dl);
      if(f) downloadDriveFile(f, btn);
    });
  });
  root.querySelectorAll('[data-select]').forEach(btn=>{
    btn.addEventListener('click',()=>{
      const id=btn.dataset.select;
      if(selectedFileIds.has(id)) selectedFileIds.delete(id); else selectedFileIds.add(id);
      renderSearchView();
    });
  });
  document.getElementById('assignSelectedBtn')?.addEventListener('click',()=>{
    const files=searchResults.filter(f=>selectedFileIds.has(f.id));
    if(files.length) openAssignShelfModal(files);
  });
}

function openAssignShelfModal(files){
  const multi=files.length>1;
  const titleTxt=multi?`เพิ่ม ${files.length} เล่มที่เลือกไปยัง...`:`เพิ่ม "${files[0].name}" ไปยัง...`;
  const html=`
    <div style="padding:14px 0 4px">
      ${SHELVES.map(sh=>`
        <button type="button" class="mff-shelf-pick-btn" data-pick="${sh.key}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>
          ${sh.icon} ${sh.title}
        </button>`).join('')}
    </div>`;
  modal(titleTxt, html, [
    {label:'ยกเลิก', ghost:true, onClick:closeModal}
  ]);
  document.querySelectorAll('[data-pick]').forEach(btn=>{
    btn.addEventListener('click', async()=>{
      const status=btn.dataset.pick;
      const now=new Date().toISOString();
      files.forEach(file=>{
        const exists=books.find(b=>b.driveFileId===file.id || normalizeSearchTerm(b.title)===normalizeSearchTerm(file.name));
        if(exists) return;
        books.push({
          id:uuid(), title:file.name, status,
          driveFileId:file.id, driveFileName:file.name, mimeType:file.mimeType||'',
          size:file.size||'', webViewLink:file.webViewLink||'', addedAt:now, updatedAt:now
        });
      });
      closeModal();
      toast(`เพิ่ม ${files.length} เล่มเข้าชั้นหนังสือแล้ว`);
      selectedFileIds.clear();
      renderSearchView();
      await syncSave();
    });
  });
}

/* ===================== boot ===================== */
loadCache(); loadWish();
renderSheetsBanner();
render();

window.addEventListener('load', async ()=>{
  // Google is not contacted automatically when opening a module. Use Smart Sync in Settings.
});

})();


(function(){const p=new URLSearchParams(location.search);if(p.get('audit')!=='1')return;setTimeout(function(){if(!window.parent||window.parent===window)return;try{window.parent.postMessage({type:'MFF_MODULE_READY',module:'My Bookshelf',version:'V14',detail:'ระบบโมดูลและ Google Sheets adapter พร้อม'},window.location.origin)}catch(e){}},80)})();
