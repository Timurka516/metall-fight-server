'use strict';
// Minimal room relay and static host. Game simulation remains on player 1.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ROOT = path.join(__dirname, 'metall-fight-web');
const rooms = new Map();
const joinAttempts = new Map();
const port = Number(process.env.PORT || 8080);
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.mp3':'audio/mpeg','.wav':'audio/wav','.woff2':'font/woff2'};
const token = () => crypto.randomBytes(24).toString('base64url');
function json(res, code, data) {res.writeHead(code, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
function send(player, type, data) {if(player?.stream && !player.stream.destroyed)player.stream.write(`data: ${JSON.stringify({type,...data})}\n\n`);}
function broadcast(room,type,data={}) {for(const p of room.players)send(p,type,data);}
function closePlayer(room, index) {const p=room.players[index];if(!p)return;clearTimeout(p.disconnectTimer);p.stream?.end();room.players[index]=null;broadcast(room,'opponent-left');if(index===0){for(const other of room.players)other?.stream?.end();rooms.delete(room.code);}}
function body(req) {return new Promise((resolve,reject)=>{let data='',size=0;req.on('data',chunk=>{size+=chunk.length;if(size>131072){reject(Error('large'));req.destroy();}else data+=chunk});req.on('end',()=>{try{resolve(JSON.parse(data||'{}'))}catch{reject(Error('json'))}});req.on('error',reject);});}
const server=http.createServer(async(req,res)=>{
 try{
  const origin=req.headers.origin;
  if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Headers','Content-Type');res.setHeader('Access-Control-Allow-Methods','GET,POST,OPTIONS');}
  if(req.method==='OPTIONS'){res.writeHead(204);return res.end()}
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/api/health'&&req.method==='GET')return json(res,200,{ok:true});
  if(url.pathname==='/api/rooms'&&req.method==='POST'){
   if(rooms.size>=200)return json(res,503,{error:'Сервер заполнен'});
   let code;do{code=String(crypto.randomInt(1000,10000))}while(rooms.has(code));
   const host={token:token(),stream:null}, room={code,players:[host,null],updated:Date.now(),started:false};rooms.set(code,room);return json(res,201,{code,token:host.token,side:0});
  }
  const match=url.pathname.match(/^\/api\/rooms\/(\d{4})\/(join|events|message|leave)$/);
  if(match){const action=match[2];
   if(action==='join'&&req.method==='POST'){
    // Limit guesses, including attempts against rooms that do not exist.
    const address=req.socket.remoteAddress||'unknown',now=Date.now();
    let attempts=joinAttempts.get(address);
    if(!attempts||now-attempts.start>=60000)attempts={start:now,count:0};
    attempts.count++;joinAttempts.set(address,attempts);
    if(attempts.count>40)return json(res,429,{error:'Слишком много попыток. Попробуй через минуту'});
   }
   const room=rooms.get(match[1]);if(!room)return json(res,404,{error:'Комната не найдена'});room.updated=Date.now();
   if(action==='join'&&req.method==='POST'){if(room.players[1]||room.started)return json(res,409,{error:'Комната занята или бой уже начался'});const guest={token:token(),stream:null};room.players[1]=guest;return json(res,201,{code:room.code,token:guest.token,side:1});}
   if(action==='events'&&req.method==='GET'){const index=room.players.findIndex(p=>p&&p.token===url.searchParams.get('token'));if(index<0)return json(res,403,{error:'Нет доступа'});const p=room.players[index];clearTimeout(p.disconnectTimer);if(p.stream)p.stream.end();res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});res.write(': connected\n\n');p.stream=res;send(p,'connected',{side:index,opponent:!!room.players[1-index]});if(room.players[1-index]?.stream)send(room.players[1-index],'opponent-joined');req.on('close',()=>{if(p.stream!==res)return;p.stream=null;p.disconnectTimer=setTimeout(()=>closePlayer(room,index),7000)});return;}
   if(req.method==='POST'){const data=await body(req);const index=room.players.findIndex(p=>p&&p.token===data.token);if(index<0)return json(res,403,{error:'Нет доступа'});if(action==='leave'){closePlayer(room,index);return json(res,200,{ok:true})}
    if(action==='message'){const {type,payload}=data;const allowed=index===0?['selection','start','snapshot','rematch','sound']:['selection','input','rematch-request'];if(!allowed.includes(type))return json(res,400,{error:'Недопустимое сообщение'});if(type==='start'){if(!room.players[1])return json(res,409,{error:'Ожидание соперника'});room.started=true}send(room.players[1-index],type,{payload});return json(res,200,{ok:true});}
   }
   return json(res,405,{error:'Недопустимый запрос'});
  }
  if(url.pathname.startsWith('/api/'))return json(res,404,{error:'Не найдено'});
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end()}
  const requestPath=decodeURIComponent(url.pathname==='/'?'/index.html':'/'+url.pathname.replace(/^\/+/,''));
  const target=path.resolve(ROOT,'.'+requestPath);if(target!==ROOT&&!target.startsWith(ROOT+path.sep)){res.writeHead(403);return res.end()}
  const file=fs.statSync(target,{throwIfNoEntry:false});if(!file?.isFile()){res.writeHead(404);return res.end('Not found')}
  res.writeHead(200,{'Content-Type':mime[path.extname(target).toLowerCase()]||'application/octet-stream','Content-Length':file.size,'X-Content-Type-Options':'nosniff'});if(req.method==='HEAD')return res.end();fs.createReadStream(target).pipe(res);
 }catch(error){if(!res.headersSent)json(res,400,{error:'Ошибка запроса'});else res.end();}
});
setInterval(()=>{const now=Date.now();for(const [address,attempts] of joinAttempts)if(now-attempts.start>=60000)joinAttempts.delete(address);for(const room of rooms.values()){for(const player of room.players)if(player?.stream)player.stream.write(': ping\n\n');if(now-room.updated>30*60*1000){for(const p of room.players)p?.stream?.end();rooms.delete(room.code)}}},15000).unref();
server.listen(port,'0.0.0.0',()=>console.log(`Metall Fight: http://localhost:${port}`));

