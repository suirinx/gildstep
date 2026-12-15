# 星阶 · Gildstep Sync Protocol v1 (`syncProtocolVersion = 1`)

> **Status**: Frozen Contract (`v1.0.0`)
> **Single-Source Version Lock**: `syncProtocolVersion = 1` · `schemaVersion = 1` · `rulesVersion = 1`
> **Cross-Language Test Fixtures**: `docs/financial-golden-vectors.json` · `docs/sync-crypto-golden-vectors.json` · `docs/schema-v1.sql`

---

## 1. Design Principles, Layering & Sync/Backup Separation

### 1.1 Permanent Product Invariants
1. **Immediate Commit on Any Device**: Any valid financial entry confirmed by the user on any unlocked device (Windows Desktop or Android) commits immediately into that device's local SQLite ledger (`gildstep.db` / `gildstep_ledger.db`) and refreshes all holdings, cash, and returns without waiting for manual approval on another device.
2. **Zero Silent Data Loss or Fabrication**: Network partitions, concurrent edits, oversells, missing quotes/FX, clock skew, or storage corruption MUST NEVER silently delete, overwrite, clamp, or fabricate financial records.
3. **Zero-Barrier Offline First**: Core portfolio accounting works 100% offline with zero registration, zero cloud account, and zero paired devices.

### 1.2 Four Hard Dependency Boundaries
1. **Financial Kernel Layer** (`money`, `instrumentIdentity`, `ordering`, `ledger`, `accounting`, `returns`, `attribution`): Pure deterministic fixed-scale `BigInt`/`BigInteger` functions. Zero dependencies on UI, network, or SQLite.
2. **Sync Core Layer** (`SyncCoordinator`, `OperationStore`, `OperationValidator`, `MergeEngine`, `ConflictResolver`, `CheckpointService`, `DeviceRegistry`, `KeyManager`, `RecoveryService`): Operates exclusively on encrypted `GSOP1` frames, canonical Operation Log v1 records, and `SyncTransport` abstractions. Zero dependencies on Google Drive, Tailscale, WebDAV, or HTTP specifics.
3. **Transport Adapter Layer** (`SyncTransport` implementations + 6 isolated `NetworkPolicy` silos): Moves opaque encrypted binary blobs and progress heads. Zero understanding of trades, holdings, currencies, or financial semantics.
4. **UI Layer**: Never queries or mutates SQLite directly; interacts strictly through typed services/repositories/IPC.

### 1.3 Strict Separation of Sync vs. Backup
- **Sync** replicates immutable end-to-end encrypted operation logs (`GSOP1`) and full-history compacted checkpoints across devices so multi-device edits converge cleanly.
- **Backup** preserves point-in-time recoverable ledger snapshots independent of sync:
  - **4 Automatic Local Backup Triggers**: (1) daily automatic backup, (2) pre-schema-migration, (3) pre-batch-import, (4) pre-bulk historical recalculation. When no Recovery Passphrase has been set yet, automatic backups are stored as verified SQLite snapshots inside the app-private `backups/auto/` directory; once a Recovery Passphrase is set, automatic backups are stored as passphrase-encrypted `.gsbackup` files.
  - **Manual & Cloud Visible Backups** (local export or opt-in Google Drive `drive.file` visible folder): **ALWAYS** mandatory Recovery-Passphrase-encrypted `.gsbackup` archives (`GSBACKUP` frame).

---

## 2. Operation Log v1 Specification

### 2.1 Complete Operation Field Contract
Every logical change to synced ledger state is persisted as an immutable row in `ledger_operations` and serialized as a canonical UTF-8 JSON object before encryption:

| Field | Type | Constraints & Semantics |
| :--- | :--- | :--- |
| `protocolVersion` | `integer` | MUST be `1`. |
| `ledgerId` | `string` | 32-byte random lowercase 64-char hex opaque vault identifier. |
| `operationId` | `string` | UUIDv7 string. Globally unique identifier ONLY — **NEVER** used for economic ordering. |
| `keyEpoch` | `integer` | Strictly positive integer (`>= 1`), identifying which `VaultMasterKey(keyEpoch)` encrypts this operation's transport envelope. |
| `actorId` | `string` | Lowercase 64-char hex `SHA-256(raw32ByteEd25519PublicKey)` of the originating device. |
| `actorEpoch` | `integer` | Strictly positive integer (`>= 1`). **MUST increment (or mint a brand-new `actorId`) after app reinstall, backup restore, or device clone.** Reusing `(actorId, actorEpoch, actorSequence)` is forbidden. |
| `actorSequence` | `integer` | Strictly monotonic integer starting at `1` per `(actorId, actorEpoch)`. |
| `dependencies` | `Record<string, number>` | Causal version vector mapping `"${actorId}:${actorEpoch}"` -> highest causally observed `actorSequence` at creation time. |
| `hlc` | `string` | Hybrid Logical Clock `"<ISO-UTC-ms>-<4-hex-counter>-<actorIdPrefix8>"`. Used **strictly** for non-economic display/LWW tie-breaking and conflict diagnostics — **NEVER** for economic settlement ordering. |
| `batchId` | `string \| null` | Shared UUID grouping atomic multi-leg operations (e.g., cross-account / cross-currency transfers, DRIP). |
| `batchSize` | `integer \| null` | Total leg count (`>= 2`) when `batchId != null`, else `null`. |
| `batchIndex` | `integer \| null` | Zero-based leg index (`0 .. batchSize - 1`) when `batchId != null`, else `null`. |
| `baseVersion` | `string \| null` | Optimistic concurrency baseline (`operationHash` of the target entity version being edited/reversed, or `null` for creates). |
| `businessDate` | `string` | Economic/exchange calendar date `YYYY-MM-DD`, explicitly decoupled from `recordedAtUtc`. |
| `intradaySequence` | `integer \| null` | Optional user-specified explicit sequence within `businessDate`. Local `MAX+1` auto-assignment is **forbidden**. |
| `rulesVersion` | `integer` | Financial calculation rules version; MUST be `1`. |
| `opType` | `string` | Operation type enum (see §2.2). |
| `entityType` | `string` | Target entity domain (`account`, `instrument`, `asset`, `ledger_event`, `corporate_action`, `holdings_snapshot`, `cash_checkpoint`, `calibration_entry`, `reconciliation_lock`, `goal`, `dca_plan`, `obligation`, `watchlist_item`, `alert_rule`, `tag`, `fund_disclosure`, `rebalance_target`, `csv_import_preset`, `conflict`, `device`). |
| `entityId` | `string` | Canonical entity identifier (UUID or deterministic key). |
| `payload` | `object` | Domain payload using **canonical decimal strings** for all quantities (`8` dp), unit prices (`6` dp), FX rates (`6` dp), and monetary amounts (`2` dp for CNY/USD/HKD/EUR/GBP/SGD; `0` dp integer strings for JPY/KRW). Zero floats on wire. |
| `recordedAtUtc` | `string` | RFC 3339 UTC timestamp (`YYYY-MM-DDTHH:mm:ss.sssZ`) when recorded locally. |
| `previousHash` | `string` | Previous `operationHash` in the `(actorId, actorEpoch)` hash chain (`"0".repeat(64)` for `actorSequence === 1`). |
| `operationHash` | `string` | Lowercase 64-char hex `SHA-256(utf8(canonicalJson(opWithoutHashAndSignature)))`. |
| `actorSignatureB64` | `string` | Base64 64-byte Ed25519 signature by `actorId` over `utf8("gildstep-op-v1:") \|\| hexToBytes(operationHash)`. |

