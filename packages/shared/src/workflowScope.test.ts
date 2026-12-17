import { assert, it } from "@effect/vitest";

import {
  scopedWorkflowName,
  scopeIsForProject,
  workflowNameInScope,
  workflowScopeOf,
} from "./workflowScope.ts";

it("reads a workflow's folder from its name", () => {
  assert.equal(workflowScopeOf("docx-online/mr-watch"), "docx-online");
  assert.equal(workflowNameInScope("docx-online/mr-watch"), "mr-watch");
  assert.isUndefined(workflowScopeOf("release"));
  assert.equal(workflowNameInScope("release"), "release");
  assert.isUndefined(workflowScopeOf("/odd"));
  assert.equal(scopedWorkflowName("docx-online", "mr-watch"), "docx-online/mr-watch");
  assert.equal(scopedWorkflowName(undefined, "release"), "release");
});

it("matches a folder to the project's own folder, ignoring case and trailing separators", () => {
  assert.isTrue(scopeIsForProject("docx-online", "/Users/me/Projects/docx-online"));
  assert.isTrue(scopeIsForProject("Docx-Online", "/Users/me/Projects/docx-online/"));
  assert.isTrue(scopeIsForProject("app", "C:\\work\\App"));
  assert.isFalse(scopeIsForProject("docx", "/Users/me/Projects/docx-online"));
});
