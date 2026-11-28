import { build, version as esbuildVersion } from './dependency-cache/node_modules/esbuild/lib/main.js';
import { readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
const root = process.cwd();
const sha = x => createHash('sha256').update(x).digest('hex');
const baseCommit = '03a1d46b8c003a4c72168b0637cd827835d58b13';
const patchHead = '42d14deace8ecc54160d5978204f6c8ab36f0a38';
for (const flavor of ['base', 'candidate']) {
  const config = readFileSync(`inputs/${flavor}-config.ts`, 'utf8');
  const out = resolve('artifacts', flavor);
  mkdirSync(`${out}/dist`, { recursive: true });
  const result = await build({
    absWorkingDir: resolve('source'), entryPoints: ['src/index.ts'], outfile: `${out}/dist/index.js`,
    bundle: true, format: 'esm', target: 'node20', platform: 'node', mainFields: ['module','main'], minifyWhitespace: true,
    sourcemap: false, splitting: false, metafile: true, external: ['jimp', 'mysql2', 'zod'],
    alias: { '@earendil-works/pi-coding-agent': resolve('source/src/agent/pi-host-stub.ts'), 'acp-kernel': resolve('source/kernel/dist/index.js'), 'acp-kernel/wire': resolve('source/kernel/dist/wire/index.js'), 'acp-kernel/persist': resolve('source/kernel/dist/persist/index.js'), 'acp-kernel/panel': resolve('source/kernel/dist/panel/index.js'), 'billion-context-pi-subagents': resolve('source/pi-subagents') },
    banner: { js: "import { createRequire as __biliCreateRequire } from 'node:module';\nconst require = __biliCreateRequire(import.meta.url);" },
    plugins: [{ name: 'fixed-config-input', setup(b) {
      b.onLoad({filter: /[/\\]src[/\\]config\.ts$/}, args => ({ contents: config, loader: 'ts', resolveDir: resolve('source/src') }));
    }}],
  });
  const buildLabel = flavor === 'base' ? `${baseCommit.slice(0,12)}-control` : `${baseCommit.slice(0,12)}-pr6463-${patchHead.slice(0,12)}`;
  writeFileSync(`${out}/dist/build-info.json`, JSON.stringify({ commit: buildLabel }, null, 2)+'\n');
  writeFileSync(`${out}/package.json`, JSON.stringify({name:'billion-context',version:'0.1.213',type:'module',bin:{bili:'./dist/index.js'}},null,2)+'\n');
  cpSync('source/LICENSE', `${out}/LICENSE`);
  writeFileSync(`${out}/metafile.json`, JSON.stringify(result.metafile));
  writeFileSync(`${out}/manifest.json`, JSON.stringify({baseCommit,patchHead,flavor,buildLabel,node:process.version,esbuild:esbuildVersion,configSha256:sha(config),entrySha256:sha(readFileSync(`${out}/dist/index.js`)),build:'node build-remote.mjs; standalone CLI only; cached kernel/pi-subagents dist reused unchanged; no install',runtimeExternals:['jimp (optional image path)','mysql2 (optional SQL storage)','zod (unused in this test)']},null,2)+'\n');
  console.log(JSON.stringify({flavor,buildLabel,entrySha256:sha(readFileSync(`${out}/dist/index.js`)),bytes:readFileSync(`${out}/dist/index.js`).length}));
}
