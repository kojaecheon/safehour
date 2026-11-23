// 보호자 스냅샷과 PIN 암호화: 공개 진입점 (AX-313 · docs/business-rules.md '보호자', docs/security.md '보호자 링크')
//
// 순수 모듈이다. 화면(AX-320)과 저장소(AX-312)가 함께 쓴다.
// 서버로 아무것도 보내지 않고, 브라우저 저장소를 직접 쓰지 않는다(잠금 저장소는 주입).

export { GUARDIAN_ERROR, GuardianError } from './errors.js';
export { patientDeadlineDays, patientReturnsOf } from './deadlines.js';
export {
  EMERGENCY_NUMBERS,
  GUARDIAN_LANGS,
  GUARDIAN_SNAPSHOT_VERSION,
  GUARDIAN_WINDOW_DAYS,
  HOSPITAL_RETURN_LABEL,
  buildGuardianSnapshot,
  guardianCoverage,
  isSnapshotExpired,
  normalizeGuardianSnapshot,
  toInstantMs,
} from './snapshot.js';
export {
  IV_BYTES,
  PBKDF2_ITERATIONS,
  PIN_LENGTH,
  SALT_BYTES,
  TAG_BYTES,
  decryptSnapshot,
  encryptSnapshot,
  isGuardianFragment,
  isValidPin,
} from './crypto.js';
export { PLAINTEXT_FORMAT, decodeSnapshotPlaintext, encodeSnapshotPlaintext } from './encoding.js';
export {
  GUARDIAN_LINK_BUDGET_CHARS,
  GUARDIAN_PATH,
  PASTE_MAX_CHARS,
  buildGuardianLink,
  fragmentFromPasted,
  measureGuardianLink,
  parseGuardianLink,
} from './link.js';
export { PIN_LOCKOUT_KEY_PREFIX, createPinLockout, pinLockoutKey } from './lockout.js';
export {
  MAX_ENDPOINT_CHARS,
  PUSH_PATHS,
  SUB_ID_RE,
  muteRequest,
  readConfigData,
  readMuteData,
  readStatusData,
  readSubscribeData,
  remindRequest,
  statusRequest,
  subscribeRequest,
  unremindRequest,
  unsubscribeRequest,
} from './pushRequests.js';
export { unlockSnapshot } from './unlock.js';
