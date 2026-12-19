declare module "lz4js" {
  export function decompress(data: Uint8Array, maxSize?: number): Uint8Array;
}
declare module "protobufjs/ext/descriptor" {
  import type { Type } from "protobufjs";
  export const FileDescriptorSet: Type;
}
