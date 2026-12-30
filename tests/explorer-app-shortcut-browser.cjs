// Windows only. node tests/explorer-app-shortcut-browser.cjs <toolbox.exe> chrome
// Launch only our disposable GUI-subsystem probe, never a user's desktop link.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {runPaneTest,navigate,entry}=require('./explorer-panes-browser.cjs');
runPaneTest(async(page,root)=>{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const dir=path.join(root,'Desktop & Test'),cwd=path.join(root,'Working folder');
  await fs.mkdir(dir);await fs.mkdir(cwd);
  const source=path.join(root,'probe.go'),probe=path.join(root,'Probe app.exe');
  await fs.writeFile(source,`package main
import ("os";"strings")
func main(){ os.WriteFile("started.txt",[]byte(strings.Join(os.Args[1:],"|")),0600) }
`);
  execFileSync('go',['build','-ldflags','-H windowsgui','-o',probe,source],{windowsHide:true});
  const script=String.raw`
    $ErrorActionPreference='Stop'
    $shell=New-Object -ComObject WScript.Shell
    $app=$shell.CreateShortcut((Join-Path $env:LINKS 'App.lnk'))
    $app.TargetPath=$env:PROBE
    $app.IconLocation="$env:windir\System32\shell32.dll,3"
    $app.Arguments='"A & B" test'
    $app.WorkingDirectory=$env:WORKING
    $app.Save()
    $dir=$shell.CreateShortcut((Join-Path $env:LINKS 'Folder.lnk'))
    $dir.TargetPath=$env:WORKING
    $dir.Save()
  `;
  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,env:{...process.env,PROBE:probe,WORKING:cwd,LINKS:dir}});
  await fs.writeFile(path.join(dir,'Broken.lnk'),'invalid');
  await navigate(page,dir,'App.lnk');
  const app=entry(page,'App.lnk'),marker=path.join(cwd,'started.txt');
  await app.locator('.entry-icon svg image[href^="data:image/png;base64,"]').waitFor();
  await app.click();
  await page.waitForTimeout(400);
  await assert.rejects(fs.stat(marker),{code:'ENOENT'});
  await app.click({button:'right'});
  await page.locator('#contextMenu').getByText('查看链接目标',{exact:true}).click();
  await page.waitForFunction(probe=>document.querySelector('#notice').textContent.includes(probe),probe);
  await assert.rejects(fs.stat(marker),{code:'ENOENT'});
  await app.dblclick();
  for(let i=0;i<80&&!await fs.stat(marker).catch(()=>null);i++)await page.waitForTimeout(100);
  assert.equal(await fs.readFile(marker,'utf8'),'A & B|test');
  assert.equal(await page.inputValue('#location'),dir);
  await entry(page,'Broken.lnk').dblclick();
  await page.locator('#notice.error').waitFor();
  await entry(page,'Folder.lnk').dblclick();
  await entry(page,'started.txt').waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS Windows icon, selection, inspect, double click, arguments, working directory, invalid link, folder navigation');
}).catch(e=>{console.error(e);process.exitCode=1});
