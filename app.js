import { questionsFor, createQuestionEditor, validateQuestions, percentScore, resultRows, csvText } from './assessment-tools.js';
import { createRosterGrid, validateRosterRows } from './roster-grid.js';
import { rosterIds, assessmentDraft, reviewTargets, reviewProgress, weeklyPresenters, resultTargetsByType, drawCandidates, drawWithoutReplacement, attendanceDate, attendanceRows } from './course-model.js';
import { loginEmail } from './login-identity.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, updatePassword } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, collection, doc, getDoc, getDocFromServer, addDoc, setDoc, onSnapshot, query, where, serverTimestamp, updateDoc, runTransaction } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const $ = (s) => document.querySelector(s);
const views = ['login-view','student-view','teacher-view','password-view'];
let auth, db, user, profile, demo = false, assignmentRows = [], submissions = [], stopAssignments, stopSubs, stopProfile;
let courses=[], students=[], managementStops=[], courseStops=[], selectedTargetsByAssignment=new Map();
const rosterGrid=createRosterGrid($('#roster-grid-body'),$('#roster-error'));
$('#add-roster-rows').onclick=()=>rosterGrid.add();
const questionEditor=createQuestionEditor($('#question-editor'));
$('#add-question').onclick=()=>{try{questionEditor.add();}catch(e){toast(e.message);}};
const hasFirebase = !!window.FIREBASE_CONFIG?.projectId && !window.FIREBASE_CONFIG.projectId.includes('YOUR_');
if (hasFirebase) { try { const app = initializeApp(window.FIREBASE_CONFIG); auth = getAuth(app); db = getFirestore(app); onAuthStateChanged(auth, onUser); $('#connection').innerHTML='<i></i>連線中'; } catch(e) { setError('Firebase 設定無法載入'); } }
else { $('#connection').innerHTML='<i></i>預覽模式可用'; $('#demo-hint').classList.remove('hidden'); }

$('#login-form').addEventListener('submit', async e => { e.preventDefault(); $('#login-error').textContent=''; if (!auth) { $('#login-error').textContent='尚未設定 Firebase，請使用預覽模式。'; return; } try { await signInWithEmailAndPassword(auth,loginEmail($('#email').value),$('#password').value); } catch(err) { $('#login-error').textContent=err.code ? authError(err.code) : err.message; } });
$('#demo-login').addEventListener('click',()=>{demo=true;user={uid:'demo-teacher'};profile={role:'teacher',name:'林老師'};ensureDemo();enterApp();});
$('#preview-switch').addEventListener('click',()=>{if(!demo)return;profile=profile.role==='teacher'?{role:'student',name:'陳小華'}:{role:'teacher',name:'林老師'};user={uid:profile.role==='teacher'?'demo-teacher':'demo-student'};enterApp()});
$('#change-password-form').addEventListener('submit',async e=>{e.preventDefault();const p=$('#new-password').value;const error=$('#password-error');error.textContent='';if(p.length<12||p!==$('#confirm-password').value){error.textContent='密碼至少12字元，且兩次輸入須相同。';return;}const button=e.target.querySelector('button');button.disabled=true;try{await updatePassword(auth.currentUser,p);await setDoc(doc(db,'users',user.uid),{mustChangePassword:false},{merge:true});profile.mustChangePassword=false;e.target.reset();enterApp();toast('密碼已更新');}catch(err){error.textContent=err.code==='auth/requires-recent-login'?'請登出後重新登入，再更改密碼。':'更新失敗，請稍後重試或聯絡教師。';}finally{button.disabled=false;}});
$('#logout').addEventListener('click',async()=>{cleanup();if(demo){demo=false;show('login-view')}else await signOut(auth)});
$('#new-assignment').addEventListener('click',()=>openAssessment());
function formAssessment(){return assessmentDraft(courses.find(c=>c.id===$('#a-course').value),students,{title:$('#a-title').value,questionConfigs:questionEditor.read(),instructions:$('#a-instructions').value,allowRevision:$('#a-revision').value==='yes',anonymous:false,presentationType:$('#a-presenter-type').value,presenterIds:[...$('#presenter-options').querySelectorAll('input:checked')].map(i=>i.value)});}
const reviewDrafts = new Map();
const pendingReviews = new Set();
let rosterStatus = 'loading';
let reviewsStatus = 'loading';
let editingAssessment = null;
let savingAssessment = false;
let pendingAssessmentSelection = null;

function assessmentRosterMessage() {
  if (editingAssessment && editingAssessment.status!=='draft') return '';
  if (rosterStatus==='failed') return '無法載入學生名冊，請重新整理後再試。';
  if (rosterStatus!=='ready') return '學生名冊載入中…';
  const course=courses.find(c=>c.id===$('#a-course').value&&!c.archived);
  if (!course) return '請先選擇課程。';
  if (course.memberUids.length<2) return '課程名冊至少需要兩位學生。';
  const known=new Set(students.map(s=>s.id));
  if (course.memberUids.some(uid=>!known.has(uid))) return '課程名冊有學生資料缺漏，請先檢查名冊。';
  return '';
}

function syncAssessmentSave() {
  const message=assessmentRosterMessage();
  $('#assessment-save').disabled=savingAssessment||!!message;
  $('#assessment-roster-status').textContent=message;
  $('#assessment-roster-status').hidden=!message;
}

$('#assignment-form').addEventListener('submit', async e => {
  const action = e.submitter?.value;
  if (!['save-assessment','preview'].includes(action)) return;
  e.preventDefault();
  if (savingAssessment) return;
  const error = $('#assessment-save-error');
  error.textContent = '';
  const original = editingAssessment;
  try {
    const rosterMessage=assessmentRosterMessage();
    if (rosterMessage) throw Error(rosterMessage);
    const editingPublished = original && original.status !== 'draft';
    const questions = editingPublished ? validateQuestions(questionEditor.read()) : null;
    const title = $('#a-title').value.trim();
    if (!title) throw Error('請輸入評量名稱。');
    const a = editingPublished ? {
      ...original, title, questionConfigs:questions, rubric:questions.map(q=>q.title),
      instructions:$('#a-instructions').value.trim(), allowRevision:$('#a-revision').value==='yes'
    } : formAssessment();
    if (action === 'preview') {
      openStudentPreview({...a,id:a.id||original?.id||'unsaved-preview'});
      return;
    }
    const button = e.submitter;
    const evaluator = user.uid;
    const ref = original ? doc(db,'assignments',original.id) : doc(collection(db,'assignments'));
    savingAssessment = button.disabled = true;
    try {
      await runTransaction(db, async tx => {
        const stamp = serverTimestamp();
        if (original) {
          const snapshot = await tx.get(ref);
          const current = snapshot.data();
          if (!current || current.deleted || current.status !== original.status ||
              !((!original.updatedAt && !current.updatedAt) || original.updatedAt?.isEqual(current.updatedAt))) {
            throw Error('評量已變更，請重新開啟後再編輯。');
          }
          if (editingPublished && current.questionsLocked !== false) throw Error('題目已鎖定，無法修改。');
          const changes = editingPublished ? {
            title:a.title, rubric:a.rubric, questionConfigs:a.questionConfigs, instructions:a.instructions,
            allowRevision:a.allowRevision
          } : a;
          tx.update(ref,{...changes,status:'published',active:true,publishedAt:stamp,updatedAt:stamp});
        } else {
          tx.set(ref,{...a,status:'published',active:true,publishedAt:stamp,createdAt:stamp,createdBy:evaluator});
        }
      });
      pendingAssessmentSelection={courseId:a.courseId, id:ref.id};
      renderTeacher();
      $('#assignment-dialog').close();
      toast('已發布。');
    } finally {
      savingAssessment = false;
      syncAssessmentSave();
    }
  } catch (err) {
    error.textContent = err.code==='permission-denied' ? '儲存失敗，請確認題目未鎖定且課程名冊未變更。' : err.message;
  }
});
$('#assignment-select').addEventListener('change',renderTeacher);

