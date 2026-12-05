export function parseRosterPaste(text) {
  const rows=String(text).replace(/\r\n?/g,'\n').split('\n');
  while(rows.length && !rows.at(-1).trim())rows.pop();
  const cells=rows.map(row=>row.split('\t'));
  if(cells[0]?.[0].trim()==='學號' && cells[0]?.[1]?.trim()==='姓名')cells.shift();
  return cells;
}
export function validateRosterRows(rows) {
  const result=[],seen=new Set();
  rows.forEach((r,i)=>{const studentId=r.studentId.trim().toUpperCase(),name=r.name.trim();
    if(!studentId&&!name&&!(r.group||'').trim())return;
    if(!studentId||!name)throw Error(`第 ${i+1} 列：請同時填寫學號與姓名。`);
    if(!/^[A-Z0-9]{5,20}$/.test(studentId))throw Error(`第 ${i+1} 列：學號格式不正確。`);
    if(seen.has(studentId))throw Error(`第 ${i+1} 列：學號 ${studentId} 重複。`);
    seen.add(studentId);result.push({studentId,name,...((r.group||'').trim()?{group:r.group.trim()}:{})});
  });return result;
}
export function createRosterGrid(tableBody,error) {
  const fields=['studentId','name','group'];
  const selected=new Set();
  const toolbar=document.createElement('div');
  toolbar.className='action-row';
  toolbar.style.cssText='display:flex;flex-wrap:wrap;gap:8px;margin:10px 0';
  tableBody.closest('.roster-grid-wrap').before(toolbar);
  function button(label,fn){const b=document.createElement('button');b.type='button';b.className='quiet';b.textContent=label;b.onclick=fn;toolbar.append(b);return b;}
  function refresh(){[...tableBody.rows].forEach((row,i)=>{row.querySelector('[data-row-number]').textContent=i+1;row.querySelector('[data-row-select]').checked=selected.has(row);row.querySelectorAll('[data-field]').forEach((input,j)=>input.setAttribute('aria-label','第'+(i+1)+'列'+['學號','姓名','組別'][j]));});removeSelected.disabled=!selected.size;selectionCount.textContent='已選 '+selected.size+' 列';}
  button('全選',()=>{[...tableBody.rows].forEach(row=>selected.add(row));refresh();});
  button('取消全選',()=>{selected.clear();refresh();});
  const removeSelected=button('刪除選取列',()=>{if(!selected.size)return;if(!confirm('刪除選取的 '+selected.size+' 列？儲存後才會生效。'))return;selected.forEach(row=>row.remove());selected.clear();if(!tableBody.rows.length)add();refresh();});
  button('整批編輯／貼上',()=>{bulk.value=read().filter(r=>fields.some(k=>r[k].trim())).map(r=>fields.map(k=>r[k]).join('\t')).join('\n');bulkPanel.hidden=false;bulk.focus();bulk.select();});
  const selectionCount=document.createElement('span');selectionCount.className='muted';toolbar.append(selectionCount);
  const bulkPanel=document.createElement('div');bulkPanel.hidden=true;bulkPanel.style.cssText='margin:8px 0;padding:12px;border:1px solid #ccc;border-radius:8px';
  const hint=document.createElement('p');hint.textContent='可 Ctrl+A 全選、複製到 Excel 修改，再整批貼回。套用會取代目前表格，尚未儲存至資料庫。';bulkPanel.append(hint);
  const bulk=document.createElement('textarea');bulk.rows=12;bulk.style.cssText='width:100%;box-sizing:border-box;white-space:pre;overflow:auto';bulk.setAttribute('aria-label','整批編輯名冊');bulkPanel.append(bulk);
  const apply=document.createElement('button');apply.type='button';apply.className='primary';apply.textContent='套用整批修改';apply.onclick=()=>{try{const cells=parseRosterPaste(bulk.value);if(cells.length>500||cells.some(r=>r.length>3))throw Error('最多500列，每列最多三欄。');write(cells.map(r=>Object.fromEntries(fields.map((k,i)=>[k,r[i]||'']))));bulkPanel.hidden=true;}catch(e){error.textContent=e.message;}};bulkPanel.append(apply);
  const cancel=document.createElement('button');cancel.type='button';cancel.className='quiet';cancel.textContent='取消';cancel.onclick=()=>{bulkPanel.hidden=true;};bulkPanel.append(cancel);toolbar.after(bulkPanel);
  function add(values={}){if(tableBody.rows.length>=500)throw Error('名冊最多500列。');const row=tableBody.insertRow();const controls=row.insertCell(),controlGroup=document.createElement('div');controlGroup.className='roster-row-controls';const check=document.createElement('input');check.type='checkbox';check.dataset.rowSelect='';check.setAttribute('aria-label','選取此列');check.className='roster-row-select';check.onchange=()=>{if(check.checked)selected.add(row);else selected.delete(row);refresh();};const num=document.createElement('span');num.dataset.rowNumber='';num.textContent=tableBody.rows.length;const del=document.createElement('button');del.type='button';del.textContent='×';del.title='刪除此列';del.setAttribute('aria-label','刪除此列');del.className='roster-row-delete';del.onclick=()=>{selected.delete(row);row.remove();if(!tableBody.rows.length)add();refresh();};controlGroup.append(check,num,del);controls.append(controlGroup);
    for(const [key,label] of [['studentId','學號'],['name','姓名'],['group','組別（選填）']]){const cell=row.insertCell(),input=document.createElement('input');input.type='text';input.value=values[key]||'';input.dataset.field=key;input.setAttribute('aria-label',`第${tableBody.rows.length}列${label}`);input.autocomplete='off';input.spellcheck=false;cell.append(input);}
  }
  function read(){return [...tableBody.rows].map(r=>({studentId:r.querySelector('[data-field="studentId"]').value,name:r.querySelector('[data-field="name"]').value,group:r.querySelector('[data-field="group"]').value}));}
  function write(rows){selected.clear();tableBody.replaceChildren();for(let i=0;i<Math.min(500,Math.max(25,rows.length+5));i++)add(rows[i]);error.textContent='';refresh();}
  tableBody.addEventListener('paste',e=>{const input=e.target.closest('input[data-field]');if(!input)return;e.preventDefault();try{const data=parseRosterPaste(e.clipboardData.getData('text/plain')),rowIndex=input.closest('tr').sectionRowIndex,colIndex=['studentId','name','group'].indexOf(input.dataset.field);
      if(data.some(r=>r.length+colIndex>3))throw Error('請複製「學號、姓名」兩欄，或加上第三欄「組別」，從學號欄貼上。');
      if(rowIndex+data.length>500)throw Error('名冊最多500列。');
      while(tableBody.rows.length<rowIndex+data.length)add();
      data.forEach((r,i)=>r.forEach((value,j)=>{tableBody.rows[rowIndex+i].querySelectorAll('[data-field]')[colIndex+j].value=value.trim();}));error.textContent='';refresh();
    }catch(err){error.textContent=err.message;}
  });
  write([]);return {read,write,add:()=>{try{for(let i=0;i<10 && tableBody.rows.length<500;i++)add();refresh();}catch(e){error.textContent=e.message;}}};
}

