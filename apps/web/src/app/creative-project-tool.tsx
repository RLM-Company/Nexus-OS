"use client";
import { useState, type ComponentProps } from "react";
import type { ComposerSources } from "./composer-handoff";
import { CanvasEditor } from "./canvas-editor/canvas-editor";
import { DocumentsV2TemplatePanel } from "./documents-v2-template-panel";
import { OfficeDocumentWorkspace } from "./office-document-workspace";
import { FormaWorkbench } from "./forma/forma-workbench";
import { StudioDocumentLibrary } from "./studio-files-library";
import type { WorkspaceProject } from "./workspace-sections";
import styles from "./creative-project-tool.module.css";

type Props = {
  tool: "canvas" | "documents" | "forma";
  projects: WorkspaceProject[];
  activeProjectId: string | null;
  composerSources?: ComposerSources;
  onCompose: ComponentProps<typeof StudioDocumentLibrary>["onCompose"];
  onProjectsChanged: () => void;
};

export function CreativeProjectTool({
  tool,
  projects,
  activeProjectId,
  composerSources,
  onCompose,
  onProjectsChanged
}: Props) {
  const available = projects.filter(
    (project) => project.status !== "ARCHIVED" && project.status !== "FAILED"
  );
  const [selected, setSelected] = useState(activeProjectId ?? "");
  const [dirty, setDirty] = useState(false);
  const projectId = available.find((project) => project.id === selected)?.id;
  return (
    <div className={styles.room}>
      <label className={styles.project}>
        Проект
        <select
          value={projectId ?? ""}
          onChange={(event) => {
            if (
              dirty &&
              !window.confirm(
                "Перейти в другой проект? Сохраните версию, если не хотите потерять правки."
              )
            )
              return;
            setDirty(false);
            setSelected(event.target.value);
          }}
        >
          <option value="">Выберите проект</option>
          {available.map((project) => (
            <option key={project.id} value={project.id}>
              {project.title}
            </option>
          ))}
        </select>
      </label>
      {!projectId && (
        <StudioDocumentLibrary
          projectId={null}
          onCompose={onCompose}
          onProjectCreated={(id) => {
            setSelected(id);
            onProjectsChanged();
          }}
        />
      )}
      {projectId && tool === "canvas" && (
        <CanvasEditor
          key={projectId}
          projectId={projectId}
          onDirtyChange={setDirty}
          {...(composerSources && (!activeProjectId || activeProjectId === projectId)
            ? { composerSources }
            : {})}
        />
      )}
      {projectId && tool === "forma" && (
        <FormaWorkbench key={projectId} scope={"games:" + projectId} />
      )}
      {tool === "documents" && (
        <>
          {projectId && <DocumentsV2TemplatePanel key={projectId} projectId={projectId} />}
          <OfficeDocumentWorkspace />
        </>
      )}
    </div>
  );
}
