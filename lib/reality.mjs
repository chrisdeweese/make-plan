// Read tracked commit subjects and check referenced files. No project code runs.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {isVerified} from '../public/rules.js';
export function reconcile(root,p){
  const tasks=p.workstreams.flatMap(w=>w.tasks),ids=new Set(tasks.map(t=>t.id));
  const findings=[];
  for(const t of tasks){
    if(t.status==='done'&&!isVerified(t))findings.push({id:t.id,text:'Marked done without passing evidence.'});
    if(t.status!=='done'&&t.checks.length&&t.checks.every(c=>c.state==='pass'&&c.note))findings.push({id:t.id,text:'Checks passed, but the ticket is still open.'});
    if(t.status==='doing'&&t.leaseUntil&&Date.parse(t.leaseUntil)<Date.now())findings.push({id:t.id,text:'The agent lease expired.'});
    if(t.scope==='in'&&t.files?.length&&Array.isArray(t.files))for(const file of t.files)if(typeof file==='string'&&path.resolve(root,file).startsWith(path.resolve(root)+path.sep)&&!fs.existsSync(path.resolve(root,file)))findings.push({id:t.id,text:`Referenced file missing: ${file}`});
  }
  if(!fs.existsSync(path.join(root,'.git')))return {findings,git:false};
  try {
    const lines=execFileSync('git',['-C',root,'--no-pager','log','-100','--no-show-signature','--format=%h %s'],{encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:2500}).trim().split('\n').filter(Boolean);
    const unlinked=[];
    for(const line of lines){const refs=line.match(/\b[A-Z][A-Z0-9]{1,5}-\d+\b/g)||[];
      if(!refs.length){unlinked.push(line);continue;}
      for(const id of refs){const t=tasks.find(t=>t.id===id);if(!ids.has(id)||t.scope!=='in')findings.push({text:`Outside current scope: ${line}`});else if(!isVerified(t))findings.push({id,text:`Commit mentions open work: ${line}`});}
    }
    return {findings,git:true,scanned:lines.length,unlinked};
  }catch{return {findings,git:false,error:'Git history could not be read.'};}
}
