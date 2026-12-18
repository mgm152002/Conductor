import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  getMiniAppsBridge,
  subscribeMiniAppsChanged,
  useMiniAppsStore,
  type MiniAppScreenshotResult,
  type MiniAppSummary,
  type MiniAppTemplate,
} from '../stores/mini-apps-store';
import { useUiStore, useWorkspaceStore } from '../stores';
import { useThreadNavigation } from '../hooks/useThreadNavigation';
import { Alert, Button } from '../components/ui/primitives';
import { Spinner } from '../components/ui/icons';
import { MiniAppSidebarList } from '../components/mini-apps/MiniAppSidebarList';
import { MiniAppGallery } from '../components/mini-apps/MiniAppGallery';
import { MiniAppWorkspace } from '../components/mini-apps/MiniAppWorkspace';
import {
  DeleteMiniAppDialog,
  EditMiniAppDetailsDialog,
  VerificationScreenshotDialog,
} from '../components/mini-apps/MiniAppDialogs';
import {
  VIEWPORTS,
  buildCreateObjective,
  buildEditObjective,
  type StarterTemplate,
  type ViewportPreset,
  type WorkspaceTab,
} from '../components/mini-apps/mini-app-shared';

export function AppsScreen(): React.JSX.Element {
  const slot = useUiStore((s) => s.sidebarSlot);
  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const { openThread } = useThreadNavigation();

  const apps = useMiniAppsStore((s) => s.apps);
  const selectedId = useMiniAppsStore((s) => s.selectedId);
  const detail = useMiniAppsStore((s) => s.detail);
  const loading = useMiniAppsStore((s) => s.loading);
  const error = useMiniAppsStore((s) => s.error);
  const reloadNonce = useMiniAppsStore((s) => s.reloadNonce);
  const loadList = useMiniAppsStore((s) => s.loadList);
  const selectApp = useMiniAppsStore((s) => s.selectApp);
  const createApp = useMiniAppsStore((s) => s.createApp);
  const updateFiles = useMiniAppsStore((s) => s.updateFiles);
  const updateData = useMiniAppsStore((s) => s.updateData);
  const deleteApp = useMiniAppsStore((s) => s.deleteApp);
  const bumpReload = useMiniAppsStore((s) => s.bumpReload);
  const clearError = useMiniAppsStore((s) => s.clearError);
  const applyEvent = useMiniAppsStore((s) => s.applyEvent);

  const [tab, setTab] = useState<WorkspaceTab>('preview');
  const [viewport, setViewport] = useState<ViewportPreset>('desktop');
  const [creatingTemplate, setCreatingTemplate] = useState<MiniAppTemplate | null>(null);
  const [launchingAgent, setLaunchingAgent] = useState(false);
  const [editBarOpen, setEditBarOpen] = useState(false);
  const [editInstruction, setEditInstruction] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<MiniAppSummary | null>(null);
  const [editingMeta, setEditingMeta] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [screenshot, setScreenshot] = useState<MiniAppScreenshotResult | null>(null);

  useEffect(() => {
    void loadList();
    return subscribeMiniAppsChanged((event) => {
      applyEvent(event);
    });
  }, [loadList, applyEvent]);

  // Reset per-app transient UI when switching apps.
  useEffect(() => {
    setTab('preview');
    setEditBarOpen(false);
    setEditInstruction('');
    setScreenshot(null);
    setEditingMeta(false);
  }, [selectedId]);

  const handleCreateStarter = async (starter: StarterTemplate): Promise<void> => {
    setCreatingTemplate(starter.id);
    setLocalError(null);
    try {
      await createApp({
        name: starter.name,
        description: starter.description,
        icon: starter.icon,
        template: starter.id,
        workspaceId: activeWorkspaceId,
      });
      setTab('preview');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingTemplate(null);
    }
  };

  const handleBuildWithAgent = async (idea: string): Promise<void> => {
    setLaunchingAgent(true);
    setLocalError(null);
    try {
      const task = await window.conductor.task.create({
        ...(activeWorkspaceId !== null ? { workspaceId: activeWorkspaceId } : {}),
        objective: buildCreateObjective(idea),
      });
      await openThread(task);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunchingAgent(false);
    }
  };

  const handleEditWithAgent = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!detail || !editInstruction.trim() || launchingAgent) return;
    setLaunchingAgent(true);
    setLocalError(null);
    try {
      const task = await window.conductor.task.create({
        ...(activeWorkspaceId !== null ? { workspaceId: activeWorkspaceId } : {}),
        objective: buildEditObjective(detail, editInstruction),
      });
      setEditBarOpen(false);
      setEditInstruction('');
      await openThread(task);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setLaunchingAgent(false);
    }
  };

  const handleVerifyScreenshot = async (): Promise<void> => {
    if (!detail || verifying) return;
    setVerifying(true);
    setLocalError(null);
    try {
      const preset = VIEWPORTS[viewport];
      const result = await getMiniAppsBridge().screenshot({
        id: detail.id,
        width: preset.width,
        height: preset.height,
      });
      setScreenshot(result);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setVerifying(false);
    }
  };

  const handleSaveMeta = async (input: { name: string; description: string }): Promise<void> => {
    if (!detail) return;
    setLocalError(null);
    try {
      const updated = await getMiniAppsBridge().updateMeta({
        id: detail.id,
        name: input.name,
        description: input.description,
      });
      applyEvent({ kind: 'updated', appId: updated.id, app: updated });
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  const bannerError = localError ?? error;

  const sidebarList = (
    <MiniAppSidebarList
      apps={apps}
      selectedId={selectedId}
      onSelect={(id) => {
        void selectApp(id);
      }}
      onNew={() => {
        void selectApp(null);
      }}
      onDelete={(app) => {
        setDeleting(app);
      }}
    />
  );

  return (
    <div data-screen="apps" className="flex h-full min-h-0">
      {slot !== null ? createPortal(sidebarList, slot) : null}

      <section className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        {bannerError !== null ? (
          <div className="shrink-0 border-b border-border/60 px-4 py-2.5">
            <Alert
              action={
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setLocalError(null);
                    clearError();
                  }}
                >
                  Dismiss
                </Button>
              }
            >
              {bannerError}
            </Alert>
          </div>
        ) : null}

        {selectedId === null ? (
          <MiniAppGallery
            apps={apps}
            creatingTemplate={creatingTemplate}
            launchingAgent={launchingAgent}
            onSelectApp={(id) => {
              void selectApp(id);
            }}
            onDeleteApp={(app) => {
              setDeleting(app);
            }}
            onCreateStarter={(starter) => {
              void handleCreateStarter(starter);
            }}
            onBuildWithAgent={(idea) => {
              void handleBuildWithAgent(idea);
            }}
          />
        ) : detail === null ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
            {loading ? (
              <>
                <Spinner size={14} />
                <span>Loading mini app…</span>
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  void selectApp(null);
                }}
              >
                Back to gallery
              </Button>
            )}
          </div>
        ) : (
          <MiniAppWorkspace
            detail={detail}
            tab={tab}
            viewport={viewport}
            reloadNonce={reloadNonce}
            verifying={verifying}
            launchingAgent={launchingAgent}
            editBarOpen={editBarOpen}
            editInstruction={editInstruction}
            onTabChange={setTab}
            onViewportChange={setViewport}
            onBackToGallery={() => {
              void selectApp(null);
            }}
            onReload={bumpReload}
            onVerifyScreenshot={() => {
              void handleVerifyScreenshot();
            }}
            onToggleEditBar={() => {
              setEditBarOpen((prev) => !prev);
            }}
            onEditInstructionChange={setEditInstruction}
            onSubmitEditWithAgent={(event) => {
              void handleEditWithAgent(event);
            }}
            onSaveFiles={async (files) => {
              await updateFiles({ id: detail.id, files });
            }}
            onDeleteFile={async (path) => {
              await updateFiles({ id: detail.id, deletePaths: [path] });
            }}
            onSaveData={async (data) => {
              await updateData({ id: detail.id, mode: 'replace', data });
            }}
            onOpenRename={() => {
              setEditingMeta(true);
            }}
            onRequestDelete={() => {
              setDeleting(detail);
            }}
          />
        )}
      </section>

      <VerificationScreenshotDialog
        screenshot={screenshot}
        appName={detail?.name ?? 'Mini app'}
        verifying={verifying}
        onRetake={() => {
          void handleVerifyScreenshot();
        }}
        onClose={() => {
          setScreenshot(null);
        }}
      />

      <EditMiniAppDetailsDialog
        detail={detail}
        open={editingMeta}
        onClose={() => {
          setEditingMeta(false);
        }}
        onSave={handleSaveMeta}
      />

      <DeleteMiniAppDialog
        target={deleting}
        onClose={() => {
          setDeleting(null);
        }}
        onConfirm={(app) => {
          setDeleting(null);
          void deleteApp(app.id);
        }}
      />
    </div>
  );
}
