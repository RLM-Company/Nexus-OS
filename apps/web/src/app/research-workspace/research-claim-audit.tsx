"use client";

import { useMemo } from "react";
import {
  auditResearchClaims,
  claimAuditDetail,
  CLAIM_AUDIT_NOTICE,
  type AuditedResearchClaim,
  type ReviewSource
} from "@cosmora/contracts/research-evidence";

export function ResearchClaimAuditPanel({
  sources,
  answer,
  runId
}: {
  sources: readonly ReviewSource[];
  answer: {
    summary: readonly AuditedResearchClaim[];
    disagreements: readonly AuditedResearchClaim[];
  };
  runId: string;
}) {
  const rows = useMemo(() => auditResearchClaims(sources, answer), [sources, answer]);
  const link = (ref: string) => (
    <a key={ref} href={`#research-${runId}-${ref.replace(":", "-")}`}>
      {ref}
    </a>
  );
  return (
    <section aria-label="Аудит выводов">
      <h3>Аудит выводов и свидетельств</h3>
      <p>{CLAIM_AUDIT_NOTICE}</p>
      {rows.map((row) => (
        <details key={row.id} open={row.conflictCount > 0 || row.unavailable > 0}>
          <summary>
            {row.id} · {row.text}
          </summary>
          <p>{claimAuditDetail(row)}</p>
          <p>
            Выдержки:{" "}
            {row.references.length
              ? row.references.map((ref) => <span key={ref}>{link(ref)} </span>)
              : "нет доступных ссылок"}
          </p>
          {row.conflicts.length > 0 && (
            <>
              <p>Потенциальные расхождения в сохранённых выдержках:</p>
              <ul>
                {row.conflicts.map(({ cited, other }) => (
                  <li key={cited + other}>
                    {link(cited)} / {link(other)}
                  </li>
                ))}
              </ul>
              <small>
                Показано {row.conflicts.length} из {row.conflictCount} пар.
              </small>
            </>
          )}
        </details>
      ))}
    </section>
  );
}
