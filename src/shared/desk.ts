import { z } from 'zod';
import { AgentAccount, AgentAccountInput } from './agent-accounts';
const taskId = z.string().min(1).max(200);
const path = z.string().max(4096);
const id = z.uuid();
const dimension = z.int().min(1).max(16384);
const size = { cols: z.int().min(2).max(800), rows: z.int().min(1).max(500) };
const ref = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_./-]{0,255}$/);
/** Folder name of one repository inside a multi-repository thread folder. */
export const repoName = z.string().regex(/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,99}$/);
export const AgentProfile=z.object({
  id:z.string().regex(/^acp-[a-f0-9-]{36}$/),name:z.string().trim().min(1).max(80),
  command:z.string().regex(/^(?:[a-zA-Z0-9_.-]+|\/[^\0\n]+)$/).max(4096),
  args:z.array(z.string().max(512)).max(48),kind:z.enum(['acp','opencode']),
  configDir:z.string().regex(/^(?:\/[^\0\n]+)?$/).max(4096)
});
export type Profile=z.infer<typeof AgentProfile>;
const modelId=z.string().trim().regex(/^[\w./:@-]{1,100}$/);
const price=z.number().nonnegative().max(1000000);
export const PriceRules=z.array(z.object({
  model:modelId,aliases:z.array(modelId).max(32),excluded:z.boolean(),
  price:z.object({inputPerMillion:price,outputPerMillion:price,cacheReadPerMillion:price.optional(),cacheWritePerMillion:price.optional()}).optional()
})).max(300).refine(rows=>{
  const ids=rows.flatMap(row=>[row.model,...row.aliases]).map(s=>s.toLowerCase());
  return ids.length===new Set(ids).size;
});
export type PriceRule=z.infer<typeof PriceRules>[number];
export interface SessionEntry {id:string;source:'Codex'|'Claude'|'Pi';label:string;updated:number}
export const DESK = {
  'desk.screenshot':z.union([z.object({hash:z.string().regex(/^[a-f0-9]{64}$/)}),z.object({path,taskId:taskId.optional()})]),
  'desk.sessions':z.object({}),
  'desk.transcript':z.object({id:z.uuid()}),
  'desk.prices':z.object({rules:PriceRules.optional()}),
  'desk.window':z.object({taskId:z.uuid()}),
  'desk.profiles':z.discriminatedUnion('op',[
    z.object({op:z.literal('list')}),z.object({op:z.literal('add'),profile:AgentProfile.omit({id:true})}),
    z.object({op:z.literal('remove'),id:AgentProfile.shape.id})
  ]),
  'desk.project':z.discriminatedUnion('op',[
    z.object({op:z.literal('scratch')}),
    z.object({op:z.literal('clone'),folder:path.min(1),url:z.string().url().max(2048).refine(v=>new URL(v).protocol==='https:')}),
    z.object({op:z.literal('init'),folder:path.min(1)})
  ]),
  // Background clone with progress over the `desk.clone` event channel.
  'desk.clone':z.discriminatedUnion('op',[
    z.object({op:z.literal('start'),folder:path.min(1),url:z.string().url().max(2048).refine(v=>new URL(v).protocol==='https:'),name:z.string().trim().max(255).optional(),index:z.boolean()}),
    z.object({op:z.enum(['cancel','dismiss']),id}),
    z.object({op:z.literal('list')}),
  ]),
  // Repositories of a multi-repository project (none: the project root is the repository).
  'desk.repos':z.discriminatedUnion('op',[
    z.object({op:z.enum(['list','detect']),workspaceId:z.uuid()}),
    z.object({op:z.literal('add'),workspaceId:z.uuid(),path:path.min(1),name:repoName.optional()}),
    z.object({op:z.literal('remove'),workspaceId:z.uuid(),name:repoName}),
  ]),
  'desk.windows':z.object({id:z.string().max(256).optional()}),
  'desk.screenPermission':z.object({op:z.enum(['status','openSettings','resetAndOpenSettings','relaunch'])}),
  'desk.checkouts':z.object({workspaceId:z.uuid()}),
  'desk.refs':z.object({workspaceId:z.uuid()}),
  'desk.title':z.object({taskId}),
  'desk.files': z.object({ taskId, path }),
  'desk.read': z.object({ taskId, path }),
  'desk.save': z.object({ taskId, path, text: z.string(), revision: z.string().length(64) }),
  'desk.open': z.object({ taskId, path, editor: z.enum(['Finder','Visual Studio Code','Cursor','Zed','Sublime Text']) }),
  'desk.git': z.object({ taskId, repo: repoName.optional(), command: z.discriminatedUnion('op', [
    z.object({ op: z.enum(['info','init','pull','push','fetch']) }),
    z.object({ op: z.enum(['switch','branch']), ref }),
    z.object({ op: z.enum(['stage','unstage']), path: path.min(1) }),
    z.object({ op: z.literal('commit'), message: z.string().trim().min(1).max(8000) }),
    z.object({ op: z.literal('diff'), source: z.enum(['working','staged','branch','commit','turn']), ref: ref.optional(), ignoreSpace: z.boolean() }),
  ]) }),
  'desk.servers':z.object({taskId,stop:z.object({pid:z.int().positive(),session:z.union([id,z.literal('agent')]),port:z.int().positive().max(65535)}).optional()}),
  'desk.repoConfig':z.object({workspaceId:z.uuid()}),
  'desk.worktree':z.object({taskId,op:z.enum(['status','recreate'])}),
  'desk.move':z.object({taskId,workspaceId:z.uuid(),keepWorktree:z.boolean()}),
  'desk.terminal': z.object({ taskId, action: z.discriminatedUnion('op', [
    z.object({op:z.literal('list')}),
    z.object({op:z.literal('start'), shell:z.enum(['default','bash','zsh','sh']), ...size}),
    z.object({op:z.literal('write'), id, data:z.string()}),
    z.object({op:z.literal('read'), id, offset:z.int().nonnegative()}),
    z.object({op:z.literal('size'), id, ...size}),
    z.object({op:z.literal('kill'), id}),
  ]) }),
  'desk.preview': z.object({ taskId, id, action: z.discriminatedUnion('op', [
    z.object({op:z.enum(['reload','back','forward','capture','close','hide','info','inspect','pick','frame'])}),
    z.object({op:z.literal('load'), url:z.string().url().max(4096)}),
    z.object({op:z.literal('scheme'),value:z.enum(['system','light','dark'])}),
    z.object({op:z.literal('find'), text:z.string().max(500)}),
    z.object({op:z.literal('show'), x:z.int().nonnegative(),y:z.int().nonnegative(), width:dimension,height:dimension,zoom:z.number().min(0.25).max(3)}),
  ]) }),
  'desk.search': z.object({ phrase:z.string().trim().min(2).max(256) }),
  'desk.health': z.object({}),
  'desk.power': z.object({ enabled:z.boolean() }),
  'desk.maintenance': z.object({ vacuum:z.boolean(), confirmed:z.boolean() }),
  'desk.exportDiagnostics': z.object({}),
  'desk.policy': z.object({}),
  'desk.accounts': z.discriminatedUnion('op',[
    z.object({op:z.literal('list')}),
    z.object({op:z.literal('add'),account:AgentAccountInput}),
    z.object({op:z.literal('update'),id:AgentAccount.shape.id,account:AgentAccountInput}),
    z.object({op:z.enum(['remove','login']),id:AgentAccount.shape.id}),
  ]),
};
export type Input<K extends keyof typeof DESK> = z.infer<(typeof DESK)[K]>;
export type TerminalAction = Input<'desk.terminal'>['action'];
export type GitAction = Input<'desk.git'>['command'];
export type PreviewAction = Input<'desk.preview'>['action'];
export interface FileEntry { name:string; directory:boolean }
export interface DocumentFile { text:string; revision:string }
export interface Repository {
  output:string; branches?:string[]; commits?:string[]; remotes?:string[]; files?:{path:string; status:string}[]; branch?:string; scripts?:string[];
  /** Turn snapshots of this thread in this checkout, oldest first. */
  turns?:{id:string;label:string}[];
}
export interface ShellInfo { id:string; name:string; exit?:number; links:string[] }
export type ClonePhase='starting'|'counting'|'compressing'|'receiving'|'resolving'|'checkout';
/** Payload of the `desk.clone` event and `desk.clone` list replies. */
export interface CloneJob {
  id:string; url:string; target:string; name:string; index:boolean;
  state:'running'|'done'|'failed'|'cancelled'; phase:ClonePhase;
  /** Overall estimate 0–100 and progress of the current phase. */
  percent:number; phasePercent:number;
  error?:string; workspaceId?:string; startedAt:string; finishedAt?:string;
}
/** One repository of a multi-repository project. */
export interface ProjectRepository { name:string; path:string; source:'detected'|'explicit' }
export interface TerminalReply { sessions:ShellInfo[]; data?:string; offset?:number }
export interface PageInfo { url:string; title:string; image?:string;selector?:string;cursor?:{x:number;y:number} }

/** `session` is a terminal id, or `agent` for a server started by the thread's agent. */
export interface DevelopmentServer{pid:number;session:string;name:string;port:number;url:string;foreground:boolean;agent?:boolean}

export interface DatabaseSizes { fileBytes:number; walBytes:number; pageBytes:number; freeBytes:number }
export interface MaintenanceReport { ok:boolean; integrity:string[]; vacuumed:boolean; before:DatabaseSizes; after:DatabaseSizes }
export interface ScreenPermissionReply { platform:string; status:string; bundleId?:string; reset?:boolean; error?:string }