function show(id){views.forEach(x=>$('#'+x).classList.toggle('hidden',x!==id));document.body.classList.toggle('teacher-theme',id==='teacher-view');document.body.classList.toggle('student-theme',id==='student-view');$('#logout').classList.toggle('hidden',id==='login-view');$('#open-password-settings').classList.toggle('hidden',id==='login-view'||id==='password-view'||demo)}
function setError(s){$('#login-error').textContent=s}
function authError(code){return ({'auth/invalid-credential':'帳號或密碼錯誤。','auth/invalid-email':'電子郵件格式不正確。','auth/too-many-requests':'登入嘗試過多，請稍後再試。'})[code]||'登入失敗，請檢查帳號密碼與 Firebase Authentication 設定。'}
async function onUser(u){cleanup();user=u;if(!u){profile=null;show('login-view');return}try{const s=await getDoc(doc(db,'users',u.uid));if(!s.exists())throw Error('此帳號尚未完成課堂身分設定，請聯絡教師。');profile=s.data();enterApp();}catch(e){await signOut(auth);show('login-view');setError(e.message)}}
function enterApp(){show(profile.role==='teacher'?'teacher-view':'student-view');$('#student-name').textContent=profile.name||'學生';$('#connection').classList.add('online');$('#connection').innerHTML='<i></i>'+(demo?'預覽模式':'已連線');$('#preview-switch').classList.toggle('hidden',!demo);$('#preview-switch').textContent=profile.role==='teacher'?'切換學生預覽':'切換教師預覽';listenData()}
function cleanup(){document.querySelectorAll('dialog[open]').forEach(d=>d.close());managementStops.splice(0).forEach(f=>f());courseStops.splice(0).forEach(f=>f());courses=[];students=[];rosterStatus='loading';reviewsStatus='loading';pendingAssessmentSelection=null;reviewDrafts.clear();pendingReviews.clear();selectedTargetsByAssignment.clear();assignmentRows=[];submissions=[];stopAssignments?.();stopSubs?.();stopProfile?.();stopAssignments=stopSubs=stopProfile=null}
function listenData(){
 if(demo){assignmentRows=loadDemo().assignments;submissions=loadDemo().submissions;renderTeacher();renderStudent();return;}
 const teacher=profile.role==='teacher';
 managementStops.push(onSnapshot(teacher?collection(db,'courses'):query(collection(db,'courses'),where('memberUids','array-contains',user.uid)),snap=>{courses=snap.docs.map(d=>({id:d.id,...d.data()}));renderCourses();if(!teacher)listenCourseAssignments();},err=>toast('讀取課程失敗：'+err.message)));
 if(teacher){
  managementStops.push(onSnapshot(query(collection(db,'users'),where('role','==','student')),{includeMetadataChanges:true},snap=>{
    students=snap.docs.map(d=>({id:d.id,...d.data()}));
    if(!snap.metadata.fromCache) rosterStatus='ready';
    renderRoster();
    syncAssessmentSave();
    renderTeacher();
  },err=>{rosterStatus='failed';syncAssessmentSave();renderTeacher();toast('讀取名冊失敗：'+err.message);}));
  stopAssignments=onSnapshot(collection(db,'assignments'),snap=>{assignmentRows=snap.docs.map(d=>({id:d.id,...d.data()}));renderTeacher();});
 }
 const sq=teacher?collection(db,'submissions'):query(collection(db,'submissions'),where('evaluatorUid','==',user.uid));
 stopSubs=onSnapshot(sq,{includeMetadataChanges:teacher},snap=>{
   submissions=snap.docs.map(d=>({id:d.id,...d.data()}));
   if(teacher && !snap.metadata.fromCache) reviewsStatus='ready';
   teacher?renderTeacher():renderStudent();
 },err=>{if(teacher){reviewsStatus='failed';renderTeacher();}toast('讀取回饋失敗：'+err.message);});
}
function listenCourseAssignments(){
 courseStops.splice(0).forEach(f=>f());assignmentRows=[];renderStudent();const batches=new Map();
 for(const c of courses){courseStops.push(onSnapshot(query(collection(db,'assignments'),where('courseId','==',c.id),where('active','==',true)),snap=>{batches.set(c.id,snap.docs.map(d=>({id:d.id,...d.data()})));assignmentRows=[...batches.values()].flat().filter(a=>a.active&&a.evaluatorUids?.includes(user.uid));renderStudent();},err=>toast('讀取評量失敗：'+err.message)));}
}
function ensureDemo(){if(localStorage.getItem('peer-review-demo'))return;localStorage.setItem('peer-review-demo',JSON.stringify({assignments:[{id:'demo-assignment',title:'永續生活提案發表',className:'設計一甲',rubric:['內容完整度','表達清晰度','創意與觀點'],targets:['王小明','陳小華','林同學','張雅婷'],createdAt:Date.now(),active:true}],submissions:[{id:'s1',assignmentId:'demo-assignment',evaluatorUid:'p1',evaluatorName:'同學',target:'王小明',scores:[4,5,4],feedback:'架構很清楚，可以補充實際執行方式。',createdAt:Date.now()-86400000},{id:'s2',assignmentId:'demo-assignment',evaluatorUid:'p2',evaluatorName:'同學',target:'王小明',scores:[5,4,5],feedback:'創意很棒，例子很有說服力。',createdAt:Date.now()-43200000},{id:'s3',assignmentId:'demo-assignment',evaluatorUid:'p3',evaluatorName:'同學',target:'陳小華',scores:[4,4,3],feedback:'可以再放慢一點，讓大家看清楚圖表。',createdAt:Date.now()-30000000}] }))}
function loadDemo(){try{return JSON.parse(localStorage.getItem('peer-review-demo'))||{assignments:[],submissions:[]}}catch{return {assignments:[],submissions:[]}}}
function saveDemo(){localStorage.setItem('peer-review-demo',JSON.stringify({assignments:assignmentRows,submissions}))}
function esc(s=''){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function coursesWithAssessments() {
  const courseIds=new Set(assignmentRows.filter(a=>!a.deleted).map(a=>a.courseId));
  return courses.filter(c=>!c.archived && courseIds.has(c.id));
}
function renderTeacher(){
const courseSelect=$('#teacher-course');
const availableCourses=coursesWithAssessments();
const courseIds=new Set(availableCourses.map(c=>c.id));
selectOptions(courseSelect,availableCourses,c=>c.name,'全部課程');
const pending=pendingAssessmentSelection;
const applyPending=pending && courseIds.has(pending.courseId)
  && assignmentRows.some(a=>a.id===pending.id && !a.deleted);
if(applyPending) {
  courseSelect.value=pending.courseId;
  pendingAssessmentSelection=null;
}
const selected=courseSelect.value;
const visible=assignmentRows.filter(a=>!a.deleted&&courseIds.has(a.courseId)&&(!selected||a.courseId===selected));
renderTrash();
const choices=selected?visible:[];
const sel=$('#assignment-select'),prev=applyPending?pending.id:sel.value;sel.innerHTML=choices.map(a=>`<option value="${esc(a.id)}">${esc(a.title)}${a.status==='draft'?'（草稿）':''}</option>`).join('')||(selected?'<option value="">尚無評量</option>':'<option value="">請先選擇課程</option>');
sel.disabled=!choices.length;
if(choices.some(a=>a.id===prev))sel.value=prev;
$('#open-results').disabled=sel.disabled;
renderCopyOptions();
if ($('#assessment-manager').open) renderAssessmentManager();
if ($('#draw-dialog').open) renderDrawCourses();
const a=choices.find(a=>a.id===sel.value);$('#preview-assignment').disabled=!a;$('#download-results').disabled=!a||(!demo&&(rosterStatus!=='ready'||reviewsStatus!=='ready'));$('#update-presenters').disabled=!a||a.status==='draft';
$('#open-attendance').disabled=!a||a.status==='draft';
if($('#attendance-dialog').open) renderAttendance();
const course=courses.find(c=>c.id===selected);
const progress=a&&course?reviewProgress(a,course,students,submissions):{rows:[],counted:[]};
renderTeacherStats(a,progress);
const old=$('#result-question').value;$('#result-question').innerHTML='<option value="-1">所有評分項目</option>'+(a?questionsFor(a).map((q,i)=>q.scoreEnabled?`<option value="${i}">${esc(q.title)}</option>`:'').join(''):'');if([...$('#result-question').options].some(o=>o.value===old))$('#result-question').value=old;
renderReviewProgress(a,progress.rows);
renderResults();
}

function renderTeacherStats(assessment,{rows,counted}) {
  const ready=assessment&&assessment.status!=='draft'&&rosterStatus==='ready'&&reviewsStatus==='ready';
  const expected=rows.reduce((total,row)=>total+row.expected,0);
  const incomplete=rows.filter(row=>row.missing.length>0).length;
  const cards=[
    {style:'received',icon:'✓',label:'已收到評分',value:`${counted.length} / ${expected}`},
    {style:'complete',icon:'●',label:'已評完',value:`${rows.length-incomplete} 人`},
    {style:'incomplete',icon:'!',label:'未評完',value:`${incomplete} 人`}
  ];
  $('#stats').innerHTML=cards.map(({style,icon,label,value})=>`
    <div class="stat-card stat-${style}">
      <span class="teacher-stat-icon" aria-hidden="true">${icon}</span>
      <div><p class="stat-label">${label}</p><p class="stat-value">${ready?value:'—'}</p></div>
      ${style==='received'?'<span class="teacher-doodle doodle-plane" aria-hidden="true"></span>':''}
    </div>`).join('');
}

function renderReviewProgress(assessment,rows) {
  const summary=$('#review-progress-summary');
  const content=$('#review-progress-content');
  const ready=assessment && assessment.status!=='draft' && rosterStatus==='ready' && reviewsStatus==='ready' && rows.length;
  if(!ready) {
    summary.textContent='';
    let message='請先選擇課程和評量。';
    if(assessment?.status==='draft') message='這份評量尚未開放。';
    else if(assessment && !(assessment.currentTargets||assessment.targets).length) message='尚未選取報告者。';
    else if(assessment && rosterStatus==='failed') message='無法讀取學生名冊。';
    else if(assessment && rosterStatus!=='ready') message='學生名冊載入中…';
    else if(assessment && reviewsStatus==='failed') message='無法讀取評分紀錄。';
    else if(assessment && reviewsStatus!=='ready') message='評分紀錄載入中…';
    else if(assessment) message='本次沒有需要評分的學生。';
    content.innerHTML=`<p class="muted">${message}</p>`;
    return;
  }
  const shown=rows.filter(row=>row.missing.length>0);
  summary.textContent=assessment.active===false?'評分已暫停':'';
  if(!shown.length) {
    content.innerHTML='<p class="muted">所有應評分的學生均已完成。</p>';
    return;
  }
  content.innerHTML=`<div class="table-wrap"><table class="review-progress-table">
    <thead><tr><th scope="col">學生</th><th scope="col">學號</th><th scope="col">已評／應評</th><th scope="col">尚未評分對象</th></tr></thead>
    <tbody>${shown.map(row=>`<tr>
      <td><strong>${esc(row.student?.name||'學生資料缺漏')}</strong></td>
      <td>${esc(row.student?.studentId||'—')}</td>
      <td><span class="review-count">${row.received}／${row.expected}</span></td>
      <td>${row.missing.length?row.missing.map(esc).join('、'):'—'}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

function resultsAssessment(assessment) {
  if(!assessment) return null;
  const targets=resultTargetsByType(assessment,$('#result-scope').value);
  return {...assessment,targets,currentTargets:targets};
}

function rowsForResults(assessment,questionIndex) {
  const rows=resultRows(assessment,submissions,reviewTargets,questionIndex);
  if($('#result-sort').value==='rank') rows.sort((a,b)=>(a.rank??Infinity)-(b.rank??Infinity));
  return rows;
}

function renderResultBars(rows) {
  return rows.map(row=>{
    const width=Math.max(0,Math.min(100,row.average??0));
    const score=row.average===null?'尚無評分':row.average.toFixed(2)+' 分 · 第 '+row.rank+' 名';
    return `<div class="result-bar-row"><span>${esc(row.target)}</span><div class="result-bar-track" aria-hidden="true"><i style="width:${width}%"></i></div><strong>${score}</strong></div>`;
  }).join('');
}

function renderResults() {
  if($('#results-page').classList.contains('hidden')) return;
  const groupMode=$('#result-scope').value==='groups';
  const questionIndex=Number($('#result-question').value);
  const allQuestions=questionIndex===-1;
  const assessment=resultsAssessment(selectedAssessment());
  const questions=(assessment?questionsFor(assessment):[])
    .map((question,index)=>({question,index}))
    .filter(({question,index})=>question.scoreEnabled&&(allQuestions||index===questionIndex));
  const title=groupMode?'分組得分與排名':'個人得分與排名';
  const caption=allQuestions?'所有評分項目':questions[0]?.question.title;
  $('#result-chart-title').textContent=caption?title+'｜'+caption:title;
  const status=$('#result-filter-status');
  const count=(assessment?.targets.length??0)+' '+(groupMode?'組':'人')+' · 百分制';
  if(status.textContent!==count) status.textContent=count;
  const chart=$('#results-chart');
  if(!assessment?.targets.length || !questions.length) {
    const message=!assessment?'請先選擇評量。':!questions.length?'此評量沒有可顯示的評分項目。':groupMode?'此評量沒有分組評分對象。':'此評量沒有個人評分對象。';
    chart.innerHTML=`<p class="muted">${message}</p>`;
    return;
  }
  chart.innerHTML=questions.map(({question,index})=>{
    const bars=renderResultBars(rowsForResults(assessment,index));
    return allQuestions?`<div class="result-question-chart"><h3>${esc(question.title)}</h3>${bars}</div>`:bars;
  }).join('');
}
function reviewerIdentity(submission,profiles) {
  const student=profiles.get(submission.evaluatorUid);
  return {name:student?.name||submission.evaluatorName||'',studentId:student?.studentId||''};
}
function renderStudent() {
  const courseId=$('#student-course').value;
  const choices=assignmentRows.filter(a=>!courseId||a.courseId===courseId)
    .map(a=>({a,targets:reviewTargets(a,user.uid,profile.name)})).filter(item=>item.targets.length);
  const activity=$('#student-activity');
  selectOptions(activity,choices.map(item=>item.a),a=>courseId?a.title:[a.className,a.title].filter(Boolean).join(' · '),
    choices.length?'':'目前沒有評量');
  activity.disabled=!choices.length;
  const selectedActivity=choices.find(item=>item.a.id===activity.value);
  const content=$('#student-content');
  if(!selectedActivity) {
    content.innerHTML='<div class="card empty">目前沒有待完成的互評任務。</div>';
    return;
  }

  const {a,targets}=selectedActivity;
  const doneByTarget=new Map(submissions.filter(s=>s.assignmentId===a.id).map(s=>[s.target,s]));
  const saved=selectedTargetsByAssignment.get(a.id);
  const target=targets.includes(saved)?saved:(targets.find(item=>!doneByTarget.has(item))||targets[0]);
  selectedTargetsByAssignment.set(a.id,target);
  const doneCount=targets.filter(item=>doneByTarget.has(item)).length;
  content.innerHTML=`<section class="student-assignment">
    <div class="card student-target-picker">
      <p class="student-progress">已完成 ${doneCount} / ${targets.length}</p>
      <label>選擇報告者<select class="target-picker">${targets.map(item=>
        `<option value="${esc(item)}" ${item===target?'selected':''}>${esc(item)}（${doneByTarget.has(item)?'已完成':'待評分'}）</option>`
      ).join('')}</select></label>
    </div>
    <div class="target-reviews">${reviewCard(a,target,doneByTarget.get(target))}</div>
  </section>`;
  content.querySelector('.target-picker').onchange=event=>{
    selectedTargetsByAssignment.set(a.id,event.target.value);
    renderStudent();
    content.querySelector('.target-picker')?.focus();
  };
  wireRatings(content);
  restoreReviewDrafts();
  const submit=content.querySelector('.submit-review');
  if(submit) submit.onclick=()=>submitReview(submit);
}
function reviewCard(a,target,done){const editable=!done||a.allowRevision;return `<article class="card student-card"><div class="target-top"><div><div class="card-kicker">${esc(a.className)} · ${esc(a.title)}</div><h2>${esc(target)}</h2></div><span class="target-tag">${done?'已完成':'待評分'}</span></div><p>${esc(a.instructions||'')}</p>${!editable?'<p>你已完成這份互評，謝謝你的回饋。</p>':questionsFor(a).map((q,i)=>`<div class="rating-row"><label>${esc(q.title)}<small>${esc(q.lowLabel)} ${esc(q.midLabel)} ${esc(q.highLabel)}</small></label>${q.scoreEnabled?(q.max-q.min<=10?`<div class="stars" role="group" aria-label="${esc(q.title)}" data-index="${i}" ${done?`data-value="${done.scores[i]}"`:''}>${Array.from({length:q.max-q.min+1},(_,n)=>n+q.min).map(n=>`<button type="button" data-score="${n}" class="${done?.scores[i]===n?'selected':''}">${n}</button>`).join('')}</div>`:`<label>分數（${q.min}～${q.max}）<input class="score-input" data-index="${i}" type="number" min="${q.min}" max="${q.max}" step="1" value="${done?.scores[i]??''}" placeholder="請填分數"></label>`):''}${q.commentEnabled?`<label>本題評語（選填）<textarea class="question-comment" data-index="${i}" maxlength="600">${esc(done?.questionComments?.[i]||'')}</textarea></label>`:''}</div>`).join('')+`<label>整體回饋${a.schemaVersion===2?'（選填）':'（至少8字）'}<textarea class="overall-feedback" maxlength="600">${esc(done?.feedback||'')}</textarea></label><div class="submit-row"><small>${a.allowRevision?'送出後仍可修改':'送出後不可修改'}</small><button class="primary submit-review" data-a="${esc(a.id)}" data-target="${esc(target)}">${done?'更新評分':'送出評分 →'}</button></div>`}</article>`;}
function updateRatingButtons(stars,score) {
  for(const button of stars.querySelectorAll('button')) {
    const selected=button.dataset.score===String(score);
    button.classList.toggle('selected',selected);
    button.setAttribute('aria-pressed',String(selected));
  }
}

function wireRatings(root) {
  for(const stars of root.querySelectorAll('.stars')) {
    updateRatingButtons(stars,stars.dataset.value);
    for(const button of stars.querySelectorAll('button')) button.onclick=()=>{
      stars.dataset.value=button.dataset.score;
      updateRatingButtons(stars,stars.dataset.value);
    };
  }
}
// Firestore map fields can arrive in different key orders across reads.
function questionFingerprint(questions) {
  return JSON.stringify(questions,(_,value)=>{
    if (!value || typeof value!=='object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,value[key]]));
  });
}
async function saveStudentReview(assignment, submission, questions, payload) {
  let attemptedLock = false;
  const save = (lockIfNeeded) => runTransaction(db,async tx=>{
    const snapshot=await tx.get(assignment);
    if (!snapshot.exists()) throw Error('評量不存在');
    const current=snapshot.data();
    if (questionFingerprint(questionsFor(current))!==questionFingerprint(questions)) {
      throw Error('題目已更新，請重新整理後填寫。');
    }
    if (current.questionsLocked===false && lockIfNeeded) {
      attemptedLock=true;
      tx.update(assignment,{questionsLocked:true,lockSubmissionId:submission.id});
    }
    tx.set(submission,payload);
  });
  try {
    await save(true);
  } catch (error) {
    // Another reviewer may have locked the questions before this write reached Firestore.
    if (!attemptedLock || error.code!=='permission-denied') throw error;
    const latest=await getDocFromServer(assignment);
    if (latest.data()?.questionsLocked!==true) throw error;
    await save(false);
  }
}
function readReviewFields(card,questions) {
  return {
    scores:questions.map((q,i)=>{
      if(!q.scoreEnabled) return null;
      const stars=card.querySelector(`.stars[data-index="${i}"]`);
      const value=stars?.dataset.value??card.querySelector(`.score-input[data-index="${i}"]`)?.value;
      return value===undefined||value===''?null:Number(value);
    }),
    questionComments:questions.map((_,i)=>card.querySelector(`.question-comment[data-index="${i}"]`)?.value||''),
    feedback:card.querySelector('.overall-feedback').value
  };
}

function reviewKey(button) {
  return JSON.stringify([user.uid,button.dataset.a,button.dataset.target]);
}

function rememberReviewDraft(event) {
  const card=event.target.closest('.student-card');
  const button=card?.querySelector('.submit-review');
  if(!button) return;
  const assignment=assignmentRows.find(a=>a.id===button.dataset.a);
  if(!assignment) return;
  const questions=questionsFor(assignment);
  reviewDrafts.set(reviewKey(button),{
    fingerprint:questionFingerprint(questions),...readReviewFields(card,questions)
  });
}

$('#student-content').addEventListener('input',rememberReviewDraft);
$('#student-content').addEventListener('click',event=>{
  if(event.target.closest('.stars button')) rememberReviewDraft(event);
});

function restoreReviewDrafts() {
  for(const button of $('#student-content').querySelectorAll('.submit-review')) {
    const key=reviewKey(button),draft=reviewDrafts.get(key);
    button.disabled=pendingReviews.has(key);
    if(!draft) continue;
    const assignment=assignmentRows.find(a=>a.id===button.dataset.a);
    if(draft.fingerprint!==questionFingerprint(questionsFor(assignment))) {
      reviewDrafts.delete(key);
      continue;
    }
    const card=button.closest('.student-card');
    for(const stars of card.querySelectorAll('.stars')) {
      const score=draft.scores[Number(stars.dataset.index)];
      if(score===null) delete stars.dataset.value;
      else stars.dataset.value=String(score);
      updateRatingButtons(stars,score);
    }
    for(const input of card.querySelectorAll('.score-input')) input.value=draft.scores[Number(input.dataset.index)]??'';
    for(const input of card.querySelectorAll('.question-comment')) input.value=draft.questionComments[Number(input.dataset.index)];
    card.querySelector('.overall-feedback').value=draft.feedback;
  }
}

async function submitReview(button) {
  const assignment=assignmentRows.find(a=>a.id===button.dataset.a);
  if (!assignment) return;
  const key=reviewKey(button);
  if(pendingReviews.has(key)) return;
  const target=button.dataset.target,reviewer=user.uid;
  const questions=questionsFor(assignment);
  const draft=reviewDrafts.get(key);
  const {scores,questionComments,feedback}=readReviewFields(button.closest('.student-card'),questions);
  if(questions.some((q,i)=>q.scoreEnabled&&(!Number.isInteger(scores[i])||scores[i]<q.min||scores[i]>q.max))||
      (assignment.schemaVersion!==2&&feedback.trim().length<8)) {
    toast('請完成所有評分並確認分數範圍。');
    return;
  }
  const done=submissions.find(s=>s.assignmentId===assignment.id&&s.target===target);
  const payload={
    assignmentId:assignment.id,target,scores,feedback:feedback.trim(),evaluatorUid:reviewer,evaluatorName:profile.name,
    createdAt:done?.createdAt||serverTimestamp(),
    ...(assignment.schemaVersion===2?{questionComments:questionComments.map(c=>c.trim())}:{}),
    ...(done?{updatedAt:serverTimestamp()}:{})
  };
  pendingReviews.add(key);
  button.disabled=true;
  try {
    const ar=doc(db,'assignments',assignment.id);
    const sr=doc(db,'submissions',`${assignment.id}_${reviewer}_${target}`);
    await saveStudentReview(ar,sr,questions,payload);
    if(reviewDrafts.get(key)===draft) reviewDrafts.delete(key);
    toast(done?'評分已更新':'評分已送出');
  } catch(e) {
    toast(e.message.includes('題目已更新')?e.message:'送出失敗，請確認活動仍開放且允許重交。');
  } finally {
    pendingReviews.delete(key);
    if(user?.uid===reviewer) {
      for(const control of $('#student-content').querySelectorAll('.submit-review')) {
        if(reviewKey(control)===key) control.disabled=false;
      }
    }
  }
}
function toast(s){const el=$('#toast');el.textContent=s;el.classList.add('show');clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove('show'),3000)}
if(!hasFirebase)show('login-view');
function selectOptions(el,rows,label,blank){const old=el.value;el.innerHTML=(blank?'<option value="">'+esc(blank)+'</option>':'')+rows.map(r=>`<option value="${esc(r.id)}">${esc(label(r))}</option>`).join('');if(rows.some(r=>r.id===old))el.value=old;}
function renderCourses(){if(profile.role==='teacher'){const live=courses.filter(c=>!c.archived),archived=courses.filter(c=>c.archived);selectOptions($('#roster-course'),live,c=>c.name);selectOptions($('#a-course'),live,c=>c.name);selectOptions($('#archived-course'),archived,c=>c.name,'選擇已移除課程');syncAssessmentSave();$('#restore-course').disabled=!$('#archived-course').value;renderRoster();renderTeacher();}else{selectOptions($('#student-course'),courses,c=>c.name,'全部課程');}}
function renderRoster(){const c=courses.find(c=>c.id===$('#roster-course').value);$('#course-name').value=c?.name||'';rosterGrid.write(c?c.memberUids.map(uid=>students.find(s=>s.id===uid)).filter(Boolean).map(s=>({...s,group:c.groupByUid?.[s.id]||''})):[]);$('#roster-count').textContent=c?`已加入 ${c.memberUids.length} 人`:'先建立課程';$('#roster-table').innerHTML=c?students.filter(s=>c.memberUids.includes(s.id)).map(s=>`<tr><td>${esc(s.studentId)}</td><td>${esc(s.name)}</td></tr>`).join(''):'';}
const assessmentInstructions = $('#a-instructions');
function resizeAssessmentInstructions() {
  if (!assessmentInstructions.clientWidth) return;
  assessmentInstructions.style.height = 'auto';
  const style = getComputedStyle(assessmentInstructions);
  const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
  assessmentInstructions.style.height = Math.ceil(assessmentInstructions.scrollHeight + borders) + 'px';
}
assessmentInstructions.addEventListener('input',resizeAssessmentInstructions);
window.addEventListener('resize',resizeAssessmentInstructions);

function loadAssessmentFields(source) {
  $('#a-title').value=source.title;
  questionEditor.write(questionsFor(source));
  $('#a-instructions').value=source.instructions||'';
  $('#a-revision').value=source.allowRevision?'yes':'no';
  resizeAssessmentInstructions();
}
function openAssessment(source, editing=false) {
  if (demo) {toast('請以正式教師帳號登入。');return;}
  const liveCourses=courses.filter(c=>!c.archived);
  if (!liveCourses.length) {toast('請先建立課程並加入學生。');return;}
  if (savingAssessment) return;
  editingAssessment=editing?source:null;
  $('#assignment-form').reset();
  $('#assessment-editor-title').textContent=editing?'編輯評量':'建立評量';
  $('#assessment-save-error').textContent='';
  $('#a-course').disabled=editing&&source.status!=='draft';
  selectOptions($('#a-course'),liveCourses,c=>c.name);
  const courseId=source?.courseId||$('#teacher-course').value;
  if (liveCourses.some(c=>c.id===courseId)) $('#a-course').value=courseId;
  const copy=$('#copy-assessment-options');
  copy.hidden=editing;
  copy.open=false;
  $('#copy-source-course').value='';
  $('#a-presenter-type').value='students';
  if (source) {
    loadAssessmentFields(source);
    $('#a-presenter-type').value=source.presentationType||'all';
    renderPresenters(source.presenterIds||[]);
  } else {
    questionEditor.write(questionsFor({rubric:['內容完整度','表達清晰度','問題回應']}).map(q=>({...q,max:10,commentEnabled:true})));
    renderPresenters();
  }
  if (!$('#assignment-dialog').open) $('#assignment-dialog').showModal();
  resizeAssessmentInstructions();
  syncAssessmentSave();
  renderTeacher();
}
function renderCopyOptions() {
  const candidates=assignmentRows.filter(a=>!a.deleted);
  const courseSelect=$('#copy-source-course');
  const sourceCourses=courses.filter(c=>candidates.some(a=>a.courseId===c.id));
  selectOptions(courseSelect,sourceCourses,c=>c.name,'選擇課程');
  courseSelect.disabled=!sourceCourses.length;
  const assessmentSelect=$('#copy-source-assessment');
  const sourceAssessments=candidates.filter(a=>a.courseId===courseSelect.value);
  selectOptions(assessmentSelect,sourceAssessments,a=>a.title,'選擇評量');
  assessmentSelect.disabled=!sourceAssessments.length;
  $('#apply-assessment-copy').disabled=!assessmentSelect.value;
}
$('#copy-source-course').onchange=renderCopyOptions;
$('#copy-source-assessment').onchange=renderCopyOptions;
$('#apply-assessment-copy').onclick=()=>{
  if (savingAssessment || editingAssessment) return;
  const source=assignmentRows.find(a=>!a.deleted && a.courseId===$('#copy-source-course').value && a.id===$('#copy-source-assessment').value);
  if (!source) return;
  loadAssessmentFields(source);
  $('#assessment-save-error').textContent='';
  $('#a-title').focus();
};
$('#teacher-course').onchange=()=>{pendingAssessmentSelection=null;renderTeacher();};
$('#student-activity').onchange=$('#student-course').onchange=renderStudent;
$('#roster-course').onchange=renderRoster;
$('#new-course-form').onsubmit=async e=>{e.preventDefault();const name=$('#new-course-name').value.trim();if(!name)return;const b=e.submitter;b.disabled=true;try{await addDoc(collection(db,'courses'),{name,memberUids:[],createdBy:user.uid,createdAt:serverTimestamp()});e.target.reset();toast('課程已建立，請選擇課程並加入學號。');}catch(e){toast(e.message);}finally{b.disabled=false;}};
$('#roster-form').onsubmit=async e=>{e.preventDefault();const c=courses.find(c=>c.id===$('#roster-course').value);if(!c){toast('請先建立課程');return;}let rows;try{rows=validateRosterRows(rosterGrid.read());}catch(err){$('#roster-error').textContent=err.message;return;}const ids=rows.map(r=>r.studentId);const members=ids.map(id=>students.find(s=>s.studentId.toUpperCase()===id));const missing=ids.filter((id,i)=>!members[i]);if(missing.length){$('#roster-error').textContent='尚無帳號的學號：'+missing.join('、')+'。請先由管理者建立帳號，再加入課程。';return;}const mismatched=rows.filter((r,i)=>r.name!==members[i].name);if(mismatched.length){$('#roster-error').textContent='姓名與既有帳號不一致：'+mismatched.map(r=>r.studentId).join('、')+'。請確認姓名，系統不會覆寫既有帳號。';return;}if(!$('#course-name').value.trim())return;try{await updateDoc(doc(db,'courses',c.id),{name:$('#course-name').value.trim(),memberUids:members.map(s=>s.id),groupByUid:Object.fromEntries(members.map((s,i)=>[s.id,rows[i].group||'']))});$('#roster-error').textContent='';document.getElementById('roster-dialog').close();toast('課程名冊已儲存，學生沿用原帳號。');}catch(e){toast(e.message);}};

let previewAssessment;
function selectedAssessment(){
  const courseId=$('#teacher-course').value;
  if (!courseId) return;
  return assignmentRows.find(a=>!a.deleted&&a.courseId===courseId&&a.id===$('#assignment-select').value);
}

function renderAttendance() {
  const assessment=selectedAssessment();
  const course=courses.find(item=>item.id===assessment?.courseId);
  const date=$('#attendance-date').value;
  const summary=$('#attendance-summary');
  const content=$('#attendance-content');
  $('#attendance-context').textContent=course?`${course.name} · ${assessment.title}`:'';
  content.replaceChildren();
  if(!course||assessment.status==='draft') {
    summary.textContent='請先選擇已發布的評量。';
    return;
  }
  if(rosterStatus==='failed'||reviewsStatus==='failed') {
    summary.textContent='無法讀取名冊或評分紀錄。';
    return;
  }
  if(rosterStatus!=='ready'||reviewsStatus!=='ready') {
    summary.textContent='正在載入名冊與評分紀錄…';
    return;
  }
  if(!date) {
    summary.textContent='請選擇點名日期。';
    return;
  }
  const rows=attendanceRows(assessment,course,students,submissions,date);
  if(!rows.length) {
    summary.textContent='這份評量沒有學生名冊。';
    return;
  }
  const present=rows.filter(row=>row.present).length;
  summary.textContent=`出席 ${present} 人 · 未有評分紀錄 ${rows.length-present} 人`;
  content.innerHTML=`<div class="attendance-table-wrap"><table class="attendance-table" aria-label="當日點名名單">
    <thead><tr><th scope="col">姓名</th><th scope="col">學號</th><th scope="col">點名狀態</th></tr></thead>
    <tbody>${rows.map(({student,present})=>`<tr>
      <th scope="row">${esc(student?.name||'學生資料缺漏')}</th>
      <td>${esc(student?.studentId||'—')}</td>
      <td><span class="attendance-status ${present?'attendance-present':''}">${present?'出席':'未有評分紀錄'}</span></td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

$('#open-attendance').onclick=()=>{
  $('#attendance-date').value=attendanceDate(Date.now());
  renderAttendance();
  $('#attendance-dialog').showModal();
};
$('#attendance-date').onchange=renderAttendance;

let deletingAssessment=false;
let restoringAssessment=false;
function managedAssessments() {
  const courseId=$('#manage-course').value;
  return assignmentRows.filter(a=>a.courseId===courseId && !a.deleted);
}

function renderAssessmentManager(preferredId) {
  const courseSelect=$('#manage-course');
  const assessmentSelect=$('#manage-assessment');
  const availableCourses=coursesWithAssessments();
  selectOptions(courseSelect,availableCourses,c=>c.name,availableCourses.length?'':'尚無課程有評量');
  courseSelect.disabled=!availableCourses.length;
  const assessments=managedAssessments();
  selectOptions(assessmentSelect,assessments,a=>a.title+(a.status==='draft'?'（草稿）':''),assessments.length?'':'尚無評量');
  if (assessments.some(a=>a.id===preferredId)) assessmentSelect.value=preferredId;
  assessmentSelect.disabled=!assessments.length;
  const selected=assessments.find(a=>a.id===assessmentSelect.value);
  const locked=selected && selected.status!=='draft' && selected.questionsLocked!==false;
  $('#manage-edit').disabled=!selected;
  $('#delete-assignment').disabled=!selected||deletingAssessment;
  $('#manage-assessment-status').textContent=locked?'已收到評分，可修正題目文字。':'';
}

$('#open-assessment-manager').onclick=()=>{
  const overviewCourse=$('#teacher-course').value;
  const selected=selectedAssessment();
  const manager=$('#assessment-manager');
  renderAssessmentManager();
  const preferredCourse=selected?.courseId||overviewCourse;
  if (courses.some(c=>c.id===preferredCourse&&!c.archived)) $('#manage-course').value=preferredCourse;
  renderAssessmentManager(selected?.id);
  manager.showModal();
};
$('#manage-course').onchange=()=>renderAssessmentManager();
$('#manage-assessment').onchange=()=>renderAssessmentManager();
$('#manage-edit').onclick=()=>{
  const selected=managedAssessments().find(a=>a.id===$('#manage-assessment').value);
  if (!selected) return;
  if(selected.status!=='draft' && selected.questionsLocked!==false) {
    openQuestionTextEditor(selected);
    return;
  }
  $('#assessment-manager').close();
  openAssessment(selected,true);
};
let questionTextAssessment;
function openQuestionTextEditor(assessment) {
  questionTextAssessment=assessment;
  const fields=$('#question-text-fields');
  fields.replaceChildren(...questionsFor(assessment).map((question,index)=>{
    const label=document.createElement('label');
    label.textContent='第 '+(index+1)+' 題';
    const input=document.createElement('input');
    input.name='question-'+index;
    input.value=question.title;
    input.required=true;
    input.maxLength=200;
    label.append(input);
    return label;
  }));
  $('#question-text-error').textContent='';
  $('#assessment-manager').close();
  $('#question-text-dialog').showModal();
}
$('#close-question-text').onclick=()=>$('#question-text-dialog').close();
$('#question-text-form').onsubmit=async event=>{
  event.preventDefault();
  const assessment=questionTextAssessment;
  const error=$('#question-text-error');
  const button=event.submitter;
  const inputs=[...$('#question-text-fields').querySelectorAll('input')];
  const titles=inputs.map(input=>input.value.trim());
  error.textContent='';
  const invalid=titles.findIndex(title=>!title);
  if(invalid!==-1) {
    error.textContent='題目文字不可空白。';
    inputs[invalid].focus();
    return;
  }
  button.disabled=true;
  try {
    const reference=doc(db,'assignments',assessment.id);
    await runTransaction(db,async tx=>{
      const snapshot=await tx.get(reference);
      const current=snapshot.data();
      if(!current||current.deleted||current.status==='draft'||
        questionFingerprint(questionsFor(current))!==questionFingerprint(questionsFor(assessment))) {
        throw Error('題目已變更，請重新開啟編輯。');
      }
      const changes={rubric:titles,updatedAt:serverTimestamp()};
      if(Array.isArray(current.questionConfigs)) {
        changes.questionConfigs=current.questionConfigs.map((question,index)=>({...question,title:titles[index]}));
      }
      tx.update(reference,changes);
    });
    $('#question-text-dialog').close();
    toast('題目文字已更新。');
  } catch(err) {
    error.textContent=err.code==='permission-denied'?'儲存失敗，請重新整理後再試。':err.message;
  } finally {
    button.disabled=false;
  }
};
function openStudentPreview(a){previewAssessment=a;const ids=a.evaluatorUids||[];$('#preview-student').innerHTML=ids.map(uid=>`<option value="${esc(uid)}">${esc(students.find(s=>s.id===uid)?.name||uid)}</option>`).join('');renderPreview();$('#student-preview-dialog').showModal();}
function renderPreview(){const a=previewAssessment,uid=$('#preview-student').value;if(!a)return;const targets=reviewTargets(a,uid,students.find(s=>s.id===uid)?.name);const previewTargets=targets.length?targets:(!(a.currentTargets||a.targets).length?['報告者（預覽）']:[]);$('#preview-content').innerHTML=previewTargets.map(t=>reviewCard(a,t,null).replace('submit-review','preview-review').replace('送出評分 →','試填完成（不送出）')).join('')||'<p class="empty">此學生是報告者／組員，本次無需評分。</p>';wireRatings($('#preview-content'));$('#preview-content').querySelectorAll('.preview-review').forEach(b=>b.onclick=()=>{$('#preview-message').textContent='預覽試填完成，不會送出或產生成績。';});$('#preview-message').textContent='';}
$('#preview-student').onchange=renderPreview;
for(const dialog of document.querySelectorAll('dialog')) {
  function isBackdrop(event) {
    if(event.target!==dialog) return false;
    const {left,top,right,bottom}=dialog.getBoundingClientRect();
    return event.clientX<left || event.clientX>=right || event.clientY<top || event.clientY>=bottom;
  }
  let startedOutside=false;
  dialog.addEventListener('pointerdown',event=>{startedOutside=isBackdrop(event);});
  dialog.addEventListener('pointercancel',()=>{startedOutside=false;});
  dialog.addEventListener('click',event=>{
    if(startedOutside && isBackdrop(event)) dialog.close();
    startedOutside=false;
  });
  dialog.addEventListener('close',()=>{startedOutside=false;});
}
$('#preview-assignment').onclick=()=>{const a=selectedAssessment();if(a)openStudentPreview(a);};

function renderTrash(){const deleted=assignmentRows.filter(a=>a.deleted);selectOptions($('#trash-select'),deleted,a=>[courses.find(c=>c.id===a.courseId)?.name||a.className,a.title].filter(Boolean).join(' · '),'選擇要還原的評量');$('#trash-count').textContent=`垃圾桶：${deleted.length} 個評量`;$('#restore-assignment').disabled=restoringAssessment||!$('#trash-select').value;}
$('#trash-select').onchange=()=>{$('#restore-assignment-status').textContent='';$('#restore-assignment').disabled=restoringAssessment||!$('#trash-select').value;};
$('#delete-assignment').onclick=async()=>{
  const assessment=managedAssessments().find(a=>a.id===$('#manage-assessment').value);
  if(!assessment || deletingAssessment) return;
  if(!confirm('將「'+assessment.title+'」移到垃圾桶？學生將看不到此評量，已收到的成績會保留，可以還原。')) return;
  deletingAssessment=true;
  $('#delete-assignment').disabled=true;
  try {
    const ref=doc(db,'assignments',assessment.id);
    await runTransaction(db,async tx=>{
      const snapshot=await tx.get(ref);
      const current=snapshot.data();
      if(!current||current.deleted) throw Error('此評量已移到垃圾桶或不存在。');
      tx.update(ref,{deleted:true,active:false,wasActive:current.active,deletedAt:serverTimestamp()});
    });
    $('#assessment-manager').close();
    toast('已移到垃圾桶，可隨時還原。');
  } catch(e) {
    $('#manage-assessment-status').textContent='刪除失敗：'+e.message;
  } finally {
    deletingAssessment=false;
    $('#delete-assignment').disabled=!managedAssessments().some(a=>a.id===$('#manage-assessment').value);
  }
};
$('#restore-assignment').onclick=async()=>{
  const assessment=assignmentRows.find(a=>a.id===$('#trash-select').value);
  if(!assessment?.deleted||restoringAssessment) return;
  const status=$('#restore-assignment-status');
  const course=courses.find(c=>c.id===assessment.courseId);
  if(!course||course.archived) {
    status.textContent=course
      ? '原課程已移除。請到「管理課程與名冊」還原課程，再回垃圾桶還原評量。'
      : '目前找不到原課程，評量仍保留在垃圾桶。';
    return;
  }
  status.textContent='';
  restoringAssessment=true;
  $('#restore-assignment').disabled=true;
  try {
    await updateDoc(doc(db,'assignments',assessment.id),{
      deleted:false,active:assessment.status!=='draft'&&!!assessment.wasActive
    });
    pendingAssessmentSelection={courseId:assessment.courseId,id:assessment.id};
    $('#trash-dialog').close();
    renderTeacher();
    toast('已還原「'+assessment.title+'」。');
  } catch(e) {
    status.textContent='還原失敗：'+e.message;
  } finally {
    restoringAssessment=false;
    $('#restore-assignment').disabled=!$('#trash-select').value;
  }
};

function renderPresenters(selected=[]){const c=courses.find(c=>c.id===$('#a-course').value),type=$('#a-presenter-type').value,options=type==='groups'?[...new Set(Object.values(c?.groupByUid||{}).filter(Boolean))].map(g=>({id:g,label:'第'+g+'組'})):(c?.memberUids||[]).map(uid=>({id:uid,label:students.find(s=>s.id===uid)?.name+'（'+(students.find(s=>s.id===uid)?.studentId||'')+'）'}));$('#presenter-options').innerHTML=type==='all'?'<p>全班輪流報告，沿用全員／跨組互評。</p>':options.map(o=>`<label class="presenter-option"><input type="checkbox" value="${esc(o.id)}" ${selected.includes(o.id)?'checked':''}>${esc(o.label)}</label>`).join('');}
$('#a-course').onchange=()=>{renderPresenters();syncAssessmentSave();};$('#a-presenter-type').onchange=()=>renderPresenters();
$('#result-question').onchange=renderResults;$('#result-sort').onchange=renderResults;
function downloadResults() {
  const assessment=selectedAssessment();
  if(!assessment || $('#download-results').disabled) return;
  const questions=questionsFor(assessment);
  const questionColumns=questions.flatMap(question=>[question.title+'分數',question.title+'評語']);
  const profiles=new Map(students.map(student=>[student.id,student]));
  const stats=rowsForResults(resultsAssessment(assessment),Number($('#result-question').value));
  const detailsByTarget=new Map(stats.map(row=>[row.target,[]]));
  for(const submission of submissions) {
    if(submission.assignmentId!==assessment.id) continue;
    const details=detailsByTarget.get(submission.target);
    if(!details) continue;
    const {name,studentId}=reviewerIdentity(submission,profiles);
    const answers=questions.flatMap((_,index)=>[submission.scores[index],submission.questionComments?.[index]]);
    details.push([submission.target,name,studentId,'明細','','','','',...answers,submission.feedback]);
  }
  const header=['報告者／組別','評分者姓名','評分者學號','紀錄類型','平均（百分制）','排名','已評','未評',...questionColumns,'整體回饋'];
  const rows=[header];
  for(const [index,row] of stats.entries()) {
    if(index) rows.push(Array(header.length).fill(''));
    rows.push([row.target,'','','統計',row.average?.toFixed(2)??'',row.rank??'',row.received,row.missing,...Array(questionColumns.length+1).fill('')]);
    for(const detail of detailsByTarget.get(row.target)) rows.push(detail);
  }

  const url=URL.createObjectURL(new Blob([csvText(rows)],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;
  link.download=assessment.title+($('#result-scope').value==='groups'?'_分組':'_個人')+'_評分結果.csv';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
$('#download-results').onclick=downloadResults;

let weeklyAssessmentId;
function renderWeeklyOptions(){const a=assignmentRows.find(a=>a.id===weeklyAssessmentId);if(!a)return;const course=courses.find(c=>c.id===a.courseId),type=$('#weekly-type').value;const active=a.currentTargets||a.targets;const options=type==='students'?(a.evaluatorUids||[]).map(uid=>({id:uid,label:(students.find(s=>s.id===uid)?.name||uid)+'（'+(students.find(s=>s.id===uid)?.studentId||uid)+'）',checked:active.some(t=>a.targetUids[t]===uid)})):[...new Set([...Object.values(course?.groupByUid||{}).filter(Boolean),...a.targets.filter(t=>a.targetUids[t]===''&&a.targetMembers?.[t]).map(t=>t.slice(1,-1))])].sort((a,b)=>a.localeCompare(b,'zh-Hant',{numeric:true})).map(g=>({id:g,label:'第'+g+'組',checked:active.includes('第'+g+'組')}));$('#weekly-options').innerHTML=options.map(o=>`<label class="presenter-option"><input type="checkbox" value="${esc(o.id)}" ${o.checked?'checked':''}>${esc(o.label)}</label>`).join('')||'<p>尚無組別，請先在課程名冊填入組別並儲存。</p>';}
$('#update-presenters').onclick=()=>{const a=selectedAssessment();if(!a)return;weeklyAssessmentId=a.id;$('#weekly-context').textContent=[courses.find(c=>c.id===a.courseId)?.name||a.className,a.title].filter(Boolean).join(' · ');$('#weekly-type').value=a.weeklyType|| (a.presentationType==='groups'?'groups':'students');renderWeeklyOptions();$('#weekly-error').textContent='';$('#weekly-dialog').showModal();};
$('#weekly-type').onchange=renderWeeklyOptions;$('#close-weekly').onclick=()=>$('#weekly-dialog').close();
$('#weekly-form').onsubmit=async e=>{e.preventDefault();const selected=[...$('#weekly-options').querySelectorAll('input:checked')].map(i=>i.value),type=$('#weekly-type').value,button=e.submitter;button.disabled=true;try{await runTransaction(db,async tx=>{const ref=doc(db,'assignments',weeklyAssessmentId),snap=await tx.get(ref);if(!snap.exists())throw Error('找不到評量。');const a=snap.data();if(a.deleted||a.status==='draft')throw Error('請選擇未刪除的已發布評量。');const course=courses.find(c=>c.id===a.courseId);tx.update(ref,{...weeklyPresenters(a,course||{groupByUid:{}},students,type,selected),presentersUpdatedAt:serverTimestamp()});});$('#weekly-dialog').close();toast('本週報告者已更新，歷史成績保留。');}catch(e){$('#weekly-error').textContent='更新失敗：'+e.message;}finally{button.disabled=false;}};
$('#result-scope').onchange=renderResults;

for(const [prefix,container] of [['weekly','#weekly-options'],['presenter','#presenter-options']]){
 for(const [action,checked] of [['all',true],['none',false]]){
  $('#'+prefix+'-select-'+action).onclick=()=>{$(container).querySelectorAll('input[type="checkbox"]').forEach(input=>{input.checked=checked;});};
 }
}

$('#open-password-settings').onclick=()=>{cleanup();$('#change-password-form').reset();$('#password-error').textContent='';show('password-view');};
$('#skip-password-change').onclick=async()=>{const b=$('#skip-password-change');b.disabled=true;try{await setDoc(doc(db,'users',user.uid),{mustChangePassword:false},{merge:true});profile.mustChangePassword=false;$('#change-password-form').reset();$('#password-error').textContent='';stopAssignments?.();stopSubs?.();managementStops.splice(0).forEach(f=>f());courseStops.splice(0).forEach(f=>f());enterApp();toast('已保留原密碼。');}catch(e){$('#password-error').textContent='暫時無法進入，請稍後重試。';}finally{b.disabled=false;}};

let drawSpin;
let drawAudio;

function playDrawSound(frequencies, spacing) {
  const audio=drawAudio;
  if(!audio||audio.state==='closed') return;
  const start=audio.currentTime;
  const tones=frequencies.map((frequency,index)=>{
    const when=start+index*spacing;
    const tone=audio.createOscillator();
    const volume=audio.createGain();
    tone.frequency.value=frequency;
    volume.gain.setValueAtTime(0,when);
    volume.gain.linearRampToValueAtTime(0.055,when+0.01);
    volume.gain.exponentialRampToValueAtTime(0.001,when+0.09);
    tone.connect(volume);
    volume.connect(audio.destination);
    tone.start(when);
    tone.stop(when+0.1);
    return tone;
  });
  return ()=>{
    if(audio.state!=='closed') tones.forEach(tone=>tone.stop(audio.currentTime));
  };
}

function stopDrawAudio() {
  drawAudio?.close().catch(()=>{});
  drawAudio=undefined;
}

function updateDrawCandidates() {
  const mode=$('#draw-mode').value;
  const course=courses.find(c=>c.id===$('#draw-course').value&&!c.archived);
  const waiting=mode==='students'&&rosterStatus!=='ready';
  const candidates=waiting?[]:drawCandidates(course,students,mode);
  const count=$('#draw-count');
  const unit=mode==='groups'?'組':'人';
  $('#draw-count-label').textContent=mode==='groups'?'每次抽幾組':'每次抽幾人';
  count.max=String(candidates.length);
  count.disabled=Boolean(drawSpin)||!candidates.length;
  $('#run-draw').disabled=count.disabled;
  $('#draw-candidate-status').textContent=!course?'請選擇課程。'
    :waiting?(rosterStatus==='failed'?'無法載入學生名冊。':'學生名冊載入中…')
    :candidates.length?'可抽選 '+candidates.length+' '+unit+'。每次從全部候選重新抽取。'
    :mode==='groups'?'這門課還沒有組別。':'這門課還沒有學生。';
  return candidates;
}

function renderDrawCourses() {
  const select=$('#draw-course');
  const previous=select.value;
  const liveCourses=courses.filter(course=>!course.archived);
  selectOptions(select,liveCourses,course=>course.name,'選擇課程');
  if(previous && select.value!==previous) clearDrawResults();
  updateDrawCandidates();
}

function clearDrawResults() {
  const previousSpin=drawSpin;
  drawSpin=undefined;
  previousSpin?.animation?.cancel();
  $('#draw-course').disabled=$('#draw-mode').disabled=false;
  showDrawNames(['等待抽籤']);
  $('#skip-draw-animation').hidden=true;
  $('#draw-results').hidden=true;
  $('#draw-winners').replaceChildren();
}

function drawWinnerItem(candidate) {
  const item=document.createElement('li');
  item.textContent=candidate.label;
  return item;
}

function showDrawNames(names) {
  $('#draw-reel-track').replaceChildren(...names.map(name=>{
    const row=document.createElement('div');
    row.textContent=name;
    return row;
  }));
}

async function revealDrawResults(spin,candidates,drawn) {
  const track=$('#draw-reel-track');
  const animate=window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches&&typeof track.animate==='function';
  $('#skip-draw-animation').hidden=!animate;

  for(const [index,candidate] of drawn.entries()) {
    if(animate&&!spin.skipped) {
      const steps=index===0?12:6;
      const names=Array.from({length:steps},(_,step)=>candidates[(index+step)%candidates.length].label);
      names.unshift(track.textContent);
      names.push(candidate.label);
      showDrawNames(names);
      const duration=index===0?1350:Math.min(650,2500/drawn.length);
      const tickCount=Math.max(1,Math.round(duration/125));
      const tickSpacing=Math.max(0,duration/1000-0.1)/Math.max(1,tickCount-1);
      const ticks=Array.from({length:tickCount},(_,tick)=>tick%2?415:330);
      spin.animation=track.animate(
        [{transform:'translateY(0)'},{transform:'translateY('+(-100*(names.length-1)/names.length)+'%)'}],
        {duration,easing:'cubic-bezier(.12,.65,.22,1)',fill:'forwards'}
      );
      const stopTicks=playDrawSound(ticks,tickSpacing);
      try { await spin.animation.finished; } catch {
        if(!spin.skipped) return;
      } finally {
        stopTicks?.();
      }
      if(drawSpin!==spin||!$('#draw-dialog').open) return;
      spin.animation.cancel();
    }
    if(spin.skipped||!animate) {
      showDrawNames([drawn.at(-1).label]);
      $('#draw-winners').replaceChildren(...drawn.map(drawWinnerItem));
      playDrawSound([523,659,784],0.09);
      break;
    }
    showDrawNames([candidate.label]);
    $('#draw-winners').append(drawWinnerItem(candidate));
    playDrawSound([659,784],0.07);
  }
}

$('#open-draw').onclick=()=>{
  $('#draw-form').reset();
  clearDrawResults();
  renderDrawCourses();
  const selected=$('#teacher-course').value;
  const liveCourses=courses.filter(course=>!course.archived);
  $('#draw-course').value=liveCourses.some(course=>course.id===selected)?selected
    :liveCourses.length===1?liveCourses[0].id:'';
  updateDrawCandidates();
  $('#draw-dialog').showModal();
};
$('#close-draw').onclick=()=>$('#draw-dialog').close();
$('#draw-dialog').addEventListener('close',()=>{
  if($('#draw-dialog').open) return;
  stopDrawAudio();
  clearDrawResults();
});
$('#draw-sound').onchange=()=>{
  if(!$('#draw-sound').checked) stopDrawAudio();
};
$('#skip-draw-animation').onclick=()=>{
  if(!drawSpin) return;
  drawSpin.skipped=true;
  drawSpin.animation?.cancel();
};
$('#draw-mode').onchange=$('#draw-course').onchange=()=>{
  clearDrawResults();
  const candidates=updateDrawCandidates();
  const count=$('#draw-count');
  if(candidates.length&&count.valueAsNumber>candidates.length) count.value=String(candidates.length);
};
$('#draw-form').onsubmit=async event=>{
  event.preventDefault();
  if(drawSpin) return;
  const candidates=updateDrawCandidates();
  if(!candidates.length||!event.currentTarget.reportValidity()) return;
  const drawn=drawWithoutReplacement(candidates,$('#draw-count').valueAsNumber);
  const unit=$('#draw-mode').value==='groups'?'組':'人';
  if($('#draw-sound').checked&&typeof window.AudioContext==='function') {
    try {
      drawAudio??=new window.AudioContext();
      drawAudio.resume().catch(()=>{});
    } catch {
      drawAudio=undefined;
    }
  }
  clearDrawResults();
  const spin={};
  drawSpin=spin;
  $('#draw-course').disabled=$('#draw-mode').disabled=true;
  updateDrawCandidates();
  $('#draw-result-title').textContent='抽籤結果（'+drawn.length+' '+unit+'）';
  $('#draw-results').hidden=false;
  try {
    await revealDrawResults(spin,candidates,drawn);
  } finally {
    if(drawSpin===spin) {
      drawSpin=undefined;
      $('#draw-course').disabled=$('#draw-mode').disabled=false;
      updateDrawCandidates();
      $('#skip-draw-animation').hidden=true;
      if(spin.skipped&&$('#draw-dialog').open) $('#run-draw').focus();
    }
  }
};

$('#open-roster').onclick=()=>$('#roster-dialog').showModal();$('#close-roster').onclick=()=>$('#roster-dialog').close();


$('#open-results').onclick=()=>{
  const assessment=selectedAssessment();
  if(!assessment){toast('請先選擇評量。');return;}
  const preferred=(assessment.weeklyType||assessment.presentationType)==='groups'?'groups':'students';
  $('#result-scope').value=resultTargetsByType(assessment,preferred).length
    ? preferred : preferred==='groups'?'students':'groups';
  $('#teacher-overview').classList.add('hidden');
  $('#results-page').classList.remove('hidden');
  renderResults();
  window.scrollTo(0,0);
};
$('#back-results').onclick=()=>{$('#results-page').classList.add('hidden');$('#teacher-overview').classList.remove('hidden');window.scrollTo(0,0);};


$('#trash-count').onclick=()=>{$('#restore-assignment-status').textContent='';$('#trash-dialog').showModal();};
$('#close-trash').onclick=()=>$('#trash-dialog').close();
$('#archived-course').onchange=()=>{$('#restore-course').disabled=!$('#archived-course').value;};
$('#archive-course').onclick=async()=>{const c=courses.find(x=>x.id===$('#roster-course').value&&!x.archived);if(!c){toast('請先選擇課程。');return;}if(!confirm('移除課程「'+c.name+'」？學生將無法看到課程與評量；名冊及成績保留，可從已移除課程還原。'))return;const b=$('#archive-course');b.disabled=true;try{await runTransaction(db,async tx=>{const ref=doc(db,'courses',c.id),snap=await tx.get(ref);if(!snap.exists()||snap.data().archived)throw Error('課程已移除或不存在。');const data=snap.data();tx.update(ref,{archived:true,archivedMembers:data.memberUids,memberUids:[]});});toast('課程已移除，可隨時還原。');}catch(e){toast('移除失敗：'+e.message);}finally{b.disabled=false;}};
$('#restore-course').onclick=async()=>{const id=$('#archived-course').value;if(!id)return;const b=$('#restore-course');b.disabled=true;try{await runTransaction(db,async tx=>{const ref=doc(db,'courses',id),snap=await tx.get(ref);if(!snap.exists()||!snap.data().archived||!Array.isArray(snap.data().archivedMembers))throw Error('找不到可還原的課程名冊。');tx.update(ref,{archived:false,memberUids:snap.data().archivedMembers,archivedMembers:[]});});toast('課程已還原。');}catch(e){toast('還原失敗：'+e.message);}finally{b.disabled=!$('#archived-course').value;}};
