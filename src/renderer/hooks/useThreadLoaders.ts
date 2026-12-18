import { useEffect, useRef } from 'react';
import { GENERAL_WORKSPACE_ID } from '@shared/domain';
import { useTaskStore, useWorkspaceStore } from '../stores';
import { useChatStore } from '../stores/chat-store';
import { useSandboxAgentStore } from '../stores/sandbox-agent-store';

/**
 * Loads what the boards list: every project's recent threads (not only the
 * active project's) and chat spaces. Mounted once in the
 * app shell so the Work board, the Chat start page, the thread drawer and the
 * command palette all read the same stores.
 */
export function useThreadLoaders(): void {
  const workspaces = useWorkspaceStore((s) => s.workspaces);
  // Keep in-flight loads for unchanged projects when another is added. Drop a
  // removed project's token so a late result can't restore deleted threads.
  const loads = useRef(new Map<string, symbol>());
  useEffect(() => {
    const requests = loads.current;
    return () => { requests.clear(); };
  }, []);
  useEffect(() => {
    const requests = loads.current;
    const ids = new Set([GENERAL_WORKSPACE_ID, ...workspaces.map((workspace) => workspace.id)]);
    for (const id of requests.keys()) if (!ids.has(id)) requests.delete(id);
    for (const id of ids) {
      if (requests.has(id)) continue;
      const token = Symbol(id);
      requests.set(id, token);
      void window.conductor.task.list({ workspaceId: id, limit: 50 }).then((list) => {
        if (requests.get(id) === token) useTaskStore.getState().setTasks(list);
      }).catch(() => {
        if (requests.get(id) === token) requests.delete(id);
      });
    }
  }, [workspaces]);

  useEffect(() => {
    let active = true;
    // useChatEvents already loads chat history when the shell mounts.
    void window.conductor.chat.listSpaces().then((list) => {
      if (active) useChatStore.getState().setSpaces(list);
    }).catch(() => undefined);
    void useSandboxAgentStore.getState().refresh();
    // Agent chats outside any project live in a hidden workspace; load them
    // so their notifications show up on every screen.
    void window.conductor.sandboxAgents.workspace()
      .then((workspaceId) => active ? window.conductor.task.list({ workspaceId, limit: 100 }) : [])
      .then((list) => { if (active) useTaskStore.getState().setTasks(list); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
}
