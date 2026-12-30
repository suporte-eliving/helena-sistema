import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";

import {
  check,
  Conflict,
  connectionSchema,
  id,
  message,
  notification,
  response,
  termsSchema,
  validateReceipt,
  type Action,
  type Connection,
  type Receipt,
  type Terms,
} from "./contract";

type Row = {
  order_id: string;
  terms: Terms;
  contact_id: string;
  pipeline_id: string;
  lead_id: string;
  gateway_provider: string;
  external_charge_id: string;
  state: string;
  review: boolean;
  payment_id: string | null;
  entry_id: string | null;
  reversal_id: string | null;
  receipt: Receipt | null;
  delivery_id: string | null;
  action: Action | null;
  raw_body: string | null;
  lease_id: string | null;
  attempts: number;
};

async function transaction<T>(pool: Pool, fn: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await fn(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    if ((error as { code?: string })?.code === "23505")
      throw new Conflict("Referência já utilizada.");
    throw error;
  } finally {
    db.release();
  }
}

const key = (c: Connection, order: string) => [c.organization, c.reseller, id.parse(order)];
const where = "organization_id=$1 and reseller_id=$2 and order_id=$3";

async function history(db: PoolClient, k: string[], action: string, delivery: string | null) {
  await db.query(
    `insert into newlauncher_sales.history
    (organization_id,reseller_id,order_id,action,delivery_id) values ($1,$2,$3,$4,$5)`,
    [...k, action, delivery],
  );
}

export async function binding(db: Pool | PoolClient, c: Connection) {
  const found = await db.query(
    `select 1 from public.organizations o
    join public.crm_pipelines p on p.organization_id=o.id
    join public.contacts ct on ct.organization_id=o.id
    where o.id=$1 and p.id=$2 and ct.id=$3 and o.status='active' and not p.is_archived
      and not ct.is_anonymized and ct.is_merged_into is null and not ct.is_blocked
      and ct.blocked_at is null and coalesce(o.settings->'newlauncher_sync'->>'enabled','false') <> 'true'`,
    [c.organization, c.pipeline, c.contact],
  );
  check(found.rowCount === 1);
}

async function read(db: PoolClient, c: Connection, order: string) {
  const row = (
    await db.query<Row>(
      `select * from newlauncher_sales.orders where ${where} for update`,
      key(c, order),
    )
  ).rows[0];
  check(row && row.contact_id === c.contact && row.pipeline_id === c.pipeline);
  termsSchema.parse(row.terms);
  check(
    row.terms.company_id === c.organization &&
      row.terms.reseller_id === c.reseller &&
      row.terms.order_id === order,
  );
  return row;
}

function refs(row: Row) {
  check(row.entry_id && row.payment_id);
  return {
    transaction_id: id.parse(row.gateway_provider + ":" + row.external_charge_id),
    ledger_entry_id: row.entry_id,
  };
}

async function schedule(db: PoolClient, c: Connection, row: Row, event: Action) {
  const raw = JSON.stringify(
    message(
      row.terms,
      event,
      event === "payment.confirmed" || event === "payment.refunded" ? refs(row) : undefined,
    ),
  );
  const delivery = randomUUID();
  const k = key(c, row.order_id);
  await db.query(
    `update newlauncher_sales.orders set delivery_id=$4,action=$5,raw_body=$6,
    payment_id=$7,entry_id=$8,reversal_id=$9,lease_id=null,attempts=0,next_attempt=now(),
    updated_at=now(),last_error=null where ${where}`,
    [...k, delivery, event, raw, row.payment_id, row.entry_id, row.reversal_id],
  );
  await history(db, k, "enqueue:" + event, delivery);
}

