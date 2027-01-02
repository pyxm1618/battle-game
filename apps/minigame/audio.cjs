// Optional licensed asset bridge; no audio material is bundled or fetched by default.
let enabled=false,hidden=false,music=true,effects=true,bg=null,fx=null,bgPlaying=false,sources={};
try{const pref=wx.getStorageSync('battle-audio-v1');if(pref&&typeof pref.music==='boolean'&&typeof pref.effects==='boolean'){music=pref.music;effects=pref.effects;}}catch{}
function configure(v){sources=v||{};}
function create(src,loop){if(!src||typeof wx.createInnerAudioContext!=='function')return null;try{const a=wx.createInnerAudioContext();a.src=src;a.loop=loop;a.onError?.(()=>{if(a===bg)bgPlaying=false;});return a;}catch{return null;}}
function sync(){try{if(enabled&&!hidden&&music&&sources.music){bg??=create(sources.music,true);if(bg&&!bgPlaying){bg.play();bgPlaying=true;}}else if(bgPlaying){bg?.pause();bgPlaying=false;}}catch{bgPlaying=false;}}
function start(){if(!enabled){enabled=true;sync();}}
function set(key){if(key==='music')music=!music;else if(key==='effects')effects=!effects;try{wx.setStorageSync('battle-audio-v1',{music,effects});}catch{}if(!effects)try{fx?.stop();fx?.destroy();fx=null;}catch{}sync();}
function apply(v){if(typeof v?.music==='boolean'&&typeof v?.effects==='boolean'){music=v.music;effects=v.effects;try{wx.setStorageSync('battle-audio-v1',{music,effects});}catch{}if(!effects)try{fx?.stop();fx?.destroy();fx=null;}catch{}sync();}}
function play(name){const source=sources[name];if(!enabled||hidden||!effects||!source)return;try{fx?.destroy();fx=create(source,false);fx?.play();}catch{}}
function hide(){hidden=true;sync();try{fx?.stop();}catch{}}
function show(){hidden=false;sync();}
module.exports={configure,start,set,apply,play,hide,show,state:()=>({music,effects,availableMusic:!!sources.music,availableEffects:!!(sources.tap||sources.reveal)})};
