const DISCORD_EPOCH_MS = 1_420_070_400_000n;
const MAX_UNSIGNED_SNOWFLAKE = 18_446_744_073_709_551_615n;
const MAX_DATE_MS = 8_640_000_000_000_000n;

/** Return Discord's server-assigned creation time for a snowflake, or null for synthetic/invalid IDs. */
export function discordSnowflakeTimestamp(id) {
  if (typeof id !== 'string' || !/^\d{17,20}$/.test(id)) return null;
  const snowflake = BigInt(id);
  if (snowflake > MAX_UNSIGNED_SNOWFLAKE) return null;
  const timestampMs = (snowflake >> 22n) + DISCORD_EPOCH_MS;
  if (timestampMs > MAX_DATE_MS) return null;
  const timestamp = new Date(Number(timestampMs));
  return Number.isFinite(timestamp.getTime()) ? timestamp.toISOString() : null;
}
