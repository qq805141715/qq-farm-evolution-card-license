var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var service_exports = {};
__export(service_exports, {
  WxCredentialRefreshError: () => WxCredentialRefreshError,
  WxLoginService: () => WxLoginService,
  describeChannelError: () => describeChannelError,
  getWxCredentialSnapshot: () => getWxCredentialSnapshot
});
module.exports = __toCommonJS(service_exports);
var import_http = require("./channels/http");
var import_registry = require("./channels/registry");
var import_types = require("./channels/types");
var import_native_protocol = require("./native-protocol");
var import_device_identity = require("./channels/device-identity");
const { sanitizeWxCredentialError } = require("./credential-errors");
const QR_IMAGE_BASE = "https://open.weixin.qq.com/connect/qrcode/";
const QR_POLL_URL = "https://lp.open.weixin.qq.com/connect/l/qrconnect";
const DEFAULT_CREDENTIAL_EXPIRES_IN_SECONDS = 7200;
class WxCredentialRefreshError extends Error {
  rotatedCredential;
  constructor(message, rotatedCredential) {
    super(message);
    this.name = "WxCredentialRefreshError";
    this.rotatedCredential = rotatedCredential;
  }
}
const STAGE_LABELS = {
  guid_register: "\u626B\u7801\u4F1A\u8BDD\u6FC0\u6D3B",
  oauth_callback: "\u5FAE\u4FE1\u6388\u6743\u56DE\u8C03",
  login_buffer: "\u6362\u53D6\u767B\u5F55\u7968\u636E",
  refresh_token: "\u5237\u65B0\u767B\u5F55\u51ED\u636E",
  transport: "\u6E20\u9053\u901A\u4FE1",
  rpc: "\u6E20\u9053\u6307\u4EE4",
  WXAuth: "\u5FAE\u4FE1\u6388\u6743",
  RefreshToken: "\u5237\u65B0\u6388\u6743"
};
const KNOWN_ERRORS = [
  [/receive pong/i, "\u626B\u7801\u4F1A\u8BDD\u6FC0\u6D3B\u672A\u6536\u5230\u7F51\u5173\u5E94\u7B54\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5"],
  [/state is invalid/i, "\u626B\u7801\u4F1A\u8BDD\u72B6\u6001\u6821\u9A8C\u5931\u8D25\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u4E8C\u7EF4\u7801\u518D\u626B"]
];
function describeChannelError(channel, error) {
  if (error instanceof import_types.ChannelExchangeError) {
    const stage = STAGE_LABELS[error.stage] || error.stage;
    const httpStatus = /\bHTTP (\d{3})\b/.exec(error.message)?.[1];
    const missingField = /did not provide (openid|access token)/i.exec(error.message)?.[1];
    const detail = httpStatus ? `HTTP ${httpStatus}` : missingField ? `\u7F3A\u5C11 ${missingField}` : "";
    const suffix = error.code !== null ? `\uFF08\u4EE3\u7801 ${error.code}${detail ? `\uFF0C${detail}` : ""}\uFF09` : detail ? `\uFF08${detail}\uFF09` : "";
    for (const [pattern, text] of KNOWN_ERRORS) {
      if (pattern.test(error.message)) return `${channel.label}${text}`;
    }
    if (error.stage === "oauth_callback" && error.code === -107) {
      if (!(0, import_device_identity.hasDeviceIdentity)()) {
        return `${channel.label}\u8BBE\u5907\u8EAB\u4EFD\u672A\u901A\u8FC7\u6821\u9A8C\uFF08-107\uFF09\uFF0C\u8BF7\u5148\u8FD0\u884C tools/wx-import-identity.cjs \u5BFC\u5165\u672C\u673A\u5B98\u65B9\u5BA2\u6237\u7AEF\u6293\u5305`;
      }
      return `${channel.label}\u8BBE\u5907\u8EAB\u4EFD\u672A\u901A\u8FC7\u6821\u9A8C\uFF08-107\uFF09\uFF0C\u8BF7\u91CD\u65B0\u6293\u5305\u5BFC\u5165\u672C\u673A\u8BBE\u5907\u8EAB\u4EFD\u540E\u91CD\u8BD5`;
    }
    return `${channel.label}${stage}\u5931\u8D25${suffix}`;
  }
  const message = String(error?.message || error || "").trim();
  for (const [pattern, text] of KNOWN_ERRORS) {
    if (pattern.test(message)) return text;
  }
  return sanitizeWxCredentialError(error);
}
function positiveSeconds(value, fallback = DEFAULT_CREDENTIAL_EXPIRES_IN_SECONDS) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
function toSnapshot(credential) {
  const expiresIn = positiveSeconds(credential.expiresIn);
  const expiresAt = Number(credential.expiresAt) || Date.now() + expiresIn * 1e3;
  return {
    openid: String(credential.openid || "").trim(),
    loginBuffer: String(credential.loginBuffer || "").trim(),
    refreshToken: String(credential.refreshToken || "").trim(),
    accessToken: String(credential.accessToken || "").trim(),
    loginType: String(credential.loginType || "WX").trim() || "WX",
    expiresAt,
    expiresIn,
    observedAt: Number(credential.observedAt) || Date.now(),
    provider: credential.provider,
    hostAppId: String(credential.hostAppId || "").trim() || void 0,
    providerData: credential.providerData
  };
}
function fromSnapshot(credential, channel) {
  return {
    provider: credential.provider || "appstore",
    openid: String(credential.openid || "").trim(),
    unionid: "",
    nickname: "",
    loginBuffer: String(credential.loginBuffer || "").trim(),
    accessToken: String(credential.accessToken || "").trim(),
    refreshToken: String(credential.refreshToken || "").trim(),
    loginType: String(credential.loginType || "WX").trim() || "WX",
    expiresAt: Number(credential.expiresAt) || 0,
    expiresIn: positiveSeconds(credential.expiresIn),
    observedAt: Number(credential.observedAt) || Date.now(),
    hostAppId: String(credential.hostAppId || channel.hostAppId || ""),
    providerData: credential.providerData
  };
}
function getWxCredentialSnapshot(session) {
  const openid = String(session?.openid || "").trim();
  const loginBuffer = String(session?.loginBuffer || "").trim();
  if (!openid || !loginBuffer) throw new Error("WeChat login credential is incomplete");
  return toSnapshot({
    provider: session.channel,
    openid,
    unionid: String(session.unionid || ""),
    nickname: String(session.nickname || ""),
    loginBuffer,
    accessToken: String(session.accessToken || ""),
    refreshToken: String(session.refreshToken || ""),
    loginType: String(session.loginType || "WX"),
    expiresAt: Number(session.expiresAt) || 0,
    expiresIn: positiveSeconds(session.expiresIn),
    observedAt: Number(session.observedAt) || Date.now(),
    hostAppId: String(session.hostAppId || ""),
    providerData: session.providerData
  });
}
class WxLoginService {
  resolveChannel;
  constructor(resolveChannel = import_registry.getChannel) {
    this.resolveChannel = resolveChannel;
  }
  async createQrSession(channelId) {
    const channel = this.resolveChannel(channelId);
    if (channel.login) return channel.login.createQrSession();
    const jar = new import_http.CookieJar();
    const spec = await channel.buildOAuth();
    if (spec.cookies) (0, import_device_identity.seedDeviceCookies)(jar, spec.cookies);
    const page = await (0, import_http.httpRequest)(spec.url, jar, { headers: spec.headers });
    if (page.status < 200 || page.status >= 300) {
      throw new Error(`Unable to create WeChat QR session (HTTP ${page.status})`);
    }
    const uuid = /\/connect\/qrcode\/([^"'>\s]+)/.exec(page.body.toString("utf8"))?.[1];
    if (!uuid) throw new Error("Unable to parse the WeChat QR session");
    const qr = await (0, import_http.httpRequest)(`${QR_IMAGE_BASE}${encodeURIComponent(uuid)}`, jar, { headers: spec.headers });
    if (qr.status < 200 || qr.status >= 300) {
      throw new Error(`Unable to download WeChat QR image (HTTP ${qr.status})`);
    }
    return {
      session: { channel: channel.id, state: spec.state, jar, uuid, requestHeaders: spec.headers },
      qr: qr.body
    };
  }
  async poll(session) {
    if (session.oauthCode) return "authorized";
    const sessionChannel = this.resolveChannel(session.channel);
    if (sessionChannel.login) return sessionChannel.login.poll(session);
    const params = new URLSearchParams({ uuid: session.uuid });
    if (session.lastPollCode === "404") params.set("last", "404");
    const pollHeaders = session.requestHeaders ? { ...session.requestHeaders, Referer: "https://open.weixin.qq.com/", Accept: "*/*" } : void 0;
    const response = await (0, import_http.httpRequest)(`${QR_POLL_URL}?${params}`, session.jar, {
      timeout: 35e3,
      headers: pollHeaders
    });
    if (response.status < 200 || response.status >= 300) throw new Error(`WeChat QR polling failed (HTTP ${response.status})`);
    const body = response.body.toString("utf8");
    const errcode = /wx_errcode\s*=\s*(\d+)/.exec(body)?.[1];
    if (errcode) session.lastPollCode = errcode;
    if (errcode === "408") return "waiting";
    if (errcode === "404") return "scanned";
    if (errcode === "403") return "cancelled";
    if (errcode === "402") return "expired";
    if (errcode === "405") {
      const code = /wx_code\s*=\s*'([^']+)'/.exec(body)?.[1];
      if (!code) throw new Error("WeChat authorization response did not include a code");
      console.warn("[wx-login-diag] poll authorized", {
        channel: session.channel,
        uuid: session.uuid,
        code: `${code.length}:${code.slice(0, 3)}***${code.slice(-3)}`
      });
      session.oauthCode = code;
      return "authorized";
    }
    throw new Error("Unrecognized WeChat QR polling response");
  }
  /** 用渠道换扫码 Code 为 loginBuffer；成功后才把字段写回 session。 */
  async confirm(session) {
    const channel = this.resolveChannel(session.channel);
    if (channel.login) {
      let credential2;
      try {
        credential2 = await channel.login.confirm(session);
      } catch (error) {
        throw new Error(describeChannelError(channel, error));
      }
      const snapshot2 = toSnapshot(credential2);
      if (!snapshot2.openid || !snapshot2.loginBuffer) {
        throw new Error(`${channel.label}\u8FD4\u56DE\u7684\u5FAE\u4FE1\u51ED\u636E\u4E0D\u5B8C\u6574`);
      }
      session.providerData = snapshot2.providerData;
      session.hostAppId = snapshot2.hostAppId;
      session.openid = snapshot2.openid;
      session.nickname = String(credential2.nickname || "");
      session.unionid = String(credential2.unionid || "");
      session.loginBuffer = snapshot2.loginBuffer;
      session.refreshToken = snapshot2.refreshToken;
      session.accessToken = snapshot2.accessToken;
      session.loginType = snapshot2.loginType;
      session.expiresIn = snapshot2.expiresIn;
      session.expiresAt = snapshot2.expiresAt;
      session.observedAt = snapshot2.observedAt;
      session.jar?.clear();
      session.cookies?.clear();
      return { openid: snapshot2.openid, loginBuffer: snapshot2.loginBuffer, credential: snapshot2 };
    }
    if (!session.oauthCode) throw new Error("Waiting for scan authorization");
    let credential;
    try {
      credential = await channel.exchange(session.oauthCode, { jar: session.jar, state: session.state });
    } catch (error) {
      throw new Error(describeChannelError(channel, error));
    }
    const snapshot = toSnapshot(credential);
    if (!snapshot.openid || !snapshot.loginBuffer) {
      throw new Error(`${channel.label}\u8FD4\u56DE\u7684\u5FAE\u4FE1\u51ED\u636E\u4E0D\u5B8C\u6574`);
    }
    session.providerData = snapshot.providerData;
    session.hostAppId = snapshot.hostAppId;
    session.openid = snapshot.openid;
    session.nickname = String(credential.nickname || "");
    session.unionid = String(credential.unionid || "");
    session.loginBuffer = snapshot.loginBuffer;
    session.refreshToken = snapshot.refreshToken;
    session.accessToken = snapshot.accessToken;
    session.loginType = snapshot.loginType;
    session.expiresIn = snapshot.expiresIn;
    session.expiresAt = snapshot.expiresAt;
    session.observedAt = snapshot.observedAt;
    session.jar.clear();
    return { openid: snapshot.openid, loginBuffer: snapshot.loginBuffer, credential: snapshot };
  }
  async issueCode(session, appId, options = {}) {
    if (!session.loginBuffer) throw new Error("WeChat login session has not been confirmed");
    const provider = String(session.provider || session.channel || "").trim();
    if (provider) {
      const channel = this.resolveChannel(provider);
      if (channel.id === provider && channel.login?.issueCode) {
        return channel.login.issueCode(session, appId, options);
      }
    }
    return (0, import_native_protocol.getNativeWxLoginCode)(session.loginBuffer, appId, options?.isCurrent);
  }
  /**
   * 按渠道刷新长凭据。服务端轮换成功后，即使随后换 loginBuffer 失败，
   * 调用方也必须通过 onCredentialsRefreshed 或 rotatedCredential 保存新 token。
   */
  async refreshLoginBuffer(credential, options = {}) {
    const provider = credential?.provider || "appstore";
    const channel = this.resolveChannel(provider);
    if (!channel.canRefresh) {
      throw new Error(`${channel.label}\u6E20\u9053\u4E0D\u652F\u6301\u81EA\u52A8\u8FDE\u56DE\uFF0C\u6389\u7EBF\u540E\u9700\u8981\u91CD\u65B0\u626B\u7801`);
    }
    const base = fromSnapshot(credential, channel);
    let checkpoint = null;
    let rotatedTokens = false;
    const onRotated = async (next) => {
      rotatedTokens = next.refreshToken !== base.refreshToken || next.accessToken !== base.accessToken;
      checkpoint = { ...toSnapshot({ ...next, loginBuffer: base.loginBuffer }), rotated: rotatedTokens };
      if (typeof options.onCredentialsRefreshed === "function") {
        await options.onCredentialsRefreshed(checkpoint);
      }
    };
    let refreshed = null;
    try {
      const runner = channel.refresh;
      if (!runner) throw new Error(`${channel.label}\u6E20\u9053\u4E0D\u652F\u6301\u5237\u65B0\u51ED\u636E`);
      refreshed = await runner.call(channel, base, {
        jar: new import_http.CookieJar(),
        state: "",
        onRotated,
        shouldContinue: options.shouldContinue,
        now: options.now,
        timeoutMs: options.timeoutMs
      });
    } catch (error) {
      if (error instanceof import_types.ChannelExchangeError && error.code === 40030) {
        throw new WxCredentialRefreshError(`${channel.label}\u6388\u6743\u5DF2\u5931\u6548\uFF0C\u9700\u8981\u91CD\u65B0\u626B\u7801`, checkpoint || void 0);
      }
      throw new WxCredentialRefreshError(describeChannelError(channel, error), checkpoint || void 0);
    }
    if (typeof options.shouldContinue === "function" && !options.shouldContinue()) {
      throw new WxCredentialRefreshError("\u5FAE\u4FE1\u51ED\u8BC1\u5237\u65B0\u5DF2\u53D6\u6D88", checkpoint || void 0);
    }
    if (!refreshed) throw new WxCredentialRefreshError("\u5FAE\u4FE1\u51ED\u8BC1\u5237\u65B0\u672A\u8FD4\u56DE\u7ED3\u679C", checkpoint || void 0);
    return { ...toSnapshot(refreshed), rotated: rotatedTokens };
  }
  /**
   * 应用宝2后台静默续期：只滚动 OAuth token，不取 loginBuffer、不申请游戏 Code。
   * 成功轮换的 token 通过 onCredentialsRefreshed 在方法返回前交给调用方落盘。
   */
  async refreshOAuthToken(credential, options = {}) {
    const provider = credential?.provider || "appstore";
    const channel = this.resolveChannel(provider);
    const runner = channel.refreshTokensOnly;
    if (!runner) {
      throw new Error(`${channel.label}\u6E20\u9053\u4E0D\u652F\u6301\u53EA\u6EDA\u52A8 token\uFF0C\u6389\u7EBF\u540E\u9700\u8981\u91CD\u65B0\u626B\u7801`);
    }
    const base = fromSnapshot(credential, channel);
    let refreshed;
    try {
      refreshed = await runner.call(channel, base, {
        now: options.now,
        timeoutMs: options.timeoutMs
      });
    } catch (error) {
      throw new WxCredentialRefreshError(describeChannelError(channel, error));
    }
    if (!refreshed) throw new WxCredentialRefreshError("\u5FAE\u4FE1\u51ED\u8BC1\u5237\u65B0\u672A\u8FD4\u56DE\u7ED3\u679C");
    const snapshot = toSnapshot({ ...refreshed, loginBuffer: refreshed.loginBuffer || base.loginBuffer });
    const rotated = snapshot.refreshToken !== base.refreshToken || snapshot.accessToken !== base.accessToken;
    const checkpoint = { ...snapshot, rotated };
    if (typeof options.onCredentialsRefreshed === "function") {
      await options.onCredentialsRefreshed(checkpoint);
    }
    if (typeof options.shouldContinue === "function" && !options.shouldContinue()) {
      throw new WxCredentialRefreshError("\u5FAE\u4FE1\u51ED\u8BC1\u5237\u65B0\u5DF2\u53D6\u6D88", checkpoint);
    }
    return { ...snapshot, rotated };
  }
  destroy(session) {
    session.registration?.release();
    session.registration = void 0;
    session.guid = void 0;
    session.oauthCallbackAttempted = void 0;
    session.oauthCallbackComplete = void 0;
    session.cookies?.clear();
    session.cookies = void 0;
    session.jar?.clear();
    session.oauthCode = void 0;
    session.openid = void 0;
    session.nickname = void 0;
    session.loginBuffer = void 0;
    session.refreshToken = void 0;
    session.accessToken = void 0;
    session.loginType = void 0;
    session.expiresAt = void 0;
    session.expiresIn = void 0;
    session.observedAt = void 0;
    session.providerData = void 0;
    session.hostAppId = void 0;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  WxCredentialRefreshError,
  WxLoginService,
  describeChannelError,
  getWxCredentialSnapshot
});
