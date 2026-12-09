(() => {
  'use strict';
  const root=document.getElementById('dts-app');if(!root)return;
  const config=window.DTS_CONFIG||{base:'/v1',nonce:null};
  const state={page:'gradebook',classes:[],classDetail:null,classModule:'',students:[],rubrics:[],me:null,filters:{search:'',module:'',status:'all',page:1},detail:null,selectedResult:null,batch:null,gradebook:null,scanDetail:null};
  const e=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const date=value=>new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'}).format(new Date(value));
  const percent=r=>Math.round(100*(r.mcq_score+r.frq_score)/(r.mcq_max+r.frq_max));
  const reviewer=()=>['admin','reviewer'].includes(state.me.role);
  const submitter=()=>['admin','reviewer','staff'].includes(state.me.role);
  async function api(path,body,key){
    const headers={'Content-Type':'application/json'};if(config.nonce)headers['X-WP-Nonce']=config.nonce;if(key)headers['Idempotency-Key']=key;
    const response=await fetch(config.base+path,{method:body===undefined?'GET':'POST',headers,credentials:'same-origin',body:body===undefined?undefined:JSON.stringify(body)});
    let data;try{data=await response.json();}catch{throw new Error('The server returned an unreadable response.');}
    if(!response.ok)throw new Error(data.error||data.message||'Request failed.');return data;
  }
  function toast(message,error=false){root.querySelector('.dts-toast')?.remove();const node=document.createElement('div');node.className='dts-toast'+(error?' error':'');node.setAttribute('role',error?'alert':'status');node.textContent=message;root.append(node);setTimeout(()=>node.remove(),7000);}
  async function busy(button,fn){if(button?.disabled)return;if(button)button.disabled=true;try{await fn();}catch(error){toast(error.message,true);}finally{if(button?.isConnected)button.disabled=false;}}
  function options(students=state.students,empty='Select a student') {return `<option value="">${e(empty)}</option>`+students.map(s=>`<option value="${e(s.id)}">${e(s.name)} · ${e(s.code)}</option>`).join('');}
  function shell(){
    root.innerHTML=`<div class="dts-shell"><aside class="dts-sidebar"><div class="dts-brand">dollars to scholars<small>Grading workspace</small></div><nav class="dts-nav" aria-label="Workspace">
      <button data-nav="gradebook"><span>▤</span>Gradebook</button><button data-nav="scans" ${submitter()?'':'hidden'}><span>▥</span>Scan a class</button><button data-nav="upload" ${submitter()?'':'hidden'}><span>↥</span>Single worksheet</button><button data-nav="forms"><span>▧</span>Digital forms</button><button data-nav="classes"><span>▦</span>Classes</button><button data-nav="students"><span>♙</span>Students</button><button data-nav="imports" ${state.me.role==='admin'?'':'hidden'}><span>⇥</span>Import results</button></nav>
      <div class="dts-sidebar-note">A shared record of every student's progress.<br><br>Drafts stay separate from published results.</div><div class="dts-user"><span class="dts-avatar">${e(state.me.name.split(' ').map(n=>n[0]).slice(0,2).join(''))}</span><div>${e(state.me.name)}<small>${e(state.me.role)}</small></div></div></aside>
      <div class="dts-body"><header class="dts-topbar"><div><p>Staff workspace</p><strong>${e(state.me.organization_name)}</strong></div><span class="dts-environment ${state.me.simulated?'':'live'}">${state.me.simulated?'LOCAL DEMO · SIMULATED AI':state.me.demo?'LOCAL · LIVE AI':'STAFF ACCESS'}</span></header><main class="dts-main" id="dts-view"></main></div></div>
      <dialog id="dts-detail" aria-labelledby="dts-detail-title"></dialog>`;
    navigate('gradebook');
  }
  function heading(eyebrow,title,subtitle,actions=''){return `<div class="dts-heading"><div><p class="dts-eyebrow">${e(eyebrow)}</p><h1>${e(title)}</h1><p class="dts-subtitle">${e(subtitle)}</p></div><div class="dts-actions">${actions}</div></div>`;}
  function navigate(page){
    state.page=page;root.querySelectorAll('[data-nav]').forEach(b=>{b.classList.toggle('active',b.dataset.nav===page);b.setAttribute('aria-current',b.dataset.nav===page?'page':'false');});
    const view=root.querySelector('#dts-view');
    if(page==='gradebook'){
      view.innerHTML=heading('Learning, made visible','The gradebook','A shared view of worksheet attempts, feedback, and published results.',`${state.me.role!=='viewer'?'<button class="dts-btn" data-action="export">↓ Export published</button>':''}${submitter()?'<button class="dts-btn primary" data-nav="scans">＋ Scan a class</button>':''}`)+
        `<div class="dts-stats" id="dts-stats" aria-live="polite"></div><section class="dts-card"><div class="dts-card-head"><div><h2>Worksheet results</h2><p>Newest attempts first · latest result version shown</p></div><button class="dts-btn quiet" data-action="refresh">↻ Refresh</button></div>
        <div class="dts-filters"><select id="dts-class-filter" aria-label="Filter class">${classOptions(state.filters.class_id)}</select><input id="dts-search" type="search" placeholder="Search by student name or code" aria-label="Search students" value="${e(state.filters.search)}"><select id="dts-module" aria-label="Filter module"><option value="">All modules</option>${state.rubrics.map(r=>`<option value="${e(r.code)}" ${state.filters.module===r.code?'selected':''}>${e(r.name)}</option>`).join('')}</select><select id="dts-status" aria-label="Filter status">${['all','draft','published','processing','failed','unresolved'].map(s=>`<option value="${s}" ${state.filters.status===s?'selected':''}>${s==='all'?'All statuses':s[0].toUpperCase()+s.slice(1)}</option>`).join('')}</select></div>
        <div class="dts-table-scroll"><table><thead><tr><th>Student</th><th>Module</th><th>Score</th><th>Status</th><th>Attempt date</th><th></th></tr></thead><tbody id="dts-rows"><tr><td colspan="6">Loading results…</td></tr></tbody></table></div><div class="dts-table-footer"><span id="dts-count"></span><div class="dts-actions"><button class="dts-btn quiet" data-action="previous">← Previous</button><button class="dts-btn quiet" data-action="next">Next →</button></div></div></section><p class="dts-provenance">Published average is the mean percentage across published worksheet attempts. Imports can contain summary scores without question-level evidence.</p>`;
      void loadGradebook().catch(err=>toast(err.message,true));
    }else if(page==='forms'){
      void renderForms(view).catch(err=>toast(err.message,true));
    }else if(page==='classes'){
      renderClasses(view);
    }else if(page==='scans'){
      view.innerHTML=heading('One upload, the whole class','Scan a class','Upload one PDF. Names on every page connect multi-page worksheets to each student.')+
        `<div class="dts-grid"><section class="dts-card dts-card-pad"><form id="dts-class-scan-form" class="dts-form"><label>Class<select name="class_id">${classOptions('')}</select></label><label>Module for this class scan<select name="module_code" required><option value="">Select a module</option>${state.rubrics.map(r=>`<option value="${e(r.code)}">${e(r.name)}</option>`).join('')}</select></label><label>Combined class PDF<input name="class_pdf" type="file" accept="application/pdf" required><small>Name on every page · one module · up to 100 pages and 20 MB</small></label><button class="dts-btn primary" type="submit" ${state.me.grading_available?'':'disabled'}>Split PDF and read names →</button><p id="dts-scan-progress" role="status"></p></form></section><aside class="dts-card dts-card-pad"><h2>No individual file preparation.</h2><p>Scan the worksheets together in any student order. Choose the module once, then review the student matches. All pages assigned to a student become one worksheet, in their original scan order.</p><p class="dts-provenance">Unreadable names, duplicate names, and missing roster matches stay unresolved. Every page is retained.</p>${state.me.simulated?'<div class="dts-callout warning">Local demonstration: PDF splitting is real, but name recognition and grading are simulated. Demo suggestions do not read the uploaded writing and are not preselected.</div>':'<div class="dts-callout">Student names are read from the page. Identity is not inferred from handwriting style.</div>'}</aside></div>
        <div id="dts-scan-detail"></div><section class="dts-card dts-scan-history"><div class="dts-card-head"><div><h2>Recent class scans</h2><p>Return to a scan to review pages or open its submissions.</p></div><button class="dts-btn quiet" data-action="scan-list-refresh">↻ Refresh</button></div><div id="dts-scan-list" class="dts-table-scroll"></div></section>`;
      state.scanDetail=null;void loadScans().catch(err=>toast(err.message,true));
    }else if(page==='upload'){
      view.innerHTML=heading('A new worksheet attempt','Grade a worksheet','Choose a student, upload their worksheet, and keep the result with its evidence.')+
        `<div class="dts-grid"><section class="dts-card dts-card-pad"><form id="dts-upload" class="dts-form"><label>Class<select name="class_id">${classOptions('')}</select></label><label>Student<select name="student_id" required>${options()}</select><small>Create students in the roster before submitting.</small></label><label>Worksheet module<select name="module_code" required><option value="">Select a module</option>${state.rubrics.map(r=>`<option value="${e(r.code)}">${e(r.name)}</option>`).join('')}</select></label><label>Student worksheet<input name="worksheet" type="file" accept="application/pdf,image/jpeg,image/png" required><small>PDF, JPEG, or PNG · 5 MB maximum · one student per file</small></label><button class="dts-btn primary" type="submit" ${state.me.grading_available?'':'disabled'}>Upload and start grading →</button><p id="dts-upload-progress" role="status"></p></form></section><aside class="dts-card dts-card-pad"><p class="dts-eyebrow">How it works</p><h2>Evidence stays with the result.</h2>${[['Upload','The worksheet is stored privately with its student record.'],['Grade','Answers are extracted and scored in a background job.'],['Review','A reviewer can correct and publish the saved result.']].map(([h,p],i)=>`<div class="dts-step"><b>${i+1}</b><div><h3>${h}</h3><p>${p}</p></div></div>`).join('')}${state.me.simulated?'<div class="dts-callout warning">Demo grading returns synthetic answers and scores. It does not evaluate your uploaded worksheet.</div>':''}${!state.me.grading_available?'<div class="dts-callout warning">The administrator needs to configure the server-side model credentials before live grading is available.</div>':''}</aside></div>`;
    }else if(page==='students'){
      view.innerHTML=heading('Your organization’s roster','Every student, one record','Stable student codes connect worksheets across modules and attempts.')+
        `${submitter()?'<form id="dts-student-form" class="dts-inline-form"><label>Student name<input name="name" placeholder="Full name" maxlength="120" required></label><button class="dts-btn primary" type="submit">＋ Add student</button></form>':''}<div class="dts-roster">${state.students.map(s=>`<article class="dts-card dts-roster-card"><span class="dts-avatar">${e(s.name.split(' ').map(n=>n[0]).slice(0,2).join(''))}</span><h3>${e(s.name)}</h3><p>${e(s.code)}</p><button class="dts-btn quiet" data-student-history="${e(s.name)}">View worksheet history →</button></article>`).join('')||'<div class="dts-empty">Add your first student to start building a roster.</div>'}</div><p class="dts-provenance">Names can be shared by multiple students. Always confirm the student code.</p>`;
    }else{
      view.innerHTML=heading('Bring your records together','Import historical results','Preview the file, resolve student identities, and preserve the original summaries.')+
        `<section class="dts-card dts-card-pad"><form id="dts-import-form" class="dts-form"><label>Existing gradebook export<input name="import_file" type="file" accept=".csv,.json" required><small>Original DTS CSV or a JSON array from dts_grades · up to 1,000 rows</small></label><div><button type="submit" class="dts-btn primary">Preview import →</button></div></form><div class="dts-callout">Imported records start as drafts. Names are never merged automatically; choose the matching student or leave the record unresolved.</div><div id="dts-import-preview"></div></section>`;
    }
  }
  async function renderForms(view){
    const data=await api('/forms');if(state.page!=='forms')return;
    view.innerHTML=heading('Digital worksheets','Form builder','Publish a fixed copy, assign it to enrolled students, and review results in the shared gradebook.')+
      `${submitter()?`<section class="dts-card dts-card-pad"><form id="digital-builder" class="dts-form"><label>Worksheet title<input name="title" required maxlength="160"></label><div id="digital-questions"></div><div class="dts-actions"><button type="button" class="dts-btn" data-form-action="choice">Add multiple choice</button><button type="button" class="dts-btn" data-form-action="written">Add written response</button><button type="submit" class="dts-btn primary">Publish new copy</button></div><p>Published copies cannot be changed. Open a published copy to edit its questions and publish a new version. Maximum 30 questions and 100 points.</p></form></section>`:''}`+
      `<section class="dts-card dts-card-pad dts-scan-history"><h2>Published worksheets</h2>${data.items.map(f=>`<button class="dts-btn" data-form-open="${e(f.id)}">${e(f.title)} · ${e(date(f.created_at))}</button>`).join('')||'<p>No published forms yet.</p>'}</section><section id="digital-detail"></section>`;
    function addQuestion(kind,q={}){
      const row=document.createElement('fieldset');row.className='dts-form dts-card-pad';row.dataset.question=q.id||crypto.randomUUID();row.dataset.kind=kind;
      row.innerHTML=`<legend>${kind==='choice'?'Multiple choice':'Written response'}</legend><label>Question<input name="prompt" required maxlength="2000" value="${e(q.prompt||'')}"></label><label>Points<input name="points" type="number" min="1" max="10" value="${q.points||1}" required></label>${kind==='choice'?`<label>Answer choices, one per line<textarea name="options" required>${e((q.options||['Option A','Option B']).join('\n'))}</textarea></label><label>Correct choice number<input name="correct" type="number" min="1" max="6" value="${(q.correct??0)+1}" required></label>`:`<label>Private grading criteria<textarea name="criteria" required maxlength="4000">${e(q.criteria||'')}</textarea></label>`}<div class="dts-actions"><button class="dts-btn" type="button" data-question-move="up">Move up</button><button class="dts-btn" type="button" data-question-move="down">Move down</button><button class="dts-btn" type="button" data-question-remove>Remove question</button></div>`;
      view.querySelector('#digital-questions').append(row);
    }
    view.querySelector('#digital-builder')?.addEventListener('submit',async event=>{
      event.preventDefault();const form=event.target;await busy(form.querySelector('[type=submit]'),async()=>{
        const questions=[...form.querySelectorAll('[data-question]')].map(row=>{const value=name=>row.querySelector('[name='+name+']').value;const q={id:row.dataset.question,kind:row.dataset.kind,prompt:value('prompt'),points:Number(value('points'))};return q.kind==='choice'?{...q,options:value('options').split('\n').map(v=>v.trim()).filter(Boolean),correct:Number(value('correct'))-1}:{...q,criteria:value('criteria')};});
        const published=await api('/forms',{title:form.elements.title.value,questions});await renderForms(view);await open(published.id);toast('Published a new immutable worksheet copy.');
      });
    });
    async function open(id){
      const f=await api('/forms/'+id);if(state.page!=='forms')return;
      if(submitter()){view.querySelector('#digital-builder [name=title]').value=f.title;view.querySelector('#digital-questions').replaceChildren();for(const q of f.questions)addQuestion(q.kind,q);}
      view.querySelector('#digital-detail').innerHTML=`<div class="dts-card dts-card-pad dts-scan-history"><h2>${e(f.title)}</h2><p>Published ${e(date(f.created_at))} · ${f.questions.length} questions</p>${submitter()?`<form id="digital-assign" class="dts-inline-form"><label>Assign to class<select name="class_id" required><option value="">Choose a class</option>${state.classes.filter(c=>!c.archived).map(c=>`<option value="${e(c.id)}">${e(c.name)} · ${e(c.term)}</option>`).join('')}</select></label><button class="dts-btn primary" type="submit">Create student links</button></form>`:''}<p>Links expire after 14 days and permit one submission. Share each link privately with its assigned student. A link does not verify who is holding it.</p><div id="digital-links"></div><table><thead><tr><th>Student</th><th>Status</th><th>Access</th></tr></thead><tbody>${f.recipients.map(r=>`<tr><td>${e(r.name)}<small>${e(r.code)}</small></td><td>${r.submission_id?'Submitted':r.revoked?'Revoked':new Date(r.expires_at)<new Date()?'Expired':'Waiting'}</td><td>${r.submission_id?`<button class="dts-btn" data-detail="${e(r.submission_id)}">View result</button>`:submitter()?`<button class="dts-btn" data-recipient="${e(r.id)}" data-revoke="false">Reissue link</button><button class="dts-btn" data-recipient="${e(r.id)}" data-revoke="true">Revoke</button>`:''}</td></tr>`).join('')}</tbody></table></div>`;
      const showLinks=links=>{const target=view.querySelector('#digital-links');target.replaceChildren();for(const link of links){const label=document.createElement('label'),input=document.createElement('input');input.readOnly=true;input.value=new URL(link.path,location.origin).href;const student=state.students.find(s=>s.id===link.student_id);label.append(document.createTextNode(student?student.name:'New assignment link'),input);target.append(label);}};
      view.querySelector('#digital-assign')?.addEventListener('submit',async event=>{event.preventDefault();await busy(event.target.querySelector('button'),async()=>{const result=await api('/forms/'+id+'/assign',{class_id:event.target.elements.class_id.value});await open(id);showLinks(result.links);toast(result.links.length?'Links created. Copy them now; stored tokens cannot be recovered.':'Already assigned. Reissue individual links if needed.');});});
      view.querySelectorAll('[data-recipient]').forEach(button=>button.addEventListener('click',()=>void busy(button,async()=>{const result=await api('/form-recipients/'+button.dataset.recipient+'/access',{revoke:button.dataset.revoke==='true'});await open(id);if(result.path)showLinks([result]);})));
    }
    view.addEventListener('click',event=>{
      const button=event.target.closest('button');if(!button)return;
      if(button.dataset.formAction)addQuestion(button.dataset.formAction);
      if(button.hasAttribute('data-question-remove'))button.closest('[data-question]').remove();
      if(button.dataset.questionMove){const row=button.closest('[data-question]');if(button.dataset.questionMove==='up'&&row.previousElementSibling)row.previousElementSibling.before(row);else if(button.dataset.questionMove==='down'&&row.nextElementSibling)row.nextElementSibling.after(row);}
      if(button.dataset.formOpen)void busy(button,()=>open(button.dataset.formOpen));
    },{signal:(()=>{state.formController?.abort();state.formController=new AbortController();return state.formController.signal;})()});
  }
  function classOptions(selected){return '<option value="">All organization / no class</option>'+state.classes.filter(c=>!c.archived||c.id===selected).map(c=>`<option value="${e(c.id)}" ${c.id===selected?'selected':''}>${e(c.name)}${c.term?' · '+e(c.term):''}${c.archived?' (archived)':''}</option>`).join('');}
  function renderClasses(view){
    view.innerHTML=heading('Class records','Classes','Keep rosters and worksheet results together by class and term.')+
      `${submitter()?'<form id="dts-class-create" class="dts-inline-form"><label>Class name<input name="name" required maxlength="120" placeholder="Financial literacy - Period 2"></label><label>Term<input name="term" maxlength="120" placeholder="Fall 2026"></label><button type="submit" class="dts-btn primary">Create class</button></form>':''}`+
      `<div class="dts-roster">${state.classes.map(c=>`<article class="dts-card dts-roster-card"><h2>${e(c.name)}</h2><p>${e(c.term||'No term')} · ${c.students} enrolled${c.archived?' · Archived':''}</p><button class="dts-btn" data-class-open="${e(c.id)}">Roster and report →</button></article>`).join('')||'<p>No classes yet. Create a class, then enroll students from your organization roster.</p>'}</div><div id="dts-class-detail"></div>`;
  }
  async function openClass(id){
    const cls=await api('/classes/'+id);if(state.page!=='classes')return;state.classDetail=cls;state.classModule='';
    root.querySelector('#dts-class-detail').innerHTML=`<section class="dts-card dts-card-pad dts-scan-history"><h2>${e(cls.name)}</h2><p>${e(cls.term)}${cls.archived?' · Archived':''}</p>
      ${submitter()?`<form id="dts-class-info" class="dts-form"><label>Class name<input name="name" value="${e(cls.name)}" maxlength="120" required></label><label>Term<input name="term" value="${e(cls.term)}" maxlength="120"></label><label class="dts-check-row"><input type="checkbox" name="archived" ${cls.archived?'checked':''}> Archive class (keep all results)</label><button class="dts-btn" type="submit">Save class settings</button></form>`:''}
      <h3>Enrollment</h3><p>Removing a student from enrollment preserves their earlier class results.</p>
      ${submitter()&&!cls.archived?`<form id="dts-class-enrollment"><div class="dts-enrollment-list">${state.students.map(s=>`<label class="dts-check-row"><input type="checkbox" name="student" value="${e(s.id)}" ${cls.enrollments.some(e=>e.student_id===s.id&&e.active)?'checked':''}> ${e(s.name)} · ${e(s.code)}</label>`).join('')}</div><button class="dts-btn primary" type="submit">Save enrollment</button></form>`:`<p>${cls.enrollments.filter(e=>e.active).map(s=>e(s.name)+' ('+e(s.code)+')').join(', ')||'No active students'}</p>`}
      <h3>Class results</h3><div class="dts-actions"><select id="dts-class-report-module" aria-label="Class report module"><option value="">All modules</option>${state.rubrics.map(r=>`<option value="${e(r.code)}">${e(r.name)}</option>`).join('')}</select><button class="dts-btn" data-action="class-report-refresh">Refresh report</button>${state.me.role!=='viewer'?'<button class="dts-btn" data-action="class-report-export">Export class summary</button>':''}<button class="dts-btn" data-class-worksheets="${e(cls.id)}">View class worksheets →</button></div><div id="dts-class-report" aria-live="polite"></div></section>`;
    await loadClassReport();
  }
  async function loadClassReport(){
    const id=state.classDetail.id,data=await api('/classes/'+id+'/report?module='+encodeURIComponent(state.classModule));if(state.page!=='classes'||state.classDetail.id!==id)return;
    const t=data.totals;root.querySelector('#dts-class-report').innerHTML=`<p>${t.attempts} attempts · ${t.saved_results} saved results · ${t.published} published · ${t.drafts} drafts · ${t.processing} processing · ${t.failed} failed · ${t.missing} without a result</p><p class="dts-provenance">Published averages use the published version of every worksheet attempt. New drafts do not replace published grades. Students with no submissions remain visible.</p><div class="dts-table-scroll"><table><thead><tr><th>Student</th><th>Enrollment</th><th>Attempts</th><th>Saved results</th><th>Published</th><th>Published average</th><th>Needs attention</th></tr></thead><tbody>${data.items.map(r=>`<tr><td>${e(r.name)}<small>${e(r.code)}</small></td><td>${r.active?'Active':'Former'}</td><td>${r.attempts}</td><td>${r.saved_results}</td><td>${r.published}</td><td>${r.published_average===null?'—':e(r.published_average)+'%'}</td><td>${r.drafts} drafts · ${r.processing} processing · ${r.failed} failed · ${r.missing} missing</td></tr>`).join('')||'<tr><td colspan="7">Enroll students to start this class report.</td></tr>'}</tbody></table></div>`;
  }
  async function loadScans(){
    const data=await api('/scan-batches');if(state.page!=='scans')return;
    root.querySelector('#dts-scan-list').innerHTML=`<table><thead><tr><th>PDF</th><th>Module</th><th>Pages</th><th>Status</th><th></th></tr></thead><tbody>${data.items.map(b=>`<tr><td>${e(b.original_name)}<small>${e(date(b.created_at))}${b.simulated?' · simulated AI':''}</small></td><td>${e(b.module_code)}</td><td>${b.analyzed_pages} / ${b.page_count}</td><td><span class="dts-badge ${b.status==='failed'?'failed':b.status==='review'?'draft':'processing'}">${e({review:'Review matches',committed:'Sent for grading',queued:'Queued',analyzing:'Reading names',failed:'Failed'}[b.status])}</span></td><td><button class="dts-btn quiet" data-scan="${e(b.id)}">Open scan →</button></td></tr>`).join('')||'<tr><td colspan="5"><div class="dts-empty">Upload your first class scan above.</div></td></tr>'}</tbody></table>`;
  }
  async function openScan(id){
    const scan=await api('/scan-batches/'+id);const scanStudents=scan.class_id?(await api('/students?class_id='+scan.class_id)).items:state.students;if(state.page!=='scans')return;state.scanDetail=scan;
    const target=root.querySelector('#dts-scan-detail'),processing=['queued','analyzing'].includes(scan.status);
    target.innerHTML=`<section class="dts-card dts-scan-history"><div class="dts-card-head"><div><h2>${e(scan.original_name)}</h2><p>${scan.page_count} pages · ${e(scan.module_code)} · ${scan.simulated?'simulated name recognition':'handwritten name recognition'}</p></div><button class="dts-btn quiet" data-action="scan-refresh">↻ Refresh scan</button></div><div class="dts-card-pad">
      ${processing?`<div role="status"><p>Splitting pages and reading student names… ${scan.pages.filter(p=>p.status==='ready').length} / ${scan.page_count} ready.</p><progress value="${scan.pages.filter(p=>p.status==='ready').length}" max="${scan.page_count}" aria-label="Pages analyzed"></progress><p class="dts-provenance">You can leave this page and return. Completed page analysis is saved.</p></div>`:''}
      ${scan.status==='failed'?`<div class="dts-callout warning">The scan could not finish: ${e(scan.error_code)}. Successfully processed pages remain saved. Check the PDF and recognition configuration before retrying.</div>`:''}
      ${scan.status==='review'?`<p>Confirm the student for every page. Pages assigned to the same student will be combined into one worksheet. Clear names with a unique roster match can be preselected; ambiguous names need your choice.</p>${scan.simulated?'<div class="dts-callout warning">These names are demonstration suggestions, not OCR readings. Choose student assignments explicitly to explore the workflow.</div>':''}<form id="dts-scan-confirm"><div class="dts-table-scroll"><table class="dts-scan-review"><thead><tr><th>Scanned page</th><th>Name on worksheet</th><th>Assign to student</th></tr></thead><tbody>${scan.pages.map(p=>`<tr><td>Page ${p.page_number}<small><button type="button" class="dts-btn quiet" data-scan-page="${e(p.id)}">↓ Page PDF</button></small></td><td>${e(p.extracted_name||'No readable name')}<small>${scan.simulated?'Simulated suggestion':e(p.legibility)+' · '+e(p.match_kind)}</small>${p.candidates.length&&p.match_kind!=='exact'&&p.match_kind!=='code'?`<small>Possible: ${e(p.candidates.map(c=>c.name+' ('+c.code+')').join(', '))}</small>`:''}</td><td><select name="student-${e(p.id)}" aria-label="Student for page ${p.page_number}" required><option value="">Choose student…</option>${scanStudents.map(s=>`<option value="${e(s.id)}" ${!scan.simulated&&s.id===p.suggested_student_id?'selected':''}>${e(s.name)} · ${e(s.code)}</option>`).join('')}<option value="skip">Skip this page…</option></select><input name="skip-${e(p.id)}" aria-label="Skip reason for page ${p.page_number}" class="dts-hidden" placeholder="Reason for skipping this page" minlength="5" maxlength="500"></td></tr>`).join('')}</tbody></table></div><p class="dts-provenance">Missing a student? Add them in Students, then reopen this scan. No pages will be discarded automatically.</p><div id="dts-scan-groups" class="dts-callout" aria-live="polite"></div><button class="dts-btn primary" type="submit">Combine worksheets and start grading →</button></form>`:''}
      ${scan.status==='committed'?`<div class="dts-callout">Assignments are saved. Each student has one combined worksheet, one grading job, and one result history. Page order follows the original scan.</div><div class="dts-actions">${scan.worksheets.map(w=>`<button class="dts-btn" data-detail="${e(w.submission_id)}">${e(w.student_name)} · ${e(w.student_code)} · pages ${e(w.page_numbers.join(', '))} →</button>`).join('')}${scan.pages.filter(p=>p.status==='skipped').map(p=>`<span class="dts-badge">Page ${p.page_number} skipped: ${e(p.skip_reason)}</span>`).join('')}<button class="dts-btn primary" data-nav="gradebook">Open gradebook →</button></div>`:''}</div></section>`;
    if(scan.status==='review')updateScanGroups();
  }
  function updateScanGroups(){
    const scan=state.scanDetail,form=root.querySelector('#dts-scan-confirm');if(!scan||!form)return;
    const groups=new Map();let skipped=0,unassigned=0;
    for(const page of scan.pages){
      const id=form.elements.namedItem('student-'+page.id).value;
      if(!id){unassigned++;continue;}if(id==='skip'){skipped++;continue;}
      const group=groups.get(id)||[];group.push(page.page_number);groups.set(id,group);
    }
    root.querySelector('#dts-scan-groups').innerHTML=`<strong>${groups.size} student worksheet${groups.size===1?'':'s'}</strong> · ${unassigned} pages need a choice · ${skipped} skipped${[...groups].map(([id,pages])=>{const student=state.students.find(s=>s.id===id);return `<p>${e(student.name)} · ${e(student.code)}: pages ${e(pages.join(', '))}</p>`;}).join('')}`;
  }
  let loadNumber=0;
  async function loadGradebook(){
    const request=++loadNumber,data=await api('/gradebook?'+new URLSearchParams(state.filters));if(request!==loadNumber||state.page!=='gradebook')return;state.gradebook=data;
    const stats=data.stats;root.querySelector('#dts-stats').innerHTML=[['Students',stats.students,'Organization roster'],['Worksheet attempts',stats.submissions,'All saved submissions'],['Published average',stats.average===null?'—':stats.average+'%','Mean across published attempts'],['Awaiting publication',stats.drafts,'Latest result is a draft']].map(([label,value,note])=>`<div class="dts-stat"><p>${label}</p><strong>${e(value)}</strong><small>${note}</small></div>`).join('');
    root.querySelector('#dts-rows').innerHTML=data.items.map(r=>`<tr><td><button class="dts-student-link" data-detail="${e(r.id)}">${e(r.student_name)}</button><small>${e(r.student_code||'Student identity unresolved')}</small></td><td><span class="dts-badge">${e(r.module_code)}</span><small>${r.source==='import'?'Historical import':r.source==='demo'?'Sample record':r.source==='digital'?'Digital worksheet':'Worksheet upload'}</small></td><td>${r.result_id?`<span class="dts-score">${percent(r)}%</span><small>${r.mcq_score+r.frq_score} / ${r.mcq_max+r.frq_max} points</small>`:'—'}</td><td><span class="dts-badge ${e(r.status)}">${e(r.status==='processing'?r.stage.replaceAll('_',' '):r.status)}</span>${r.published_result_id&&r.published_result_id!==r.result_id?'<small>Earlier version published</small>':''}</td><td>${e(date(r.attempt_at))}</td><td><button class="dts-btn quiet" data-detail="${e(r.id)}" aria-label="Open result for ${e(r.student_name)}">View →</button></td></tr>`).join('')||'<tr><td colspan="6"><div class="dts-empty"><strong>No matching worksheets</strong>Upload a worksheet or adjust the filters.</div></td></tr>';
    root.querySelector('#dts-count').textContent=`${data.total} result${data.total===1?'':'s'} · page ${data.page}${data.truncated?' · first 10,000 attempts shown':''}`;
    root.querySelector('[data-action=previous]').disabled=data.page<=1;root.querySelector('[data-action=next]').disabled=data.page*50>=data.total;
  }
  async function openDetail(id,resultId){
    const data=await api('/submissions/'+id);state.detail=data;state.selectedResult=resultId||data.results[0]?.id;
    const dialog=root.querySelector('#dts-detail');renderDetail();if(!dialog.open)dialog.showModal();
  }
  function renderDetail(){
    const s=state.detail,r=s.results.find(r=>r.id===state.selectedResult),latest=s.results[0],job=s.jobs[0];
    const dialog=root.querySelector('#dts-detail');
    dialog.innerHTML=`<div class="dts-dialog-head"><div><p class="dts-eyebrow">${e(s.module_code)} · ${e(date(s.attempt_at))}</p><h2 id="dts-detail-title">${e(s.student?.name||r?.provenance?.legacy_name||'Unresolved student')}</h2><p class="dts-subtitle">${e(s.student?.code||'Match this record to the organization roster')}</p></div><button class="dts-btn quiet" data-action="close" aria-label="Close result">✕</button></div><div class="dts-dialog-body">
      ${!s.student&&state.me.role==='admin'?`<form id="dts-match-form" class="dts-inline-form"><label>Match student<select name="student_id" required>${options()}</select></label><button class="dts-btn" type="submit">Save match</button></form>`:''}
      ${s.digital_response?`<div class="dts-callout">Digital worksheet: ${e(s.digital_response.title)}. Submitted answers and question wording are preserved below.</div>${s.digital_response.questions.map(q=>`<div class="dts-question"><div><h3>${e(q.prompt)}</h3><p>${e(q.kind==='choice'?(q.options[s.digital_response.answers[q.id]]??'Blank'):(s.digital_response.answers[q.id]??'Blank'))}</p></div></div>`).join('')}`:''}
      ${s.scan_pages?.length?`<div class="dts-callout">Combined worksheet from class scan pages ${e(s.scan_pages.join(', '))}, in scan order.</div>`:''}
      ${job&&job.status!=='succeeded'?`<div class="dts-callout ${job.status==='failed'?'warning':''}">Grading: ${e(job.status)} · ${e(job.stage)}${job.error_code?' · '+e(job.error_code):''}. ${job.status==='failed'?'Correct the issue, then request a regrade.':'The worker continues processing in the background.'}</div>`:''}
      ${r?`<div class="dts-actions"><span class="dts-badge ${s.published_result_id===r.id?'published':'draft'}">${s.published_result_id===r.id?'Published':'Draft'} · version ${r.version}</span><span class="dts-badge">${e(r.source.replaceAll('_',' '))}</span></div><div class="dts-result-score">${percent(r)}% <small>${r.mcq_score+r.frq_score} / ${r.mcq_max+r.frq_max} points</small></div><p>${e(r.feedback)}</p>
      <div class="dts-fields"><div class="dts-callout">Multiple choice<br><strong>${r.mcq_score} / ${r.mcq_max}</strong></div><div class="dts-callout">Written response<br><strong>${r.frq_score} / ${r.frq_max}</strong></div></div>
      ${r.questions?r.questions.map(q=>`<div class="dts-question"><div><h3>${q.type==='frq'?'Written response':'Question '+e(q.key)}</h3><p>${q.type==='frq'?e(q.text):(q.options?'Selected: '+e(q.selected===null?'Blank':q.options[q.selected])+' · Answer key: '+e(q.options[q.correct]):'Marked: '+e(q.selected||q.state)+' · Answer key: '+e(q.correct))}</p></div><strong>${q.earned}/${q.maximum}</strong></div>`).join(''):`<div class="dts-callout warning">${r.source==='human_revision'?'This is a summary score correction. Original question evidence remains on the earlier result version.':'This historical record contains summary scores only. The original worksheet and question answers were not retained.'}</div>`}
      ${r.reason?`<p><strong>Correction reason:</strong> ${e(r.reason)}</p>`:''}<div class="dts-history">${s.results.map(v=>`<button class="dts-btn ${v.id===r.id?'primary':''}" data-version="${e(v.id)}">v${v.version}${v.id===s.published_result_id?' · published':''}</button>`).join('')}</div>
      <div class="dts-actions">${reviewer()&&s.student&&s.published_result_id!==r.id?'<button class="dts-btn primary" data-action="publish">Publish this version</button>':''}${s.has_file?'<button class="dts-btn" data-action="download">↓ Original worksheet</button>':''}${reviewer()&&(s.has_file||s.digital_response)&&!['queued','running','retry_wait'].includes(job?.status)?'<button class="dts-btn" data-action="regrade">↻ Regrade worksheet</button>':''}</div>
      ${reviewer()&&latest.id===r.id?`<details class="dts-correction"><summary>Correct the summary score</summary><p class="dts-provenance">Creates a new draft version. The original result and published version remain available.</p><form id="dts-revision-form" class="dts-form"><div class="dts-fields"><label>MCQ points (of ${r.mcq_max})<input name="mcq_score" type="number" min="0" max="${r.mcq_max}" step="1" value="${r.mcq_score}" required></label><label>Written points (of ${r.frq_max})<input name="frq_score" type="number" min="0" max="${r.frq_max}" step="1" value="${r.frq_score}" required></label></div><label>Feedback<textarea name="feedback" maxlength="5000">${e(r.feedback)}</textarea></label><label>Reason for correction<input name="reason" minlength="5" maxlength="1000" required></label><button class="dts-btn" type="submit">Save a new draft version</button></form></details>`:''}<p class="dts-provenance">${r.rubric_id?'Rubric '+e(r.rubric_id):'Historical rubric version unknown'} · ${e(r.provenance.requested_model||'Model not recorded')} · ${e(date(r.created_at))}</p>`:`<div class="dts-empty">The result will appear here when grading finishes.</div>`}
      <div class="dts-actions"><button class="dts-btn quiet" data-action="detail-refresh">↻ Refresh result</button></div></div>`;
  }
  function previewImport(){
    const batch=state.batch,target=root.querySelector('#dts-import-preview');
    if(batch.status==='committed'){target.innerHTML='<div class="dts-callout">This exact file has already been imported. No new records will be created.</div>';return;}
    target.innerHTML=`<h2>Review ${batch.rows.length} rows</h2><p class="dts-provenance">Valid rows are selected below. Verify each identity; leave unmatched if uncertain.</p><form id="dts-import-commit"><div class="dts-table-scroll"><table><thead><tr><th>Include</th><th>Student</th><th>Module / score</th><th>Roster match</th></tr></thead><tbody>${batch.rows.map(r=>`<tr><td><input type="checkbox" name="row" value="${r.row}" ${r.errors.length?'disabled':'checked'} aria-label="Include row ${r.row}"></td><td>${e(r.name)}<small>${r.errors.map(e).join(' ')}</small></td><td>${e(r.code)}${r.scores?'<small>'+e(r.scores.mcq_score+r.scores.frq_score)+' / '+e(r.scores.mcq_max+r.scores.frq_max)+'</small>':''}</td><td><select name="match-${r.row}" aria-label="Student match for row ${r.row}">${options(state.students,'Leave unresolved')}</select></td></tr>`).join('')}</tbody></table></div><div class="dts-actions"><button type="submit" class="dts-btn primary">Import selected rows as drafts</button></div></form>`;
  }
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');if(!button)return;
    if(button.dataset.nav){navigate(button.dataset.nav);return;}
    if(button.dataset.studentHistory){state.filters={search:button.dataset.studentHistory,module:'',status:'all',page:1};navigate('gradebook');return;}
    if(button.dataset.detail){void busy(button,()=>openDetail(button.dataset.detail));return;}
    if(button.dataset.classOpen){void busy(button,()=>openClass(button.dataset.classOpen));return;}
    if(button.dataset.classWorksheets){state.filters={search:'',module:'',status:'all',page:1,class_id:button.dataset.classWorksheets};navigate('gradebook');return;}
    if(button.dataset.scan){void busy(button,()=>openScan(button.dataset.scan));return;}
    if(button.dataset.scanPage){void busy(button,async()=>{const file=await api('/scan-batches/'+state.scanDetail.id+'/pages/'+button.dataset.scanPage);download(new Blob([Uint8Array.from(atob(file.data),c=>c.charCodeAt(0))],{type:'application/pdf'}),file.name);});return;}
    if(button.dataset.version){state.selectedResult=button.dataset.version;renderDetail();return;}
    const action=button.dataset.action;if(!action)return;
    void busy(button,async()=>{
      if(action==='close'){root.querySelector('#dts-detail').close();return;}
      if(action==='refresh')await loadGradebook();
      if(action==='class-report-export'){const data=await api('/classes/'+state.classDetail.id+'/export?module='+encodeURIComponent(state.classModule));download(new Blob(['\uFEFF',data.csv],{type:'text/csv;charset=utf-8'}),'dts-class-report.csv');}
      if(action==='class-report-refresh')await loadClassReport();
      if(action==='scan-list-refresh')await loadScans();
      if(action==='scan-refresh')await openScan(state.scanDetail.id);
      if(action==='previous'||action==='next'){state.filters.page+=action==='next'?1:-1;await loadGradebook();}
      if(action==='export'){const data=await api('/export');download(new Blob(['\uFEFF',data.csv],{type:'text/csv;charset=utf-8'}),'dts-published-results.csv');toast(`Exported ${data.count} published results.`);}
      if(action==='publish'){await api('/submissions/'+state.detail.id+'/publish',{result_id:state.selectedResult,expected_published_id:state.detail.published_result_id});toast('Result published.');await openDetail(state.detail.id,state.selectedResult);if(state.page==='gradebook')await loadGradebook();}
      if(action==='regrade'){await api('/submissions/'+state.detail.id+'/regrade',{});toast('Regrading queued.');await openDetail(state.detail.id);if(state.page==='gradebook')await loadGradebook();}
      if(action==='detail-refresh')await openDetail(state.detail.id);
      if(action==='download'){const file=await api('/submissions/'+state.detail.id+'/file');const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));download(new Blob([bytes],{type:file.content_type}),file.name||'worksheet');}
    });
  });
  let searchTimer;
  root.addEventListener('input',event=>{if(event.target.id==='dts-search'){clearTimeout(searchTimer);state.filters.search=event.target.value;state.filters.page=1;searchTimer=setTimeout(()=>void loadGradebook().catch(err=>toast(err.message,true)),250);}});
  root.addEventListener('change',event=>{
    if(event.target.id==='dts-class-filter'){state.filters.class_id=event.target.value;state.filters.page=1;void loadGradebook().catch(err=>toast(err.message,true));}
    if(event.target.id==='dts-class-report-module'){state.classModule=event.target.value;void loadClassReport().catch(err=>toast(err.message,true));}
    if(event.target.name==='class_id'&&event.target.closest('#dts-upload')){void api('/students'+(event.target.value?'?class_id='+event.target.value:'')).then(data=>{root.querySelector('#dts-upload select[name=student_id]').innerHTML=options(data.items);}).catch(err=>toast(err.message,true));}
    if(event.target.name?.startsWith('student-')&&event.target.closest('#dts-scan-confirm')){const reason=event.target.parentElement.querySelector('input');reason.classList.toggle('dts-hidden',event.target.value!=='skip');reason.required=event.target.value==='skip';updateScanGroups();}
    if(['dts-module','dts-status'].includes(event.target.id)){state.filters[event.target.id==='dts-module'?'module':'status']=event.target.value;state.filters.page=1;void loadGradebook().catch(err=>toast(err.message,true));}
  });
  root.addEventListener('submit',event=>{
    const form=event.target;if(!form.id.startsWith('dts-'))return;event.preventDefault();
    const values=new FormData(form);void busy(form.querySelector('button[type=submit]'),async()=>{
      if(form.id==='dts-class-create'){
        const created=await api('/classes',{name:values.get('name'),term:values.get('term')});state.classes=(await api('/classes')).items;navigate('classes');await openClass(created.id);toast('Class created. Enroll students below.');
      }
      if(form.id==='dts-class-info'){
        const cls=state.classDetail;await api('/classes/'+cls.id,{expected_revision:cls.revision,name:values.get('name'),term:values.get('term'),archived:values.get('archived')==='on'});state.classes=(await api('/classes')).items;navigate('classes');await openClass(cls.id);toast('Class settings saved.');
      }
      if(form.id==='dts-class-enrollment'){
        const cls=state.classDetail,selected=new Set(values.getAll('student')),changes=state.students.filter(student=>selected.has(student.id)!==Boolean(cls.enrollments.find(e=>e.student_id===student.id)?.active)).map(student=>({student_id:student.id,active:selected.has(student.id)}));
        if(!changes.length){toast('No enrollment changes.');return;}await api('/classes/'+cls.id+'/enrollments',{expected_revision:cls.revision,changes});state.classes=(await api('/classes')).items;navigate('classes');await openClass(cls.id);toast('Enrollment saved. Earlier class results are preserved.');
      }
      if(form.id==='dts-student-form'){await api('/students',{name:values.get('name')});state.students=(await api('/students')).items;navigate('students');toast('Student added with a unique code.');}
      if(form.id==='dts-class-scan-form'){
        const file=values.get('class_pdf');if(!file?.size||file.size>20*1024*1024)throw new Error('Choose a PDF no larger than 20 MB.');
        form.querySelector('#dts-scan-progress').textContent='Saving the class scan…';
        const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Could not read the PDF.'));reader.readAsDataURL(file);});
        const result=await api('/scan-batches',{class_id:values.get('class_id')||null,module_code:values.get('module_code'),file:{name:file.name,data}},crypto.randomUUID());
        form.reset();form.querySelector('#dts-scan-progress').textContent='PDF saved. Reading names in the background.';
        await loadScans();await openScan(result.id);toast('Class scan saved. Review the page assignments when analysis finishes.');
      }
      if(form.id==='dts-scan-confirm'){
        const scan=state.scanDetail,pages=scan.pages.map(page=>{const chosen=values.get('student-'+page.id);if(!chosen)throw new Error('Choose a student or explicitly skip every page.');return {page_id:page.id,student_id:chosen==='skip'?null:chosen,skip_reason:chosen==='skip'?values.get('skip-'+page.id)||'':undefined};});
        const result=await api('/scan-batches/'+scan.id+'/confirm',{expected_revision:scan.revision,pages});toast(result.already_committed?'This scan was already submitted.':`${result.submitted} student worksheets queued from ${result.assigned_pages} pages; ${result.skipped} pages skipped.`);await openScan(scan.id);await loadScans();
      }
      if(form.id==='dts-upload'){
        const file=values.get('worksheet');if(!file?.size||file.size>5*1024*1024)throw new Error('Choose a worksheet no larger than 5 MB.');
        form.querySelector('#dts-upload-progress').textContent='Uploading worksheet…';
        const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('Could not read the file.'));reader.readAsDataURL(file);});
        const result=await api('/submissions',{student_id:values.get('student_id'),class_id:values.get('class_id')||null,module_code:values.get('module_code'),file:{name:file.name,data}},crypto.randomUUID());
        navigate('gradebook');toast('Worksheet saved. Grading continues in the background.');await openDetail(result.id);
      }
      if(form.id==='dts-import-form'){
        const file=values.get('import_file');if(!file?.size||file.size>2_000_000)throw new Error('Choose an import file no larger than 2 MB.');const text=await file.text();let input;
        if(file.name.toLowerCase().endsWith('.json')){let records;try{records=JSON.parse(text);}catch{throw new Error('Invalid JSON file.');}if(!Array.isArray(records))throw new Error('JSON must contain an array of saved grade records.');input={format:'json',records};}else input={format:'csv',text};
        state.batch=await api('/imports/preview',input);previewImport();
      }
      if(form.id==='dts-import-commit'){
        const mappings=values.getAll('row').map(row=>({row:Number(row),student_id:values.get('match-'+row)||null}));if(!mappings.length)throw new Error('Select at least one valid row.');
        const result=await api('/imports/'+state.batch.id+'/commit',{mappings});toast(`Imported ${result.count} summary results as drafts.`);navigate('gradebook');
      }
      if(form.id==='dts-match-form'){await api('/submissions/'+state.detail.id+'/student',{student_id:values.get('student_id')});toast('Student identity matched.');await openDetail(state.detail.id);if(state.page==='gradebook')await loadGradebook();}
      if(form.id==='dts-revision-form'){
        const current=state.detail.results[0];const result=await api('/submissions/'+state.detail.id+'/revise',{expected_result_id:current.id,reason:values.get('reason'),scores:{mcq_score:Number(values.get('mcq_score')),mcq_max:current.mcq_max,frq_score:Number(values.get('frq_score')),frq_max:current.frq_max,feedback:values.get('feedback')}});
        toast('Correction saved as a new draft.');await openDetail(state.detail.id,result.id);if(state.page==='gradebook')await loadGradebook();
      }
    });
  });
  function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
  setInterval(()=>{
    if(document.hidden)return;
    if(state.page==='gradebook')void loadGradebook().catch(()=>{});
    if(state.page==='scans'){void loadScans().catch(()=>{});if(state.scanDetail&&['queued','analyzing'].includes(state.scanDetail.status))void openScan(state.scanDetail.id).catch(()=>{});}
  },7000);
  Promise.all([api('/me'),api('/students'),api('/rubrics'),api('/classes')]).then(([me,students,rubrics,classes])=>{state.me=me;state.students=students.items;state.rubrics=rubrics.items;state.classes=classes.items;shell();}).catch(error=>{root.innerHTML='<div class="dts-empty"><strong>The workspace could not be opened.</strong><p id="dts-start-error"></p><p>Check your staff access and backend configuration, then reload this page.</p></div>';root.querySelector('#dts-start-error').textContent=error.message;});
})();
