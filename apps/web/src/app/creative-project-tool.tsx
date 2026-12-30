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
  const [documentProject, setDocumentProject] = useState<string>();
  const projectId = available.find((project) => project.id === selected)?.id;
  const source =
    projectId && (!activeProjectId || activeProjectId === projectId) ? composerSources : undefined;
  const canStartDocument =
    tool === "documents" &&
    source &&
    (source.text.trim() || source.files.some((f) => "content" in f));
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
            setDocumentProject(undefined);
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
      {projectId && canStartDocument && documentProject !== projectId && (
        <button
          type="button"
          className={styles.create}
          onClick={() => setDocumentProject(projectId)}
        >
          Создать документ из чата
        </button>
      )}
      {projectId &&
        (tool === "canvas" || (tool === "documents" && documentProject === projectId)) && (
          <CanvasEditor
            key={projectId}
            projectId={projectId}
            onDirtyChange={setDirty}
            {...(source ? { composerSources: source } : {})}
          />
        )}
      {projectId && tool === "forma" && (
        <FormaWorkbench
          key={projectId}
          scope={"games:" + projectId}
          onDirtyChange={setDirty}
          {...(source ? { composerSources: source } : {})}
        />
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
