# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Pass 6 audit corrections

- Wallet signing follows the calling QRL module configuration. Contracts created through web3.qrl.Contract copy the root context configuration; later configuration changes propagate only with syncWithContext enabled. Clones and deployment results continue sharing their originating request/subscription managers.

### Changed

- **Breaking:** `@theqrl/web3` follows go-qrl's 512-bit storage keys and Keccak-512 state hashes, which it exposes through `web3.qrl` and `web3.utils`. Access-list storage keys and the storage keys of `web3.qrl.getProof` are 64 bytes, the `codeHash` and `storageHash` of a proof are 64 bytes, and `web3.utils.getStorageSlotNumForLongString` returns a 64-byte Keccak-512 key instead of the 32-byte Keccak-256 hash. A node that still answers 32-byte storage keys, such as go-qrl 0.3.3, is not supported. The changelogs of `@theqrl/web3-qrl`, `@theqrl/web3-qrl-accounts`, `@theqrl/web3-rpc-methods`, `@theqrl/web3-types` and `@theqrl/web3-utils` have the details.

### Fixed

- Built-in wallet signing uses the calling QRL module configuration, including custom chain settings and transaction builders (P5-QRL-2).
- Account transaction signing now checks `from` against the signing seed and derives the sender from that seed when populating a missing nonce.
- Snapshot mutable transaction signing seeds before asynchronous preparation so buffer changes cannot switch the signing account.

### Removed

- **Breaking:** Removed the `@theqrl/web3-qrl-iban` package integration and `web3.qrl.Iban`, `web3.qrl.iban`, and `Web3.modules.Iban`. QRL has no IBAN/ICAP address format.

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
