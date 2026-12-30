import crypto from "node:crypto";

/** The little CBOR a passkey needs: whole numbers, bytes, text and maps. */
function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === "string") return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("not needed here");
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const sha256 = (b: Buffer | string) => crypto.createHash("sha256").update(b).digest();

interface Opts {
  /** the page's address, as the browser would report it */
  origin: string;
  /** false: the person was there but wasn't checked (no fingerprint or PIN) */
  verified?: boolean;
}

/** A passkey made in software, standing in for Touch ID: it signs exactly what a browser would send. */
export class SoftPasskey {
  readonly id = crypto.randomBytes(16);
  private keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  counter = 0;
  userHandle = "";

  private authData(rpId: string, flags: number, extra: Buffer = Buffer.alloc(0)) {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.counter);
    return Buffer.concat([sha256(rpId), Buffer.from([flags]), count, extra]);
  }

  create(options: { challenge: string; rp: { id?: string }; user: { id: string } }, o: Opts) {
    this.userHandle = options.user.id;
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    const cose = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]));
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.id.length);
    const authData = this.authData(options.rp.id!, 0x41 | (o.verified === false ? 0 : 0x04), Buffer.concat([Buffer.alloc(16), len, this.id, cose]));
    const attestationObject = cbor(new Map<string, unknown>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: b64(JSON.stringify({ type: "webauthn.create", challenge: options.challenge, origin: o.origin, crossOrigin: false })), attestationObject: b64(attestationObject), transports: ["internal"] },
    };
  }

  get(options: { challenge: string; rpId?: string }, o: Opts) {
    this.counter++;
    const authData = this.authData(options.rpId!, 0x01 | (o.verified === false ? 0 : 0x04));
    const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: options.challenge, origin: o.origin, crossOrigin: false }));
    const signature = crypto.sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), this.keys.privateKey);
    return {
      id: b64(this.id),
      rawId: b64(this.id),
      type: "public-key",
      clientExtensionResults: {},
      response: { clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authData), signature: b64(signature), userHandle: this.userHandle },
    };
  }
}
