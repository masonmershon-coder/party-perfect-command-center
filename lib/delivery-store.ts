import { getDurableRedis, readDurableJsonFresh, writeDurableJson } from "./durable-json";
import {
  DELIVERY_CREW,
  DELIVERY_TRUCKS,
  SHOP_ADDRESS,
  applyDeliveryAction,
  applyPorDeliveryPush,
  candidatesForDate,
  emptyBoard,
  porActivityOnDate,
  pruneOldStops,
  sanitizeBoard,
  tulsaToday,
  visibleStops,
  type DeliveryAction,
  type DeliveryBoard,
  type DeliveryDayPayload,
  type PorDeliveryPush,
} from "./delivery";
import { getReservations } from "./por-availability";
import { listSavedQuotes } from "./quote-queue";

const BOARD_KEY = "deliveries/board.json";

export async function readDeliveryBoard(): Promise<DeliveryBoard> {
  const raw = await readDurableJsonFresh<unknown>(BOARD_KEY, emptyBoard());
  return sanitizeBoard(raw);
}

async function withDeliveryLock<T>(fn: () => Promise<T>): Promise<T> {
  const redis = getDurableRedis();
  if (!redis) return fn();
  const key = "pp:lock:deliveries";
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const got = await redis.set(key, "1", { nx: true, ex: 8 });
    if (got) {
      try {
        return await fn();
      } finally {
        try {
          await redis.del(key);
        } catch {
          // The lock expires on its own.
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 40 + attempt * 20));
  }
  return fn();
}

async function writeBoard(board: DeliveryBoard): Promise<DeliveryBoard> {
  const pruned = pruneOldStops(board, tulsaToday());
  pruned.updatedAt = new Date().toISOString();
  await writeDurableJson(BOARD_KEY, pruned);
  return pruned;
}

export async function mutateDeliveryBoard(
  action: DeliveryAction,
): Promise<{ board: DeliveryBoard; error?: string }> {
  const needsQuotes =
    action.action === "import-quote" || action.action === "import-day";
  const quotes = needsQuotes ? await listSavedQuotes() : [];
  return withDeliveryLock(async () => {
    const board = await readDeliveryBoard();
    const result = applyDeliveryAction(board, action, {
      now: new Date().toISOString(),
      quotes,
    });
    if (result.error) return { board, error: result.error };
    const saved = await writeBoard(result.board);
    return { board: saved };
  });
}

export async function deliveryDayPayload(date: string): Promise<DeliveryDayPayload> {
  const [board, quotes, reservations] = await Promise.all([
    readDeliveryBoard(),
    listSavedQuotes(),
    getReservations(),
  ]);
  const por = porActivityOnDate(reservations.reservations, date);
  por.syncedAt = reservations.syncedAt || null;
  return {
    date,
    updatedAt: board.updatedAt,
    stops: visibleStops(board, date),
    candidates: candidatesForDate(quotes, board.stops, date),
    por,
    trucks: DELIVERY_TRUCKS,
    crew: [...DELIVERY_CREW],
    shopAddress: SHOP_ADDRESS,
  };
}

export async function mergePorDeliveries(
  push: PorDeliveryPush,
): Promise<DeliveryBoard> {
  return withDeliveryLock(async () => {
    const board = await readDeliveryBoard();
    const next = applyPorDeliveryPush(board, push, new Date().toISOString());
    return writeBoard(next);
  });
}
