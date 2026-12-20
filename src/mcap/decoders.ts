import { parse as parseMsgDef } from "@foxglove/rosmsg";
import type { MessageDefinition } from "@foxglove/message-definition";
import { MessageReader as Ros1Reader } from "@foxglove/rosmsg-serialization";
import { MessageReader as Ros2Reader } from "@foxglove/rosmsg2-serialization";
import { parseRos2idl } from "@foxglove/ros2idl-parser";
import protobuf from "protobufjs";
import { FileDescriptorSet } from "protobufjs/ext/descriptor";

export interface SchemaLike {
  name: string;
  encoding: string;
  data: Uint8Array;
}

export interface TopicDecoder {
  /** Full decode into a plain object. */
  decode(data: Uint8Array): any;
  /**
   * Cheap header-stamp read that avoids decoding the payload. Returns [sec, nsec]
   * or undefined when the message has no leading std_msgs/Header.
   */
  fastStamp?: (data: Uint8Array) => [number, number] | undefined;
}

const textDecoder = new TextDecoder();

function startsWithHeader(defs: MessageDefinition[]): boolean {
  const first = defs[0]?.definitions.find((d) => d.isConstant !== true);
  if (!first || first.isArray === true) return false;
  return first.type === "std_msgs/Header" || first.type === "std_msgs/msg/Header" || first.type === "Header";
}

export function makeDecoder(schema: SchemaLike | undefined, messageEncoding: string): TopicDecoder {
  if (messageEncoding === "json") {
    return {
      decode: (data) => {
        const text = textDecoder.decode(data);
        try {
          return JSON.parse(text);
        } catch {
          // Python writers emit bare NaN / Infinity, which JSON does not allow.
          return JSON.parse(text.replace(/(?<=[:,[]\s*)-?(NaN|Infinity)(?=\s*[,}\]])/g, "null"));
        }
      },
    };
  }
  if (!schema) throw new Error(`no schema for ${messageEncoding} channel`);
  const text = () => textDecoder.decode(schema.data);

  if (messageEncoding === "cdr") {
    const defs =
      schema.encoding === "ros2idl" ? parseRos2idl(text()) : parseMsgDef(text(), { ros2: true });
    const reader = new Ros2Reader(defs);
    const dec: TopicDecoder = { decode: (data) => reader.readMessage(data) };
    if (startsWithHeader(defs)) {
      dec.fastStamp = (data) => {
        if (data.byteLength < 12) return undefined;
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const little = (data[1]! & 1) === 1;
        return [view.getInt32(4, little), view.getUint32(8, little)];
      };
    }
    return dec;
  }
  if (messageEncoding === "ros1") {
    const defs = parseMsgDef(text());
    const reader = new Ros1Reader(defs);
    const dec: TopicDecoder = { decode: (data) => reader.readMessage(data) };
    if (startsWithHeader(defs)) {
      dec.fastStamp = (data) => {
        if (data.byteLength < 12) return undefined;
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        return [view.getUint32(4, true), view.getUint32(8, true)];
      };
    }
    return dec;
  }
  if (messageEncoding === "protobuf") {
    const set = FileDescriptorSet.decode(schema.data);
    const root = (protobuf.Root as any).fromDescriptor(set) as protobuf.Root;
    const type = root.lookupType(schema.name);
    return {
      decode: (data) => snakeKeys(type.toObject(type.decode(data), { longs: Number, defaults: true, enums: Number })),
    };
  }
  throw new Error(`unsupported message encoding "${messageEncoding}"`);
}

/** protobufjs turns frame_id into frameId; the rest of the code expects the names from the .proto file. */
function snakeKeys(v: any): any {
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === "object" && v[0] !== null) for (let i = 0; i < v.length; i++) v[i] = snakeKeys(v[i]);
    return v;
  }
  if (!v || typeof v !== "object" || ArrayBuffer.isView(v)) return v;
  const out: any = {};
  for (const k in v) {
    const sk = /[a-z0-9][A-Z]/.test(k) ? k.replace(/([a-z0-9])([A-Z])/g, (_, a, b) => `${a}_${b.toLowerCase()}`) : k;
    out[sk] = snakeKeys(v[k]);
  }
  return out;
}
