import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import keys from "../../lib/por-import-keys.json" with { type: "json" };

export function isOwnedPorKey(key) {
  return (
    key === keys.snapshotKey ||
    key === keys.catalogKey ||
    key === keys.reservationsKey ||
    key.startsWith("por-import/")
  );
}

export function memoryStore() {
  const map = new Map();
  return {
    kind: "memory",
    async get(key) {
      if (!map.has(key)) return null;
      return structuredClone(map.get(key));
    },
    async set(key, value) {
      map.set(key, structuredClone(value));
    },
    async del(key) {
      map.delete(key);
    },
  };
}

export function fileStore(dir) {
  function filePath(key) {
    const safe = String(key).replace(/^\/+/, "");
    if (safe.includes("..")) throw new Error("Refusing to write outside the import folder.");
    return path.join(dir, safe);
  }
  return {
    kind: "file",
    dir,
    async get(key) {
      try {
        const text = await readFile(filePath(key), "utf8");
        return JSON.parse(text);
      } catch {
        return null;
      }
    },
    async set(key, value) {
      const target = filePath(key);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    },
    async del(key) {
      await rm(filePath(key), { force: true });
    },
  };
}

export function redisStore({ url, token, keyPrefix, indexSet, mirrorLiveIndex }) {
  let clientPromise = null;
  function client() {
    if (!clientPromise) {
      clientPromise = import("@upstash/redis").then(
        ({ Redis }) => new Redis({ url, token }),
      );
    }
    return clientPromise;
  }
  return {
    kind: "redis",
    async get(key) {
      const redis = await client();
      const value = await redis.get(keyPrefix + key);
      if (value == null) return null;
      if (typeof value === "string") {
        try {
          return JSON.parse(value);
        } catch {
          return null;
        }
      }
      return value;
    },
    async set(key, value) {
      const redis = await client();
      const pipe = redis.pipeline();
      pipe.set(keyPrefix + key, value);
      pipe.sadd(indexSet, key);
      if (mirrorLiveIndex) pipe.sadd(keys.liveIndexSet, key);
      await pipe.exec();
    },
    async del(key) {
      const redis = await client();
      const pipe = redis.pipeline();
      pipe.del(keyPrefix + key);
      pipe.srem(indexSet, key);
      if (mirrorLiveIndex) pipe.srem(keys.liveIndexSet, key);
      await pipe.exec();
    },
  };
}

function dataDir() {
  if (process.env.DATA_DIR?.trim()) return path.resolve(process.env.DATA_DIR.trim());
  if (process.env.VERCEL === "1" || process.env.VERCEL === "true") {
    return path.join(process.cwd(), "data");
  }
  return path.join(process.cwd(), "data");
}

function primaryRedis() {
  const url =
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim() ||
    "";
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim() ||
    "";
  if (!url || !token) return null;
  return { url, token };
}

export function openTestStore() {
  const dedicatedUrl = process.env.POR_IMPORT_REDIS_REST_URL?.trim() || "";
  const dedicatedToken = process.env.POR_IMPORT_REDIS_REST_TOKEN?.trim() || "";
  if (dedicatedUrl || dedicatedToken) {
    if (!dedicatedUrl || !dedicatedToken) {
      throw new Error(
        "Set both POR_IMPORT_REDIS_REST_URL and POR_IMPORT_REDIS_REST_TOKEN, or leave both unset. Nothing was written.",
      );
    }
    return {
      store: redisStore({
        url: dedicatedUrl,
        token: dedicatedToken,
        keyPrefix: keys.testRedisPrefix,
        indexSet: keys.testIndexSet,
        mirrorLiveIndex: false,
      }),
      label: "TEST Redis (POR_IMPORT_REDIS_REST_URL), prefix pp:por-test:json:",
    };
  }
  const primary = primaryRedis();
  if (primary) {
    return {
      store: redisStore({
        url: primary.url,
        token: primary.token,
        keyPrefix: keys.testRedisPrefix,
        indexSet: keys.testIndexSet,
        mirrorLiveIndex: false,
      }),
      label: "TEST Redis prefix pp:por-test:json:",
    };
  }
  const dir =
    process.env.POR_IMPORT_DIR?.trim() ||
    path.join(dataDir(), keys.testFolderName);
  return {
    store: fileStore(dir),
    label: `TEST files at ${dir} (Redis is not configured; live keys were not touched)`,
  };
}

export function openLiveStore() {
  const primary = primaryRedis();
  if (!primary) {
    throw new Error(
      "Live Redis is not configured (UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN). Nothing was written.",
    );
  }
  return {
    store: redisStore({
      url: primary.url,
      token: primary.token,
      keyPrefix: keys.liveRedisPrefix,
      indexSet: keys.liveIndexSet,
      mirrorLiveIndex: false,
    }),
    label: "LIVE Redis prefix pp:json:",
  };
}

export async function writeOwned(store, docs) {
  const previous = await store.get(keys.indexKey);
  const previousKeys = Array.isArray(previous?.keys) ? previous.keys : [];
  const keysToWrite = docs.map(([key]) => key);
  const index = {
    version: 1,
    keys: [...keysToWrite, keys.indexKey],
  };
  for (const [key, value] of docs) {
    if (!isOwnedPorKey(key)) {
      throw new Error("Refusing to write a key outside the POR import set.");
    }
    await store.set(key, value);
  }
  await store.set(keys.indexKey, index);
  const next = new Set(index.keys);
  for (const key of previousKeys) {
    if (!next.has(key) && isOwnedPorKey(key)) await store.del(key);
  }
}

export async function readbackCounts(store) {
  const index = await store.get(keys.indexKey);
  const list = Array.isArray(index?.keys) ? index.keys : [];
  let customers = 0;
  let orders = 0;
  let orderLines = 0;
  let payments = 0;
  for (const key of list) {
    if (key.startsWith("por-import/customers/")) {
      const doc = await store.get(key);
      customers += Array.isArray(doc?.customers) ? doc.customers.length : 0;
    } else if (key.startsWith("por-import/orders/")) {
      const doc = await store.get(key);
      const rows = Array.isArray(doc?.orders) ? doc.orders : [];
      orders += rows.length;
      orderLines += rows.reduce(
        (sum, order) => sum + (Array.isArray(order.lines) ? order.lines.length : 0),
        0,
      );
    } else if (key.startsWith("por-import/payments/")) {
      const doc = await store.get(key);
      payments += Array.isArray(doc?.payments) ? doc.payments.length : 0;
    }
  }
  return { customers, orders, orderLines, payments };
}
