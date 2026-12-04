const fs=require('node:fs'),path=require('node:path'),esbuild=require('esbuild');
(async()=>{
 const root=path.resolve(__dirname,'..');await esbuild.build({absWorkingDir:root,entryPoints:['scripts/server-terminal.js'],outfile:'web/server-terminal.js',bundle:true,minify:true,format:'iife',target:'es2020',plugins:[{name:'terminal-csp-nonce',setup(build){build.onLoad({filter:/[\\/]@xterm[\\/]xterm[\\/]lib[\\/]xterm\.mjs$/},async args=>{
  let count=0;const source=fs.readFileSync(args.path,'utf8').replace(/([\w.]+\.createElement\(["']style["']\))/g,expression=>{count++;return '__hamsterTerminalStyle('+expression+')'});
  if(count<2)throw Error('Check xterm dynamic style creation before updating the terminal dependency.');
  return {contents:'function __hamsterTerminalStyle(element){element.nonce=document.querySelector(\'meta[name="server-editor-nonce"]\')?.content||\'\';return element}\n'+source,loader:'js'};
 })}}]});
 fs.copyFileSync(path.join(root,'node_modules/@xterm/xterm/css/xterm.css'),path.join(root,'web/server-terminal.css'));
 const sections=['Offline SSH terminal frontend licenses\n'];
 for(const name of ['@xterm/xterm','@xterm/addon-fit','@xterm/addon-search']){const dir=path.join(root,'node_modules',name),info=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8')),license=fs.readdirSync(dir).find(n=>/^license/i.test(n));if(!license)throw Error('Missing license: '+name);sections.push(name+' '+info.version+'\n'+fs.readFileSync(path.join(dir,license),'utf8'))}
 fs.writeFileSync(path.join(root,'release/TERMINAL-LICENSES.txt'),sections.join('\n'));
 console.log('Built offline terminal and dependency notices.');
})().catch(e=>{console.error(e);process.exitCode=1});
