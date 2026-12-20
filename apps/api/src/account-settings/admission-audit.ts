import type { DatabaseSync } from "node:sqlite";

/** Internal, read-only receipt consistency check. Both policies are optional:
 * an unmatched receipt is not evidence of missing money or an invalid charge.
 * A shared admission ID must agree on every common identity/meter dimension.
 * No owner IDs, run IDs, prices or provider invoice claims leave this function.
 */
export function auditAdmissionReceipts(sqlite: DatabaseSync, owner: string) {
  sqlite.exec("SAVEPOINT admission_receipt_audit");
  try {
    const row = sqlite
      .prepare(
        `SELECT
          COUNT(*) AS spend_receipts,
          COALESCE(SUM(e.id IS NOT NULL AND e.owner_id=s.owner_id),0) AS paired,
          COALESCE(SUM(e.id IS NOT NULL AND (
            e.owner_id<>s.owner_id OR e.run_id<>s.run_id OR e.attempt<>s.attempt
            OR e.stage<>s.stage OR e.meter<>s.meter OR e.units<>s.units
          )),0) AS inconsistent
        FROM kosmora_spend_admissions s
        LEFT JOIN kosmora_entitlement_admissions e ON e.id=s.id
        WHERE s.owner_id=?`
      )
      .get(owner) as { spend_receipts: number; paired: number; inconsistent: number };
    const entitlement = sqlite
      .prepare("SELECT COUNT(*) n FROM kosmora_entitlement_admissions WHERE owner_id=?")
      .get(owner) as { n: number };
    const result = {
      basis: "prospective_receipt_consistency" as const,
      spend_receipts: row.spend_receipts,
      entitlement_receipts: entitlement.n,
      paired_receipts: row.paired,
      spend_without_pair: row.spend_receipts - row.paired,
      entitlement_without_pair: entitlement.n - row.paired,
      inconsistent_pairs: row.inconsistent,
      provider_invoice_reconciled: false as const
    };
    sqlite.exec("RELEASE admission_receipt_audit");
    return result;
  } catch (error) {
    sqlite.exec("ROLLBACK TO admission_receipt_audit; RELEASE admission_receipt_audit");
    throw error;
  }
}
