import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
for (const dir of ['.', 'lib', 'public', 'test', 'fixtures']) {
  for (const file of await readdir(dir)) if (/\.(?:mjs|js)$/.test(file)) {
    const result = spawnSync(process.execPath,['--check',join(dir,file)],{encoding:'utf8'});
    if (result.status) { process.stderr.write(result.stderr);process.exit(result.status); }
  }
}
console.log('PASS JavaScript syntax');
