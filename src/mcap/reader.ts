import { McapIndexedReader, McapStreamReader } from "@mcap/core";
import { decompress as zstdDecompress } from "fzstd";
import * as lz4 from "lz4js";

export const decompressHandlers = {
  zstd: (buf: Uint8Array, size: bigint) => zstdDecompress(buf, new Uint8Array(Number(size))),
  lz4: (buf: Uint8Array, size: bigint) => lz4.decompress(buf, Number(size)),
};

export interface RawMessage {
  channelId: number;
  logTime: bigint;
  publishTime: bigint;
  data: Uint8Array;
}

export interface ChannelInfo {
  id: number;
  topic: string;
  messageEncoding: string;
  schema?: { name: string; encoding: string; data: Uint8Array };
  metadata: Map<string, string>;
}

export interface FileInfo {
  indexed: boolean;
  profile: string;
  library: string;
  compressions: Map<string, number>;
  chunkCount: number;
  metadata: { name: string; entries: [string, string][] }[];
  attachments: { name: string; mediaType: string; size: number }[];
  messageCount?: number;
  startNs?: bigint;
  endNs?: bigint;
  channelCounts?: Map<number, number>;
}

/** Uniform access to an MCAP file, indexed or not. */
export interface McapSource {
  file: Blob;
  name: string;
  info: FileInfo;
  channels: Map<number, ChannelInfo>;
  /** Iterate every message in the file (log-time order when indexed). */
  readAll(onProgress?: (fraction: number) => void): AsyncGenerator<RawMessage>;
  /** Random access: messages on `topic` with logTime in [start, end]. */
  readRange(topic: string, start: bigint, end: bigint): Promise<RawMessage[]>;
}

class BlobReadable {
  private blob: Blob;
  constructor(blob: Blob) {
    this.blob = blob;
  }
  async size(): Promise<bigint> {
    return BigInt(this.blob.size);
  }
  async read(offset: bigint, length: bigint): Promise<Uint8Array> {
    const o = Number(offset);
    return new Uint8Array(await this.blob.slice(o, o + Number(length)).arrayBuffer());
  }
}

async function openIndexed(file: Blob, name: string): Promise<McapSource> {
  const reader = await McapIndexedReader.Initialize({
    readable: new BlobReadable(file),
    decompressHandlers,
    messageIndexCacheSizeBytes: 64 * 1024 * 1024,
  });
  if (reader.chunkIndexes.length === 0 && (reader.statistics?.messageCount ?? 0n) > 0n) {
    throw new Error("no chunk indexes");
  }
  const channels = new Map<number, ChannelInfo>();
  for (const [id, ch] of reader.channelsById) {
    const s = reader.schemasById.get(ch.schemaId);
    channels.set(id, {
      id,
      topic: ch.topic,
      messageEncoding: ch.messageEncoding,
      schema: s ? { name: s.name, encoding: s.encoding, data: s.data } : undefined,
      metadata: ch.metadata,
    });
  }
  const compressions = new Map<string, number>();
  for (const c of reader.chunkIndexes) {
    const k = c.compression || "none";
    compressions.set(k, (compressions.get(k) ?? 0) + 1);
  }
  const metadata: FileInfo["metadata"] = [];
  try {
    for await (const m of reader.readMetadata()) {
      metadata.push({ name: m.name, entries: [...m.metadata.entries()] });
    }
  } catch {
    /* ignore unreadable metadata */
  }
  const stats = reader.statistics;
  const channelCounts = new Map<number, number>();
  if (stats) for (const [id, n] of stats.channelMessageCounts) channelCounts.set(id, Number(n));
  let startNs = stats?.messageStartTime;
  let endNs = stats?.messageEndTime;
  if (reader.chunkIndexes.length > 0) {
    startNs = reader.chunkIndexes.reduce((a, c) => (c.messageStartTime < a ? c.messageStartTime : a), reader.chunkIndexes[0]!.messageStartTime);
    endNs = reader.chunkIndexes.reduce((a, c) => (c.messageEndTime > a ? c.messageEndTime : a), reader.chunkIndexes[0]!.messageEndTime);
  }
  const info: FileInfo = {
    indexed: true,
    profile: reader.header.profile,
    library: reader.header.library,
    compressions,
    chunkCount: reader.chunkIndexes.length,
    metadata,
    attachments: reader.attachmentIndexes.map((a) => ({ name: a.name, mediaType: a.mediaType, size: Number(a.dataSize) })),
    messageCount: stats ? Number(stats.messageCount) : undefined,
    startNs,
    endNs,
    channelCounts,
  };
  return {
    file,
    name,
    info,
    channels,
    async *readAll(onProgress) {
      const span = startNs != undefined && endNs != undefined ? Number(endNs - startNs) : 0;
      let n = 0;
      for await (const m of reader.readMessages()) {
        if (onProgress && (n++ & 0xff) === 0 && span > 0) onProgress(Number(m.logTime - startNs!) / span);
        yield m;
      }
    },
    async readRange(topic, start, end) {
      const out: RawMessage[] = [];
      for await (const m of reader.readMessages({ topics: [topic], startingAt: start, endingAt: end })) out.push(m);
      return out;
    },
  };
}

