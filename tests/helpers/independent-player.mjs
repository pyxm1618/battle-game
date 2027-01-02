import {Client} from '@colyseus/sdk';
let room;
process.on('message',async m=>{
 try{
  if(m.op==='join'){
   const auth=await (await fetch(m.url+'/auth/test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:m.id,fixtureKey:'fairness-fixture'})})).json();
   const sdk=new Client(m.url);sdk.auth.token=auth.token;
   const queue=await sdk.joinOrCreate('m0queue');queue.onMessage('clients',()=>{});
   queue.onMessage('seat',async seat=>{
    try{
     room=await sdk.consumeSeatReservation(seat);queue.send('confirm');
     room.onMessage('view',v=>process.send({op:'view',v}));
     room.onMessage('clock',c=>process.send({op:'stamp',...c}));
     room.onMessage('answerAck',ack=>process.send({op:'ack',ack}));
     room.send('view');
    }catch(e){process.send({op:'err',error:String(e)});}
   });
  }else if(m.op==='answer'){
   room.send('answer',{matchId:m.id,roundNo:m.round,optionId:'a'});
   room.send('clock',{requestId:m.round+1});
  }
 }catch(e){process.send({op:'err',error:String(e)});}
});
