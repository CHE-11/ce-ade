import postgres from "postgres";
import { createHash } from "node:crypto";

let pool: ReturnType<typeof postgres> | undefined;
const headers = {
  "Cache-Control":"no-store",
  "Access-Control-Allow-Origin":"*",
  "Access-Control-Allow-Headers":"Authorization,Content-Type",
  "Access-Control-Allow-Methods":"POST,OPTIONS",
};
export function OPTIONS() { return new Response(null,{headers}); }
const reply = (data: unknown,status=200) => Response.json(data,{status,headers});
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export async function POST(req: Request) {
  const token = req.headers.get("authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) return reply(null,401);
  if (!process.env.DATABASE_URL) return reply(null,503);
  const sql = pool ??= postgres(process.env.DATABASE_URL,{max:5,onnotice:()=>{}});
  const digest = createHash("sha256").update(token).digest("hex");
  try {
    const input = await req.json().catch(()=>null);
    if (!input || typeof input !== "object") return reply(null,400);
    const {op,device,thread,id,body,status,revision,claim} = input;
    return await sql.begin(async tx => {
      const [user] = await tx`select * from sync_devices where digest=${digest} for share`;
      if (!user) return reply(null,401);
      const account = user.account;
      const me = user.device;
      if (op === "list") {
        const known=JSON.stringify(input.known ?? {});
        const threads = await tx`select device,thread,revision,
          case when (${known}::jsonb ->> (device || '/' || thread::text)) = revision::text then null else body end as body
          from sync_threads where account=${account}`;
        const commands = await tx`select id,status,device,thread from sync_commands where account=${account}
          order by (status='uncertain') desc, seq desc limit 100`;
        return reply({me,kind:user.kind,threads,commands});
      }
      if (typeof thread !== "string" || !uuid.test(thread) || typeof device !== "string") return reply(null,400);
      const valid = typeof body === "string" && body.length <= 2000000 && /^[A-Za-z0-9+/=]{40,}$/.test(body);
      if (op === "enqueue" && valid && typeof id === "string" && uuid.test(id)) {
        const [target] = await tx`select device from sync_devices where account=${account}
          and device=${device} and kind='desktop' and digest is not null for share`;
        if (!target) return reply(null,404);
        await tx`insert into sync_commands(account,device,thread,sender,id,body)
          values(${account},${device},${thread},${me},${id},${body}) on conflict do nothing`;
        const [row] = await tx`select status from sync_commands where account=${account} and id=${id}
          and device=${device} and thread=${thread} and sender=${me} and body=${body}`;
        return row ? reply(row,202) : reply(null,409);
      }
      if (user.kind !== "desktop" || device !== me) return reply(null,403);
      if (op === "publish" && valid && /^\d+$/.test(String(revision))) {
        const rows = await tx`insert into sync_threads(account,device,thread,body)
          values(${account},${me},${thread},${body})
          on conflict(account,device,thread) do update set body=excluded.body,revision=sync_threads.revision+1
          where sync_threads.revision=${revision} returning revision`;
        return rows.length ? reply(rows[0]) : reply(null,409);
      }
      if (op === "claim") {
        // Old claims without a lease may already have reached a provider.
        await tx`update sync_commands set status='uncertain' where account=${account}
          and device=${me} and thread=${thread} and
          ((status='claimed' and deadline is null) or (status='dispatching' and deadline <= now()))`;
        const [row] = await tx`update sync_commands set status='claimed',
          claim=gen_random_uuid(), deadline=now()+interval '60 seconds'
          where account=${account} and device=${me} and thread=${thread}
          and (status='queued' or (status='claimed' and deadline <= now()))
          and seq=(select min(seq) from sync_commands where account=${account}
            and device=${me} and thread=${thread} and status in ('queued','claimed','dispatching','uncertain'))
          returning id,body,claim`;
        return reply(row ?? null);
      }
      if (typeof id !== "string" || !uuid.test(id)) return reply(null,400);
      if (op === "resolve") {
        const rows=await tx`update sync_commands set status='reviewed' where account=${account}
          and device=${me} and thread=${thread} and id=${id} and status='uncertain' returning status`;
        return rows.length ? reply(rows[0]) : reply(null,409);
      }
      if (typeof claim !== "string" || !uuid.test(claim)) return reply(null,400);
      if (op === "dispatch") {
        const rows=await tx`update sync_commands set status='dispatching',deadline=now()+interval '60 seconds'
          where account=${account} and device=${me} and thread=${thread} and id=${id}
          and claim=${claim} and status='claimed' and deadline>now() returning status`;
        return rows.length ? reply(rows[0]) : reply(null,409);
      }
      if (op === "ack" && ["submitted","rejected","uncertain"].includes(status)) {
        const rows = await tx`update sync_commands set status=${status} where account=${account}
          and device=${me} and thread=${thread} and id=${id} and claim=${claim}
          and status in ('dispatching',${status}) returning status`;
        return rows.length ? reply(rows[0]) : reply(null,409);
      }
      return reply(null,400);
    });
  } catch { return reply(null,503); }
}
