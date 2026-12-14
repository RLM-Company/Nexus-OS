"use client";

import { useMemo } from "react";
import {
  structuredResearchReport,
  type StructuredReportInput
} from "@cosmora/contracts/research-evidence";

export function ResearchStructuredReport({
  run,
  runId
}: {
  run: StructuredReportInput;
  runId: string;
}) {
  const sections = useMemo(() => structuredResearchReport(run), [run]);
  const sectionId = (id: string) => "report-" + runId + "-" + id;
  return (
    <section aria-label="Структурированный отчёт">
      <h3>Исследовательский отчёт</h3>
      <nav aria-label="Оглавление исследовательского отчёта">
        <ol>
          {sections.map((section) => (
            <li key={section.id}>
              <a href={"#" + sectionId(section.id)}>{section.title}</a>
            </li>
          ))}
        </ol>
      </nav>
      {sections.map((section) => (
        <section key={section.id} id={sectionId(section.id)}>
          <h4>{section.title}</h4>
          <ul>
            {section.items.map((item, index) => (
              <li key={index}>
                {item.text}{" "}
                {item.references.map((ref) => (
                  <span key={ref}>
                    <a href={"#research-" + runId + "-" + ref.replace(":", "-")}>{ref}</a>{" "}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </section>
  );
}
