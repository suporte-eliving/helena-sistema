/** Operador do piloto isolado. Uma transição por vez, sem agendamento implícito. */
import { readFileSync } from "node:fs";

import { getRequestPool } from "../lib/agent-engine/db/request-pool";
import { check, id, pilot, localPilotDatabase } from "../lib/newlauncher/commercial/contract";
import { dispatchOne, ping } from "../lib/newlauncher/commercial/http";
import { createOrder, queueDecision } from "../lib/newlauncher/commercial/store";

async function main() {
  const c = pilot(process.env.NEWLAUNCHER_SALES_PILOT);
  check(c && localPilotDatabase(process.env.SUPABASE_DB_URL));
  const command = process.argv[2];
  const pool = getRequestPool();
  try {
    if (command === "ping") return await ping(pool, c);
    if (command === "send") return await dispatchOne(pool, c);
    if (command === "create")
      return await createOrder(pool, c, JSON.parse(readFileSync(0, "utf8")));
    const order = id.parse(process.argv[3]);
    if (command === "status") {
      const result = await pool.query(
        `select state,action,attempts,next_attempt,review,last_error,receipt
         from newlauncher_sales.orders where organization_id=$1 and reseller_id=$2 and order_id=$3
         and pipeline_id=$4 and contact_id=$5`,
        [c.organization, c.reseller, order, c.pipeline, c.contact],
      );
      check(result.rowCount === 1);
      return result.rows[0] as unknown;
    }
    check(
      command === "payment.confirmed" ||
        command === "payment.refunded" ||
        command === "order.cancelled",
    );
    await queueDecision(pool, c, order, command);
    return "queued";
  } finally {
    await pool.end();
  }
}
void main().then(
  (result) => process.stdout.write(JSON.stringify(result) + "\n"),
  () => {
    process.stderr.write(
      "Operação recusada. Confira o vínculo, o pedido e os lançamentos locais.\n",
    );
    process.exitCode = 1;
  },
);
