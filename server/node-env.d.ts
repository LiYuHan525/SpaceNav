interface Buffer extends Uint8Array {
  toString(encoding?: string): string;
  subarray(begin?: number, end?: number): Buffer;
}

declare var Buffer: {
  from(data: string | Uint8Array | number[], encoding?: string): Buffer;
  concat(list: readonly Uint8Array[], totalLength?: number): Buffer;
  isBuffer(obj: unknown): obj is Buffer;
};

declare namespace NodeJS {
  interface ErrnoException extends Error {
    code?: string;
  }
  interface ProcessEnv {
    [key: string]: string | undefined;
  }
}

declare var process: {
  pid: number;
  argv: string[];
  env: NodeJS.ProcessEnv;
  cwd(): string;
  exit(code?: number): never;
};

declare module 'node:crypto' {
  export interface Hash {
    update(data: string | Uint8Array): this;
    digest(): Buffer;
    digest(encoding: 'hex' | 'base64'): string;
  }
  export interface CipherGCM {
    update(data: Uint8Array): Buffer;
    final(): Buffer;
    getAuthTag(): Buffer;
  }
  export interface DecipherGCM {
    setAuthTag(buffer: Uint8Array): this;
    update(data: Uint8Array): Buffer;
    final(): Buffer;
  }
  const crypto: {
    randomBytes(size: number): Buffer;
    scryptSync(password: string | Uint8Array, salt: string | Uint8Array, keylen: number): Buffer;
    timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
    createHash(algorithm: string): Hash;
    createHmac(algorithm: string, key: string | Uint8Array): Hash;
    createCipheriv(algorithm: 'aes-256-gcm', key: Uint8Array, iv: Uint8Array): CipherGCM;
    createDecipheriv(algorithm: 'aes-256-gcm', key: Uint8Array, iv: Uint8Array): DecipherGCM;
  };
  export default crypto;
}

declare module 'node:fs/promises' {
  export interface Stats {
    size: number;
    mtimeMs: number;
    isDirectory(): boolean;
    isFile(): boolean;
  }
  const fs: {
    readFile(path: string, encoding: 'utf8'): Promise<string>;
    readFile(path: string): Promise<Buffer>;
    writeFile(path: string, data: string | Uint8Array, options?: string | { mode?: number; encoding?: string }): Promise<void>;
    rename(oldPath: string, newPath: string): Promise<void>;
    mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>;
    readdir(path: string): Promise<string[]>;
    stat(path: string): Promise<Stats>;
    access(path: string): Promise<void>;
    unlink(path: string): Promise<void>;
    rm(path: string, options?: { recursive?: boolean; force?: boolean }): Promise<void>;
  };
  export default fs;
}

declare module 'node:path' {
  const path: {
    sep: string;
    join(...paths: string[]): string;
    resolve(...paths: string[]): string;
    dirname(p: string): string;
    basename(p: string, ext?: string): string;
    extname(p: string): string;
  };
  export default path;
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string;
}

declare module 'node:http' {
  export interface IncomingHttpHeaders {
    [header: string]: string | string[] | undefined;
    cookie?: string;
    authorization?: string;
    host?: string;
    location?: string;
    'content-type'?: string;
    'if-none-match'?: string;
    'if-match'?: string;
  }
  export interface IncomingMessage {
    method?: string;
    url?: string;
    headers: IncomingHttpHeaders;
    statusCode?: number;
    on(event: 'data', listener: (chunk: Buffer) => void): this;
    on(event: 'end', listener: () => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    resume(): void;
    destroy(error?: Error): void;
  }
  export interface ServerResponse {
    headersSent: boolean;
    setHeader(name: string, value: string | string[]): void;
    writeHead(statusCode: number, headers?: Record<string, string>): this;
    end(data?: string | Uint8Array): void;
  }
  export interface ClientRequest {
    on(event: 'timeout', listener: () => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
    destroy(error?: Error): void;
    end(data?: string | Uint8Array): void;
  }
  export interface RequestOptions {
    method?: string;
    timeout?: number;
    rejectUnauthorized?: boolean;
    headers?: Record<string, string>;
  }
  export interface AddressInfo {
    port: number;
    family: string;
    address: string;
  }
  export interface Server {
    listen(port?: number, hostname?: string, listeningListener?: () => void): this;
    listen(port?: number, listeningListener?: () => void): this;
    close(callback?: (err?: Error) => void): this;
    address(): AddressInfo | string | null;
  }
  export function createServer(requestListener: (req: IncomingMessage, res: ServerResponse) => void): Server;
  export function request(url: URL | string, options: RequestOptions, callback: (res: IncomingMessage) => void): ClientRequest;
  const http: {
    createServer: typeof createServer;
    request: typeof request;
  };
  export default http;
}

declare module 'node:https' {
  import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
  export function request(url: URL | string, options: RequestOptions, callback: (res: IncomingMessage) => void): ClientRequest;
  const https: {
    request: typeof request;
  };
  export default https;
}

declare module 'node:zlib' {
  const zlib: {
    deflateRawSync(buf: Uint8Array, options?: { level?: number }): Buffer;
  };
  export default zlib;
}