// Entrada interna de um pedido aprovado pelo operador. Nunca recebe credenciais ou status financeiro.
export async function createOrder(pool: Pool, connection: Connection, input: unknown) {
  const c = connectionSchema.parse(connection);
  const { terms, lead, provider, charge } = z
    .strictObject({
      terms: termsSchema,
      lead: z.uuid(),
      provider: id,
      charge: id,
    })
    .parse(input);
  check(c.organization === terms.company_id && c.reseller === terms.reseller_id);
  id.parse(provider + ":" + charge);
  return transaction(pool, async (db) => {
    await binding(db, c);
    const leadRow = await db.query(
      `select 1 from public.crm_leads where organization_id=$1 and
      id=$2 and pipeline_id=$3 and contact_id=$4 and currency='BRL' and value_cents=$5 and status<>'lost' for share`,
      [c.organization, lead, c.pipeline, c.contact, terms.amount_cents],
    );
    check(leadRow.rowCount === 1);
    const added = await db.query(
      `insert into newlauncher_sales.orders
      (organization_id,reseller_id,order_id,pipeline_id,contact_id,lead_id,gateway_provider,external_charge_id,terms)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict (organization_id,reseller_id,order_id) do nothing`,
      [...key(c, terms.order_id), c.pipeline, c.contact, lead, provider, charge, terms],
    );
    const row = await read(db, c, terms.order_id);
    check(
      isDeepStrictEqual(row.terms, terms) &&
        row.lead_id === lead &&
        row.gateway_provider === provider &&
        row.external_charge_id === charge,
    );
    if (added.rowCount) await schedule(db, c, row, "order.created");
    return row.state;
  });
}

// Conciliação do recibo processado com a baixa, titular, funil e conta do mesmo estabelecimento.
// A aplicação não escreve no razão nem infere recebimento pelo estágio do CRM.
async function reconcile(db: PoolClient, c: Connection, row: Row, refund: boolean) {
  const record = (
    await db.query<{
      payment: string;
      entry: string;
      lead_currency: string;
      lead_amount: string;
    }>(
      `
    select r.id as payment,e.id as entry,l.currency as lead_currency,l.value_cents::text as lead_amount
    from public.payment_webhook_receipts r
    join public.financial_entries e on e.organization_id=r.organization_id and e.id=r.financial_entry_id
    join public.payment_webhook_endpoints g on g.organization_id=r.organization_id and g.id=r.endpoint_id
      and g.gateway_provider=r.gateway_provider and g.account_id=e.account_id
      and g.account_plan_id is not distinct from e.account_plan_id
    join public.financial_accounts a on a.organization_id=r.organization_id and a.id=e.account_id
    join public.crm_leads l on l.organization_id=r.organization_id and l.id=r.lead_id and l.contact_id=r.contact_id
    where r.organization_id=$1 and r.lead_id=$2 and r.contact_id=$3 and l.pipeline_id=$4
      and r.gateway_provider=$5 and r.external_charge_id=$6 and r.amount_cents=$7
      and r.processed_at<=now() and not r.lead_won_pending and r.currency='BRL'
      and e.amount_cents=r.amount_cents and e.currency=r.currency and e.direction='in'
      and e.paid_at<=now() and e.reverses_entry_id is null and e.origin='manual' and e.sale_id is null
      and a.currency=r.currency and (g.pipeline_id is null or g.pipeline_id=l.pipeline_id)
      and (($8 and e.status='paid') or
        (not $8 and e.status='paid' and g.is_active and a.is_active and l.status<>'lost'))
    for share of r,e,g,a,l`,
      [
        c.organization,
        row.lead_id,
        c.contact,
        c.pipeline,
        row.gateway_provider,
        row.external_charge_id,
        row.terms.amount_cents,
        refund,
      ],
    )
  ).rows[0];
  check(
    record &&
      // O lead pode mudar entre a criação, a conciliação e o envio. Um estorno
      // integral ainda deve ser aceito após a edição do valor comercial.
      (refund ||
        (record.lead_currency === "BRL" && record.lead_amount === String(row.terms.amount_cents))) &&
      (!row.entry_id || row.entry_id === record.entry) &&
      (!row.payment_id || row.payment_id === record.payment),
  );
  const reversals = await db.query<{ id: string; full: boolean }>(
    `
    select id,(amount_cents=$3 and direction='out' and status='paid' and paid_at<=now() and currency='BRL') as full
    from public.financial_entries where organization_id=$1 and reverses_entry_id=$2 for share`,
    [c.organization, record.entry, row.terms.amount_cents],
  );
  if (refund) {
    const reversal = reversals.rows[0];
    check(
      reversals.rowCount === 1 &&
        reversal?.full &&
        (!row.reversal_id || row.reversal_id === reversal.id),
    );
    row.reversal_id = reversal.id;
  } else check(reversals.rowCount === 0);
  row.payment_id = record.payment;
  row.entry_id = record.entry;
}

