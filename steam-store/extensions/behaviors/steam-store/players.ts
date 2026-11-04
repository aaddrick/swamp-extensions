/**
 * `@aaddrick/steam-store/players` — `ISteamUserStats/GetNumberOfCurrentPlayers`.
 *
 * Current concurrent players for one app. A nonexistent app answers HTTP 404
 * with `{"response": {"result": 42}}` (no match); that is reported as an
 * error, never as 0 players.
 *
 * Verification: live-verified 2026-11-03 (200, 404 / result 42, and a
 * 0-player app, which sends `player_count: 0`); schema-verified offline on
 * captured 200, 404 and 0-player responses.
 *
 * @module
 */
import { z } from "npm:zod@4";
import { acceptGlobalArgs, BaseUrlSchema } from "../../lib/args.ts";
import { type Ctx, type Handle, httpOptions, type HttpSeam } from "../../lib/context.ts";
import { ERESULT } from "../../lib/enums.ts";
import { PlayersResponseSchema } from "../../lib/schemas.ts";
import {
  API_BASE,
  buildQueryUrl,
  callServiceUrl,
  SteamHttpError,
  SteamResultError,
  unwrapResponse,
} from "../../lib/steam.ts";

const GlobalArgsSchema = z.object({ baseUrl: BaseUrlSchema });
type GlobalArgs = z.infer<typeof GlobalArgsSchema>;

const GetArgsSchema = z.strictObject({
  appid: z.number().int().positive().describe("App ID"),
});
type GetArgs = z.infer<typeof GetArgsSchema>;

const definition = acceptGlobalArgs({
  type: "@aaddrick/steam-store/players",
  version: "2026.11.03.1",
  description: "Current concurrent player count for one Steam app (GetNumberOfCurrentPlayers)",
  globalArguments: GlobalArgsSchema,
  resources: {
    players: {
      description: "Player count for one app at `fetchedAt`",
      schema: z.object({
        appid: z.number().int(),
        playerCount: z.number().int().nonnegative(),
        fetchedAt: z.iso.datetime(),
      }),
      lifetime: "infinite",
      garbageCollection: 20,
    },
  },
  methods: {
    get: {
      description: "Fetch the current player count; a nonexistent app is an error, not 0",
      arguments: GetArgsSchema,
      execute: async (args: GetArgs & HttpSeam, ctx: Ctx<GlobalArgs>): Promise<{ dataHandles: Handle[] }> => {
        ctx.logger.info("Fetching the current player count for appid {appid}", { appid: args.appid });
        const url = buildQueryUrl(ctx.globalArgs.baseUrl ?? API_BASE, "ISteamUserStats/GetNumberOfCurrentPlayers/v1/", {
          appid: args.appid,
        });
        let raw: Record<string, unknown>;
        try {
          raw = await callServiceUrl(url, httpOptions(args, ctx));
        } catch (err) {
          if (err instanceof SteamHttpError && err.status === 404) {
            const result = unwrapResponse(err.body)?.result;
            throw new SteamResultError(
              `No player data for appid ${args.appid} (HTTP 404, result ${result ?? "?"}${
                result === ERESULT.NO_MATCH ? " = no match" : ""
              })`,
              typeof result === "number" ? result : ERESULT.NO_MATCH,
            );
          }
          throw err;
        }
        const response = PlayersResponseSchema.parse(raw);
        if (response.result !== ERESULT.OK || response.player_count === undefined) {
          throw new SteamResultError(
            `No player data for appid ${args.appid} (result ${response.result})`,
            response.result,
          );
        }
        const handle = await ctx.writeResource("players", `players-${args.appid}`, {
          appid: args.appid,
          playerCount: response.player_count,
          fetchedAt: new Date().toISOString(),
        });
        ctx.logger.info("Stored {count} players for appid {appid}", {
          appid: args.appid,
          count: response.player_count,
        });
        return { dataHandles: [handle] };
      },
    },
  },
});

/** Behavior definition for `ISteamUserStats/GetNumberOfCurrentPlayers`. */
export const behavior = {
  ...definition,
  type: "@aaddrick/steam-store/players",
  version: "2026.11.03.1",
  methods: definition.methods,
};
