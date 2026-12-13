import { z } from 'zod';
import { AttachmentIdsSchema, ATTACHMENT_SCHEMAS } from './attachments';
import { ArtifactImageDataSchema, GeneratedArtifactSpecSchema } from './generated-artifacts';
export const APPLICATION_SCHEMAS = {
  ...ATTACHMENT_SCHEMAS,
  'artifact.generate': z.object({
    spec: GeneratedArtifactSpecSchema,
    images: z.record(z.string().max(64), ArtifactImageDataSchema).optional(),
  }).strict(),
  // A file's bytes, rendered for the in-app viewer (25 MiB as base64).
  'artifact.preview': z.object({ fileName: z.string().min(1).max(255), dataBase64: z.string().max(35_000_000) }).strict(),
  // A file on this Mac that a reply links to, rendered for the in-app viewer.
  'artifact.previewLocal': z.object({ path: z.string().min(1).max(4096) }).strict(),
  'artifact.rasterize': z.object({ html: z.string().min(1).max(300_000) }).strict(),
  'workspace.active': z.void(),
  'workspace.changes': z.object({workspaceId:z.string().uuid(),taskId:z.string().uuid().optional()}),
  'workspace.fileDiff': z.object({workspaceId:z.string().uuid(),path:z.string().min(1).max(4096),taskId:z.string().uuid().optional()}),
  'workspace.files': z.object({workspaceId:z.string().uuid()}),
  'question.list': z.void(),
  'question.answer': z.object({id:z.string().uuid(),files:z.record(z.string(),AttachmentIdsSchema).optional(),answers:z.record(z.string(),z.array(z.string().max(2000)).max(20))}),
  'task.list': z.object({workspaceId:z.string().uuid().optional(),limit:z.number().int().min(1).max(500).optional()}).optional(),
  'task.details': z.object({id:z.string().uuid()}),
  'task.readArtifact': z.object({taskId:z.string().uuid(),artifactId:z.string().uuid()}),
  'task.artifactFile': z.object({taskId:z.string().uuid(),artifactId:z.string().uuid()}),
  'task.retry': z.object({id:z.string().uuid()}),
  // Resume a thread parked on a usage limit without waiting for the reset.
  'task.limitResume': z.object({id:z.string().uuid()}),
  'task.thread': z.object({threadId:z.string().uuid()}),
  'task.transcript': z.object({threadId:z.string().uuid()}),
  'approval.list': z.void(),
  'permission.getProfile': z.void(),
  'permission.setProfile': z.object({profile:z.enum(['read_only','assisted_execution','trusted_automation'])}),
  'audit.list': z.object({limit:z.number().int().min(1).max(500).optional()}).optional(),
} as const;
