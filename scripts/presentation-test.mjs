import assert from 'node:assert/strict';
import {assessmentDraft,reviewTargets} from '../course-model.js';
import {resultRows,percentScore,csvText,validateQuestions,groupQuestionResults} from '../assessment-tools.js';
const people=[1,2,3].map(i=>({id:'s'+i,name:'學生'+i,studentId:'N0000000'+i})),course={id:'c',name:'課程',memberUids:people.map(p=>p.id),groupByUid:{s1:'甲',s2:'甲',s3:'乙'}};
const q={title:'內容',min:1,max:10,scoreEnabled:true,commentEnabled:true,lowLabel:'不足',midLabel:'普通',highLabel:'完整'};
const a={id:'a',...assessmentDraft(course,people,{title:'指定報告',questionConfigs:[q],presentationType:'students',presenterIds:['s1']})};
assert.equal(a.targets.length,1);assert.equal(reviewTargets(a,'s1').length,0);assert.equal(reviewTargets(a,'s2').length,1);assert.equal(reviewTargets(a,'s3').length,1);
const group=assessmentDraft(course,people,{title:'組別報告',questionConfigs:[q],presentationType:'groups',presenterIds:['甲']});assert.equal(group.targets.length,1);assert.equal(reviewTargets(group,'s1').length,0);assert.equal(reviewTargets(group,'s2').length,0);assert.equal(reviewTargets(group,'s3').length,1);
const responses=[{assignmentId:'a',target:a.targets[0],scores:[8]},{assignmentId:'a',target:a.targets[0],scores:[10]}];const row=resultRows(a,responses,reviewTargets)[0];assert.equal(row.average,90);assert.equal(row.rank,1);assert.equal(row.expected,2);assert.equal(row.missing,0);assert.equal(resultRows(a,[],reviewTargets)[0].rank,null);
const mixed={rubric:['內容','分析','文字'],questionConfigs:[q,{...q,max:100},{...q,scoreEnabled:false}]};assert.equal(percentScore(mixed,{scores:[8,90,null]}),85);assert.equal(percentScore(mixed,{scores:[8,90,null]},2),null);
assert.throws(()=>validateQuestions([{...q,min:10,max:1}]));assert.throws(()=>validateQuestions([{...q,scoreEnabled:false,commentEnabled:false}]));assert.ok(csvText([['=SUM(A1)','a,"b']]).includes("'=SUM(A1)"));
const chartAssessment={
  ...mixed,id:'chart',targets:['第甲組','第乙組','第丙組','個人'],
  targetUids:{第甲組:'',第乙組:'',第丙組:'',個人:'s3'},
  targetMembers:{第甲組:['s1'],第乙組:['s2'],第丙組:['s4'],個人:['s3']}
};
const chartSubmissions=[
  {assignmentId:'chart',target:'第甲組',scores:[8,90,null]},
  {assignmentId:'chart',target:'第甲組',scores:[10,null,null]},
  {assignmentId:'chart',target:'第乙組',scores:[0,50,null]},
  {assignmentId:'chart',target:'個人',scores:[9,94,null]},
  {assignmentId:'other',target:'第甲組',scores:[1,1,null]}
];
const chart=groupQuestionResults(chartAssessment,chartSubmissions);
assert.deepEqual(chart.questions.map(question=>question.index),[0,1]);
assert.deepEqual(chart.groups,[
  {target:'第甲組',averages:[90,90]},
  {target:'第乙組',averages:[0,50]},
  {target:'第丙組',averages:[null,null]}
]);
assert.deepEqual(groupQuestionResults({...chartAssessment,targets:['第乙組']},chartSubmissions).groups,[chart.groups[1]]);
assert.deepEqual(groupQuestionResults({...a,targets:a.targets},responses).groups,[]);
console.log('Presentation tests passed: scoring, ranking, CSV safety, and scoped group question averages.');
