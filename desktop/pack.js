// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const { packager } = require('@electron/packager');
const { cp, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const root = resolve(__dirname,'..');
async function main() {
  const stage = await mkdtemp(join(tmpdir(),'fiveg-desktop-'));
  try {
    const pkg = JSON.parse(await readFile(join(root,'package.json'),'utf8'));
    const electronVersion = require('electron/package.json').version;
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const runNpm = (args, options) => execFileSync(npm,args,{stdio:'inherit',shell:process.platform==='win32',...options});
    runNpm(['run','web:build'],{cwd:root});
    const { readdir } = require('node:fs/promises');
    for (const file of await readdir(root)) if (file.endsWith('.js') || file.startsWith('api-') && file.endsWith('.json') || ['LICENSE','THIRD_PARTY_NOTICES.md'].includes(file)) await cp(join(root,file),join(stage,file));
    await cp(join(root,'web'),join(stage,'web'),{recursive:true,filter:source => !source.endsWith('.tsx') && !source.endsWith('.ts')});
    await cp(__dirname,join(stage,'desktop'),{recursive:true,filter:source => !source.split(/[\/]/).some(part => ['node_modules','out','.git'].includes(part))});
    const manifest = { name:'fiveg-classroom', productName:'5G Classroom', version:pkg.version, description:'5G Classroom teacher desktop', main:'desktop/main.js', license:pkg.license, dependencies:pkg.dependencies };
    await writeFile(join(stage,'package.json'),JSON.stringify(manifest,null,2));
    await cp(join(root,'package-lock.json'),join(stage,'package-lock.json'));
    runNpm(['ci','--omit=dev'],{cwd:stage});
    const output = await packager({ dir:stage, out:join(__dirname,'out'), name:'5G Classroom', executableName:'5GClassroom', platform:'win32', arch:process.env.FIVEG_WINDOWS_ARCH || 'x64', electronVersion, icon:join(__dirname,'icon.ico'), asar:{unpack:'**/watch-slideshow.ps1'}, overwrite:true, prune:false });
    process.stdout.write(output.join(String.fromCharCode(10)) + String.fromCharCode(10));
  } finally { await rm(stage,{recursive:true,force:true}); }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
