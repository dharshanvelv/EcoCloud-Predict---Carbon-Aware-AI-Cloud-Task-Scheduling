import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import 'dotenv/config';
const postgres = (process.env.DATABASE_URL || '').startsWith('postgres');
const schema = fs.readFileSync('prisma/schema.prisma','utf8').replace('provider = "sqlite"', 'provider = "'+(postgres?'postgresql':'sqlite')+'"');
fs.writeFileSync('prisma/generated.prisma',schema);
if (!postgres && !process.env.DATABASE_URL) { const f='prisma/dev.db'; if (!fs.existsSync(f)) fs.closeSync(fs.openSync(f,'w')); }
const cli = 'node_modules/prisma/build/index.js';
const env = {...process.env, DATABASE_URL:process.env.DATABASE_URL || 'file:./dev.db'};
for(const args of [['generate'],['db','push','--skip-generate']]) execFileSync(process.execPath,[cli,...args,'--schema','prisma/generated.prisma'],{stdio:'inherit',env});
