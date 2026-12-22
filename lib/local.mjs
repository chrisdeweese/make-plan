import fs from 'node:fs';
import path from 'node:path';
import { HOME, addProject } from './projects.mjs';
import { openSnapshot } from './store.mjs';
import { demoSnapshot } from './demo.mjs';
import { commitFiles, withLock } from './files.mjs';

export function createDemo(){ return createLocal(demoSnapshot(),true); }
export function createLocal(input,demo=false){
  const plan=openSnapshot(input);
  const p=plan.load({fullActivity:true,withErrors:true});
  if(p.errors.length)throw new Error(p.errors.slice(0,3).join(' '));
  if(!demo){p.meta.running=false;delete p.meta.demo;for(const w of p.workstreams)for(const t of w.tasks)if(t.leaseUntil){delete t.leaseUntil;delete t.sessionUrl;t.agent=null;if(t.status==='doing')t.status='planned';}}
  p.meta.formatVersion=2;
  const folder=path.join(HOME,'projects');fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const prefix=p.meta.name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/(^-|-$)/g,'').slice(0,40)||'project';
  const root=fs.mkdtempSync(path.join(folder,prefix+'-')),dir=path.join(root,'plan');
  fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'.gitignore'),'.lock/\n*.tmp\n');
  withLock(dir,()=>commitFiles(dir,{...p,entries:p.activity.slice().reverse()}));
  return addProject(root);
}
