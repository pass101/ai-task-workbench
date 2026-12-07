// Explicit test-only child process fixture, not an AI implementation.
import { writeFile } from 'node:fs/promises';
const args=process.argv.slice(2);
if(args[0]==='login' && args[1]==='status'){process.exit(0);}
if(args[0]!=='exec')process.exit(5);
let prompt='';for await(const c of process.stdin)prompt+=c;
if(prompt.includes('FIXTURE_FAIL')){process.stderr.write('test-secret-must-not-surface');process.exit(4);}
if(prompt.includes('FIXTURE_WAIT')){setInterval(()=>{},10000);}
else{await writeFile(args[args.indexOf('--output-last-message')+1],'explicit child-process fixture response','utf8');}