export async function queueDecision(
  pool: Pool,
  c: Connection,
  order: string,
  decision: "payment.confirmed" | "payment.refunded" | "order.cancelled",
) {
  return transaction(pool, async (db) => {
    await binding(db, c);
    const row = await read(db, c, order);
    check(!row.review && !row.action && !row.lease_id);
    if (decision === "order.cancelled") {
      check(["CREATED", "PENDING"].includes(row.state) && !row.payment_id);
      const payments = await db.query(
        `select 1 from public.payment_webhook_receipts
        where organization_id=$1 and gateway_provider=$2 and external_charge_id=$3`,
        [c.organization, row.gateway_provider, row.external_charge_id],
      );
      check(!payments.rowCount);
    } else {
      check(decision === "payment.confirmed" || decision === "payment.refunded");
      check(
        row.state === "PENDING" || (decision === "payment.refunded" && row.state === "DELIVERED"),
      );
      await reconcile(db, c, row, decision === "payment.refunded");
    }
    await schedule(db, c, row, decision);
  });
}

async function finish(
  db: PoolClient,
  k: string[],
  row: Row,
  state: string,
  receipt?: Receipt | null,
) {
  const saved = receipt ?? row.receipt;
  if (saved && row.receipt) check(isDeepStrictEqual(saved, row.receipt));
  await db.query(
    `update newlauncher_sales.orders set state=$4,receipt_id=$5,receipt=$6,
    lease_id=null,action=null,delivery_id=null,raw_body=null,last_error=null,updated_at=now() where ${where}`,
    [...k, state, saved?.receipt_id ?? null, saved ?? null],
  );
  await history(db, k, state, row.delivery_id);
}

export async function receive(pool: Pool, c: Connection, raw: string, delivery: string) {
  check(c.inbound);
  const note = notification(JSON.parse(raw));
  const k = key(c, note.terms.order_id);
  const digest = createHash("sha256").update(raw, "utf8").digest("hex");
  return transaction(pool, async (db) => {
    await binding(db, c);
    const row = await read(db, c, note.terms.order_id);
    check(isDeepStrictEqual(row.terms, note.terms));
    const receipt = validateReceipt(row.terms, refs(row), note.receipt);
    check(
      row.receipt
        ? isDeepStrictEqual(row.receipt, receipt)
        : row.state === "PENDING" && row.action === "payment.confirmed" && row.attempts > 0,
    );
    for (const [scope, external] of [
      ["delivery", id.parse(delivery)],
      ["event", note.event_id],
    ]) {
      const saved = await db.query(
        `insert into newlauncher_sales.inbox as i
        (organization_id,reseller_id,order_id,scope,external_id,digest) values ($1,$2,$3,$4,$5,$6)
        on conflict do nothing`,
        [...k, scope, external, digest],
      );
      if (!saved.rowCount) {
        const exists = await db.query(
          `select 1 from newlauncher_sales.inbox where ${where}
          and scope=$4 and external_id=$5 and digest=$6`,
          [...k, scope, external, digest],
        );
        check(exists.rowCount === 1);
      }
    }
    if (!row.receipt) await finish(db, k, row, "DELIVERED", receipt);
    return { accepted: true, receipt_id: receipt.receipt_id };
  });
}

