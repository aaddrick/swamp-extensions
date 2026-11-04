/**
 * The ZodError assertion helpers must reject anything that is not a real
 * ZodError, and an issue that does not match. `assertThrows(fn, ZodError)`
 * from @std/assert 1.0.19 does neither (see `checkZodError`), which is why
 * these helpers exist.
 */
import { assertEquals, AssertionError, assertRejects, assertThrows } from "@std/assert";
import { z } from "npm:zod@4";
import { assertRejectsZod, assertZodError } from "./helpers.ts";

const Strict = z.strictObject({ n: z.number().int().min(1) });

Deno.test("assertZodError: the @std/assert class form is hollow for ZodError (why the helper exists)", () => {
  // Documents the trap: a plain Error passes `assertThrows(fn, ZodError)`.
  assertThrows(() => {
    throw new Error("not zod");
  }, z.ZodError);
});

Deno.test("assertZodError: accepts a real ZodError and returns it", () => {
  const err = assertZodError(() => Strict.parse({ n: 0 }), { code: "too_small", path: ["n"] });
  assertEquals(err.issues.length, 1);
});

Deno.test("assertZodError: a plain Error, a TypeError or no throw at all is an assertion failure", () => {
  assertThrows(
    () =>
      assertZodError(() => {
        throw new Error("plain");
      }),
    AssertionError,
    "Expected a ZodError, got Error: plain",
  );
  assertThrows(
    () =>
      assertZodError(() => {
        throw new TypeError("t");
      }),
    AssertionError,
    "Expected a ZodError",
  );
  assertThrows(() => assertZodError(() => Strict.parse({ n: 1 })), AssertionError, "nothing was thrown");
});

Deno.test("assertZodError: an object that only looks like a ZodError is rejected", () => {
  assertThrows(
    () =>
      assertZodError(() => {
        throw { name: "ZodError", issues: [{ code: "too_small", path: ["n"] }] };
      }),
    AssertionError,
    "Expected a ZodError",
  );
});

Deno.test("assertZodError: a ZodError for a different reason fails the expectation", () => {
  // Wrong code.
  assertThrows(() => assertZodError(() => Strict.parse({ n: 0 }), { code: "invalid_type" }), AssertionError);
  // Wrong path.
  assertThrows(() => assertZodError(() => Strict.parse({ n: 0 }), { path: ["m"] }), AssertionError);
  // A path prefix is not the path.
  assertThrows(() => assertZodError(() => Strict.parse({ n: 0 }), { path: [] }), AssertionError);
  // Unknown key named wrongly.
  assertThrows(
    () => assertZodError(() => Strict.parse({ n: 1, x: 1 }), { code: "unrecognized_keys", keys: ["y"] }),
    AssertionError,
  );
  assertZodError(() => Strict.parse({ n: 1, x: 1 }), { code: "unrecognized_keys", path: [], keys: ["x"] });
});

Deno.test("assertRejectsZod: same checks for a rejected promise", async () => {
  await assertRejectsZod(() => Promise.resolve().then(() => Strict.parse({})), { path: ["n"] });
  await assertRejects(() => assertRejectsZod(() => Promise.reject(new Error("plain"))), AssertionError, "plain");
  await assertRejects(() => assertRejectsZod(() => Promise.resolve(1)), AssertionError, "resolved");
  await assertRejects(
    () => assertRejectsZod(() => Promise.resolve().then(() => Strict.parse({})), { code: "too_small" }),
    AssertionError,
  );
});
