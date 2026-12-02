import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareRuntimeData, verifyRuntimeData, protectedUpdate, command } from '../scripts/update-safe.mjs';

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'presta-safe-update-'));
  t.after(async()=>{assert.ok(root.startsWith(path.join(os.tmpdir(),'presta-safe-update-')));await fs.rm(root,{recursive:true,force:true});});
  const appDir=path.join(root,'app');const dataDir=path.join(root,'data');const backupDir=path.join(root,'backup');
  await fs.mkdir(path.join(appDir,'order-import-jobs','history'),{recursive:true});
  await fs.writeFile(path.join(appDir,'templates_export.csv'),'ID,Nome\n10,Catalogo personale\n');
  await fs.writeFile(path.join(appDir,'product-canonical-groups.json'),'[{"productId":"10"}]');
  await fs.writeFile(path.join(appDir,'app-config.json'),'{"apiKey":"private-fixture-only"}');
  await fs.writeFile(path.join(appDir,'order-import-jobs','deleted-abc.json'),'{"orderIds":["225973"]}');
  await fs.writeFile(path.join(appDir,'order-import-jobs','history','old.json'),'{"status":"complete"}');
  await fs.writeFile(path.join(appDir,'.env'),'PORT=3000\nAPP_PASSWORD="private-fixture-only"\n');
  return {root,appDir,dataDir,backupDir};
}

test('migrazione copia catalogo e registro completo, verifica hash e conserva gli originali',async t=>{
  const options=await fixture(t);const snapshot=await prepareRuntimeData(options);
  for(const name of ['templates_export.csv','product-canonical-groups.json','order-import-jobs/deleted-abc.json','order-import-jobs/history/old.json']){
    assert.deepEqual(await fs.readFile(path.join(options.appDir,name)),await fs.readFile(path.join(options.dataDir,name)));
    assert.deepEqual(await fs.readFile(path.join(options.dataDir,name)),await fs.readFile(path.join(options.backupDir,'data',name)));
  }
  assert.match(await fs.readFile(path.join(options.appDir,'.env'),'utf8'),/APP_DATA_DIR=/);
  await verifyRuntimeData(options.appDir,snapshot);
  await fs.writeFile(path.join(options.dataDir,'templates_export.csv'),'alterato');
  await assert.rejects(verifyRuntimeData(options.appDir,snapshot),/dati operativi sono cambiati/);
});

test('una directory dati esterna già configurata prevale sulle copie vecchie del clone',async t=>{
  const options=await fixture(t);await prepareRuntimeData(options);
  await fs.writeFile(path.join(options.appDir,'templates_export.csv'),'MODELLO OBSOLETO');
  const second=await prepareRuntimeData({...options,backupDir:path.join(options.root,'backup2')});
  assert.equal(second.dataDir,options.dataDir);
  assert.match(await fs.readFile(path.join(options.dataDir,'templates_export.csv'),'utf8'),/Catalogo personale/);
});

test('destinazioni già occupate o interne al clone non vengono sovrascritte',async t=>{
  const options=await fixture(t);const original=await fs.readFile(path.join(options.appDir,'.env'),'utf8');
  await fs.mkdir(options.dataDir);await fs.writeFile(path.join(options.dataDir,'existing'),'preservare');
  await assert.rejects(prepareRuntimeData(options),/non è vuota/);
  await assert.rejects(prepareRuntimeData({...options,dataDir:path.join(options.appDir,'runtime')}),/esterna/);
  assert.equal(await fs.readFile(path.join(options.appDir,'.env'),'utf8'),original);
  assert.equal(await fs.readFile(path.join(options.dataDir,'existing'),'utf8'),'preservare');
});

test('pull reale con CSV versionato modificato: codice aggiornato, catalogo e registro invariati',async t=>{
  const options=await fixture(t);const remote=path.join(options.root,'remote');
  await fs.mkdir(remote);const git=(cwd,...args)=>command('git',args,cwd);
  git(remote,'init','--initial-branch=main');git(remote,'config','user.name','Update test');git(remote,'config','user.email','update@example.test');
  await fs.writeFile(path.join(remote,'templates_export.csv'),'ID,Nome\n');
  await fs.writeFile(path.join(remote,'.gitignore'),'.env\napp-config.json\norder-import-jobs/\nproduct-canonical-groups.json\n');
  git(remote,'add','.');git(remote,'commit','-m','Initial fixture');
  // Clone into a separate checkout, then copy only fixture runtime files.
  const clone=path.join(options.root,'clone');git(options.root,'clone',remote,clone);
  for(const name of ['templates_export.csv','app-config.json','product-canonical-groups.json','order-import-jobs','.env'])await fs.cp(path.join(options.appDir,name),path.join(clone,name),{recursive:true});
  await fs.writeFile(path.join(remote,'templates_export.csv'),'ID,Nome\n99,Modello remoto\n');
  await fs.writeFile(path.join(remote,'new-code.js'),'// new release');git(remote,'add','.');git(remote,'commit','-m','Next fixture release');
  const operations=[];
  const result=await protectedUpdate({...options,appDir:clone,log:()=>{},run:(binary,args,cwd)=>{
    operations.push([binary,...args]);
    if(binary==='git')return command(binary,args,cwd);
    if(binary==='npm'&&args.includes('frontend:build'))return fs.mkdir(path.join(clone,'dist','app'),{recursive:true}).then(()=>fs.writeFile(path.join(clone,'dist','app','index.html'),'ready'));
    return '';
  }});
  assert.equal(await fs.readFile(path.join(clone,'new-code.js'),'utf8'),'// new release');
  assert.match(await fs.readFile(path.join(clone,'templates_export.csv'),'utf8'),/Modello remoto/);
  assert.match(await fs.readFile(path.join(result.dataDir,'templates_export.csv'),'utf8'),/Catalogo personale/);
  assert.equal(await fs.readFile(path.join(result.dataDir,'order-import-jobs','deleted-abc.json'),'utf8'),'{"orderIds":["225973"]}');
  assert.ok(operations.some(args=>args[0]==='rc-service'&&args[2]==='start'));
});

test('se una fase di build modifica i dati, il servizio resta fermo e il backup resta intatto',async t=>{
  const options=await fixture(t);const operations=[];
  const run=(binary,args)=>{
    operations.push([binary,...args]);
    if(binary==='git'){
      if(args[0]==='rev-parse')return args[1]==='--show-toplevel'?options.appDir:'abc123';
      if(args[0]==='branch')return 'main';
      return '';
    }
    if(binary==='npm'&&args.includes('frontend:build'))return fs.writeFile(path.join(options.dataDir,'templates_export.csv'),'alterato dalla build');
    return '';
  };
  await assert.rejects(protectedUpdate({...options,run,log:()=>{}}),/Servizio lasciato fermo/);
  assert.ok(!operations.some(args=>args[0]==='rc-service'&&args[2]==='start'));
  assert.match(await fs.readFile(path.join(options.backupDir,'data','templates_export.csv'),'utf8'),/Catalogo personale/);
});

test('dati operativi versionati nel remoto bloccano prima di fermare il servizio',async t=>{
  const options=await fixture(t);const operations=[];
  const run=(binary,args)=>{operations.push(binary);if(args[0]==='rev-parse')return options.appDir;if(args[0]==='branch')return 'main';if(args[0]==='ls-tree')return 'order-import-jobs/job.json';return '';};
  await assert.rejects(protectedUpdate({...options,run,log:()=>{}}),/Dati operativi tracciati/);
  assert.ok(!operations.includes('rc-service'));
});
