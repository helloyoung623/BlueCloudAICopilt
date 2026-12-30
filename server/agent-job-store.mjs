import { createHash } from 'node:crypto'
import pg from 'pg'

export function jobPool(env = process.env) {
  if (env.AGENT_JOBS !== '1' || !env.DATABASE_URL?.trim()) return null
  const ca = env.DATABASE_CA_CERT?.trim()
  // pg's URI parser can replace an explicit SSL object when the URI carries
  // SSL query parameters. Never let one bypass official CA verification.
  if (ca) {
    const url = new URL(env.DATABASE_URL)
    for (const name of url.searchParams.keys()) if (/^(ssl|uselibpqcompat)/i.test(name)) throw Error('DATABASE_URL must omit SSL parameters when DATABASE_CA_CERT is set')
  }
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, query_timeout: 10000,
    ...(ca ? { ssl: { ca, rejectUnauthorized: true } } : {}) })
  pool.on('error', () => console.error('agent.jobs.connection_failed'))
  return pool
}

const fields = "id,state,files,attempts,created_at,updated_at,case when pending is not null then 'publish' when payload->>'type'='public-research-v1' then payload->>'stage' when payload is not null then 'render' end as step"
const fenced = "id=$1 and lease=$2 and state='running' and available_at > clock_timestamp()"

