import {createHash} from 'node:crypto';
import type {IncomingMessage} from 'node:http';
import type {Duplex} from 'node:stream';

const WS_GUID='258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME_BYTES=64*1024;

export interface WsConnection{
 sendText(text:string):void;
 sendJson(value:unknown):void;
 close(code?:number,reason?:string):void;
 readonly closed:boolean;
}

export interface WsHandlers{
 onMessage(text:string,conn:WsConnection):void|Promise<void>;
 onClose?():void;
}

function encodeFrame(opcode:number,payload:Buffer):Buffer{
 const len=payload.length;
 let header:Buffer;
 if(len<126){
  header=Buffer.alloc(2);
  header[0]=0x80|opcode;
  header[1]=len;
 }else if(len<65536){
  header=Buffer.alloc(4);
  header[0]=0x80|opcode;
  header[1]=126;
  header.writeUInt16BE(len,2);
 }else{
  header=Buffer.alloc(10);
  header[0]=0x80|opcode;
  header[1]=127;
  header.writeBigUInt64BE(BigInt(len),2);
 }
 return Buffer.concat([header,payload]);
}

function closePayload(code:number,reason:string):Buffer{
 const reasonBuf=Buffer.from(reason,'utf8').subarray(0,123);
 const buf=Buffer.alloc(2+reasonBuf.length);
 buf.writeUInt16BE(code,0);
 reasonBuf.copy(buf,2);
 return buf;
}

function rejectUpgrade(socket:Duplex,status:number,text:string):void{
 try{
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
 }catch{}
 try{socket.destroy();}catch{}
}

/** Zero-dependency RFC 6455 WebSocket upgrade handler for DSH WebServer.registerUpgrade. */
export function acceptWebSocketUpgrade(
 req:IncomingMessage,
 socket:Duplex,
 head:Buffer,
 handlers:WsHandlers,
):WsConnection|undefined{
 const upgrade=String(req.headers.upgrade??'').toLowerCase();
 const key=req.headers['sec-websocket-key'];
 const version=req.headers['sec-websocket-version'];
 if(upgrade!=='websocket'||typeof key!=='string'||!key.trim()||version!=='13'){
  rejectUpgrade(socket,400,'Bad Request');
  return undefined;
 }
 const accept=createHash('sha1').update(key.trim()+WS_GUID).digest('base64');
 socket.write(
  'HTTP/1.1 101 Switching Protocols\r\n'
  +'Upgrade: websocket\r\n'
  +'Connection: Upgrade\r\n'
  +`Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
 );
 let isClosed=false;
 let buffer:Buffer=head&&head.length?Buffer.from(head):Buffer.alloc(0);
 let fragmentChunks:Buffer[]=[];
 let fragmentOpcode=0;
 let fragmentBytes=0;

 const finish=()=>{
  if(isClosed)return;
  isClosed=true;
  buffer=Buffer.alloc(0);
  fragmentChunks=[];
  fragmentOpcode=0;
  fragmentBytes=0;
  handlers.onClose?.();
 };

 const sendRaw=(opcode:number,payload:Buffer)=>{
  if(isClosed||socket.destroyed)return;
  try{socket.write(encodeFrame(opcode,payload));}catch{finish();try{socket.destroy();}catch{}}
 };

 const conn:WsConnection={
  get closed(){return isClosed||socket.destroyed;},
  sendText(text:string){sendRaw(0x1,Buffer.from(text,'utf8'));},
  sendJson(value:unknown){conn.sendText(JSON.stringify(value));},
  close(code=1000,reason=''){
   if(isClosed)return;
   sendRaw(0x8,closePayload(code,reason));
   finish();
   try{socket.end();}catch{}
  },
 };

 const failProtocol=(code:number,reason:string)=>{
  if(!isClosed){
   sendRaw(0x8,closePayload(code,reason));
   finish();
   try{socket.destroy();}catch{}
  }
 };

 const parseFrames=()=>{
  while(!isClosed&&buffer.length>=2){
   const b0=buffer[0],b1=buffer[1];
   const fin=(b0&0x80)!==0;
   const rsv=b0&0x70;
   const opcode=b0&0x0f;
   const masked=(b1&0x80)!==0;
   if(rsv!==0)return failProtocol(1002,'Reserved bits set');
   if(!masked)return failProtocol(1002,'Client frames must be masked');
   let payloadLen=b1&0x7f;
   let offset=2;
   if(payloadLen===126){
    if(buffer.length<4)return;
    payloadLen=buffer.readUInt16BE(2);
    offset=4;
   }else if(payloadLen===127){
    if(buffer.length<10)return;
    const big=buffer.readBigUInt64BE(2);
    if(big>BigInt(MAX_FRAME_BYTES))return failProtocol(1009,'Frame too large');
    payloadLen=Number(big);
    offset=10;
   }
   if(payloadLen>MAX_FRAME_BYTES)return failProtocol(1009,'Frame too large');
   const frameLen=offset+4+payloadLen;
   if(buffer.length<frameLen)return;
   const mask=buffer.subarray(offset,offset+4);
   const raw=buffer.subarray(offset+4,frameLen);
   const payload=Buffer.allocUnsafe(payloadLen);
   for(let i=0;i<payloadLen;i++)payload[i]=raw[i]^mask[i&3];
   buffer=buffer.subarray(frameLen);

   if(opcode===0x8){
    if(!isClosed){
     sendRaw(0x8,payload.length>=2?payload.subarray(0,2):Buffer.alloc(0));
     finish();
     try{socket.end();}catch{}
    }
    return;
   }
   if(opcode===0x9){
    if(!fin||payload.length>125)return failProtocol(1002,'Invalid ping');
    sendRaw(0xA,payload);
    continue;
   }
   if(opcode===0xA){
    continue;
   }
   if(opcode===0x1){
    if(fragmentOpcode!==0)return failProtocol(1002,'Unexpected text frame');
    if(fin){
     const text=payload.toString('utf8');
     Promise.resolve(handlers.onMessage(text,conn)).catch(()=>{});
    }else{
     fragmentOpcode=0x1;
     fragmentChunks=[payload];
     fragmentBytes=payload.length;
    }
    continue;
   }
   if(opcode===0x0){
    if(fragmentOpcode!==0x1)return failProtocol(1002,'Unexpected continuation frame');
    fragmentBytes+=payload.length;
    if(fragmentBytes>MAX_FRAME_BYTES)return failProtocol(1009,'Message too large');
    fragmentChunks.push(payload);
    if(fin){
     const full=Buffer.concat(fragmentChunks);
     fragmentChunks=[];
     fragmentOpcode=0;
     fragmentBytes=0;
     const text=full.toString('utf8');
     Promise.resolve(handlers.onMessage(text,conn)).catch(()=>{});
    }
    continue;
   }
   return failProtocol(1003,'Unsupported frame opcode');
  }
 };

 socket.on('data',(chunk:Buffer)=>{
  if(isClosed)return;
  buffer=buffer.length?Buffer.concat([buffer,chunk]):Buffer.from(chunk);
  if(buffer.length>MAX_FRAME_BYTES*2){
   failProtocol(1009,'Buffer overflow');
   return;
  }
  parseFrames();
 });
 socket.on('end',finish);
 socket.on('close',finish);
 socket.on('error',finish);
 if(buffer.length)parseFrames();
 return conn;
}
