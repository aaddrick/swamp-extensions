import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { report } from "./workbook.ts";

const run = (records: Record<string, unknown>) =>
  report.execute({
    modelType: "type",
    modelId: "id",
    dataRepository: {
      getContent: (_t, _i, name) =>
        Promise.resolve(name in records ? new TextEncoder().encode(JSON.stringify(records[name])) : null),
    },
  });
const open = {
  sections: [{ id: "next", title: "Next" }],
  tasks: [
    { id: 1, title: "Open the shop", section: "next", group: "", blockedBy: [] },
    { id: 2, title: "Paint", section: "next", group: "Inside", blockedBy: [1] },
  ],
};

Deno.test("shows the tasks in order with their text, then the handover", async () => {
  const { markdown, json } = await run({
    open,
    "task-1": { body: "at nine" },
    "task-2": { body: "" },
    handover: { text: "# Handover\n\nall well" },
  });
  assertEquals(
    markdown,
    "# Tasks\n\n## Next\n\n**1. Open the shop**\n\nat nine\n\n### Inside\n\n**2. Paint** *(after 1)*\n\n# Handover\n\nall well\n",
  );
  assertEquals(json, open);
});

Deno.test("an empty workbook, or a task whose record is gone, still gives a page", async () => {
  assertEquals((await run({})).markdown, "# Tasks\n");
  assertStringIncludes((await run({ open })).markdown, "**1. Open the shop**");
});