/** Fallback for files without a summary/index: one sequential pass, messages kept in memory. */
async function openStreamed(file: Blob, name: string): Promise<McapSource> {
  const channels = new Map<number, ChannelInfo>();
  const schemas = new Map<number, { name: string; encoding: string; data: Uint8Array }>();
  const info: FileInfo = {
    indexed: false,
    profile: "",
    library: "",
    compressions: new Map(),
    chunkCount: 0,
    metadata: [],
    attachments: [],
  };
  const BUDGET = 768 * 1024 * 1024;
  let kept = 0;
  const cache = new Map<string, RawMessage[]>();
  let scanned = false;

  async function* scan(onProgress?: (f: number) => void): AsyncGenerator<RawMessage> {
    const reader = new McapStreamReader({ decompressHandlers, includeChunks: true, validateCrcs: false });
    const stream = file.stream().getReader();
    let read = 0;
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      read += value.byteLength;
      reader.append(value);
      onProgress?.(read / file.size);
      let rec;
      try {
        while ((rec = reader.nextRecord())) {
          switch (rec.type) {
            case "Header":
              info.profile = rec.profile;
              info.library = rec.library;
              break;
            case "Chunk": {
              info.chunkCount++;
              const k = rec.compression || "none";
              info.compressions.set(k, (info.compressions.get(k) ?? 0) + 1);
              break;
            }
            case "Schema":
              schemas.set(rec.id, { name: rec.name, encoding: rec.encoding, data: rec.data });
              break;
            case "Channel":
              channels.set(rec.id, {
                id: rec.id,
                topic: rec.topic,
                messageEncoding: rec.messageEncoding,
                schema: schemas.get(rec.schemaId),
                metadata: rec.metadata,
              });
              break;
            case "Metadata":
              info.metadata.push({ name: rec.name, entries: [...rec.metadata.entries()] });
              break;
            case "Attachment":
              info.attachments.push({ name: rec.name, mediaType: rec.mediaType, size: rec.data.byteLength });
              break;
            case "Message": {
              const m: RawMessage = { channelId: rec.channelId, logTime: rec.logTime, publishTime: rec.publishTime, data: rec.data };
              if (!scanned && kept + m.data.byteLength < BUDGET) {
                const topic = channels.get(m.channelId)?.topic;
                if (topic != undefined) {
                  kept += m.data.byteLength;
                  let list = cache.get(topic);
                  if (!list) cache.set(topic, (list = []));
                  list.push({ ...m, data: m.data.slice() });
                }
              }
              yield m;
              break;
            }
          }
        }
      } catch (err) {
        // Truncated file: keep what was read so far.
        console.warn("MCAP stream ended early:", err);
        break;
      }
    }
    scanned = true;
  }

  return {
    file,
    name,
    info,
    channels,
    readAll: scan,
    async readRange(topic, start, end) {
      return (cache.get(topic) ?? []).filter((m) => m.logTime >= start && m.logTime <= end);
    },
  };
}

export async function openMcap(file: Blob, name: string): Promise<McapSource> {
  try {
    return await openIndexed(file, name);
  } catch (err) {
    console.warn("Falling back to streamed read:", err);
    return await openStreamed(file, name);
  }
}
