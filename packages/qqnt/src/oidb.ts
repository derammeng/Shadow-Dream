/**
 * 极简 protobuf 编解码，只服务 QQNT 上没有 wrapper 方法的几个 OIDB 实验性能力
 * （群头衔 0x8FC_2、群文件下载链接 0x6D6_2，以及旧版 QQNT 没有 sendNudge 时的戳一戳回退 0xED3_1）。
 *
 * 参考 SnowLuma `bridge/proto/oidb-action.ts` 的字段编号与
 * `OidbSvcTrpcTcpBase` 信封：command f1 / subCommand f2 / errorCode f3 /
 * body f4 / errorMsg f5 / reserved f12。
 */
export type ProtoValue = Uint8Array | number | bigint;

function varint(value: number | bigint): Buffer {
  let v = BigInt(value);
  // 负的 int32 按 64 位补码编码（等价于 -1 的 10 字节 varint）
  if (v < 0n) v = BigInt.asUintN(64, v);
  const out: number[] = [];
  do {
    const byte = Number(v & 0x7fn);
    v >>= 7n;
    out.push(v > 0n ? byte | 0x80 : byte);
  } while (v > 0n);
  return Buffer.from(out);
}

export function pUint(field: number, value: number | bigint): Buffer {
  return Buffer.concat([varint((field << 3) | 0), varint(value)]);
}

export function pInt32(field: number, value: number): Buffer {
  // int32 负数在 proto 里是 10 字节补码；正数与 uint 一致。
  return Buffer.concat([varint((field << 3) | 0), varint(value < 0 ? BigInt.asUintN(64, BigInt(value)) : BigInt(value))]);
}

export function pBytes(field: number, value: Uint8Array | string): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
  return Buffer.concat([varint((field << 3) | 2), varint(bytes.length), bytes]);
}

export function pb(...parts: Buffer[]): Buffer {
  return Buffer.concat(parts);
}

export function encodeOidbEnvelope(
  command: number,
  subCommand: number,
  body: Uint8Array,
  isUid = false,
): Buffer {
  const parts = [pUint(1, command), pUint(2, subCommand), pBytes(4, body)];
  if (isUid) parts.push(pUint(12, 1));
  return Buffer.concat(parts);
}

export interface DecodedField {
  wire: number;
  bytes: Uint8Array;
  uint?: bigint;
}

/** 解码一层 proto 字段；足够读取 OIDB 响应里的错误码与几个字符串字段。 */
export function decodeProto(bytes: Uint8Array): Map<number, DecodedField[]> {
  const map = new Map<number, DecodedField[]>();
  let pos = 0;
  const readVarint = (): bigint => {
    let shift = 0n;
    let result = 0n;
    while (pos < bytes.length) {
      const b = bytes[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7n;
    }
    return result;
  };
  const put = (field: number, entry: DecodedField) => {
    const list = map.get(field);
    if (list) list.push(entry);
    else map.set(field, [entry]);
  };
  while (pos < bytes.length) {
    const tag = readVarint();
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (field <= 0) break;
    if (wire === 0) {
      put(field, { wire, bytes: new Uint8Array(0), uint: readVarint() });
    } else if (wire === 2) {
      const len = Number(readVarint());
      const data = bytes.subarray(pos, pos + len);
      pos += len;
      put(field, { wire, bytes: data });
    } else if (wire === 5) {
      put(field, { wire, bytes: bytes.subarray(pos, pos + 4) });
      pos += 4;
    } else if (wire === 1) {
      put(field, { wire, bytes: bytes.subarray(pos, pos + 8) });
      pos += 8;
    } else {
      break;
    }
  }
  return map;
}

export function protoUint(fields: Map<number, DecodedField[]>, field: number): bigint | undefined {
  return fields.get(field)?.[0]?.uint;
}

export function protoBytes(fields: Map<number, DecodedField[]>, field: number): Uint8Array | undefined {
  return fields.get(field)?.[0]?.bytes;
}

export function protoString(fields: Map<number, DecodedField[]>, field: number): string {
  const raw = protoBytes(fields, field);
  return raw ? Buffer.from(raw).toString('utf8') : '';
}