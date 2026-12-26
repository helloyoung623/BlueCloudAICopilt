import { createHash } from 'node:crypto'
import pg from 'pg'

export function jobPool(env = process.env) {
  if (env.AGENT_JOBS !== '1' || !env.DATABASE_URL?.trim()) return null
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2, connectionTimeoutMillis: 5000, query_timeout: 10000 })
  pool.on('error', () => console.error('agent.jobs.connection_failed'))
  return pool
}

const fields = "id,state,files,attempts,created_at,updated_at,case when pending is not null then 'publish' when payload is not null then 'render' end as step"
const fenced = "id=$1 and lease=$2 and state='running' and available_at > clock_timestamp()"

export function jobStore(pool) {
  async function one(sql, args) {
    return (await pool.query(sql, args)).rows[0]
  }
  return {
    async enqueue(owner, key, payload) {
      const fingerprint = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
      const client = await pool.connect()
      let discard = false
      try {
        await client.query('begin')
        // Serialize per-account admission, including concurrent duplicates and quota checks.
        await client.query('select pg_advisory_xact_lock(hashtextextended($1,0))', [owner])
        const { rows: [prior] } = await client.query(
          'select ' + fields + ',fingerprint from bluecloud_jobs.runs where owner_id=$1 and request_key=$2', [owner,key])
        if (prior) {
          const { fingerprint: stored, ...job } = prior
          await client.query('commit')
          return stored === fingerprint ? { job } : { status: 409 }
        }
        const { rows: [job] } = await client.query(
          `insert into bluecloud_jobs.runs(owner_id,request_key,fingerprint,payload)
           select $1,$2,$3,$4 where (select count(*) from bluecloud_jobs.runs
           where owner_id=$1 and (payload is not null or created_at > now()-interval '1 day')) < 20
           returning ` + fields, [owner,key,fingerprint,payload])
        await client.query('commit')
        return job ? { job } : { status: 429 }
      } catch (error) {
        await client.query('rollback').catch(() => { discard = true })
        throw error
      } finally {
        client.release(discard)
      }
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
        where owner_id=$1 and id=$2 and state='failed' returning ` + fields, [owner,id])
    },
    async claim() {
      // available_at doubles as the lease deadline while running. Crashes count as attempts.
      await pool.query(`update bluecloud_jobs.runs set state='failed',lease=null,updated_at=now()
        where state='running' and attempts=3 and available_at<=now()`)
      return one(`with candidate as (
        select id from bluecloud_jobs.runs where state in ('queued','running') and available_at<=now()
          and attempts<3 order by available_at,id for update skip locked limit 1
        )
        update bluecloud_jobs.runs r set state='running',attempts=attempts+1,lease=gen_random_uuid(),
          available_at=now()+interval '120 seconds',updated_at=now()
        from candidate where r.id=candidate.id returning r.*`)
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
      return pool.query(`delete from bluecloud_jobs.runs where state in ('failed','cancelled','succeeded')
        and updated_at < now()-interval '7 days'`)
    },
  }
}
