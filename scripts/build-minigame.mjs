import {build} from 'esbuild';
import {authorizedAudio} from './authorized-audio.mjs';
import {assertPinnedNodeVersion} from '../apps/server/src/runtime.ts';
assertPinnedNodeVersion();
import {mkdir,copyFile,writeFile,readFile,readdir} from 'node:fs/promises';
const mode=process.env.BG_CLIENT_MODE||'wx-experience';
const variant=process.env.BG_CLIENT_VARIANT||'product';
if(!['product','m0'].includes(variant))throw new Error('Invalid build variant');
const endpoint=(process.env.BG_CLIENT_ENDPOINT||'').replace(/\/$/,'');
const fixtureKey=process.env.BG_CLIENT_FIXTURE_KEY||'';
const appid=process.env.BG_CLIENT_APPID||'touristappid';
if(mode!=='local-test'&&mode!=='wx-experience')throw new Error('Only isolated M0 modes supported');
if(mode==='local-test'&&(!/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint)||!fixtureKey))throw new Error('Synthetic localhost endpoint and fixture key required');
if(mode==='wx-experience'&&endpoint&&!/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?(?:\/[a-zA-Z0-9/_-]*)?$/.test(endpoint))throw new Error('Authorized HTTPS endpoint required');
if(mode==='wx-experience'&&fixtureKey)throw new Error('No synthetic fixture key in official build');
const syntheticAdTest=process.env.BG_SYNTHETIC_AD_TEST==='yes';
if(syntheticAdTest&&(mode!=='local-test'||variant!=='product'))throw Error('Synthetic ad harness forbidden outside local product test');
const config={mode,variant,appid,endpoint,syntheticAdTest,authorizedAudio:authorizedAudio(process.env.BG_AUTHORIZED_AUDIO_MANIFEST,variant),...(mode==='local-test'?{fixtureKey}:{})};
await mkdir('dist/minigame',{recursive:true});
const bundled=await build({metafile:true,entryPoints:['apps/minigame/game.js'],outfile:'dist/minigame/game.js',platform:'browser',format:'iife',bundle:true,target:['es2020'],legalComments:'eof',define:{__BG_CONFIG__:JSON.stringify(config)},logLevel:'info'});
await mkdir('dist/minigame/open-data',{recursive:true});
const openBundled=await build({metafile:true,entryPoints:['apps/minigame/open-data/index.js'],outfile:'dist/minigame/open-data/index.js',platform:'browser',format:'iife',bundle:true,target:['es2020'],legalComments:'eof',logLevel:'info'});
// Preserve the upstream adapted-code notice and each actually bundled npm package's license.
const packageRoots=new Set([...Object.keys(bundled.metafile.inputs),...Object.keys(openBundled.metafile.inputs)].flatMap(p=>{
 const hit=p.match(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/);return hit?['node_modules/'+hit[1]]:[];
}));
const notices=['Battle Game M0 — third-party license notices','Adapted Canvas touch zone: xuliang2024/shici-challenge @ 6e185f98c124d30a15b762514a9178088e35c317',await readFile('LICENSE-shici-MIT.txt','utf8')];
for(const root of [...packageRoots].sort()){
 const pkg=JSON.parse(await readFile(root+'/package.json','utf8'));
 const names=(await readdir(root)).filter(name=>/^(license|copying|notice)/i.test(name)).sort();
 if(!names.length)throw new Error('Missing license for bundled package: '+pkg.name);
 notices.push('\n'+pkg.name+' '+pkg.version+' ('+pkg.license+')');
 for(const name of names)notices.push(await readFile(root+'/'+name,'utf8'));
}
await writeFile('dist/minigame/THIRD_PARTY_NOTICES.txt',notices.join('\n'));
await copyFile('apps/minigame/game.json','dist/minigame/game.json');
await writeFile('dist/minigame/project.config.json',JSON.stringify({appid,compileType:'game',projectname:variant==='product'?'battle-game':'battle-game-m0',setting:{es6:true,enhance:true,urlCheck:true},minigameRoot:'./'},null,2)+'\n');
console.log('Built native game.js, '+variant+' / '+mode+'; configured endpoint: '+Boolean(endpoint));
