import { buildTemplate } from '../../src/main/mini-apps/templates';
import { CONDUCTOR_UI_CSS } from '../../src/main/mini-apps/conductor-ui';
import type { MiniAppTemplate } from '../../src/shared/mini-apps';

export function automationFixtures(showcase: boolean, createdAt: string) {
  const workflows = (showcase ? ['Release review', 'Weekly changelog', 'Issue triage'] : []).map((name, i) => ({
    id: crypto.randomUUID(), workflowId: crypto.randomUUID(), version: 2, createdAt, name, triggers: [{ kind: 'manual' }],
    inputSchema: null, outputSchema: null, requiredContext: [], validationCriteria: [], memoryUpdates: [], errorRecovery: { kind: 'abort' },
    steps: ['Inspect the changes since the last release', 'Run the regression suite', 'Prepare a release summary'].slice(0, 3-i).map((description, j) => ({
      id: 'step-' + (j+1), description, requiredCapability: 'objective.fulfill', dependsOn: j ? ['step-' + j] : [], requiresApproval: j === 2,
    })),
  }));
  const flow = {
    id: crypto.randomUUID(), name: 'Launch checklist', createdAt, updatedAt: createdAt, input: 'Review the release candidate.',
    schedule: null, nextRunAt: null, lastRunAt: createdAt,
    nodes: [
      { id: 'research', agentId: 'agent-1', prompt: 'Review the release notes', x: 40, y: 70 },
      { id: 'test', agentId: 'agent-2', prompt: 'Verify the new features', x: 370, y: 70 },
    ], edges: [{ from: 'research', to: 'test' }],
  };
  const runs = showcase ? [{
    id: 'run-1', flowId: flow.id, flowName: flow.name, labels: { research: 'Web researcher', test: 'QA tester' },
    input: flow.input, trigger: 'manual', status: 'done', startedAt: new Date(Date.now()-93000).toISOString(), finishedAt: createdAt,
    nodes: flow.nodes.map(({id}, i) => ({ nodeId: id, stepId: id, status: 'done', taskId: null, attempt: 1, note: '', output: i ? 'All checks passed.' : 'Reviewed the release notes.' })),
  }] : [];
  function makeApp({name, template = 'blank'}: {name: string; template?: MiniAppTemplate}) {
    const spec = buildTemplate(template, name);
    const html = spec.files[0]!.content
      .replace(/<link [^>]+>/g, '')
      .replace('<script src="/sdk/conductor-app.js"></script>', () => `<style>${CONDUCTOR_UI_CSS}\n${spec.files[1]!.content}</style>
      <script>let data=${JSON.stringify(spec.data)};window.conductorApp={getData:async()=>data,setData:async v=>data=v,patchData:async v=>Object.assign(data,v),onDataChange:()=>{},onReload:()=>{}}</script>`)
      .replace('<script src="app.js" defer></script>', '')
      .replace('</body>', () => `<script>${spec.files[2]!.content}</script></body>`);
    return { ...spec, name, template, createdAt, updatedAt: createdAt, workspaceId: null, id: crypto.randomUUID(), url: 'data:text/html;charset=utf-8,' + encodeURIComponent(html) };
  }
  const apps = showcase ? [makeApp({name:'Product analytics',template:'analytics-dashboard'}),makeApp({name:'Job tracker',template:'job-tracker'})] : [];
  return {
    registry: { listAdapters: async () => [{ id: 'codex', name: 'Codex', available: true, capabilities: [{id:'objective.fulfill',title:'Complete an objective'}] }] },
    workflows: {
      list: async () => workflows,
      versions: async (id: string) => workflows.filter(w => w.workflowId === id).flatMap(w => [w,{...w,version:1}]),
      history: async (workflowId: string) => [{workflowId,id:'run-1',version:2,status:'completed',startedAt:createdAt,endedAt:createdAt,history:[]}],
      save: async (input: typeof workflows[number]) => {
        const saved = {...input, workflowId: input.workflowId ?? crypto.randomUUID(), version: (workflows.find(w => w.workflowId === input.workflowId)?.version ?? 0)+1, createdAt};
        const index = workflows.findIndex(w => w.workflowId === saved.workflowId);
        if (index < 0) workflows.unshift(saved); else workflows[index] = saved;
        return saved;
      },
      test: async () => ({durationMs:45,results:[{criterionId:'Dependencies',outcome:'pass',detail:'All steps reachable'}]}),
      start: async () => ({id:'ui-task'}),
    },
    flows: {
      list: async () => showcase ? [flow] : [], runs: async () => runs, history: async () => runs,
      save: async (input: object) => Object.assign(flow,input), run: async () => runs[0], draft: async () => flow,
    },
    miniApps: {
      list: async () => apps, get: async ({id}: {id:string}) => apps.find(a=>a.id===id),
      create: async (input: Parameters<typeof makeApp>[0]) => { const app=makeApp(input); apps.unshift(app); return app; },
      delete: async ({id}: {id:string}) => { const index=apps.findIndex(a=>a.id===id); if(index>=0) apps.splice(index,1); return {deleted:index>=0,id}; },
    },
  };
}
