import type { RpcResponse } from "../types";

export class AlvaDeckError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(message: string, code = "unknown_error", status = 0) {
    super(message);
    this.name = "AlvaDeckError";
    this.code = code;
    this.status = status;
  }
}

export function unwrapRpc<T>(resp: RpcResponse<T>): T {
  if (resp && resp.ok) {
    return resp.data;
  }
  const fail = resp as { error?: string; code?: string; status?: number } | undefined;
  throw new AlvaDeckError(
    fail?.error || "Request failed",
    fail?.code || "rpc_error",
    fail?.status ?? 0,
  );
}
