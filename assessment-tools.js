export function questionsFor(a){return a.questionConfigs||a.rubric.map(title=>({title,min:1,max:5,scoreEnabled:true,commentEnabled:false,lowLabel:'',midLabel:'',highLabel:''}));}
export function validateQuestions(rows){if(!rows.length||rows.length>12)throw Error('請設定1～12個項目。');return rows.map(q=>{const r={title:q.title.trim(),min:Number(q.min),max:Number(q.max),scoreEnabled:!!q.scoreEnabled,commentEnabled:!!q.commentEnabled,lowLabel:q.lowLabel.trim(),midLabel:q.midLabel.trim(),highLabel:q.highLabel.trim()};if(!r.title||r.title.length>300)throw Error('每題請填寫300字以內的題目。');if(!r.scoreEnabled&&!r.commentEnabled)throw Error('每題至少開啟評分或評語。');if(!Number.isInteger(r.min)||!Number.isInteger(r.max)||r.min<0||r.max>100||r.max<=r.min)throw Error('分數範圍請填0～100的整數，最高分須大於最低分。');return {...r,allowedScores:r.scoreEnabled?Array.from({length:r.max-r.min+1},(_,i)=>r.min+i):[null]};});}
export function percentScore(a,s,index=-1){const qs=questionsFor(a),values=qs.flatMap((q,i)=>q.scoreEnabled&&(index<0||index===i)&&Number.isFinite(s.scores[i])?[s.scores[i]/q.max*100]:[]);return values.length?values.reduce((x,y)=>x+y,0)/values.length:null;}
export function resultRows(a,subs,targetsFor,index=-1){const rows=a.targets.map(target=>{const responses=subs.filter(s=>s.assignmentId===a.id&&s.target===target),values=responses.map(s=>percentScore(a,s,index)).filter(v=>v!==null),expected=a.evaluatorUids.filter(uid=>targetsFor(a,uid).includes(target)).length;return {target,responses,received:responses.length,expected,missing:Math.max(0,expected-responses.length),average:values.length?values.reduce((x,y)=>x+y,0)/values.length:null};});return rows.map(r=>({...r,rank:r.average===null?null:1+rows.filter(x=>x.average!==null&&x.average>r.average).length}));}
export function csvText(rows){return '\uFEFF'+rows.map(row=>row.map(value=>{let s=String(value??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}).join(',')).join('\r\n');}

export function groupQuestionResults(assessment, submissions) {
  const questions=questionsFor(assessment)
    .map((question,index)=>({...question,index}))
    .filter(question=>question.scoreEnabled);
  const groupTargets=assessment.targets.filter(target=>{
    if(assessment.targetUids?.[target]) return false;
    return assessment.targetUids?.[target]==='' && !!assessment.targetMembers?.[target]
      || assessment.presentationType==='groups' || assessment.reviewMode==='selected-groups';
  });
  const repliesByGroup=new Map(groupTargets.map(target=>[target,[]]));
  for(const submission of submissions) {
    if(submission.assignmentId===assessment.id) repliesByGroup.get(submission.target)?.push(submission);
  }
  const groups=groupTargets.map(target=>{
    const replies=repliesByGroup.get(target);
    const averages=questions.map(question=>{
      const scores=replies.map(reply=>reply.scores?.[question.index]).filter(Number.isFinite);
      return scores.length ? scores.reduce((sum,score)=>sum+score/question.max*100,0)/scores.length : null;
    });
    return {target,averages};
  });
  return {questions,groups};
}

export function createQuestionEditor(root){
 const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 function read(){return [...root.querySelectorAll('.question-editor-row')].map(row=>Object.fromEntries(['title','min','max','scoreEnabled','commentEnabled','lowLabel','midLabel','highLabel'].map(k=>{const input=row.querySelector(`[data-q="${k}"]`);return [k,input.type==='checkbox'?input.checked:input.value];})));}
 function write(qs){root.innerHTML=qs.map((q,i)=>`<section class="question-editor-row"><div class="section-head"><strong>項目 ${i+1}</strong><button type="button" class="quiet remove-question">刪除此項</button></div><label>題目<textarea data-q="title" maxlength="300" required>${escape(q.title)}</textarea></label><div class="action-row"><label><input type="checkbox" data-q="scoreEnabled" ${q.scoreEnabled?'checked':''}> 開放評分</label><label><input type="checkbox" data-q="commentEnabled" ${q.commentEnabled?'checked':''}> 開放評語</label></div><div class="question-range"><label>最低分<input data-q="min" type="number" min="0" max="99" value="${q.min}" required></label><label>最高分<input data-q="max" type="number" min="1" max="100" value="${q.max}" required></label></div><div class="question-anchors">${[['lowLabel','低分說明'],['midLabel','中間說明'],['highLabel','高分說明']].map(([k,label])=>`<label>${label}<input data-q="${k}" maxlength="80" value="${escape(q[k])}" placeholder="選填"></label>`).join('')}</div></section>`).join('');root.querySelectorAll('.remove-question').forEach((b,i)=>b.onclick=()=>{const rows=read();rows.splice(i,1);write(rows);});}
 return {read,write,add:()=>{const rows=read();if(rows.length>=12)throw Error('最多12個項目。');rows.push({title:'',min:1,max:10,scoreEnabled:true,commentEnabled:true,lowLabel:'',midLabel:'',highLabel:''});write(rows);}};
}
