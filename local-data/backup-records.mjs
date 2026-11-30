import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";

const fail=(code)=>Object.assign(new Error(),{code});
export function copyTextValue(value) {
  if(value==="\\N")return null;
  const input=Buffer.from(value,"utf8"),output=[];
  for(let i=0;i<input.length;i++) {
    if(input[i]!==92){output.push(input[i]);continue;}
    if(++i>=input.length)throw fail("INVALID_COPY_ESCAPE");
    const byte=input[i];
    if(byte>=48&&byte<=55){let number=byte-48;for(let j=1;j<3&&i+1<input.length&&input[i+1]>=48&&input[i+1]<=55;j++)number=number*8+input[++i]-48;output.push(number&255);continue;}
    if(byte===120&&i+1<input.length&&/[0-9a-f]/i.test(String.fromCharCode(input[i+1]))){let digits="";for(let j=0;j<2&&i+1<input.length&&/[0-9a-f]/i.test(String.fromCharCode(input[i+1]));j++)digits+=String.fromCharCode(input[++i]);output.push(Number.parseInt(digits,16));continue;}
    output.push(({98:8,102:12,110:10,114:13,116:9,118:11})[byte]??byte);
  }
  return Buffer.from(output).toString("utf8");
}
export async function verifiedBackup(directory,restoreBinary) {
  const manifestBytes=await readFile(join(directory,"manifest.json"));
  const expected=(await readFile(join(directory,"manifest.sha256"),"utf8")).trim().split(/\s+/)[0];
  if(createHash("sha256").update(manifestBytes).digest("hex")!==expected)throw fail("BASELINE_MANIFEST_CHANGED");
  const manifest=JSON.parse(manifestBytes);
  if(manifest.format!=="motoclub-business-backup-v1")throw fail("UNEXPECTED_BASELINE_FORMAT");
  const allowed=new Set(["business.dump","schema-and-integrity.json","auth-references.ndjson","source-ca.crt","archive-toc.txt"]);
  if(manifest.files.length!==5)throw fail("BASELINE_FILES_INVALID");
  for(const file of manifest.files){if(!allowed.has(file.name)||createHash("sha256").update(await readFile(join(directory,file.name))).digest("hex")!==file.sha256)throw fail("BASELINE_FILE_CHANGED");}
  const metadata=JSON.parse(await readFile(join(directory,"schema-and-integrity.json"),"utf8"));
  const refs=(await readFile(join(directory,"auth-references.ndjson"),"utf8")).trim().split(/\r?\n/).filter(Boolean).map((line)=>JSON.parse(line));
  const text=await new Promise((resolve,reject)=>{
    const child=spawn(restoreBinary,["--data-only","--no-owner","--no-privileges","--file=-",join(directory,"business.dump")],{windowsHide:true,stdio:["ignore","pipe","pipe"]});
    const chunks=[];let size=0;
    child.stdout.on("data",(chunk)=>{size+=chunk.length;if(size>128*1024*1024)child.kill();else chunks.push(chunk);});
    child.stderr.on("data",()=>{});child.on("error",()=>reject(fail("BASELINE_RESTORE_TOOL_UNAVAILABLE")));
    child.on("close",(code)=>code===0&&size<=128*1024*1024?resolve(Buffer.concat(chunks).toString("utf8")):reject(fail("BASELINE_DECODE_FAILED")));
  });
  const lines=text.split(/\r?\n/),blocks={};
  for(let i=0;i<lines.length;i++) {
    const match=/^COPY public\.(?:"([a-z_]+)"|([a-z_]+)) \((.+)\) FROM stdin;$/.exec(lines[i]);
    if(!match)continue;
    const name=match[1]||match[2];if(!manifest.tables[name]||blocks[name])throw fail("BASELINE_TABLE_INVALID");
    const columns=match[3].split(",").map((entry)=>entry.trim().replace(/^"|"$/g,""));
    const rows=[];let ended=false;
    while(++i<lines.length){if(lines[i]==="\\."){ended=true;break;}const values=lines[i].split("\t");if(values.length!==columns.length)throw fail("BASELINE_ROW_INVALID");rows.push(values.map(copyTextValue));}
    if(!ended||String(rows.length)!==manifest.tables[name].count)throw fail("BASELINE_COUNT_MISMATCH");
    blocks[name]={columns,rows};
  }
  if(Object.keys(blocks).length!==Object.keys(manifest.tables).length)throw fail("BASELINE_TABLE_MISSING");
  return {manifest,metadata,refs,blocks,manifestSha256:expected};
}
