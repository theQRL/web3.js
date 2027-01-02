# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### PR review corrections

- A keystore that is not valid JSON keeps a `SyntaxError` as `innerError`, without the parser's message, which quotes part of the input.
- `hashMessage` describes an odd-length hex message by its length instead of echoing it.

### Pass 12 audit corrections

- Enforce the serialized-transaction size limit for array-buffer views from any JavaScript realm (P12-QRL-1).

### Pass 11 audit corrections

- Leave non-string/non-Uint8Array inputs to typed transaction validators when checking serialized size (P11-QRL-3).

### Pass 10 audit corrections

- Pre-scan serialized EIP-1559 RLP without recursion or payload copies before decoding. Limit serialized transactions to 16 MiB, four nested list levels (including storage-key lists), and 65,536 RLP items; reject violations with TransactionError. Recovery checks string size before hex conversion (P10-QRL-1).

### Added

- The `zond` hardfork gas table lists three more opcodes of go-qrl: `keccak512` at 60 gas and `keccak512Word` at 12 gas per 64-byte word for `KECCAK512` (`0x21`), `clz` at 5 gas for `CLZ` (`0x1e`), and `mcopy` at 3 gas for `MCOPY` (`0x5e`), which also pays `copy` per word. `common.param('gasPrices', name)` returned 0 for these names.

### Fixed

- Calculate contract creation's initcode gas surcharge using 64-byte words, matching go-qrl. This avoids overcharging intrinsic gas and rejecting deployments with a valid gas limit.
- Keep account message signing tied to the imported seed snapshot when the caller mutates the original seed buffer.

### Changed

- **Breaking:** keys are derived from `SHAKE256(descriptor || seed, 32)`, as in go-qrllib 0.12.0, in place of `SHA-256(seed)` (`@theqrl/wallet.js` 7.0.1, `@theqrl/mldsa87` 2.2.2). `seedToAccount`, `create` and the wallet give a different public key and address for a seed than before, and `decrypt` rejects a keystore whose `address` was written under the earlier derivation with `KeyStoreMismatchError`.
- **Breaking:** The `zond` hardfork gas table changes `depositroot` from 19,992 to 18,000 gas, adds `mldsa87Verify` at 125,000 gas, and raises `initialBaseFee` from 1 gwei to 100 gwei (`100000000000`).
- **Breaking:** Transaction hashes and signing digests are Keccak-512, as in go-qrl. A transaction's `hash()` and `getMessageToSign()` return 64 bytes, `signTransaction` returns a 64-byte `messageHash` and `transactionHash`, and `hashMessage` and the `messageHash` of `sign` are `keccak512` of the `"\x19QRL Signed Message:\n"` envelope. Signatures over the earlier 32-byte digests do not verify.
- **Breaking:** The `zond` hardfork gas table changes `modexpGquaddivisor` from 3 to 1: go-qrl prices the modexp precompile by EIP-7883, which has no divisor, since commit `6392e39`; earlier revisions, including release v0.3.3, divide by 3. The table adds `tstore` and `tload` at 100 gas (EIP-1153), `shake256` at 240 and `shake256Word` at 48 gas for the SHAKE256 precompile (`0x06`), and `xmssVerifyHash` at 96 gas for the XMSS verification precompile (`0x07`).
- **Breaking:** An access-list storage key is 64 bytes, as in go-qrl, whose access-list tuple carries `[]common.Hash512`. `FeeMarketEIP1559Transaction` throws `storage slot length should be 64 bytes` for a key of any other length, 32 bytes included.

### Removed

- **Breaking:** Removed Ethereum EC precompile gas parameters `ecAdd`, `ecMul`, `ecPairing`, and `ecPairingWord` from the `zond` hardfork.

<!-- EXAMPLE

## [1.0.0]

### Added

- I've added feature XY (#1000)

### Changed

- I've cleaned up XY (#1000)

### Deprecated

- I've deprecated XY (#1000)

### Removed

- I've removed XY (#1000)

### Fixed

- I've fixed XY (#1000)

### Security

- I've improved the security in XY (#1000)

-->
