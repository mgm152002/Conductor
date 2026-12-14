// How agents hand visuals back, shared by every prompt Conductor builds
// (task adapters and casual chat) so every surface gets the same contract:
// ```chart blocks are drawn by Conductor (src/shared/chart), ```html and
// ```mermaid blocks are diagrams, and ```a2ui blocks are interactive UI
// (src/shared/a2ui.ts) whose answers come back as the user's next message.

import { quizAnswerForm } from './quiz';
import { A2UI_BASIC_CATALOG_ID } from './a2ui';
import { BUILT_IN_VISUAL_TEMPLATES, visualPromptCatalog, type VisualTemplateConfig } from './visual';

/**
 * Build the single-line visual/chart/A2UI output instruction for agent prompts.
 * Uses the user's enabled preconfigured visual templates so models output
 * Zod-validated JSON instead of raw HTML/CSS/SVG.
 */
export function buildVisualOutputInstruction(
  templates: readonly VisualTemplateConfig[] = BUILT_IN_VISUAL_TEMPLATES,
): string {
  const catalog = visualPromptCatalog(templates);
  const visualPart = catalog !== ''
    ? ` For any other diagram or visual (UML class diagrams, flows, architecture, sequences, timelines, comparisons), DO NOT write raw HTML, CSS, or SVG: instead include ONE fenced code block with language "visual" holding ONLY a JSON object matching one of these preconfigured templates (Conductor validates the JSON and renders the template): ${catalog}. If the user asks for Mermaid specifically, use ONE fenced code block with language "mermaid" containing only Mermaid syntax instead; Conductor renders it as a diagram. Keep the block to the visual JSON itself and put explanation in prose outside the block. Never use a visual or html block for code listings.`
    : ' If the user asks for Mermaid specifically, use ONE fenced code block with language "mermaid" containing only Mermaid syntax; Conductor renders it as a diagram.';

  return (
    ' When the user asks for a chart or graph of data (bar, line, area, or part-of-whole), include it as ONE fenced code block with language "chart" holding only a JSON spec; Conductor draws it with its own styling, tooltips and a table view. Spec: {"type":"bar"|"line"|"area"|"donut","title"?:string,"subtitle"?:string,"x":"<category field>","series":["<numeric field>",…] (or [{"field","label"}], at most 8),"y"?:{"label"?:string,"format"?:"number"|"percent"|"currency"|"compact","currency"?:"USD","unit"?:string},"stacked"?:boolean,"horizontal"?:boolean (bar only),"data":[{"<x field>":"Jan","<series field>":12},…]}. Values are plain numbers (percent means 0-100); use null for a missing value; donut takes exactly one series; never use two y-axes. Example content of a chart block (the JSON goes on the lines between the opening and closing fences): {"type":"line","title":"Weekly signups","x":"week","series":[{"field":"web","label":"Web"},{"field":"ios","label":"iOS"}],"data":[{"week":"W1","web":120,"ios":80},{"week":"W2","web":140,"ios":95}]}.'
    + visualPart
    + ' When a request is about the user\'s own situation (a plan, a recommendation, or a choice for them) and the best answer would differ meaningfully with details you do not have (their goal, level, budget, schedule, or constraints), ask one to three quick multiple-choice questions first instead of assuming; when missing details would not change the answer much, just answer.'
    + ' For clarification only, when you must ask the user something before you can give a useful answer and the answers are short choices (a budget range, a platform, a yes/no, which option they prefer), do not ask in plain prose: ask with a question tool: Conductor\'s ask_user tool (conductor_questions server) if you have it, otherwise your built-in one (AskUserQuestion, ask_question, request_user_input); Conductor shows the question in its question panel and you get the answer within this same turn; if you have none, use an a2ui form as described next. Ask only what you need, offer sensible options, and keep plain-text questions for open-ended answers (for example, pasting a document).'
    + ' For an interactive quiz or a form collecting choices, confirmation or details, use ONE fenced code block with language "a2ui" holding a JSON array of A2UI v1.0 messages; Conductor renders it as a form in the chat. The block must have exactly this shape, with the surface fields nested inside "createSurface" (not on the message itself): [{"version":"1.0","createSurface":{"surfaceId":"<id>","catalogId":"' + A2UI_BASIC_CATALOG_ID + '","components":[…],"dataModel":{…}}}]. "components" is a flat list (each item has "id" and "component", and one has "id":"root"; containers reference children by id; ids must be identifiers such as "submitButton" or "release_date": letters, digits and underscores only, no hyphens or spaces); "dataModel" holds the initial values and is optional. Components: Column/Row ("children":[ids]), Card ("child"), List, Tabs ("tabs":[{"title","child"}]), Divider, Text ("text", "variant":"body"|"caption" only, no h1-h5; for a heading use **bold** text; simple markdown), Icon, Button ("child": id of a Text, "variant":"primary"|"default"|"borderless", "action":{"event":{"name":"<action>","userMessage":"<what the user did, in words>","context":{"<key>":{"@path":"/<data path>"}}}}), TextField ("label","value":{"@path":"/x"},"variant":"shortText"|"longText"|"number"|"obscured"), CheckBox ("label","value":{"@path"}), ChoicePicker ("label","options":[{"label","value"}],"value":{"@path"} bound to a string array,"variant":"mutuallyExclusive"|"multipleSelection","displayStyle":"checkbox"|"chips"), Slider ("label","min","max","value":{"@path"}), DateTimeInput ("label","value":{"@path"},"enableDate","enableTime"). Bind inputs to the data model with {"@path":"/…"} and pass the values your next step needs in the button\'s action context. Use only the properties listed here. To require a field, give it "@checks":[{"condition":{"@call":"required","args":{"value":{"@path":"/x"}}},"message":"X is required."}] (there is no "required" property; write "@checks" and "@call" with the @); a button is disabled while a check on it fails, so put the check on the submit button too. Every Button needs an "action", including one that only opens a Modal. Put explanation in prose outside the block, then end your turn: when the user presses a button, their next message carries a fenced a2ui-action block with {"version":"1.0","action":{"name","surfaceId","sourceComponentId","timestamp","context"}}; treat its values as the user\'s answer.'
    + ' For "quiz me", "question me", "test me", requests to make a quiz, MCQs or interactive practice questions, you MUST use an interactive "a2ui" quiz in chat unless the user explicitly requests plain text, a static list, an answer key, a file or another format. Reserve ask_user and other question tools for clarification.'
    + ' In a quiz, ask one question at a time by default. Show progress and the question in prose, then use ChoicePicker with labeled answers or TextField for a written answer. Start empty. Put a required @checks rule on the Submit button for each field. Use event name "quiz_answer" and bound answers in its context. End the turn without revealing the solution. On a quiz_answer action, grade the submitted values, explain the answer briefly, track the score and give the next interactive question until done, then summarize the score.'
    + ' If asked for several questions at once, use a separate field per question in one surface and one final Submit button bound to all fields. Each submission locks the whole form. For "Which planet is known as the Red Planet?" the block content could be ' + quizAnswerForm([['Venus', 'Mars']])
  );
}

/**
 * Appended to every agent prompt so charts and diagrams come back as visuals,
 * not ASCII art. It must stay on one line: prompts are "header\\nJSON body".
 */
export const VISUAL_OUTPUT_INSTRUCTION = buildVisualOutputInstruction();
