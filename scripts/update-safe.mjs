// Standalone Node core only: can also be bootstrapped outside the Git checkout.
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const runtimeEntries=['app-config.json','order-cache.json','templates_export.csv','product-canonical-groups.json','order-drafts','order-import-jobs','backups','logs'];
const protectedGitPaths=['.env',...runtimeEntries.filter(name=>name!=='templates_export.csv')];
const hash=buffer=>createHash('sha256').update(buffer).digest('hex');
const exists=async file=>{try{await fs.lstat(file);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}};
const inside=(parent,child)=>{const relative=path.relative(parent,child);return relative===''||(!relative.startsWith(`..${path.sep}`)&&relative!=='..'&&!path.isAbsolute(relative));};
const lines=value=>value.trim().split(/\r?\n/).filter(Boolean);

async function manifest(directory) {
  const result={};
  async function visit(relative='') {
    const full=path.join(directory,relative);const stat=await fs.lstat(full);
    if(stat.isSymbolicLink())throw new Error(`Link simbolico nei dati: verifica manuale richiesta (${relative||directory}).`);
    if(stat.isDirectory()){
      if(relative)result[relative.replaceAll('\\','/')]={type:'directory'};
      for(const name of (await fs.readdir(full)).sort())await visit(path.join(relative,name));
    }else if(stat.isFile())result[relative.replaceAll('\\','/')]={type:'file',sha256:hash(await fs.readFile(full))};
    else throw new Error('Tipo di file non supportato nei dati operativi.');
  }
  await visit();return result;
}
const equal=(a,b)=>JSON.stringify(Object.entries(a).sort())===JSON.stringify(Object.entries(b).sort());

function configuredDataDir(content) {
  let value='';
  for(const line of content.replace(/^\uFEFF/,'').split(/\r?\n/)){
    const match=line.match(/^\s*(?:export\s+)?APP_DATA_DIR\s*=\s*(.*)$/);
    if(!match)continue;
    value=match[1].trim();
    if(value.startsWith('"')||value.startsWith("'")){
      const end=value.indexOf(value[0],1);
      if(end<0)throw new Error('APP_DATA_DIR nella .env non è valido.');
      value=value.slice(1,end);
    }else value=value.split('#')[0].trim();
  }
  return value;
}