### 2.2 Supported `opType` Enumeration
- **Economic Events**: `BUY`, `SELL`, `DIVIDEND`, `INTEREST`, `DIVIDEND_TAX_ADJUSTMENT`, `DRIP`, `FEE`, `SPLIT`, `CORPORATE_ACTION`, `TRANSFER_INTERNAL`, `TRANSFER_EXTERNAL`, `OPENING_POSITION`, `OPENING_SNAPSHOT`, `LEGACY_MATCHED`, `DEPOSIT`, `WITHDRAW`, `CONTRIBUTION`, `REDEMPTION`, `VALUATION`, `FUND_SUBSCRIBE_PENDING`, `FUND_SUBSCRIBE_CONFIRM`, `REPAYMENT`, `CALIBRATION`, `ADJUSTMENT`, `REVERSAL`, `EDIT_ECONOMIC`, `EDIT_NON_ECONOMIC`
- **Structural Entities**: `ACCOUNT_CREATE`, `ACCOUNT_UPDATE`, `ACCOUNT_ARCHIVE`, `INSTRUMENT_UPSERT`, `ASSET_UPSERT`, `HOLDINGS_SNAPSHOT_SET`, `CASH_CHECKPOINT_SET`, `RECONCILIATION_LOCK_SET`, `RECONCILIATION_LOCK_RELEASE`
- **CRDT Sets & Planning/Analytics**: `TAG_ADD`, `TAG_REMOVE`, `WATCHLIST_ADD`, `WATCHLIST_REMOVE`, `GOAL_UPSERT`, `DCA_PLAN_UPSERT`, `OBLIGATION_UPSERT`, `ALERT_RULE_UPSERT`, `FUND_DISCLOSURE_UPSERT`, `REBALANCE_TARGET_UPSERT`, `CSV_PRESET_UPSERT`
- **Sync Governance**: `CONFLICT_RESOLVE`, `DEVICE_PAIR`, `DEVICE_REVOKE`, `KEY_EPOCH_ROTATE`

