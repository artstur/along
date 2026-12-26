import { mkdir, rm, copyFile, readFile, writeFile } from 'node:fs/promises';
const files=['index.html','style.css','app.mjs','health.mjs','workspace.mjs','goal-agent-core.mjs','adaptive-ui.mjs','agent-client.mjs','chat-image.mjs','event-envelope.mjs','event-workspace.mjs','execution-continuity.mjs','task-results.mjs','task-result-view.mjs','data-sources.mjs','user-profile.mjs','voice-input.mjs','recommendations.mjs','contextual-planning.mjs','app-icon.png','manifest.webmanifest','sw.js'];
await rm('dist',{recursive:true,force:true});
await mkdir('dist',{recursive:true});
await rm('ios/AlongHealth/Web',{recursive:true,force:true});
await mkdir('ios/AlongHealth/Web',{recursive:true});
for(const file of files){await copyFile(`web/${file}`,`dist/${file}`);await copyFile(`web/${file}`,`ios/AlongHealth/Web/${file}`);}
for(const dir of ['dist','ios/AlongHealth/Web']) await copyFile('LICENSE',`${dir}/LICENSE`);
try { const config=JSON.parse(await readFile('.openai/hosting.json','utf8')); config.static={directory:'dist'}; await writeFile('.openai/hosting.json',JSON.stringify(config,null,2)+'\n'); } catch {}
console.log(`Built ${files.length} web files and LICENSE → dist/ and ios/AlongHealth/Web/`);
