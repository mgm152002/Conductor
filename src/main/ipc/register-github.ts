import { GITHUB_SCHEMAS } from '@shared/github-contract';
import type { GitHubService } from '../domain/github-service';
import type { PrWatcher } from '../domain/pr-watcher';
import type { IpcRouter } from './router';

export function registerGitHubHandlers(router: IpcRouter, github: GitHubService, watcher?: PrWatcher): void {
  router.handle('github.status', GITHUB_SCHEMAS['github.status'], (_event, { workspaceId }) => github.status(workspaceId));
  router.handle('github.connect', GITHUB_SCHEMAS['github.connect'], (_event, { workspaceId, token }) => github.connect(workspaceId, token));
  router.handle('github.disconnect', GITHUB_SCHEMAS['github.disconnect'], (_event, { workspaceId }) => github.disconnect(workspaceId));
  router.handle('github.setAutoPr', GITHUB_SCHEMAS['github.setAutoPr'], (_event, { workspaceId, enabled }) => github.setAutoPr(workspaceId, enabled));
  router.handle('github.setBaseBranch', GITHUB_SCHEMAS['github.setBaseBranch'], (_event, { workspaceId, branch }) => github.setBaseBranch(workspaceId, branch));
  router.handle('github.listPrs', GITHUB_SCHEMAS['github.listPrs'], (_event, { workspaceId }) => github.listPrs(workspaceId));
  router.handle('github.refreshPrs', GITHUB_SCHEMAS['github.refreshPrs'], (_event, { workspaceId }) => github.refreshPrs(workspaceId));
  router.handle('github.createPr', GITHUB_SCHEMAS['github.createPr'], (_event, { workspaceId, threadId }) => github.createPrForThread(workspaceId, threadId));
  router.handle('github.openPr', GITHUB_SCHEMAS['github.openPr'], (_event, { url }) => github.openPr(url));
  router.handle('github.listIssues', GITHUB_SCHEMAS['github.listIssues'], (_event, { workspaceId, state }) => github.listIssues(workspaceId, state));
  router.handle('github.issueContext', GITHUB_SCHEMAS['github.issueContext'], (_event, { workspaceId, number }) => github.issueContext(workspaceId, number));
  router.handle('github.linkIssue', GITHUB_SCHEMAS['github.linkIssue'], (_event, { workspaceId, number, threadKey }) => { github.linkIssue(workspaceId, number, threadKey); });
  router.handle('github.openIssue', GITHUB_SCHEMAS['github.openIssue'], (_event, { workspaceId, number }) => github.openIssue(workspaceId, number));
  router.handle('github.getPr', GITHUB_SCHEMAS['github.getPr'], (_event, { workspaceId, number }) => github.getPr(workspaceId, number));
  router.handle('github.mergePr', GITHUB_SCHEMAS['github.mergePr'], (_event, { workspaceId, number, method, commitTitle }) => github.mergePr(workspaceId, number, method, commitTitle));
  router.handle('github.commentPr', GITHUB_SCHEMAS['github.commentPr'], (_event, { workspaceId, number, body }) => github.commentPr(workspaceId, number, body));
  router.handle('github.reviewPr', GITHUB_SCHEMAS['github.reviewPr'], (_event, { workspaceId, number, event, body }) => github.reviewPr(workspaceId, number, event, body));
  router.handle('github.setPrState', GITHUB_SCHEMAS['github.setPrState'], (_event, { workspaceId, number, state }) => github.setPrState(workspaceId, number, state));
  const watches = (): PrWatcher => { if (watcher === undefined) throw new Error('Pull request watching is not available.'); return watcher; };
  router.handle('github.prWatch', GITHUB_SCHEMAS['github.prWatch'], (_event, { workspaceId, number }) => watches().status(workspaceId, number));
  router.handle('github.watchPr', GITHUB_SCHEMAS['github.watchPr'], (_event, { workspaceId, number, watch }) => watches().setWatch(workspaceId, number, watch));
  router.handle('github.submitReviewComments', GITHUB_SCHEMAS['github.submitReviewComments'], (_event, { workspaceId, number, comments, body, event }) => github.submitReviewComments(workspaceId, number, comments, body, event));
  router.handle('github.requestReviewers', GITHUB_SCHEMAS['github.requestReviewers'], (_event, { workspaceId, number, reviewers }) => github.requestReviewers(workspaceId, number, reviewers));
  router.handle('github.checkLogs', GITHUB_SCHEMAS['github.checkLogs'], (_event, { workspaceId, checkRunId }) => github.checkLogs(workspaceId, checkRunId));
  router.handle('github.rerunCheck', GITHUB_SCHEMAS['github.rerunCheck'], (_event, { workspaceId, checkRunId }) => github.rerunCheck(workspaceId, checkRunId));
  router.handle('github.workOnPr', GITHUB_SCHEMAS['github.workOnPr'], (_event, { workspaceId, number }) => github.workOnPr(workspaceId, number));
  router.handle('github.publish', GITHUB_SCHEMAS['github.publish'], (_event, { workspaceId, ...input }) => github.publish(workspaceId, {
    name: input.name, private: input.private,
    ...(input.description !== undefined && input.description !== '' ? { description: input.description } : {}),
    ...(input.remote !== undefined ? { remote: input.remote } : {}),
    ...(input.repo !== undefined ? { repo: input.repo } : {}),
  }));
  router.handle('github.createRepoPr', GITHUB_SCHEMAS['github.createRepoPr'], (_event, { workspaceId, threadId, repo }) => github.createRepoPr(workspaceId, threadId, repo));
  router.handle('github.threadPrs', GITHUB_SCHEMAS['github.threadPrs'], (_event, { workspaceId, threadId }) => github.threadPrs(workspaceId, threadId));
  router.handle('github.stacks', GITHUB_SCHEMAS['github.stacks'], (_event, { workspaceId }) => github.stacks(workspaceId));
  router.handle('github.mergeStack', GITHUB_SCHEMAS['github.mergeStack'], (_event, { workspaceId, numbers, method }) => github.mergeStack(workspaceId, numbers, method));
  router.handle('github.rebaseStack', GITHUB_SCHEMAS['github.rebaseStack'], (_event, { workspaceId, numbers }) => github.rebaseStack(workspaceId, numbers));
}
