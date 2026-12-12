const CLIENT_VERSION_RE = /^\d+(?:\.\d+){2,4}(?:_\d{8})?$/;
// QQ build metadata and the WeChat client version are maintained independently.
// 2026-12-10: 网关开始对 1.17.0.4_20261117 回 KickoutNotify「客户端版本过低」，
// 与 muyuewang/qq-farm-bot-404 的 1.18.0.6_20261201 对齐；实号（微信）已验证可正常登录。
// QQ 版本跟随游戏客户端参考版本，随上游更新自动前进，避免漏改硬编码后被踢。
const VERIFIED_CLIENT_VERSION = require('../gameConfig/GameClientReference.json').version;
// 微信侧界面显示 1.18.0.7，但连接参数必须带构建日期的 1.18.0.6_20261201
// （裸 1.18.0.7 会被网关按 code=10「客户端版本过低」踢下线）。
const WECHAT_CLIENT_VERSION = '1.18.0.6_20261201';
const WECHAT_UI_VERSION = '1.18.0.7';
function platformVersion(platform) {
  return platform === 'wx' ? WECHAT_CLIENT_VERSION : VERIFIED_CLIENT_VERSION;
}
function configuredClientVersion(platform, settings) {
  const value = settings?.clientVersion;
  const baseline = platformVersion(platform);
  if (!validClientVersion(value) || (settings.platform && settings.platform !== platform)) return baseline;
  // Settings from an older installation can contain the pre-upgrade QQ build
  // or the version displayed by the miniapp without its connection build date.
  if (value === WECHAT_UI_VERSION || compareClientVersions(value, baseline) < 0) return baseline;
  return value;
}
function isVersionKickout(code, reason) {
  return Number(code) === 10 || /客户端版本过低/.test(String(reason || ''));
}
function validClientVersion(value) { return typeof value === 'string' && value.length <= 64 && CLIENT_VERSION_RE.test(value); }
function compareClientVersions(a, b) {
  const parts = value => { const [version, date] = String(value).split('_'); return [...version.split('.').map(BigInt), ...Array.from({length: Math.max(0, 5 - version.split('.').length)}).fill(0n), BigInt(/^\d{8}$/.test(date || '') ? date : '0')]; };
  const left = parts(a); const right = parts(b);
  for (let i = 0; i < left.length; i++) { if (left[i] > right[i]) return 1; if (left[i] < right[i]) return -1; }
  return 0;
}
function reject(reason) { throw Object.assign(new Error('连接版本同步校验失败'), { code: `SESSION_CLIENT_VERSION_${reason}` }); }
// A version is applied only by the authenticated manager configuration path.
// This helper never sends a game request, reconnects, changes platform, or writes credentials.
function prepareClientRuntime(envelope, { accountId, platform, currentVersion, state = {}, approvedVersions = null, historicalVersions = [] }) {
  if (envelope === undefined) return null; // Legacy business rollback preserves the current host version.
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)
    || Object.keys(envelope).sort().join(',') !== 'accountId,clientVersion,issuer,platform,revision,schema'
    || envelope.schema !== 1 || !validClientVersion(envelope.clientVersion)
    || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(envelope.issuer || '')
    || !Number.isSafeInteger(envelope.revision) || envelope.revision <= 0) reject('INVALID');
  if (typeof envelope.accountId !== 'string' || envelope.accountId !== String(accountId)
    || envelope.platform !== platform || !['qq', 'wx'].includes(platform)) reject('BINDING');
  const same = envelope.clientVersion === currentVersion;
  const older = validClientVersion(currentVersion) && compareClientVersions(envelope.clientVersion, currentVersion) < 0;
  // A separately approved compatibility package may recognize its own prior
  // version during an old kernel's business rollback, without downgrading it.
  if (older && historicalVersions.includes(envelope.clientVersion)) return { apply: false, nextState: { ...state } };
  if (!same && approvedVersions && !approvedVersions.includes(envelope.clientVersion)) reject('UNAPPROVED');
  if (!same && state.issuer === envelope.issuer && envelope.revision < state.revision) reject('STALE');
  return { apply: !same && !older, clientVersion: envelope.clientVersion,
    nextState: { issuer: envelope.issuer, revision: state.issuer === envelope.issuer ? Math.max(state.revision || 0, envelope.revision) : envelope.revision } };
}
module.exports = { platformVersion, configuredClientVersion, isVersionKickout, CLIENT_VERSION_RE, VERIFIED_CLIENT_VERSION, validClientVersion, compareClientVersions, prepareClientRuntime };
