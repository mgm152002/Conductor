# UI verification fixture

Run `npx vite --config test/ui/vite.config.ts`, then open
`http://127.0.0.1:5174/test/ui/index.html?width=960&height=640#/home`.

This renders the application with synthetic IPC data. It does not execute agents
or read a real project's data. Casual conversations persist in this fixture's
browser localStorage only. The fixture skips setup by default. Add `no-projects=1` to check project-free Chat.
Open `http://127.0.0.1:5174/test/ui/index.html?showcase=1#/work` to see eight synthetic threads across four projects, with a completed keyboard navigation task selected. The branches, agent replies and test results are sample data. Omit `showcase=1` for the standard fixture.
Use `draft=1#/work` to begin with a new project thread.
Add `running=1#/work` to show the live CLI activity feed with synthetic stream events.
The optional width and height fix the application surface so the minimum window
can be checked inside a larger browser.

Check the following interactions:

1. In Chat, send a message and a follow-up. Both should receive synthetic replies,
   and appear in the Chats history. No Projects, Plan, Checks or inspector appears.
2. Open the Conductor menu in the sidebar and switch to Work. Only project threads appear in the sidebar. Open a thread,
   then start a new one. Both actions must stay in Work.
3. Click the agent picker in the composer, choose Codex, then select the long model name. Enable Plan and open Sub-agents.
   All options should wrap inside the composer and the send button should remain reachable.
4. Open an existing project's details inspector. At 960 pixels it should overlay the conversation,
   stay within the main surface, and close using its close button or Escape.
5. Use Left/Right or Home/End on the inspector tabs. Focus and selection should move together.
6. Switch back to Chat. Its original conversation should remain selected and show
   the follow-up, with no project tasks mixed in. New chat opens a blank conversation.
7. Reload with `no-projects=1`. Chat still works; Work prompts to add a project.
8. Rename a thread from the sidebar using the pencil in Chat or the row menu in Work, and
   from the open thread's header in Work / the chat header in Chat. The new title
   should appear in the sidebar and header, and the first message should be unchanged.
9. Use Arrow Up on Workspace, then Home and Enter to open Workflows. Check that the workspace links stay visible and the project thread list is hidden. Return to Work and open a thread’s actions with the keyboard. Escape should return focus to its trigger.

10. In the sample workspace, focus a thread and use the arrow keys, Home and End to move through the visible list. Press Enter to open a thread. Press Escape from the list to focus the composer.

11. With `showcase=1`, choose Workflows in the Conductor menu. Select Release review,
    change a step, and save a version. Verify that switching versions and testing work.
12. Choose Mini Apps from the same menu. Select Product analytics, switch to Job tracker,
    and open the gallery. Check both themes at 960 and 1280 pixels.
13. In Agents, select Launch checklist, open Run history, and expand the completed run.

For geometry checks, the composer form, Task options container and selected
inspector panel should have `scrollWidth <= clientWidth`. The inspector's right
edge should stay at or inside the application's right edge.
