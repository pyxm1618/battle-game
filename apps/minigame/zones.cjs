// Adapted from shici-challenge js/ui/widgets.js @ 6e185f98 (MIT).
// Retain the small hot-zone dispatch pattern, no upstream art/audio/fonts.
let zones=[];
function begin(){zones=[]}
function hot(id,x,y,w,h,onTap,disabled=false){if(onTap)zones.push({id,x,y,w,h,onTap,disabled})}
function dispatch(x,y){
 for(let i=zones.length-1;i>=0;i--){
  const z=zones[i];
  // Exact half-open visible rectangle: a gap or shared border never aliases
  // another action. In particular, history taps cannot hit an adjacent exit.
  if(x>=z.x&&x<z.x+z.w&&y>=z.y&&y<z.y+z.h){
   if(!z.disabled)z.onTap();return true;
  }
 }
 return false;
}
module.exports={begin,hot,dispatch};
