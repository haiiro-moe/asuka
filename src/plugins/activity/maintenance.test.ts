import { expect, test } from "bun:test";
import { initDb } from "../../db/index.ts";
import { maintenanceSchedules, runOptimize } from "./maintenance.ts";

test("the optimize schedule is a daily static cron", () => {
  expect(maintenanceSchedules).toHaveLength(1);
  expect(maintenanceSchedules[0]!.name).toBe("db-optimize");
  expect(maintenanceSchedules[0]!.cron).toBe("15 4 * * *");
});

test("runOptimize returns what ran and does not throw", () => {
  initDb();
  const r = runOptimize();
  expect(["analyze", "optimize"]).toContain(r.ran);
  expect(r.ms).toBeGreaterThanOrEqual(0);
});
