import { expect, test } from "bun:test";
import { connectApp, createMockHost } from "@swamp-club/app-sdk";

test("the page may not run a method it was not given", async () => {
  const host = createMockHost({ app: { capabilities: ["data:read"], methods: [{ behavior: "workbook", type: "@aaddrick/workbook", methods: ["edit"] }] } });
  const { client } = await connectApp({}, host.port);
  const run = async () => { for await (const _ of client.modelMethodRunStream({ modelIdOrName: "workbook", methodName: "removeBox", inputs: { id: "x" } })); };
  expect(run()).rejects.toThrow();
});
