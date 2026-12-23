// The host selects every path before exposing tools. The provider can only
// address the resulting in-memory manifest, never ask the host to open a path.
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { logical, projectFileSession } from "./paseo-file-tools.mjs";
import { isolatedThreadEvidence } from "./paseo-profile-guard.mjs";

function requireSafe(condition) {
  if (!condition) throw Error("Paseo snapshot unavailable");
}

function inspect(path, directory) {
  const stat = lstatSync(path,{bigint:true});
  requireSafe(!stat.isSymbolicLink() && realpathSync.native(path) === path && stat.ino !== 0n);
  requireSafe(directory ? stat.isDirectory() : stat.isFile() && stat.nlink === 1n);
  return stat;
}

function same(a,b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs;
}

function unchanged(a,b) {
  return same(a,b) && a.size === b.size && a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs && b.nlink === 1n;
}

// Read through one descriptor and recheck its identity before exposing text.
// This does not authorize write-by-path or replace native atomic edit checks.
function snapshot(base,path,guards) {
  requireSafe(logical(path));
  const parts = path.split("/");
  const file = parts.pop();
  let parent = base;
  for (const part of parts) {
    parent = join(parent,part);
    const directory = parent;
    const id = inspect(directory,true);
    guards.push(()=>same(id,inspect(directory,true)));
  }
  const target = join(parent,file);
  const id = inspect(target,false);
  requireSafe(id.size <= 65536n);
  const fd = openSync(target,"r");
  try {
    requireSafe(unchanged(id,fstatSync(fd,{bigint:true})));
    const bytes = Buffer.alloc(Number(id.size));
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd,bytes,offset,bytes.length-offset,offset);
      requireSafe(n > 0);
      offset += n;
    }
    requireSafe(unchanged(id,fstatSync(fd,{bigint:true})) && !bytes.includes(0));
    guards.push(()=>unchanged(id,inspect(target,false)));
    return new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes);
  } finally {
    closeSync(fd);
  }
}

// Each policy change must abort the old signal, even when the new mode is
// later switched back. Only the trusted host may supply roots and grants.
export function snapshotSession(start,cwd,{roots,signal,active}) {
  const guards = [];
  const bases = [];
  let remaining = 128;
  const current = ()=>!signal.aborted && active() === true && guards.every(check=>check());
  try {
    requireSafe(Object.values(isolatedThreadEvidence(start,cwd)).every(Boolean));
    requireSafe(signal instanceof AbortSignal && current() && roots.length > 0);
    const manifest = roots.map(({base,label,access,entries})=>{
      requireSafe(isAbsolute(base) && resolve(base) === base && ["read","edit"].includes(access));
      const id = inspect(base,true);
      const key = base.toUpperCase() + sep;
      requireSafe(!bases.some(other=>key.startsWith(other) || other.startsWith(key)));
      bases.push(key);
      guards.push(()=>same(id,inspect(base,true)));
      return {label,access,entries:entries.map(({path,approval})=>{
        requireSafe(--remaining >= 0 && (!approval || access === "edit"));
        if (approval?.tool === "create_approved_file") return {path,approval};
        return {path,text:snapshot(base,path,guards),approval};
      })};
    });
    requireSafe(current());
    return projectFileSession(start,cwd,{roots:manifest,active:current});
  } catch {
    throw Error("Paseo snapshot unavailable");
  }
}
