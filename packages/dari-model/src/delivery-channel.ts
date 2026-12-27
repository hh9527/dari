import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {createConnection,createServer,type Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

export type ViewportRequest={method:'viewport';deliveryId:string;instanceId:string;revision:number;offset:number;windowSize:number};
export const expired='Delivery expired. Submit again to start a new delivery.';
function mac(key:Buffer,...parts:string[]){return createHmac('sha256',key).update(JSON.stringify(parts)).digest('hex');}
function address(key:Buffer,id:string){
 const name='dari-'+mac(key,'route',id).slice(0,48);
 return process.platform==='linux'?'\0'+name:process.platform==='win32'?'\\\\.\\pipe\\'+name:join(tmpdir(),name);
}
function matches(value:string,expected:string){
 return typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)&&timingSafeEqual(Buffer.from(value),Buffer.from(expected));
}
function line(socket:Socket,max:number,receive:(text:string)=>void){
 let bytes=0,text='';
 socket.setTimeout(65000,()=>socket.destroy());
 socket.setEncoding('utf8');
 function read(chunk:string){
  bytes+=Buffer.byteLength(chunk);
  if(bytes>max){socket.destroy();return;}
  text+=chunk;
  if(!text.includes('\n'))return;
  socket.off('data',read);
  try{receive(text.slice(0,text.indexOf('\n')));}catch{socket.destroy();}
 }
 socket.on('data',read);
}

// A per-delivery local RPC endpoint. The routing name and both directions of
// the challenge/response are domain separated from the signed HTML payload.
export async function serveDelivery(key:Buffer,id:string,update:(request:ViewportRequest)=>Promise<unknown>){
 const sockets=new Set<Socket>();
 const server=createServer(socket=>{
  if(sockets.size>=16){socket.destroy();return;}
  sockets.add(socket);
  socket.on('error',()=>socket.destroy());
  socket.once('close',()=>sockets.delete(socket));
  const nonce=randomBytes(24).toString('hex');
  socket.write(nonce+'\n');
  line(socket,4096,text=>{
   const [sig,body]=JSON.parse(text);
   if(!matches(sig,mac(key,'update',id,nonce,body)))throw Error('Untrusted request');
   const request=JSON.parse(body);
   if(request.method!=='viewport'||request.deliveryId!==id)throw Error('Invalid route');
   function reply(payload:unknown){
    if(socket.destroyed)return;
    const response=JSON.stringify(payload);
    socket.end(JSON.stringify([mac(key,'result',id,nonce,body,response),response])+'\n');
   }
   void Promise.resolve().then(()=>update(request)).then(result=>reply({result})).catch(e=>reply({error:e instanceof Error?e.message:expired}));
  });
 });
 await new Promise<void>((resolve,reject)=>{
  server.once('error',reject);
  server.listen(address(key,id),()=>{server.off('error',reject);resolve();});
 });
 server.unref();
 return ()=>{server.close();for(const socket of sockets)socket.destroy();};
}

export function requestViewport(key:Buffer,request:ViewportRequest):Promise<any>{
 const id=request.deliveryId;
 return new Promise((resolve,reject)=>{
  const socket=createConnection(address(key,id));
  const fail=()=>{socket.destroy();reject(Error(expired));};
  socket.on('error',fail).once('close',fail);
  line(socket,100,nonce=>{
   if(!/^[a-f0-9]{48}$/.test(nonce))throw Error('Invalid challenge');
   const body=JSON.stringify(request);
   line(socket,32*1024*1024,text=>{
    const [sig,response]=JSON.parse(text);
    if(!matches(sig,mac(key,'result',id,nonce,body,response)))throw Error('Untrusted response');
    const {error,result}=JSON.parse(response);
    if(error)reject(Error(error));else resolve(result);
    socket.destroy();
   });
   socket.write(JSON.stringify([mac(key,'update',id,nonce,body),body])+'\n');
  });
 });
}