export function jobStore(pool, { queueDispatch = false } = {}) {
  async function one(sql, args) {
    return (await pool.query(sql, args)).rows[0]
  }
  async function enqueueInTransaction(client,owner,key,payload,product=null) {
    const fingerprint=createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[owner])
    const {rows:[prior]}=await client.query('select '+fields+',fingerprint from bluecloud_jobs.runs where owner_id=$1 and request_key=$2',[owner,key])
    if(prior){
      const {fingerprint:stored,...job}=prior
      return stored===fingerprint?{job,...(product?{reused:true}:{})}:{status:409}
    }
    const {rows:[job]}=await client.query(
      `insert into bluecloud_jobs.runs(owner_id,request_key,fingerprint,payload${product?',product_context':''})
       select $1,$2,$3,$4${product?',$5':''} where (select count(*) from bluecloud_jobs.runs
       where owner_id=$1 and (payload is not null or created_at > now()-interval '1 day')) < 20
       returning `+fields,product?[owner,key,fingerprint,payload,product]:[owner,key,fingerprint,payload])
    return job?{job}:{status:429}
  }
  return {
    async enqueue(owner, key, payload, product = null) {
      const client = await pool.connect()
      let discard = false
      try {
        await client.query('begin')
        const result=await enqueueInTransaction(client,owner,key,payload,product)
        await client.query('commit')
        return result
      } catch (error) {
        await client.query('rollback').catch(() => { discard = true })
        throw error
      } finally {
        client.release(discard)
      }
    },
    // Internal scheduler uses its existing transaction so scope, queue row
    // and binding commit together. No other admission rules are changed.
    enqueueInTransaction,
    findResearchByKey(owner,key,conversationId) {
      return one("select id,state from bluecloud_jobs.runs where owner_id=$1 and request_key=$2 and product_context->>'conversationId'=$3 and product_context ? 'researchProgress'",[owner,key,String(conversationId)])
    },
    findProductByKey(owner,key,conversationId) {
      return one("select id,state,payload from bluecloud_jobs.runs where owner_id=$1 and request_key=$2 and product_context->>'conversationId'=$3",
        [owner,key,String(conversationId)])
    },
    async listProduct(owner, conversationId) {
      // Only actual, ready report rows owned by this account can be shown.
      // Deletion tombstones set ready=false. A stale job manifest never
      // resurrects a deleted artifact, including after browser refresh.
      const { rows } = await pool.query(`
        select r.id,r.request_key,r.state,r.created_at,r.updated_at,r.product_context->>'title' as title,
          r.product_context->'formats' as formats,
          r.product_context->'researchProgress' as research_progress,
          case when jsonb_typeof(r.files)='array' then jsonb_array_length(r.files) end as completed_count,
          (r.dispatch_sent_at is not null and r.dispatch_sent_at > clock_timestamp()-interval '1 day') as notified,
          coalesce((select jsonb_agg(jsonb_build_object('file_id',f.file_id,'name',f.name,'format',f.format,'size_bytes',f.size_bytes)
            order by f.created_at,f.file_id)
            from public.bluecloud_generated_reports f
            where f.owner_id=r.owner_id and f.ready=true and r.files ? f.file_id::text), '[]'::jsonb) as files
        from bluecloud_jobs.runs r where r.owner_id=$1 and r.product_context->>'conversationId'=$2
        order by r.created_at,r.id`,[owner,String(conversationId)])
      return rows.filter(row => row.state !== 'succeeded' || row.files.length).map(({completed_count, ...row}) => {
        // The worker processes formats sequentially using the durable manifest length.
        // No deleted IDs or names leave the existing owner/conversation boundary.
        const formats = row.formats
        const known = Array.isArray(formats) && formats.every(f => ['docx','pdf','md'].includes(f))
          && new Set(formats).size === formats.length && Number.isInteger(completed_count)
          && completed_count >= 0 && completed_count <= formats.length
          && (row.state !== 'succeeded' || completed_count === formats.length)
        if (!row.research_progress) delete row.research_progress
        return { ...row, ...(known ? { completed_formats: formats.slice(0,completed_count) } : {}) }
      })
    },
    get(owner,id) {
      return one('select ' + fields + ' from bluecloud_jobs.runs where owner_id=$1 and id=$2', [owner,id])
    },
    cancel(owner,id) {
      // Once publication is committed the upload can already be visible, even after a crash.
      return one(`update bluecloud_jobs.runs set state='cancelled',payload=null,lease=null,updated_at=now()
        where owner_id=$1 and id=$2 and pending is null and state in ('queued','running','failed','cancelled')
        returning ` + fields, [owner,id])
    },
    retry(owner,id) {
      return one(`update bluecloud_jobs.runs set state='queued',attempts=0,available_at=now(),updated_at=now()
        ${queueDispatch ? ',dispatch_id=gen_random_uuid(),dispatch_sent_at=null' : ''}
        where owner_id=$1 and id=$2 and state='failed' and to_jsonb(runs)->'product_context'->>'scheduledRunId' is null returning ` + fields, [owner,id])
    },
    async cancelScheduledPending(job) {
      return one(`update bluecloud_jobs.runs set state='cancelled',payload=null,pending=null,lease=null,updated_at=now()
        where `+fenced+` and product_context->>'scheduledRunId' is not null
        and pending->>'id'=$3 and not bluecloud_scheduler.can_render_report_job(id)
        and not exists(select 1 from public.bluecloud_generated_reports f where f.owner_id=runs.owner_id and f.ready
          and f.file_id::text=runs.pending->>'id') returning id`,[job.id,job.lease,job.pending.id])
    },
    async canRenderScheduled(job) {
      return (await one('select bluecloud_scheduler.can_render_report_job($1) as ok',[job.id]))?.ok===true
    },
    // Scheduler-only: recover accepted delivery that has stalled without
    // progress, or a committed admission that never got its first queue ack.
    // Do not wake terminal work or jobs with an active database lease.
    async pendingResearchDispatch(limit=2) {
      const bounded=Math.max(1,Math.min(2,Number.isInteger(limit)?limit:2))
      const {rows}=await pool.query(`select id,owner_id,state from bluecloud_jobs.runs
        where state in ('queued','running') and available_at<=clock_timestamp()
          and product_context ? 'researchProgress'
          and (dispatch_sent_at is null or
            greatest(dispatch_sent_at,updated_at)<=clock_timestamp()-interval '15 minutes')
        order by coalesce(dispatch_sent_at,created_at),id limit $1`,[bounded])
      return rows
    },
    async dispatch(owner,id) {
      // An accepted message has a finite 24-hour TTL. A new explicit wake
      // after that period may safely create another notification generation.
      const rotated = await one(`update bluecloud_jobs.runs set dispatch_id=gen_random_uuid(),dispatch_sent_at=null
        where owner_id=$1 and id=$2 and state in ('queued','running')
          and ((coalesce(product_context ? 'researchProgress',false)=false and dispatch_sent_at<=clock_timestamp()-interval '1 day') or
            (product_context ? 'researchProgress' and dispatch_sent_at is not null and available_at<=clock_timestamp() and
             greatest(dispatch_sent_at,updated_at)<=clock_timestamp()-interval '15 minutes'))
        returning id,dispatch_id,dispatch_sent_at`, [owner,id])
      return rotated ?? one(`select id,dispatch_id,dispatch_sent_at from bluecloud_jobs.runs
        where owner_id=$1 and id=$2 and state in ('queued','running')`, [owner,id])
    },
    markDispatched(owner,id,dispatchId) {
      return one(`update bluecloud_jobs.runs set dispatch_sent_at=coalesce(dispatch_sent_at,clock_timestamp())
        where owner_id=$1 and id=$2 and dispatch_id=$3 returning id`, [owner,id,dispatchId])
    },
    deliveryState(id) {
      // Private consumer only; no raw payload or owner escapes.
      return one(`select state, greatest(0,ceil(extract(epoch from (available_at-clock_timestamp()))))::int as wait_seconds
        from bluecloud_jobs.runs where id=$1`,[id])
    },
    async claim(id = null) {
      // available_at doubles as the lease deadline while running. Crashes count as attempts.
      await pool.query(`update bluecloud_jobs.runs set state='failed',lease=null,updated_at=now()
        where state='running' and attempts=3 and available_at<=now() and ($1::uuid is null or id=$1)`, [id])
      return one(`with candidate as (
        select id from bluecloud_jobs.runs where state in ('queued','running') and available_at<=now()
          and attempts<3 and ($1::uuid is null or id=$1) order by available_at,id for update skip locked limit 1
        )
        update bluecloud_jobs.runs r set state='running',attempts=attempts+1,lease=gen_random_uuid(),
          available_at=now()+interval '120 seconds',updated_at=now()
        from candidate where r.id=candidate.id returning r.*`, [id])
    },
    researchCheckpoint(job,next) {
      return one(`update bluecloud_jobs.runs set payload=$3,product_context=jsonb_set(product_context,'{researchProgress}',$4::jsonb),
        state='queued',lease=null,attempts=0,available_at=now(),updated_at=now() where ` + fenced +
        " and payload->>'type'='public-research-v1' returning id", [job.id,job.lease,next.payload,next.progress])
    },
    checkpoint(job,file) {
      return one(`update bluecloud_jobs.runs set pending=$3,state='queued',lease=null,attempts=0,
        available_at=now(),updated_at=now() where ` + fenced + ' returning id', [job.id,job.lease,file])
    },
    published(job) {
      const last = job.files.length + 1 === job.payload.formats.length
      return one(`update bluecloud_jobs.runs set files=files || jsonb_build_array(pending->'id'),
        pending=null,payload=case when $3 then null else payload end,
        state=case when $3 then 'succeeded' else 'queued' end,lease=null,attempts=0,
        available_at=now(),updated_at=now() where ` + fenced + ' returning id', [job.id,job.lease,last])
    },
    fail(job) {
      return one(`update bluecloud_jobs.runs set state=case when attempts>=3 then 'failed' else 'queued' end,
        lease=null,available_at=now()+attempts*interval '15 seconds',updated_at=now()
        where ` + fenced + ' returning id', [job.id,job.lease])
    },
    purge() {
      return pool.query(`delete from bluecloud_jobs.runs r where state in ('failed','cancelled','succeeded')
        and updated_at < now()-interval '7 days'
        and (state <> 'succeeded' or to_jsonb(r)->'product_context' is null or to_jsonb(r)->'product_context' = 'null'::jsonb
          or not exists (select 1 from public.bluecloud_generated_reports f
            where f.owner_id=r.owner_id and f.ready=true and r.files ? f.file_id::text))`)
    },
  }
}