async function claim(pool: Pool, c: Connection) {
  return transaction(pool, async (db) => {
    await binding(db, c);
    const row = (
      await db.query<Row>(
        `select * from newlauncher_sales.orders
      where organization_id=$1 and reseller_id=$2 and pipeline_id=$3 and contact_id=$4
      and action is not null and not review and next_attempt<=now()
      order by next_attempt,order_id limit 1 for update skip locked`,
        [c.organization, c.reseller, c.pipeline, c.contact],
      )
    ).rows[0];
    if (!row) return null;
    const k = key(c, row.order_id);
    try {
      check(
        row.raw_body &&
          row.action &&
          row.delivery_id &&
          row.terms.company_id === c.organization &&
          row.terms.order_id === row.order_id &&
          row.terms.reseller_id === c.reseller,
      );
      const paid = row.action === "payment.confirmed" || row.action === "payment.refunded";
      if (paid) {
        check(row.entry_id && row.payment_id);
        await reconcile(db, c, row, row.action === "payment.refunded");
      }
      if (row.action === "order.cancelled") {
        const linked = await db.query(
          "select 1 from public.payment_webhook_receipts where organization_id=$1 and gateway_provider=$2 and external_charge_id=$3",
          [c.organization, row.gateway_provider, row.external_charge_id],
        );
        check(!linked.rowCount);
      }
      check(
        isDeepStrictEqual(
          JSON.parse(row.raw_body),
          message(row.terms, row.action, paid ? refs(row) : undefined),
        ),
      );
    } catch (err) {
      if (!(err instanceof Conflict || err instanceof z.ZodError)) throw err;
      await putOnHold(db, k, row, "financial_review");
      return null;
    }
    const lease = randomUUID();
    await db.query(
      `update newlauncher_sales.orders set lease_id=$4,next_attempt=now()+interval '60 seconds',
      attempts=attempts+1,updated_at=now() where ${where}`,
      [...k, lease],
    );
    return {
      k,
      lease,
      body: row.raw_body,
      delivery: row.delivery_id,
      action: row.action,
      terms: row.terms,
    };
  });
}

async function putOnHold(db: PoolClient, k: string[], row: Row, error: string) {
  await db.query(
    `update newlauncher_sales.orders set review=true,last_error=$4,lease_id=null,updated_at=now()
    where ${where}`,
    [...k, error],
  );
  await history(db, k, error, row.delivery_id);
}

type Reply = { status: number; body: unknown };
export async function dispatch(
  pool: Pool,
  c: Connection,
  send: (body: string, delivery: string) => Promise<Reply>,
) {
  check(c.outbound);
  const work = await claim(pool, c);
  if (!work) return "idle";
  let result: Reply;
  try {
    result = await send(work.body, work.delivery);
  } catch {
    result = { status: 0, body: null };
  }
  return transaction(pool, async (db) => {
    const row = await read(db, c, work.terms.order_id);
    // Um webhook pode ter gravado o recibo antes do retorno HTTP.
    if (row.lease_id !== work.lease) return "superseded";
    if (result.status === 0 || result.status >= 500) {
      if (row.attempts >= 5) {
        await putOnHold(db, work.k, row, "retry_limit");
        return "review";
      }
      await db.query(
        `update newlauncher_sales.orders set lease_id=null,updated_at=now(),
        next_attempt=now()+$4*interval '1 second',last_error='retry' where ${where}`,
        [...work.k, Math.min(300, 2 ** row.attempts)],
      );
      await history(db, work.k, "retry", work.delivery);
      return "retry";
    }
    try {
      check(result.status === 200);
      const reply = response(result.body, work.terms, work.action);
      if (reply.receipt) validateReceipt(row.terms, refs(row), reply.receipt);
      if (work.action === "payment.refunded")
        check(isDeepStrictEqual(reply.receipt ?? null, row.receipt));
      await finish(db, work.k, row, reply.state, reply.receipt);
      if (work.action === "order.created") await schedule(db, c, row, "payment.pending");
      return reply.state;
    } catch (err) {
      if (!(err instanceof Conflict || err instanceof z.ZodError)) throw err;
      await putOnHold(
        db,
        work.k,
        row,
        result.status === 200 ? "unexpected_response" : "http_" + result.status,
      );
      return "review";
    }
  });
}
