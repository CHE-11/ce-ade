import postgres from "postgres";
import { randomBytes, createHash } from "node:crypto";

const [account, device, kind] = process.argv.slice(2);
if (!process.env.DATABASE_URL || ![account,device].every(v => /^[\w-]{1,64}$/.test(v ?? "")) ||
    !["desktop","mobile","rotate","migrate","revoke"].includes(kind)) {
  throw Error("Set DATABASE_URL and supply account, device and desktop|mobile|rotate|migrate|revoke");
}
const sql = postgres(process.env.DATABASE_URL, { onnotice: () => {} });
try {
  await sql`create table if not exists sync_devices (
    account text, device text, kind text not null, digest text unique,
    primary key(account, device))`;
  await sql`create table if not exists sync_threads (
    account text, device text, thread uuid, body text not null, revision bigint default 1,
    primary key(account, device, thread), foreign key(account,device) references sync_devices)`;
  await sql`create table if not exists sync_commands (
    account text, device text, thread uuid, sender text, id uuid, body text not null,
    seq bigserial, status text not null default 'queued', primary key(account,id),
    foreign key(account,device,thread) references sync_threads)`;
  await sql`alter table sync_commands add column if not exists claim uuid,
    add column if not exists deadline timestamptz`;
  if (kind === "migrate") console.log("Schema ready");
  else if (kind === "revoke") {
    await sql.begin(async tx => {
      await tx`update sync_devices set digest=null where account=${account} and device=${device}`;
      await tx`update sync_commands set status='cancelled' where account=${account}
        and (sender=${device} or device=${device}) and status in ('queued','claimed')`;
    });
  } else {
    const token = randomBytes(32).toString("hex");
    const digest = createHash("sha256").update(token).digest("hex");
    if (kind === "rotate") {
      const rows = await sql`update sync_devices set digest=${digest}
        where account=${account} and device=${device} and digest is not null returning device`;
      if (!rows.length) throw Error("Unknown or revoked device");
    } else {
      await sql`insert into sync_devices values (${account},${device},${kind},${digest})`;
    }
    console.log(token);
  }
} finally { await sql.end(); }
