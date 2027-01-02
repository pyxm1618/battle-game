import {defineConfig} from 'vite';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {dirname,join,resolve,parse} from 'node:path';
function notices(){return {name:'battle-admin-third-party',generateBundle(_options,bundle){
 const roots=new Map();
 for(const file of Object.values(bundle))if(file.type==='chunk')for(let id of Object.keys(file.modules)){
  id=id.replace(/^\0/,'').split('?')[0];if(!id.includes('/node_modules/'))continue;
  let dir=dirname(id);const stop=parse(dir).root;while(dir!==stop){
   const pkg=join(dir,'package.json');
   if(existsSync(pkg)){const p=JSON.parse(readFileSync(pkg,'utf8'));if(p.name&&p.version){roots.set(p.name+'@'+p.version,dir);break;}}dir=dirname(dir);
  }
 }
 const blocks=[];for(const [pkg,dir] of [...roots].sort(([a],[b])=>a.localeCompare(b))){
  const files=readdirSync(dir).filter(n=>/^(license|licence|copying|notice)(\.(md|txt|rst)|-.*)?$/i.test(n));
  if(!files.length&&pkg==='@ant-design/icons-svg@4.6.0'){blocks.push(pkg+'\n'+readFileSync(new URL('./licenses/ant-design-icons-MIT.txt',import.meta.url),'utf8'));continue;}
  if(!files.length)throw Error('Missing copyright/license in bundled module '+pkg);
  blocks.push(pkg+'\n'+files.map(f=>readFileSync(join(dir,f),'utf8')).join('\n'));
 }
 this.emitFile({type:'asset',fileName:'THIRD_PARTY_NOTICES.txt',source:blocks.join('\n\n────────\n\n')+'\n'});
}}}
export default defineConfig({base:'/admin/',plugins:[notices()],server:{host:'127.0.0.1',proxy:{'/ops':{target:'http://127.0.0.1:2567'}}},build:{sourcemap:false}});
