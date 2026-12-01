import { openDatabaseSync } from "expo-sqlite";
import { ExpoSqliteDriver } from "./expoSqlite.ts";

/**
 * Opens the app's SQLite file and returns the synchronous backend driver.
 * React Native apps must import this subpath directly; `src/index.ts` never
 * loads the native module.
 */
export function openExpoDatabase(
  databaseName = "kaoyan.db",
): ExpoSqliteDriver {
  return new ExpoSqliteDriver(openDatabaseSync(databaseName));
}