export async function prepareRuntimeData({appDir,dataDir,backupDir,environmentDataDir=''}) {
  appDir=await fs.realpath(appDir);
  const envFile=path.join(appDir,'.env');
  const env=await exists(envFile)?await fs.readFile(envFile,'utf8'):'';
  const fromFile=configuredDataDir(env);
  if(fromFile&&environmentDataDir&&path.resolve(appDir,fromFile)!==path.resolve(appDir,environmentDataDir))throw new Error('APP_DATA_DIR della shell e della .env non coincidono: allineali prima di aggiornare.');
  const configured=environmentDataDir||fromFile;
  const source=configured?path.resolve(appDir,configured):appDir;
  if(!await exists(source))throw new Error('La directory dati configurata non esiste: aggiornamento annullato.');
  const realSource=await fs.realpath(source);
  const alreadyExternal=!inside(appDir,realSource);
  const destination=alreadyExternal?realSource:path.resolve(dataDir);
  if(inside(appDir,destination))throw new Error('La directory dati deve essere esterna alla cartella Git.');
  // Verify the existing parent too, to reject symlinks back into the checkout.
  await fs.mkdir(path.dirname(destination),{recursive:true});
  if(inside(appDir,await fs.realpath(path.dirname(destination))))throw new Error('Il percorso dati risolve dentro la cartella Git.');
  if(!alreadyExternal&&await exists(destination)&&(await fs.readdir(destination)).length)throw new Error('La directory dati di destinazione non è vuota: nessun dato è stato sovrascritto.');
  if(inside(destination,path.resolve(backupDir)))throw new Error('Il backup deve essere esterno alla directory dati.');
  if(inside(appDir,path.resolve(backupDir)))throw new Error('Il backup deve essere esterno alla cartella Git.');
  if(await exists(backupDir)&&(await fs.readdir(backupDir)).length)throw new Error('La directory di backup non è vuota: scegli un nuovo percorso.');
  await fs.mkdir(backupDir,{recursive:true,mode:0o700});
  if(await exists(envFile))await fs.copyFile(envFile,path.join(backupDir,'env-prima-migrazione'));
  if(!alreadyExternal){
    await fs.mkdir(destination,{recursive:true,mode:0o700});
    if(inside(appDir,await fs.realpath(destination)))throw new Error('La directory dati risolve dentro la cartella Git.');
    const expected={};
    for(const entry of runtimeEntries){
      const origin=path.join(realSource,entry);
      if(!await exists(origin))continue;
      const stat=await fs.lstat(origin);
      if(stat.isSymbolicLink())throw new Error(`Link simbolico non supportato: ${entry}.`);
      if(stat.isDirectory()){
        expected[entry]={type:'directory'};
        for(const [name,value] of Object.entries(await manifest(origin)))expected[`${entry}/${name}`]=value;
      }else expected[entry]={type:'file',sha256:hash(await fs.readFile(origin))};
      await fs.cp(origin,path.join(destination,entry),{recursive:true,force:false,errorOnExist:true});
    }
    if(!equal(expected,await manifest(destination)))throw new Error('Verifica copia dati fallita: la configurazione originale resta invariata.');
    // Originals remain in place as an additional copy; no runtime file is deleted.
  }
  const persisted=destination.replaceAll('\\','/');
  if(/[\r\n"]/.test(persisted))throw new Error('Percorso dati non supportato nella .env.');
  const next=env.split(/\r?\n/).filter(line=>!/^\s*(?:export\s+)?APP_DATA_DIR\s*=/.test(line)).join('\n').replace(/\n*$/,'')+`\nAPP_DATA_DIR="${persisted}"\n`;
  const baseline=await manifest(destination);
  await fs.cp(destination,path.join(backupDir,'data'),{recursive:true,errorOnExist:true,force:false});
  if(!equal(baseline,await manifest(path.join(backupDir,'data'))))throw new Error('Backup dati non verificato: aggiornamento annullato.');
  // Point the app to the external directory only after both copies are verified.
  const temporary=path.join(appDir,`.env.update-${randomUUID()}.tmp`);
  await fs.writeFile(temporary,next,{mode:0o600});await fs.rename(temporary,envFile);
  await fs.copyFile(envFile,path.join(backupDir,'env-operativa'));
  const snapshot={dataDir:destination,files:baseline,envSha256:hash(await fs.readFile(envFile))};
  await fs.writeFile(path.join(backupDir,'snapshot.json'),JSON.stringify(snapshot,null,2),{mode:0o600});
  return snapshot;
}

export async function verifyRuntimeData(appDir,snapshot) {
  if(!equal(snapshot.files,await manifest(snapshot.dataDir)))throw new Error('I dati operativi sono cambiati: non riavvio il servizio. Il backup verificato resta disponibile.');
  if(hash(await fs.readFile(path.join(appDir,'.env')))!==snapshot.envSha256)throw new Error('La configurazione APP_DATA_DIR è cambiata: non riavvio il servizio.');
}

export function command(binary,args,cwd) {
  const result=spawnSync(binary,args,{cwd,encoding:'utf8',maxBuffer:10*1024*1024});
  if(result.error||result.status!==0){
    const detail=String(result.stderr||result.error?.message||'').replace(/(https?:\/\/)[^\s/@]+@/g,'$1[credenziali]@').slice(0,2000);
    throw new Error(`${binary} ${args.join(' ')} non riuscito. ${detail}`);
  }
  return result.stdout||'';
}

export async function protectedUpdate({appDir,dataDir='/var/lib/prestashop-order-console',backupDir,serviceName='prestashop-order-console',run=command,environmentDataDir='',log=console.log}) {
  appDir=await fs.realpath(appDir);
  const git=(...args)=>run('git',args,appDir);
  if(path.resolve(git('rev-parse','--show-toplevel').trim())!==appDir)throw new Error('La cartella indicata non è la radice del clone Git.');
  if(!git('branch','--show-current').trim())throw new Error('Checkout detached: seleziona il branch di distribuzione.');
  if(git('diff','--cached','--name-only').trim())throw new Error('Ci sono modifiche Git in staging: aggiornamento annullato.');
  const modified=lines(git('diff','--name-only'));
  if(modified.some(name=>name!=='templates_export.csv'))throw new Error('Ci sono modifiche locali ai sorgenti: aggiornamento annullato.');
  git('fetch','--prune');git('merge-base','--is-ancestor','HEAD','@{upstream}');
  for(const args of [['ls-files','--',...protectedGitPaths],['ls-tree','-r','--name-only','@{upstream}','--',...protectedGitPaths]])if(git(...args).trim())throw new Error('Dati operativi tracciati nel repository locale o remoto: rimuoverli dal tracciamento dopo un backup, prima di aggiornare.');
  const stamp=new Date().toISOString().replace(/[:.]/g,'-');
  backupDir=path.resolve(backupDir||path.join(path.dirname(appDir),`prestashop-console-backup-${stamp}-${randomUUID().slice(0,8)}`));
  if(inside(appDir,backupDir))throw new Error('Il backup deve essere esterno al clone Git.');
  log(`Backup aggiornamento: ${backupDir}`);
  await run('rc-service',[serviceName,'stop'],appDir);
  try {
    const snapshot=await prepareRuntimeData({appDir,dataDir,backupDir,environmentDataDir});
    await fs.writeFile(path.join(backupDir,'commit-prima.txt'),git('rev-parse','HEAD'));
    if(modified.includes('templates_export.csv')){
      await fs.copyFile(path.join(appDir,'templates_export.csv'),path.join(backupDir,'templates-nel-clone.csv'));
      // Only the disposable copy in the code checkout is reset, after migration
      // and verified backup. The catalog used by the app is now outside Git.
      git('restore','--source=HEAD','--worktree','--','templates_export.csv');
    }
    git('pull','--ff-only');
    await verifyRuntimeData(appDir,snapshot);
    await run('npm',['ci','--omit=dev','--ignore-scripts'],appDir);
    await run('npm',['run','frontend:build'],appDir);await run('npm',['run','integrations:build'],appDir);
    await verifyRuntimeData(appDir,snapshot);
    if(!await exists(path.join(appDir,'dist','app','index.html')))throw new Error('Frontend compilato non trovato: servizio non riavviato.');
    await run('chown',['-R','prestashop-console:prestashop-console',appDir,snapshot.dataDir],appDir);
    await run('rc-service',[serviceName,'start'],appDir);await run('rc-service',[serviceName,'status'],appDir);
    log(`Aggiornamento completato. Template e registro invariati. Dati: ${snapshot.dataDir}`);
    return {dataDir:snapshot.dataDir,backupDir};
  }catch(error){throw new Error(`${error.message}\nServizio lasciato fermo. Backup e dati originali conservati: ${backupDir}`);}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const args=process.argv.slice(2);const option=name=>{const index=args.indexOf(name);return index<0?undefined:args[index+1];};
  if(!args.includes('--apply')){console.log('Aggiornamento protetto Alpine (servizio fermato automaticamente):\nnode scripts/update-safe.mjs --apply --app-dir /opt/prestashop-order-console [--data-dir /var/lib/prestashop-order-console]');}
  else if(process.platform!=='linux'){console.error('Questo comando gestisce OpenRC su Alpine Linux.');process.exitCode=1;}
  else {try {await protectedUpdate({appDir:option('--app-dir')||process.cwd(),dataDir:option('--data-dir'),backupDir:option('--backup-dir'),environmentDataDir:process.env.APP_DATA_DIR||''});}catch(error){console.error(error.message);process.exitCode=1;}}
}
