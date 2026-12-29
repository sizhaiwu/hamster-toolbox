// Only serve synthetic release artifacts. The key, profiles and launch records
// stay outside this allowlist. Bind an ephemeral port on loopback only.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = process.argv[2];
const server = http.createServer((req,res)=>{
  const tag = fs.readFileSync(path.join(root,'tag'),'utf8').trim();
  const base = '/releases/download/v'+tag+'/';
  const name = req.url.slice(base.length);
  if (req.method === 'GET' && req.url === '/api/latest') {
    return res.end(JSON.stringify({tag_name:'v'+tag,draft:false,prerelease:false}));
  }
  if(req.method !== 'GET' || !req.url.startsWith(base) ||
     !/^hamster-toolbox-[\d.]+-windows-(?:(?:app|bundle|update)\.json(?:\.sig)?|x64-\d{8}-\d{6}-(?:setup\.exe|(?:app|update)\.zip))$/.test(name)) {
    res.writeHead(404);return res.end();
  }
  const file=path.join(root,'assets',name);
  if (!fs.existsSync(file)){res.writeHead(404);return res.end()}
  const size=fs.statSync(file).size;
  const start=Number(/^bytes=(\d+)-$/.exec(req.headers.range||'')?.[1]||0);
  if(start >= size){res.writeHead(416);return res.end()}
  const headers={'Content-Length':size-start};
  if(start)headers['Content-Range']='bytes '+start+'-'+(size-1)+'/'+size;
  fs.appendFileSync(path.join(root,'requests.log'),name+' '+start+'\n');
  res.writeHead(start?206:200,headers);
  const input=fs.createReadStream(file,{start});
  input.on('error',()=>res.destroy());
  res.on('close',()=>input.destroy());
  input.pipe(res);
});
server.listen(0,'127.0.0.1',()=>fs.writeFileSync(path.join(root,'port'),String(server.address().port)));
setTimeout(()=>server.close(),30*60*1000).unref();