### 2.3 Canonical JSON Serialization & Hash Chain
To guarantee byte-identical `operationHash` across TypeScript and Kotlin:
1. All object keys are recursively sorted in ascending UTF-16 / ASCII code-unit order (`a < b ? -1 : a > b ? 1 : 0`).
2. `null` fields are preserved explicitly as `null`; `undefined` fields are omitted.
3. Serialized with compact JSON (zero whitespace outside strings), UTF-8 encoded.
4. `operationHash = SHA-256(utf8(canonicalJson(opWithoutOperationHashAndActorSignature)))`.
5. Each device maintains a tamper-evident hash chain: `op[k].previousHash === op[k-1].operationHash` for `actorSequence = k > 1`, and `"0".repeat(64)` for `k === 1`. Any break in `previousHash` or mismatch in `operationHash` triggers immediate quarantine (Conflict Case #14).

### 2.4 Clock-Free Deterministic Intraday Total Ordering
To satisfy Gate #23 (economic settlement independent of skewed device clocks and UUIDv7 wall timestamps), active operations are ordered deterministically:
1. `businessDate ASC` (`YYYY-MM-DD`).
2. Within the same `businessDate`, **causal dependency partial order** (via Kahn topological sort over `dependencies` version vector and same-`(actorId, actorEpoch)` `actorSequence`).
3. Among causally ready operations, optional user-explicit `intradaySequence ASC` (any non-null `intradaySequence` strictly precedes `null`, ensuring strict weak ordering / transitivity).
4. Deterministic financial operation priority rank:
   - `10`: `CORPORATE_ACTION`, `SPLIT`
   - `20`: `OPENING_SNAPSHOT`, `OPENING_POSITION`, `LEGACY_MATCHED`, `TRANSFER_EXTERNAL`, `DEPOSIT`, `BUY`, `CONTRIBUTION`, `FUND_SUBSCRIBE_PENDING`, `FUND_SUBSCRIBE_CONFIRM`, `TRANSFER_INTERNAL`
   - `30`: `DIVIDEND`, `INTEREST`, `DRIP`, `DIVIDEND_TAX_ADJUSTMENT`
   - `40`: `SELL`, `WITHDRAW`, `REDEMPTION`, `REPAYMENT`
   - `50`: `FEE`, `ADJUSTMENT`, `VALUATION`, `CALIBRATION`, `REVERSAL`
5. Final clock-free tie-breaker: **`operationHash ASC`** (lowercase 64-char hex lexicographical order).

### 2.5 Strict `OperationValidator` Rules (Zero Guesswork)
`OperationValidator` MUST validate every incoming operation before it can move from `Received` to `Validated`:
- Verify `protocolVersion === 1`, `ledgerId === localLedgerId`, `rulesVersion === 1`.
- Verify `actorId` belongs to a known `active` (non-revoked) device in `trusted_devices` (or is valid prior to the device's revocation epoch/cutoff), and verify `actorSignatureB64` against the device's pinned Ed25519 public key.
- Recompute `operationHash` from canonical JSON; reject & quarantine on mismatch (Case #14).
- Validate `opType` against known v1 enum; unknown future `opType` -> quarantine safely with upgrade prompt (Case #13), NEVER coerce to `BUY`!
- Validate all decimal strings against strict fixed-scale bounds (`PRICE_SCALE = 1e6`, `QTY_SCALE = 1e8`, `FX_SCALE = 1e6`, currency minor decimals `2` or `0`); zero defaulting missing quantity to `1` and zero silent truncation.
- Validate referential integrity: if `accountId`, `assetId`, `instrumentId`, or `reversesEventId` is not yet present locally, park the operation in `Pending` (`pending_reason = 'MISSING_PREREQUISITE_ENTITY'`) — NEVER fall back to `accounts[0]`!

---

## 3. Cryptography, Key Hierarchy, `keyEpoch` & Passphrase-Authorized Revocation

All constructions below are pinned by byte-exact vectors in `docs/sync-crypto-golden-vectors.json`.

### 3.1 Cross-Language Key Encodings (Node `crypto` <-> Kotlin BouncyCastle 1.79)
- Wire & database formats store raw 32-byte Ed25519/X25519 public keys in Base64.
- When importing raw 32-byte keys into Node.js `crypto`, prepend the fixed RFC 8410 ASN.1 DER prefixes:
  - Ed25519 PKCS#8 (16B): `302e020100300506032b657004220420`
  - Ed25519 SPKI (12B): `302a300506032b6570032100`
  - X25519 PKCS#8 (16B): `302e020100300506032b656e04220420`
  - X25519 SPKI (12B): `302a300506032b656e032100`
- On Android Kotlin, pass the raw 32-byte arrays directly to BouncyCastle `Ed25519PrivateKeyParameters` / `Ed25519PublicKeyParameters` / `X25519PrivateKeyParameters` / `X25519PublicKeyParameters`.

### 3.2 Passphrase KDF & On-Demand Recovery Passphrase Lifecycle
- **KDF Parameters (Locked)**: `scrypt(password = utf8(passphrase.normalize('NFC')), salt = 16B random, N = 16384, r = 8, p = 1, dkLen = 32)`. Logical memory cost = `16 MiB`; reject untrusted headers whose `128 * N * r * p > 32 MiB` (OpenSSL `maxmem = 64 MiB`).
- **Zero-Friction Cold Start**: Creating a fresh offline vault silently generates a 32-byte cryptographically random `VaultMasterKey(keyEpoch = 1)` and wraps it locally using Windows DPAPI (`safeStorage`) or Android Keystore (`AES/GCM/NoPadding`). No passphrase prompt blocks first-run onboarding.
- **On-Demand Recovery Passphrase**: Prompted only when the user first enables Google Drive / WebDAV / Folder sync or exports a portable `.gsbackup`.
  - Wrapping `VaultMasterKey(keyEpoch)` with the Recovery Passphrase:
    - `kdfKey = scrypt(passphrase, wrapSalt16, 16384, 8, 1, 32)`
    - `wrapKey = HKDF-SHA256(ikm = kdfKey, salt = hexToBytes(ledgerId), info = utf8("gildstep-v1-master-key-wrap:" + keyEpoch), len = 32)`
    - `aad = utf8("gildstep-v1-master-key-envelope:" + ledgerId + ":" + keyEpoch)`
    - `AES-256-GCM(key = wrapKey, iv = random12B, aad = aad, plaintext = VaultMasterKey(keyEpoch))`
  - Changing the Recovery Passphrase ONLY re-wraps the master key envelope and signs a new `AdminRevocationKey` rotation record — historical operation logs never require re-encryption.
- **Direct Tailscale/LAN Pairing Transfer**: After the Noise-style handshake and user confirmation of the 6-digit SAS code, the existing device transfers the active `vault_key_ring` epochs inside the authenticated encrypted pairing session. Pairing QR codes NEVER contain the Recovery Passphrase or any `VaultMasterKey`.

### 3.3 HKDF-SHA256 4 Domain-Separated Subkeys per `keyEpoch`
For every `keyEpoch >= 1`, derive 4 strictly separated 32-byte subkeys using `HKDF-SHA256(ikm = VaultMasterKey(keyEpoch), salt = hexToBytes(ledgerId), info = utf8(label), len = 32)`:

| Subkey | HKDF `info` String (UTF-8) | Usage |
| :--- | :--- | :--- |
| `opEncKey` | `"gildstep-v1-op-enc-key"` | Encrypts `GSOP1` `op_batch`, `head`, and `ack` frames |
| `checkpointEncKey` | `"gildstep-v1-checkpoint-enc-key"` | Encrypts `GSOP1` `checkpoint` frames |
| `backupEncKey` | `"gildstep-v1-backup-enc-key"` | Vault-scoped backup integrity / internal wrapping |
| `deviceMgmtSubkey` | `"gildstep-v1-device-mgmt-subkey"` | Auxiliary device-registry metadata protection (NEVER authorizes device revocation!) |

### 3.4 Passphrase-Derived `AdminRevocationKey` & Forward Key-Epoch Rotation (`keyEpoch + 1`)
Because passive cloud stores (Google Drive, WebDAV, SAF Folder) cannot enforce server-side revocation ACLs, a stolen/lost paired device still possesses `VaultMasterKey(epoch)` and its own Ed25519 key. Therefore:
1. **Admin Root Authority**: When the Recovery Passphrase is established, the vault generates a random 16-byte `adminSalt` (persisted in `app_meta` and `bootstrap/epoch-1.bin`) and derives the `AdminRevocationKey` Ed25519 keypair:
   - `adminKdf = scrypt(passphrase, adminSalt, 16384, 8, 1, 32)`
   - `adminSeed = HKDF-SHA256(ikm = adminKdf, salt = hexToBytes(ledgerId), info = utf8("gildstep-v1-admin-revocation-ed25519-seed"), len = 32)`
   - `AdminRevocationKey = Ed25519(seed = adminSeed)`
   - Only `adminPublicKeyB64` and `adminSaltB64` are persisted on devices. The private seed and passphrase are NEVER stored on disk and are zeroed immediately after use.
2. **Revoking a Lost Device & Rotating `keyEpoch -> keyEpoch + 1`**:
   - The user re-enters their Recovery Passphrase on a surviving device.
   - The device re-derives `AdminRevocationKey` and verifies its public key matches the vault's pinned `adminPublicKeyB64`.
   - The device generates a fresh 32-byte `VaultMasterKey(newEpoch)` and a fresh ephemeral X25519 keypair `(ephPriv, ephPub)`.
   - For each **surviving (non-revoked)** trusted device `d` with pinned X25519 public key `pub_d`:
     - `sharedSecret_d = X25519(ephPriv, pub_d)`
     - `wrapKey_d = HKDF-SHA256(ikm = sharedSecret_d, salt = ephPub \|\| pub_d, info = utf8("gildstep-v1-epoch-wrap:" + ledgerId + ":" + newEpoch), len = 32)`
     - `aad_d = utf8("gildstep-v1-epoch-recipient:" + ledgerId + ":" + newEpoch + ":" + d.deviceId)`
     - `wrappedKey_d = AES-256-GCM(wrapKey_d, random12B, aad_d, VaultMasterKey(newEpoch))`
   - Revoked device IDs are strictly EXCLUDED from `recipients[]`.
   - A `passphraseEnvelope` for `VaultMasterKey(newEpoch)` is included for future disaster recovery / new device onboarding.
   - The canonical JSON `epochBundlePayload` is hashed (`epochHash = SHA-256(utf8(canonicalJson(epochBundlePayload)))`) and signed by `AdminRevocationKey`:
     `adminSignature = Ed25519.sign(adminPriv, utf8("gildstep-epoch-v1:") \|\| hexToBytes(epochHash))`.
   - The signed bundle is written to `bootstrap/epoch-<newEpoch>.bin` and pushed to peers via `POST /v1/devices/revoke`.
3. **Verification & Key Ring Semantics**:
   - Every surviving device verifies `adminSignature` against `adminPublicKeyB64` BEFORE accepting any revocation or epoch rotation. A forged counter-revocation signed by a lost device's ordinary Ed25519 key fails verification deterministically and is rejected.
   - Surviving devices unwrap `VaultMasterKey(newEpoch)` using their local X25519 private key, insert `(newEpoch, wrappedKey)` into `vault_key_ring` while retaining all historical epochs `1 .. newEpoch - 1`, switch active writes to `newEpoch`, mark revoked devices as `status = 'revoked'`, and reject any subsequent operations from revoked `actorId`s.
   - **Forward Secrecy + Historical Readability**: Historical `GSOP1` frames with `keyEpoch = 1` remain readable via `vault_key_ring[1]`, while all new operations and checkpoints use `keyEpoch = 2` and cannot be decrypted by the revoked device.

### 3.5 Binary Frame Formats (`GSOP1` & `GSBACKUP`)

#### A. `GSOP1` Frame (`.gsop`, cloud `operations/`, `checkpoints/`, `heads/`, `acknowledgements/`)
```
+------------+------------------+---------------------------+--------------------+---------------+
| 5B "GSOP1" | 4B UInt32BE hLen | hLen B Canonical JSON Hdr | M B AES-256-GCM CT | 16B GCM Tag   |
+------------+------------------+---------------------------+--------------------+---------------+
|<------------------ AAD (5 + 4 + hLen bytes) ------------->|
```
- **Header Fields (ZERO plaintext business data, ZERO amounts/symbols/account names/hostnames/sequence numbers)**:
  `{ "cipher": "aes-256-gcm", "compression": "none"|"gzip", "ivBase64": "<12B>", "keyEpoch": <int>, "kind": "op_batch"|"checkpoint"|"head"|"ack", "ledgerId": "<64-hex>", "magic": "GSOP1", "version": 1 }`
- **Encryption Key**: `checkpointEncKey(keyEpoch)` when `kind === "checkpoint"`; `opEncKey(keyEpoch)` otherwise.
- **Nonce**: Fresh cryptographically random 12-byte IV per frame. Reusing `(key, iv)` is forbidden.
- **Bounds**: `hLen <= 16 KiB`; `op_batch` packet `<= 4 MiB` (target batch size `64–256 KiB`); `checkpoint` packet `<= 64 MiB`; `gunzip` output strictly bounded (`maxOutputLength`) to prevent zip-bomb DoS.

#### B. `GSBACKUP` Frame (`.gsbackup`)
```
+---------------+------------------+---------------------------+--------------------+---------------+
| 8B "GSBACKUP" | 4B UInt32BE hLen | hLen B Canonical JSON Hdr | M B AES-256-GCM CT | 16B GCM Tag   |
+---------------+------------------+---------------------------+--------------------+---------------+
|<------------------- AAD (8 + 4 + hLen bytes) --------------->|
```
- **Header Fields**:
  `{ "appId": "io.github.suirinx.gildstep", "cipher": "aes-256-gcm", "compression": "none"|"gzip", "createdAt": "<ISO-UTC>", "ivBase64": "<12B>", "kdf": "scrypt", "keyLen": 32, "magic": "GSBACKUP", "rulesVersion": 1, "saltBase64": "<16B>", "schemaVersion": 1, "scryptN": 16384, "scryptP": 1, "scryptR": 8, "syncProtocolVersion": 1, "version": 1 }`
- **Key Derivation**:
  - `kdfKey = scrypt(passphrase, salt16, 16384, 8, 1, 32)`
  - `fileEncKey = HKDF-SHA256(ikm = kdfKey, salt = salt16, info = utf8("gildstep-v1-gsbackup-file-key"), len = 32)`
- **Payload**: Verified standalone SQLite 3 database snapshot (`VACUUM INTO` validated with `PRAGMA integrity_check` and `PRAGMA foreign_key_check` before encryption; decrypted payload MUST begin with 16-byte `"SQLite format 3\0"` and pass isolated staging verification before atomic restore). Max archive size: `256 MiB`.

---

## 4. Five-State Independent Cursors & Gap Handling

Sync progress in `sync_cursors` MUST NEVER collapse into a single integer revision. Every `(transport_id, remote_actor_id, remote_actor_epoch)` independently tracks 5 states:

| Cursor State | Meaning & Advancement Invariant |
| :--- | :--- |
| **`Received`** (`received_seq`) | Highest `actorSequence` whose encrypted object has been downloaded and persisted into `sync_inbox`. |
| **`Validated`** (`validated_seq`) | Highest contiguous `actorSequence` that has passed AEAD decryption, Ed25519 signature check, hash-chain continuity, and `OperationValidator` schema checks. |
| **`Applied`** (`applied_seq`) | Highest contiguous `actorSequence` committed into `ledger_operations` and materialized projections (or deterministically quarantined). **Gap Rule**: If seq `101` and `103` arrive while `102` is missing, `103` stays in `Pending` (`MISSING_PREDECESSOR_SEQ`) and `applied_seq` MUST remain `101` — never leaping to `103`. |
| **`Pending`** (`pending_count`) | Exact count of inbox operations waiting on predecessor seq gaps, missing prerequisite entities, or incomplete `batchId` companion legs. |
| **`Acknowledged`** (`acknowledged_seq`) | Highest contiguous `applied_seq` confirmed back to peers / published in `acknowledgements/<opaque-device-id>.bin` (gating remote chunk pruning). |

---

## 5. Fourteen-Case Conflict Matrix, Bucket Quarantine & Atomic `batchId`

### 5.1 Complete 14-Case Deterministic Conflict & Concurrency Matrix

| # | Scenario | Deterministic Resolution Strategy | `conflict_kind` (if surfaced) |
| :-: | :--- | :--- | :--- |
| 1 | Both devices independently add distinct trades | Auto-merge immediately (zero approval) | — |
| 2 | Same operation arrives via multiple transports (e.g., Drive + Tailscale + LAN) | Idempotent dedup by `operationId` + `(actorId, actorEpoch, actorSequence)` | — |
| 3 | Same `(institutionCode, externalAccountRef, brokerOrderId)` with identical economic content | Coalesce into a single economic fact | — |
| 4 | Same `brokerOrderId` with contradictory quantity/price/amount/currency | Route both ops to Review Conflict | `broker_order_mismatch` |
| 5 | Concurrent edits to different non-core fields of the same transaction (e.g., note vs. tags) | Auto-merge (tags via CRDT OR-Set; disjoint non-core fields via field-level HLC LWW) | — |
| 6 | Concurrent edits to core economic fields (`quantity`, `unitPrice`, `grossAmount`, `fee`, `tax`, `currency`, `businessDate`) of the same transaction | Quarantine affected bucket and prompt resolution on either device | `concurrent_economic_edit` |
| 7 | One device edits while another reverses the same transaction | Quarantine affected bucket and prompt resolution | `edit_vs_reversal` |
| 8 | Both devices concurrently reverse the same transaction | **Economic reversal takes effect strictly ONCE** (idempotent; Gate #10) | — |
| 9 | Concurrent offline sells sum to more than available holding quantity | **Preserve both original ops, forbid negative holdings, NEVER clamp to zero**; quarantine position bucket (Gate #09) | `concurrent_oversell` |
| 10 | One device archives an account while another records a trade into it | Preserve trade (zero data loss); prompt account status conflict resolution | `archived_account_write` |
| 11 | Concurrent edits to watchlist or tags | CRDT OR-Set deterministic auto-merge | — |
| 12 | Incoming/backdated record touches a date `<= locked_through_date` in `reconciliation_locks` | Route to Review Conflict (never silently penetrate a locked month) | `reconciliation_lock_violation` |
| 13 | Operation carries an unknown future `opType` from a newer client | Quarantine safely and display upgrade notice without polluting ledger | `unknown_op_type` |
| 14 | Same `operationId` arrives with different ciphertext/content digest or broken `previousHash` | Security integrity alert + immediate isolation of remote object | `operation_hash_tampering` |

### 5.2 Bucket-Scoped Minimum Blast-Radius Quarantine & Convergence
1. **Minimum Blast Radius**: Quarantining a conflict isolates **ONLY** downstream projection of the affected economic bucket(s):
   - Entity bucket (`entityId`)
   - Position bucket `(accountId, instrumentId)`
   - Cash bucket `(accountId, currency)`
   A conflict on stock `600519` MUST NEVER freeze or block calculations for stock `00700` or any unrelated account.
2. **Order-Independent Common Baseline**: Any quarantined bucket renders deterministically from its **last common verifiable baseline** prior to the conflicting operations — completely independent of network arrival order.
3. **Explicit Local-Impact Notification**: If an operation previously committed locally enters quarantine after syncing with a peer, `sync_conflicts.local_committed_impacted = 1` triggers an explicit user-facing banner so a recently recorded transaction NEVER silently vanishes.
4. **Conflict Resolution Convergence (`CONFLICT_RESOLVE`)**:
   - Resolving a conflict on any device appends an immutable `CONFLICT_RESOLVE` operation referencing all disputed `operationId`s and the canonical `decision` payload.
   - If two devices resolve the same conflict offline with **identical canonical decisions**, convergence is idempotent.
   - If two devices resolve the same conflict offline with **different decisions**, the engine escalates to a secondary conflict (`divergent_conflict_resolution`, `status = 'escalated'`) for explicit user selection — NEVER silently overwriting one decision with the other.

### 5.3 Four-Layer Duplicate Prevention
1. **Operation-Level Idempotency**: `operationId` PK + `UNIQUE (actor_id, actor_epoch, actor_seq)`.
2. **Broker Execution Uniqueness**: Partial unique index on `(institution_code, external_account_ref, broker_order_id) WHERE broker_order_id IS NOT NULL` (Cases #3 & #4).
3. **Batch Import Hashing**: `import_batches` tracks file SHA-256 and per-row canonical SHA-256 hashes.
4. **Manual Soft Hint**: Same-day, same-instrument, same-price, same-quantity manual entry displays a non-blocking gentle hint (still allowing legitimate split fills at the same price).

### 5.4 Atomic Multi-Leg Operations (`batchId`)
Cross-account transfers, cross-currency transfers, and DRIP transactions consist of `batchSize >= 2` linked operations sharing a `batchId` and carrying `batchIndex = 0 .. batchSize - 1`:
- **Staging Rule**: When leg `0` arrives via any transport before all `batchSize` legs have arrived and passed validation, leg `0` MUST remain in `sync_inbox` with `processing_state = 'pending'` and `pending_reason = 'INCOMPLETE_ATOMIC_BATCH'`. Zero rows are written to `cash_entries` or `position_entries`, guaranteeing **zero half-legged cash/holding distortion** even if sync disconnects mid-transfer (Gate #11).
- **Atomic Commit**: Once all `batchSize` legs are validated (even across different transports), `MergeEngine` commits the entire `batchId` group inside a single SQLite WAL transaction.

---

## 6. Six Isolated `NetworkPolicy` Silos

Every outbound and inbound network surface is bound to exactly ONE physically isolated `NetworkPolicy` silo and dedicated session partition. Cross-silo reuse of cookies, proxies, credentials, or sockets is forbidden.

| Policy Silo | Session / Partition | Allowed Schemes & Targets | Hard Denials & Redlines |
| :--- | :--- | :--- | :--- |
| **`MarketQuotePolicy`** | `persist:quotes` | `https://` public market quote/FX endpoints (EastMoney, Tencent, Yahoo, OKX, Binance, CoinGecko, Frankfurter, ExchangeRate-API) | Blocks RFC1918/loopback/link-local (`169.254.0.0/16`, `fe80::/10`); honors user proxy config; bounded concurrency + circuit breaker + per-req/batch timeouts. |
| **`MarketIntelPolicy`** | `persist:intel` | `https://` allowlisted RSS / SEC 13F / disclosure endpoints | Strict SSRF filter (blocks all private/loopback/link-local IPs); denies 3xx redirects to private IPs; zero ledger data in headers. |
| **`GoogleDrivePolicy`** | `persist:sync-gdrive` | `https://www.googleapis.com`, `https://oauth2.googleapis.com`, `https://accounts.google.com`, loopback `http://127.0.0.1:<ephemeral>` (Desktop OAuth PKCE callback ONLY) | Denies arbitrary redirect targets; rejects non-HTTPS API calls; OAuth tokens strictly in DPAPI / Android Keystore; zero plaintext metadata in filenames/properties. |
| **`WebDavPolicy`** | `persist:sync-webdav` | `https://` WebDAV servers (optional explicit opt-in `http://` strictly for RFC1918 LAN NAS only) | **Denies ALL 3xx redirects** (`redirect: 'manual'`); rejects URL-embedded credentials (`user:pass@host`); blocks `169.254.0.0/16` & `fe80::/10`; binds password strictly to `(protocol, host, port, username, normalizedBasePath)`. |
| **`LocalLanPolicy`** | Direct socket / OkHttp | Local RFC1918 IPv4 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) & ULA IPv6 (`fc00::/7`) **ONLY** | **BANS `0.0.0.0` / `::` wildcard listener binds** (binds strictly to confirmed local RFC1918 NIC IP); blocks `169.254.0.0/16`, `fe80::/10`, public IPs, and non-RFC1918; bypasses system HTTP proxy. |
| **`TailscalePolicy`** | Direct socket / OkHttp | Tailscale CGNAT `100.64.0.0/10`, Tailscale IPv6 `fd7a:115c:a1e0::/48`, `*.ts.net`, and `127.0.0.1:<port>` (Mode A Serve backend ONLY) | **BANS `0.0.0.0` wildcard binds**; requires mutual Ed25519/X25519 session auth + E2EE even over WireGuard; denies `169.254.0.0/16` & `fe80::/10`; bypasses system HTTP proxy; never persists peer lists or logs hostnames. |

---

## 7. Permanent Device Pairing & 7 Bidirectional HTTP Sync Endpoints

Tailscale Direct Sync and LAN Direct Sync share the exact same permanent-trust pairing protocol and 7-endpoint HTTP API. **Android always initiates the connection** to Desktop and performs bidirectional `push` + `pull` over a single authenticated session — Android NEVER runs a persistent background HTTP server.

### 7.1 Zero-Secret QR Pairing & 6-Digit SAS Verification
1. Desktop generates an ephemeral pairing session (TTL 5 minutes) and displays a QR code containing JSON:
   ```json
   {
     "protocolVersion": 1,
     "randomPairingSessionId": "<random-uuid>",
     "ephemeralPairingPublicKey": "<base64-32B-x25519>",
     "oneTimeRandomChallenge": "<base64-16B-random>",
     "candidateAddresses": ["https://<serve-host>.ts.net", "http://100.x.y.z:47821", "http://192.168.1.10:47821"],
     "expiresAt": "2026-12-16T04:10:00.000Z"
   }
   ```
   **Redline**: QR contains ZERO Recovery Passphrase, ZERO `VaultMasterKey`, and ZERO financial data.
2. Android scans the QR, generates its own ephemeral X25519 keypair, computes `sharedSecret = X25519(androidEphPriv, desktopEphPub)`, and sends its identity (`androidEd25519Pub`, `androidX25519Pub`, `androidEphPub`, signed `oneTimeRandomChallenge`) to `POST /v1/handshake`.
3. Both devices independently compute the canonical `transcriptHash` over `{ protocolVersion, pairingSessionId, challengeB64, initiatorEd25519PubB64, initiatorX25519EphPubB64, responderEd25519PubB64, responderX25519EphPubB64 }`, derive:
   - `sessionKey = HKDF-SHA256(sharedSecret, transcriptHash, "gildstep-v1-pairing-session-key", 32)`
   - `sasCode = String(readUInt32BE(HKDF-SHA256(sharedSecret, transcriptHash, "gildstep-v1-pairing-sas-6digit", 4), 0) % 1_000_000).padStart(6, '0')`
4. Both screens display the 6-digit `sasCode`. Only after the user confirms both screens match:
   - Both devices persist each other into `trusted_devices` (`status = 'active'`).
   - Within the `sessionKey`-encrypted channel, the authoritative vault transfers `ledgerId`, `adminRevocationPublicKeyB64`, `adminSaltB64`, and the active `vault_key_ring` epochs.
5. **Subsequent Daily Syncs (Permanent Trust)**: Android opens `POST /v1/handshake` directly using mutual Ed25519 signatures over fresh ephemeral X25519 keys + random nonces — zero QR re-scanning, zero 15-minute re-pairing!

### 7.2 Seven Mandatory Per-Request Security Checks
Every request to endpoints #2–#7 MUST pass ALL 7 checks before accessing the database (fail-closed):
1. **Ledger Identity Match**: Authenticated `ledgerId` matches local active vault `ledgerId`.
2. **Active Device Membership**: Sender `deviceId` exists in `trusted_devices` with `status === 'active'` (revoked devices immediately get HTTP `403 DEVICE_REVOKED`).
3. **Session & MAC Validity**: Request carries valid `X-Gildstep-Session-Id` + AEAD/HMAC-SHA256 authentication under the active ephemeral Noise-style session key (session TTL <= 10 minutes, invalidated immediately on app lock!).
4. **Replay Defense**: Every request carries a unique `X-Gildstep-Nonce` (16B random) + monotonic `X-Gildstep-Request-Seq`; replayed or out-of-window nonces are rejected with `401 REPLAY_DETECTED`.
5. **Sequence Continuity & Hash Integrity**: Pushed `GSOP1` frames pass header/AAD validation and sequence bounds before staging into `sync_inbox`.
6. **Strict Payload Size & Rate Caps**: Bounded streaming body read (`<= 4 MiB` for `/sync/push`, `<= 64 KiB` for control JSON, `<= 64 MiB` for `/checkpoints/get`) and sliding-window rate limit (`120 req/min` per session -> `429`).
7. **Protocol Version Compatibility**: `protocolVersion === 1`; unsupported versions get `426 UPGRADE_REQUIRED`.

### 7.3 The 7 Bidirectional HTTP Sync Endpoints

| # | Method & Path | Purpose | Request Body (JSON / Encrypted Envelope) | Response Body (HTTP 200) |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `POST /v1/handshake` | Pairing exchange OR daily mutual-auth session establishment | `{ protocolVersion, mode: "pair"\|"session", pairingSessionId?, ledgerId?, deviceId, ed25519PubB64, x25519PubB64, ephemeralX25519PubB64, clientNonceB64, timestampUtc, signatureB64 }` | `{ protocolVersion, sessionId, ledgerId, serverDeviceId, serverEd25519PubB64, serverX25519PubB64, serverEphemeralX25519PubB64, serverNonceB64, keyEpoch, signatureB64, pairingSasRequired?, encryptedVaultBootstrapB64? }` |
| 2 | `POST /v1/sync/summary` | Exchange version vectors, latest `keyEpoch`, and checkpoint IDs | `{ protocolVersion, ledgerId, clientVersionVector, clientKeyEpoch, knownCheckpointId }` | `{ serverVersionVector, serverKeyEpoch, missingForServer: ActorSeqRange[], availableForClient: ActorSeqRange[], latestCheckpoint: CheckpointMeta\|null, epochBundlesRequired: number[] }` |
| 3 | `POST /v1/sync/push` | Client uploads encrypted `GSOP1` `op_batch` packets | `{ protocolVersion, ledgerId, batches: [{ packetHash, keyEpoch, packetBase64 }] }` | `{ acceptedHashes: string[], duplicateHashes: string[], rejected: [{ packetHash, code }], serverReceivedVector }` |
| 4 | `POST /v1/sync/pull` | Client downloads missing encrypted `GSOP1` packets & epoch bundles | `{ protocolVersion, ledgerId, requestedRanges: ActorSeqRange[], requestedEpochBundles?: number[], maxBytes?: number }` | `{ batches: [{ packetHash, keyEpoch, packetBase64 }], epochBundles: [{ keyEpoch, bundleJson }], hasMore: boolean, nextCursor }` |
| 5 | `POST /v1/sync/ack` | Client acknowledges applied sequences & checkpoints (enabling remote pruning) | `{ protocolVersion, ledgerId, appliedVector, acknowledgedCheckpointId? }` | `{ ok: true, serverAcknowledgedAtUtc }` |
| 6 | `POST /v1/checkpoints/get` | Download full-history compacted `GSOP1` checkpoint (supports range/chunked resume) | `{ protocolVersion, ledgerId, checkpointId, byteOffset?: number, maxBytes?: number }` | `{ checkpointId, keyEpoch, totalBytes, byteOffset, chunkBase64, packetSha256, eof: boolean }` |
| 7 | `POST /v1/devices/revoke` | Deliver `AdminRevocationKey`-signed `epoch-<N+1>` revocation & key-rotation bundle | `{ protocolVersion, ledgerId, epochBundlePayload, adminSignatureB64 }` | `{ accepted: true, activeKeyEpoch, revokedDeviceIds }` (or `403 INVALID_ADMIN_SIGNATURE`) |

---

## 8. Unified `SyncTransport` Contract & 5 Channel Specifications

### 8.1 Unified `SyncTransport` Interface
Every transport implements:
```ts
interface SyncTransport {
  readonly id: 'google_drive' | 'tailscale' | 'lan' | 'webdav' | 'folder_saf'
  readonly capabilities: {
    supportsIncrementalChangeFeed: boolean
    supportsResumableUpload: boolean
    supportsDirectBidirectionalHttp: boolean
    supportsConditionalWrite: boolean
    maxBatchBytes: number
  }
  connect(): Promise<void>
  discoverChanges(cursor: TransportCursor): Promise<DiscoveredChanges>
  upload(objects: readonly EncryptedSyncObject[]): Promise<UploadReceipt[]>
  download(refs: readonly RemoteObjectRef[]): Promise<DownloadedSyncObject[]>
  publishProgress(progress: EncryptedProgressHead): Promise<void>
  disconnect(): Promise<void>
}
```

### 8.2 Channel 1: Google Drive REST API v3
- **OAuth & Platform Injection Strategy**:
  - Build-time environment injection slots (zero secrets in Git):
    - `GDRIVE_OAUTH_CLIENT_ID_DESKTOP`
    - `GDRIVE_OAUTH_CLIENT_SECRET_DESKTOP`
    - `GDRIVE_OAUTH_CLIENT_ID_ANDROID`
  - **Desktop**: Supports OAuth 2.0 PKCE over loopback `http://127.0.0.1:<ephemeral>` sending **both `client_id` and `client_secret`** on token exchange/refresh. Includes a **BYO OAuth Wizard** storing user-provided `Client ID + Client Secret` encrypted via Windows DPAPI `safeStorage` (never plaintext on disk).
  - **Android**: Uses `GDRIVE_OAUTH_CLIENT_ID_ANDROID` when injected at build/self-build time. Because Google Drive `appDataFolder` is strictly scoped per Google Cloud project, a public prebuilt APK without an official project honestly surfaces Tailscale / LAN / WebDAV / SAF Folder as primary transports and **NEVER** spoofs a Desktop Client ID as an Android Client ID.
- **Minimal Scopes**:
  - Default sync: `https://www.googleapis.com/auth/drive.appdata` ONLY (hidden encrypted app space).
  - Optional user-triggered visible cloud backup export: incremental consent for `https://www.googleapis.com/auth/drive.file` ONLY (writes passphrase-encrypted `.gsbackup`).
- **Opaque Zero-Metadata Remote Layout**:
  ```
  appDataFolder/
    <opaque-vault-id>/                       # SHA-256("gildstep-gdrive-vault:" || ledgerId).slice(0, 32)
      bootstrap/
        epoch-<N>.bin                        # Admin-signed keyEpoch bundle (X25519 wraps + passphrase envelope)
      checkpoints/
        <random-uuid>.bin                    # GSOP1 kind="checkpoint" (full-history compacted)
      operations/
        <random-uuid>.bin                    # GSOP1 kind="op_batch" (64–256 KiB batched chunks)
      heads/
        <opaque-device-id>.bin               # GSOP1 kind="head" (encrypted version vector)
      acknowledgements/
        <opaque-device-id>.bin               # GSOP1 kind="ack" (encrypted applied + checkpoint ACK)
  ```
  Zero sequence numbers, amounts, dates, or real hostnames appear in Drive filenames, folder names, or `appProperties`.
- **Full-History Compacted Checkpoints**:
  - A checkpoint stores **100% of effective canonical operations + the full version vector + the complete set of applied `operationId`s**, compacting away redundant multi-chunk upload fragments without truncating history. New devices and long-offline devices recover full Time Machine history with zero duplicate bookings (Gate #24).
- **Batching, Resumability, Error Semantics & ACK-Gated Pruning**:
  - Outbox operations are debounced `2–5 seconds` and batched into `64–256 KiB` `GSOP1` chunks.
  - Large checkpoints (`> 512 KiB`) use Drive v3 **resumable upload sessions** (`uploadType=resumable`).
  - Uploads pre-allocate remote IDs via `files.generateIds` to prevent duplicate file creation after mid-upload network drops.
  - Incremental discovery uses `changes.list` (`spaces=appDataFolder`); if `startPageToken` expires (`410 Gone` / invalid token), cleanly falls back to a full folder listing reconciliation.
  - `403` responses explicitly distinguish **auth/permission revoked** (prompts reconnect) from **storage quota exceeded / rate limit** (exponential backoff with jitter; local offline usage never blocked, Gate #17).
  - **ACK-Gated Remote Pruning**: Redundant `operations/<random>.bin` chunks covered by a compacted checkpoint `C` MAY be deleted ONLY AFTER **every active non-revoked device in `trusted_devices`** has written an `acknowledgements/<opaque-device-id>.bin` confirming `checkpointId >= C` (and never during a corrupted/read-only state).
- **BYO 5-Step Safe Migration (Switching Google Cloud Projects)**:
  1. Run local ledger integrity verification (`PRAGMA integrity_check` + `foreign_key_check`).
  2. Export a standalone verified encrypted `.gsbackup` locally before modifying any sync settings.
  3. Switch OAuth project credentials (`Client ID` / `Client Secret`) and complete OAuth re-authentication.
  4. Initialize a fresh opaque `<opaque-vault-id>/` hierarchy in the new project's `appDataFolder` (NEVER interpreting the empty new project as a remote wipe!).
  5. Upload `bootstrap/epoch-<current>.bin` + a complete full-history compacted checkpoint and verify read-back before enabling incremental sync.

### 8.3 Channel 2: Tailscale Native Direct Sync (Primary Cross-Network Channel)
- **Schema-Tolerant Probe**: Executes `tailscale status --json` with strict timeout, ignoring unknown/extra fields and degrading gracefully when `tailscale` is absent or stopped (Gate #19). **NEVER** persists the full tailnet peer list to disk and **NEVER** writes real hostnames or tailnet names into logs.
- **Mode A (Preferred) — Tailscale Serve HTTPS**:
  - Desktop sync HTTP server binds strictly to loopback **`127.0.0.1:<port>`**.
  - Before invoking opt-in `tailscale serve`, UI displays a clear privacy notice regarding public Certificate Transparency (CT) logging of `.ts.net` TLS hostnames.
  - Inspects `tailscale serve status --json` first and **NEVER overwrites or clobbers existing user Serve rules** (uses a dedicated path/port or refuses with a plain-language message if conflicting).
- **Mode B (Zero-Config Fallback) — Tailscale Direct IP**:
  - Desktop binds strictly to the confirmed local Tailscale virtual interface IP (`100.64.0.0/10` or `fd7a:115c:a1e0::/48`) — **NEVER `0.0.0.0`**.
  - Enforces full mutual Ed25519/X25519 session auth + `GSOP1` E2EE + 7 per-request security checks + rate/size caps on top of Tailscale WireGuard.
- **Android Client**: Connects directly over Tailscale IP or MagicDNS `*.ts.net` using the 7 bidirectional HTTP endpoints under `TailscalePolicy`.

### 8.4 Channel 3: LAN Direct Sync
- Reuses permanent device pairing and the exact 7 HTTP endpoints under `LocalLanPolicy`.
- Desktop binds strictly to a confirmed local RFC1918 NIC address (NEVER `0.0.0.0`, NEVER `169.254.0.0/16`, NEVER `fe80::/10`).
- Target latency: small batches visible on both online devices in `<= 3 seconds`.

### 8.5 Channel 4: HTTPS WebDAV
- Uses dedicated `WebDavPolicy` (`persist:sync-webdav`), rejects 3xx redirects and URL-embedded credentials, binds credentials to `(protocol, host, port, username, normalizedBasePath)`.
- Mirrors the exact opaque object hierarchy (`bootstrap/`, `checkpoints/`, `operations/`, `heads/`, `acknowledgements/`).
- Head/manifest updates enforce RFC 9110 `ETag` + `If-Match` conditional writes; `412 Precondition Failed` triggers pull-and-merge rather than blind overwrite.

### 8.6 Channel 5: Local Folder / Android SAF Directory Tree
- Android strictly uses `ACTION_OPEN_DOCUMENT_TREE` with persisted URI permissions (single-file SAF pickers are prohibited).
- Uses the exact same opaque encrypted directory layout as Drive/WebDAV.
- Writes use atomic stage-temp-then-rename semantics so partial files are never observed by peers.

---

## 9. Dual-Non-Empty Vault Safe Adoption Protocol

When pairing two devices or connecting a device to an existing remote sync vault:
1. **One Side Empty, One Side Non-Empty** (e.g., fresh Android pairs with existing Desktop, or fresh Desktop pairs with existing Android):
   - Seamlessly adopts the non-empty `ledgerId`, imports `vault_key_ring`, replays the full-history checkpoint + tail operations, and reaches 100% parity.
2. **Both Sides Non-Empty with Different `ledgerId`s (`ledgerId A != ledgerId B`)**:
   - **Strict Single-Vault Adoption + Mandatory Double Backup** (silent cross-ledger auto-merge is explicitly forbidden to prevent duplicate accounts, colliding IDs, and broken cost basis):
   - Present a plain-language side-by-side summary comparing Vault A and Vault B (account count, transaction count, earliest/latest date, base currency).
   - User explicitly chooses which vault becomes the primary synced vault.
   - **Mandatory Safety Guard Before Switching**: On the non-selected (secondary) device, Gildstep MUST automatically export BOTH:
     1. A verified passphrase-encrypted `.gsbackup` of the secondary vault; AND
     2. A full human-readable CSV archive of the secondary vault's transactions.
   - Only after both exports pass read-back verification does the secondary device switch to the primary `ledgerId` and pull its full checkpoint. The user may optionally import the exported CSV into the primary vault afterward via the standard 4-layer-deduplicated CSV importer.
