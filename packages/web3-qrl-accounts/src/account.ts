/*
This file is part of web3.js.

web3.js is free software: you can redistribute it and/or modify
it under the terms of the GNU Lesser General Public License as published by
the Free Software Foundation, either version 3 of the License, or
(at your option) any later version.

web3.js is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU Lesser General Public License for more details.

You should have received a copy of the GNU Lesser General Public License
along with web3.js.  If not, see <http://www.gnu.org/licenses/>.
*/

import {
	decrypt as createDecipheriv,
	encrypt as createCipheriv,
} from '@theqrl/qrl-cryptography/aes.js';
import { assertSerializedTransactionSize } from './tx/rlp_bounds.js';
import { argon2idSync } from '@theqrl/qrl-cryptography/argon2id.js';
import {
	InvalidBytesError,
	InvalidCipherError,
	InvalidKdfError,
	InvalidPasswordError,
	InvalidPublicKeyError,
	InvalidSeedError,
	IVLengthError,
	KeyStoreDecryptionError,
	KeyStoreMismatchError,
	KeyStoreVersionError,
	PublicKeyLengthError,
	SeedLengthError,
	TransactionSigningError,
	UndefinedRawTransactionError,
} from '@theqrl/web3-errors';
import {
	Address,
	Bytes,
	CipherOptions,
	HexString,
	KeyStore,
	Argon2idParams,
	Transaction,
} from '@theqrl/web3-types';
import {
	bytesToUint8Array,
	bytesToHex,
	hexToBytes,
	randomBytes,
	keccak512,
	toChecksumAddress,
	uint8ArrayConcat,
	uuidV4,
} from '@theqrl/web3-utils';

import { isHexStrict, isNullish, isObject, isString, validator } from '@theqrl/web3-validator';
import { keyStoreSchema } from './schemas.js';
import { validateArgon2idParams, validateArgon2idSalt } from './kdf_policy.js';
import { keystoreContainerError, keystoreHexToBytes } from './keystore_utils.js';
import { CryptoPublicKeyBytes } from './qrl_crypto.js';
import {
	addressFromPublicKeyAndDescriptor,
	newMLDSA87Descriptor,
	newMLDSA87WalletFromExtendedSeed,
	newQrlExtendedSeed,
	qrlSeedFromBytes,
} from './qrl_wallet.js';
import { SEED_BYTES } from './tx/constants.js';
import { TransactionFactory } from './tx/transactionFactory.js';
import type { SignTransactionResult, TypedTransaction, Web3Account, SignResult } from './types.js';

/** Length of the AES-256-GCM authentication tag appended to the keystore ciphertext. */
const GCM_TAG_BYTES = 16;

/**
 * Encodes a keystore password exactly as go-qrl does (`[]byte(auth)`): the raw UTF-8 bytes of
 * the string, with nothing trimmed. A `Uint8Array` is used as given.
 */
const passwordToBytes = (password: string | Uint8Array): Uint8Array =>
	typeof password === 'string' ? new TextEncoder().encode(password) : password;

/**
 * Get the public key Uint8Array after the validation
 */
export const parseAndValidatePublicKey = (data: Bytes, ignoreLength?: boolean): Uint8Array => {
	let publicKeyUint8Array: Uint8Array;

	// To avoid the case of 1 character less in a hex string which is prefixed with '0' by using 'bytesToUint8Array'
	if (!ignoreLength && typeof data === 'string' && isHexStrict(data) && data.length !== 5186) {
		throw new PublicKeyLengthError();
	}

	try {
		publicKeyUint8Array = data instanceof Uint8Array ? data : bytesToUint8Array(data);
	} catch {
		throw new InvalidPublicKeyError();
	}

	if (!ignoreLength && publicKeyUint8Array.byteLength !== CryptoPublicKeyBytes) {
		throw new PublicKeyLengthError();
	}

	return publicKeyUint8Array;
};

/**
 * Get the seed Uint8Array after the validation.
 *
 * This is the single seed policy of the package, shared by {@link seedToAccount}, {@link sign},
 * {@link signTransaction}, {@link encrypt} and `Wallet.add`: a lowercase `0x`-prefixed hex
 * string of exactly 51 bytes (3-byte descriptor + 48-byte seed) or a 51-byte array. Whitespace,
 * separators, a missing or `0X` prefix and any other lenient spelling are rejected.
 *
 * The errors thrown here ({@link InvalidSeedError}, {@link SeedLengthError}) never carry the
 * offending value, so a malformed seed cannot leak through logs or error reporting.
 *
 * @param data - The seed as a hex string or byte array
 * @param ignoreLength - if true, will not error check length
 */
export const parseAndValidateSeed = (data: Bytes, ignoreLength?: boolean): Uint8Array => {
	let seedUint8Array: Uint8Array;
	if (typeof data === 'string' && !data.startsWith('0x')) {
		throw new InvalidSeedError();
	}

	// To avoid the case of 1 character less in a hex string which is prefixed with '0' by using 'bytesToUint8Array'
	if (!ignoreLength && typeof data === 'string' && isHexStrict(data) && data.length !== 104) {
		throw new SeedLengthError();
	}

	try {
		seedUint8Array = data instanceof Uint8Array ? data : bytesToUint8Array(data);
	} catch {
		throw new InvalidSeedError();
	}

	if (!ignoreLength && seedUint8Array.byteLength !== SEED_BYTES) {
		throw new SeedLengthError();
	}

	return seedUint8Array;
};

/** Whether a string stands for the bytes it encodes rather than for text: the rule `sha3` applies. */
const isHexBytesInput = (data: string): boolean => /^0x/i.test(data) && isHexStrict(data);

/**
 *
 * Hashes the given message. The message is enveloped as "\\x19QRL Signed Message:\\n" + message.length + message and hashed using Keccak-512 (64 bytes),
 * exactly like go-qrl's `accounts.TextHash`.
 *
 * A `0x`/`0X`-prefixed strict hex string is hashed as the bytes it encodes (as `qrl_sign` does), with the same rule as
 * `sha3`; every other string, `-0x…` included, is hashed as its raw UTF-8 bytes and `message.length` is the byte length.
 * Nothing is trimmed: a leading or trailing NUL character is part of the message, so `hashMessage("\\u0000abc")` differs
 * from `hashMessage("abc")`.
 *
 * @param message - A message to hash, if its HEX it will be UTF8 decoded.
 * @returns The hashed message
 * @throws InvalidBytesError for a `0x`-prefixed hex string of odd length, which encodes no byte sequence (P4-L-43).
 *
 * ```ts
 * hashMessage("Hello world")
 * > "0x3bcb0f96557dd1b66eef73b1767290a75a78e8425c733ab6d3af23eb0935fb84a85a15de940b652e1f9417b2f0217ea0b6a894ceb3a8878ee92be87c0015040b"
 * hashMessage(utf8ToHex("Hello world")) // Will be hex decoded in hashMessage
 * > "0x3bcb0f96557dd1b66eef73b1767290a75a78e8425c733ab6d3af23eb0935fb84a85a15de940b652e1f9417b2f0217ea0b6a894ceb3a8878ee92be87c0015040b"
 * ```
 */
export const hashMessage = (message: string): string => {
	// The classifier `sha3` applies: only a `0x`/`0X`-prefixed strict hex string is hashed as the
	// bytes it encodes. `isHexStrict` alone also matched `-0x…`, which then failed inside `hexToBytes`
	// with a validator error quoting the message, as did an odd-length hex string (P4-L-43).
	let messageBytes: Uint8Array;
	if (isHexBytesInput(message)) {
		if (message.length % 2 !== 0) {
			// Describe the message, not its content, like every other error in this file.
			throw new InvalidBytesError(`odd-length hex string of ${message.length} characters`);
		}
		messageBytes = hexToBytes(message);
	} else {
		messageBytes = new TextEncoder().encode(message);
	}

	const preamble = new TextEncoder().encode(
		`\x19QRL Signed Message:\n${messageBytes.byteLength}`,
	);

	const qrlMessage = uint8ArrayConcat(preamble, messageBytes);

	return keccak512(qrlMessage); // Keccak-512 (the original Keccak padding), not SHA3-512 (NIST Standard): the two differ
};

/**
 * Signs arbitrary data with the private key derived from the given seed.
 * **_NOTE:_** The value passed as the data parameter will be UTF-8 HEX decoded and wrapped as follows: "\\x19QRL Signed Message:\\n" + message.length + message
 *
 * The seed is validated with the same strict policy as {@link seedToAccount} (see {@link parseAndValidateSeed});
 * a malformed seed throws a value-free {@link InvalidSeedError} or {@link SeedLengthError}.
 *
 * @param data - The data to sign
 * @param seed - The 51 byte extended seed (3-byte descriptor + 48-byte seed)
 * @returns The signature Object containing the message, messageHash, signature
 *
 * ```ts
 * web3.qrl.accounts.sign('Some data', '0x010000034da61fe50c659a3285549dc395571e2bf6891c462c041e3c6b9061fc73eb3687d03f940e5e65d582019ef10ce1327f')
 * > {
 * message: 'Some data',
 * messageHash: '0x72428693c5d2b91cb323fb1edf336ef21c2832bcd297f3737e22968d0963c2c9a90bb7cb1466ca9e52a19580382f905bd42d7047405f7b1e8ca3035c74309479',
 * signature: '0x…' // 4627-byte ML-DSA-87 signature (hedged, differs per call)
 * }
 * ```
 */
export const sign = (data: string, seed: Bytes): SignResult => {
	const wallet = newMLDSA87WalletFromExtendedSeed(parseAndValidateSeed(seed));
	const hash = hashMessage(data);
	const signature = wallet.sign(hexToBytes(hash));

	return {
		message: data,
		messageHash: hash,
		signature: bytesToHex(signature),
	};
};

/**
 * Signs a QRL transaction with the private key derived from the given seed.
 *
 * The seed is validated with the same strict policy as {@link seedToAccount} (see {@link parseAndValidateSeed}):
 * a malformed seed (for example one read from a file with a trailing newline) throws a value-free
 * {@link InvalidSeedError} or {@link SeedLengthError} and is never echoed in an error message.
 *
 * @param transaction - The transaction, must be a EIP 1559 transaction type
 * @param seed -  The extended seed to import. This is a 51-byte value (3-byte descriptor + 48-byte seed).
 * @returns A signTransactionResult object that contains message hash, signature, transaction hash and raw transaction.
 *
 * This function is not stateful here. We need network access to get the account `nonce` and `chainId` to sign the transaction.
 * This function will rely on user to provide the full transaction to be signed. If you want to sign a partial transaction object
 * Use {@link Web3.qrl.accounts.sign} instead.
 *
 * Signing an eip 1559 transaction
 * ```ts
 * const tx = TransactionFactory.fromTxData({
 *	type: 2,
 *	to: 'Q0000000000000000000000000000000000000000000000000000000000000000000000000000000000000000f0109fc8df283027b6285cc889f5aa624eac1f55',
 *	maxPriorityFeePerGas: '0x3B9ACA00',
 *	maxFeePerGas: '0xB2D05E00',
 *	gasLimit: '0x6A4012',
 *	value: '0x186A0',
 *	data: '',
 *	chainId: 1,
 *	nonce: 0,
 * });
 * await signTransaction(tx, '0x010000034da61fe50c659a3285549dc395571e2bf6891c462c041e3c6b9061fc73eb3687d03f940e5e65d582019ef10ce1327f');
 * > {
 *  messageHash: '0x…',        // keccak512 of the type-2 signing preimage (64 bytes)
 *  signature: '0x…',          // 4627-byte ML-DSA-87 signature (hedged, differs per call)
 *  rawTransaction: '0x02f9…', // 0x02 || rlp([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit, to, value, data, accessList, descriptor, extraParams, signature, publicKey])
 *  transactionHash: '0x…'     // keccak512(rawTransaction) (64 bytes)
 * }
 * ```
 */
export const signTransaction = async (
	transaction: TypedTransaction,
	seed: Bytes,
	// To make it compatible with rest of the API, have to keep it async
	// eslint-disable-next-line @typescript-eslint/require-await
): Promise<SignTransactionResult> => {
	const signedTx = transaction.sign(parseAndValidateSeed(seed));
	if (
		isNullish(signedTx.descriptor) ||
		isNullish(signedTx.signature) ||
		isNullish(signedTx.publicKey)
	)
		throw new TransactionSigningError('Signer Error');

	const validationErrors = signedTx.validate(true);

	if (validationErrors.length > 0) {
		throw new TransactionSigningError(`Signer Error: ${validationErrors.join('; ')}`);
	}

	const rawTx = bytesToHex(signedTx.serialize());
	const txHash = keccak512(rawTx); // Keccak-512 (the original Keccak padding), not SHA3-512 (NIST Standard): the two differ
	const extraParams = isNullish(signedTx.extraParams)
		? Uint8Array.from([])
		: signedTx.extraParams;

	return {
		messageHash: bytesToHex(signedTx.getMessageToSign(signedTx.descriptor, extraParams, true)),
		signature: bytesToHex(signedTx.signature),
		rawTransaction: rawTx,
		transactionHash: bytesToHex(txHash),
	};
};

/**
 * Recovers the QRL address which was used to sign the given RLP encoded transaction.
 *
 * @param rawTransaction - The hex string having RLP encoded transaction
 * @returns The QRL address used to sign this transaction
 * ```ts
 * recoverTransaction('0x02f9…'); // a signed type-2 QRL transaction, see signTransaction
 * > "Qda17b2C1C41186E677394991D6734D602F9b1Cfd086Ce7eD332cFD15F380DccE9b4fB45977CDBbfD6aecA449bd2d7F238849b40c53DD80477043dEC647888172"
 * ```
 */
export const recoverTransaction = (rawTransaction: HexString): Address => {
	if (isNullish(rawTransaction)) throw new UndefinedRawTransactionError();

	assertSerializedTransactionSize(rawTransaction);
	const tx = TransactionFactory.fromSerializedData(hexToBytes(rawTransaction));

	// Verify the ML-DSA-87 signature before deriving the sender. Without this,
	// getSenderAddress() would return an address derived from an unauthenticated
	// public key embedded in the raw transaction, letting a tampered/forged tx
	// resolve to an arbitrary sender.
	if (!tx.verifySignature()) {
		throw new TransactionSigningError('Signature verification failed');
	}

	return toChecksumAddress(tx.getSenderAddress().toString());
};

/**
 * Options accepted by {@link encrypt}.
 *
 * This intentionally omits `iv` from {@link CipherOptions}: AES-GCM fails
 * catastrophically on nonce (IV) reuse, so `encrypt` always generates a fresh
 * random 12-byte IV internally and never lets the caller supply one.
 * Matches the go-qrl keystore behaviour.
 */
export type EncryptOptions = Omit<CipherOptions, 'iv'>;

/**
 * encrypt a private key seed with a password, returns a V1 JSON Keystore
 *
 * Read more: https://github.com/ethereum/wiki/wiki/Web3-Secret-Storage-Definition
 *
 * **Performance / threading:** this function is CPU-bound and **blocks the
 * calling thread** for a significant time (~15s at the default
 * `m=262144, t=8`) while it runs Argon2id synchronously. Despite being
 * declared `async` it does not yield the event loop. Callers on a UI thread or
 * a server event loop SHOULD run it in a worker thread (as the QRL wallet
 * does).
 *
 * **Parameters:** the Argon2id parameters are bounded (`m` 19456..524288 KiB, `t` 2..16, `p` 1..16, see
 * `ARGON2ID_BOUNDS`) and `dklen` must be 32, the AES-256-GCM key length (go-qrl pins the same value).
 * Out-of-range values throw {@link InvalidKdfError} before any key derivation runs. The default
 * parameters match go-qrl's standard keystore profile.
 *
 * **Password:** a string is encoded as its raw UTF-8 bytes (go-qrl `[]byte(auth)`), a `Uint8Array` is used as
 * given. An empty password is accepted, as it is by go-qrl; any other type throws {@link InvalidPasswordError}.
 *
 * @param seed - The 51-byte extended seed to encrypt (3-byte descriptor + 48-byte seed), as a `0x`-prefixed hex string or byte array.
 * @param password - The password used for encryption.
 * @param options - Options to configure to encrypt the keystore with argon2id. The GCM IV is always generated internally and cannot be supplied.
 * @returns Returns a V1 JSON Keystore
 *
 *
 * Encrypt using argon2id options
 * ```ts
 * encrypt(
 *   '0x010000cea755979937e2dc6137c0e51ba0d1eb2a44920cefffb1a860cf194ea7d23d694045fd2c8a72ec5aecf1e7e5bb591ff2',
 *    '123',
 *    {
 *      m: 262144,
 *      salt: web3.utils.hexToBytes('0x210d0ec956787d865358ac45716e6dd42e68d48e346d795746509523aeb477dd'),
 *    }
 * ).then((res) => console.log(util.inspect(res, { depth: null })));
 * >
 * // Note: cipherparams.iv is a fresh random 12-byte value on every call, so
 * // ciphertext is non-deterministic even for identical inputs.
 * {
 *   version: 1,
 *   id: '039e0135-b74c-4b6b-8be7-398a52a70030',
 *   address: 'Q79079e57c5d6a6f4cf9267af092f5a9196dd8fb6894770f6291a3c79faa5d288504600fa8b2df897f8169f4793fae489a1bafc2510858798e09937bddff69052',
 *   crypto: {
 *     ciphertext: 'ef6a98e4915b6138affa96055bdbd6b2a0edcfe8a12fcaf6ae77853604d22c1f975323c36e57fea929cef736977a58274eab20b7355d536be9119dbdc7bc2108befdf5',
 *     cipherparams: { iv: 'f8eaaf8c815653b05091ec99' },
 *     cipher: 'aes-256-gcm',
 *     kdf: 'argon2id',
 *     kdfparams: {
 *       m: 262144,
 *       t: 8,
 *       p: 1,
 *       dklen: 32,
 *       salt: '210d0ec956787d865358ac45716e6dd42e68d48e346d795746509523aeb477dd'
 *     }
 *   }
 * }
 *```
 */
export const encrypt = async (
	seed: Bytes,
	password: string | Uint8Array,
	options?: EncryptOptions,
): Promise<KeyStore> => {
	const seedUint8Array = parseAndValidateSeed(seed);

	if (!(isString(password) || password instanceof Uint8Array)) {
		throw new InvalidPasswordError();
	}
	const uint8ArrayPassword = passwordToBytes(password);

	// if given salt is a string, convert it to a Uint8Array
	let salt;
	if (options?.salt) {
		salt =
			typeof options.salt === 'string'
				? hexToBytes(options.salt)
				: bytesToUint8Array(options.salt);
	} else {
		salt = randomBytes(32);
	}

	// AES-GCM catastrophically fails on (key, nonce) reuse: a repeated nonce
	// leaks the authentication key. The caller must NOT control the GCM nonce,
	// so we always draw a fresh random 12-byte IV internally (matching go-qrl)
	// and ignore any caller-supplied value (finding C18a).
	const initializationVector = randomBytes(12);

	const kdf = options?.kdf ?? 'argon2id';

	let derivedKey;
	let kdfparams: Argon2idParams;

	// derive key from key derivation function
	if (kdf === 'argon2id') {
		validateArgon2idSalt(salt);
		kdfparams = {
			m: options?.m ?? 262144,
			t: options?.t ?? 8,
			p: options?.p ?? 1,
			dklen: options?.dklen ?? 32,
			salt: bytesToHex(salt).replace('0x', ''),
		};
		// Reject out-of-bounds Argon2id parameters (after defaults are applied)
		// to avoid unreasonable memory/time costs, and a dklen other than the
		// AES-256-GCM key length, before the KDF cost is paid.
		validateArgon2idParams(kdfparams, 'encrypt');
		derivedKey = argon2idSync(
			uint8ArrayPassword,
			salt,
			kdfparams.t,
			kdfparams.m,
			kdfparams.p,
			kdfparams.dklen,
		);
	} else {
		throw new InvalidKdfError();
	}

	const cipher = await createCipheriv(seedUint8Array, derivedKey, initializationVector);
	const ciphertext = bytesToHex(cipher).slice(2);
	// eslint-disable-next-line no-use-before-define
	const acc = seedToAccount(seedUint8Array);

	return {
		version: 1,
		id: uuidV4(),
		address: `Q${acc.address.slice(1).toLowerCase()}`,
		crypto: {
			ciphertext,
			cipherparams: {
				iv: bytesToHex(initializationVector).replace('0x', ''),
			},
			cipher: 'aes-256-gcm',
			kdf,
			kdfparams,
		},
	};
};

/**
 * Get an Account object from the seed
 *
 * @param seed - String or Uint8Array of the 51-byte extended seed (3-byte descriptor + 48-byte seed)
 * @returns A Web3Account object
 *
 * The `Web3Account.signTransaction` is not stateful here. We need network access to get the account `nonce` and `chainId` to sign the transaction.
 * Use {@link Web3.qrl.accounts.signTransaction} instead.
 *
 * The returned object carries the seed as a non-enumerable `seed` property: it is readable as `account.seed` but does
 * not appear in `console.log`, `Object.keys`, spreads or `JSON.stringify` output (the latter prints `"<redacted>"`).
 *
 * ```ts
 * seedToAccount("0x010000cea755979937e2dc6137c0e51ba0d1eb2a44920cefffb1a860cf194ea7d23d694045fd2c8a72ec5aecf1e7e5bb591ff2");
 * >
 * {
 *   address: 'Q79079E57C5D6A6f4cf9267Af092f5a9196dd8FB6894770f6291A3C79faA5d288504600fa8b2df897F8169F4793faE489a1BaFC2510858798E09937BddFf69052',
 *   signTransaction: [Function: signTransaction],
 *   sign: [Function: sign],
 *   encrypt: [AsyncFunction: encrypt]
 * }
 * ```
 */
export const seedToAccount = (seed: Bytes): Web3Account => {
	// One strict entry point for every seed import: a 0x-prefixed hex string of exactly 51
	// bytes or a 51-byte array. Whitespace, separators and other lenient spellings are rejected
	// here instead of being normalised further down.
	const acc = newMLDSA87WalletFromExtendedSeed(parseAndValidateSeed(seed));
	const address = bytesToHex(
		addressFromPublicKeyAndDescriptor(acc.getPK(), acc.getDescriptor()),
	).replace('0x', 'Q');
	const seedHex = bytesToHex(acc.getExtendedSeed().toBytes());

	const account = {
		address: toChecksumAddress(address),
		// eslint-disable-next-line @typescript-eslint/no-unused-vars
		signTransaction: (_tx: Transaction) => {
			throw new TransactionSigningError('Do not have network access to sign the transaction');
		},
		sign: (data: Record<string, unknown> | string) =>
			sign(typeof data === 'string' ? data : JSON.stringify(data), seedHex),
		encrypt: async (password: string, options?: Record<string, unknown>) =>
			encrypt(acc.getExtendedSeed().toBytes(), password, options),
	} as unknown as Web3Account;

	Object.defineProperty(account, 'seed', {
		value: seedHex,
		enumerable: false,
		configurable: false,
		writable: false,
	});

	Object.defineProperty(account, 'toJSON', {
		value: () => ({ ...account, seed: '<redacted>' }),
		enumerable: false,
		configurable: false,
		writable: false,
	});

	return account;
};

/**
 *
 * Generates and returns a Web3Account object that includes the private and public key
 * and a seed if it's not provided.
 *
 * The seed is available as the non-enumerable `account.seed` property (see {@link seedToAccount}).
 *
 * @returns A Web3Account object
 * ```ts
 * web3.qrl.accounts.create();
 * {
 * address: 'Q79079E57C5D6A6f4cf9267Af092f5a9196dd8FB6894770f6291A3C79faA5d288504600fa8b2df897F8169F4793faE489a1BaFC2510858798E09937BddFf69052',
 * signTransaction: [Function: signTransaction],
 * sign: [Function: sign],
 * encrypt: [AsyncFunction: encrypt]
 * }
 * ```
 */
export const create = (): Web3Account => {
	const descriptor = newMLDSA87Descriptor();
	const seed = qrlSeedFromBytes(randomBytes(48));
	const extendedSeed = newQrlExtendedSeed(descriptor, seed);
	return seedToAccount(extendedSeed.toBytes());
};

/**
 * Decrypts a v1 keystore JSON, and creates the account.
 *
 * **Performance / threading:** this function is CPU-bound and **blocks the
 * calling thread** for a significant time (~15s at the default
 * `m=262144, t=8`) while it runs Argon2id synchronously. Despite being
 * declared `async` it does not yield the event loop. Callers on a UI thread or
 * a server event loop SHOULD run it in a worker thread (as the QRL wallet
 * does).
 *
 * **Interoperability:** keystores written by go-qrl are accepted, including the `--lightkdf` profile
 * (Argon2id `m = 4096`): on decrypt the memory floor is `ARGON2ID_DECRYPT_MEMORY_MIN` (4096 KiB) instead of
 * the 19456 KiB that {@link encrypt} enforces when *creating* a keystore. `dklen` must be 32.
 *
 * **Errors:** every malformed field is reported before the key derivation runs and without echoing the
 * keystore content or the password: a password that is neither a string nor a `Uint8Array` throws
 * {@link InvalidPasswordError} (an empty password is accepted, as in go-qrl); a missing field or a field
 * of the wrong type throws `Web3ValidatorError`; a non-hex or non-12-byte `cipherparams.iv` throws
 * {@link IVLengthError}; a non-hex or wrong-length `ciphertext` throws {@link KeyStoreDecryptionError};
 * a non-hex or short salt and out-of-range Argon2id parameters throw {@link InvalidKdfError}.
 *
 * @param keystore - the encrypted Keystore object or string to decrypt
 * @param password - The password that was used for encryption
 * @param nonStrict - if true and given a json string, the keystore will be parsed as lowercase (the `Q` of the address label is restored before the label is checked).
 * @returns Returns the decrypted Web3Account object
 * Decrypting argon2id
 *
 * ```ts
 * decrypt({
 *   version: 1,
 *   id: '039e0135-b74c-4b6b-8be7-398a52a70030',
 *   address: 'Q79079e57c5d6a6f4cf9267af092f5a9196dd8fb6894770f6291a3c79faa5d288504600fa8b2df897f8169f4793fae489a1bafc2510858798e09937bddff69052',
 *   crypto: {
 *     ciphertext: 'ef6a98e4915b6138affa96055bdbd6b2a0edcfe8a12fcaf6ae77853604d22c1f975323c36e57fea929cef736977a58274eab20b7355d536be9119dbdc7bc2108befdf5',
 *     cipherparams: { iv: 'f8eaaf8c815653b05091ec99' },
 *     cipher: 'aes-256-gcm',
 *     kdf: 'argon2id',
 *     kdfparams: {
 *       m: 262144,
 *       t: 8,
 *       p: 1,
 *       dklen: 32,
 *       salt: '210d0ec956787d865358ac45716e6dd42e68d48e346d795746509523aeb477dd'
 *     }
 *   }
 * }, '123').then((res) => console.log(util.inspect(res, { depth: null })));
 * >
 * {
 *   address: 'Q79079E57C5D6A6f4cf9267Af092f5a9196dd8FB6894770f6291A3C79faA5d288504600fa8b2df897F8169F4793faE489a1BaFC2510858798E09937BddFf69052',
 *   signTransaction: [Function: signTransaction],
 *   sign: [Function: sign],
 *   encrypt: [AsyncFunction: encrypt]
 * }
 * // res.seed === '0x010000cea755979937e2dc6137c0e51ba0d1eb2a44920cefffb1a860cf194ea7d23d694045fd2c8a72ec5aecf1e7e5bb591ff2' (non-enumerable)
 * ```
 */
export const decrypt = async (
	keystore: KeyStore | string,
	password: string | Uint8Array,
	nonStrict?: boolean,
): Promise<Web3Account> => {
	// The password type is checked before anything else so that a wrong type never reaches a
	// validator whose message would echo the value.
	if (!(isString(password) || password instanceof Uint8Array)) {
		throw new InvalidPasswordError();
	}
	const uint8ArrayPassword = passwordToBytes(password);

	let json: KeyStore;
	if (typeof keystore === 'object') {
		json = keystore;
	} else {
		try {
			json = JSON.parse(nonStrict ? keystore.toLowerCase() : keystore) as KeyStore;
		} catch (error) {
			throw keystoreContainerError('keystore string is not valid JSON', error);
		}
		// `nonStrict` lower-cases the whole document, the `Q` of the address label included. The
		// prefix is restored here, so the label check below can require the upper-case letter
		// go-qrl requires without rejecting every keystore read this way (P4-L-44).
		if (
			nonStrict &&
			isObject(json) &&
			typeof json.address === 'string' &&
			json.address.startsWith('q')
		) {
			json = { ...json, address: `Q${json.address.slice(1)}` };
		}
	}

	validator.validateJSONSchema(keyStoreSchema, json);

	if (json.version !== 1) throw new KeyStoreVersionError();

	// The schema only establishes that `cipher` is a string; the value itself must name the one
	// cipher this keystore format defines, so a foreign keystore fails here with a clear error
	// rather than deep inside the AES-GCM decryption.
	if (json.crypto.cipher !== 'aes-256-gcm') throw new InvalidCipherError(json.crypto.cipher);

	// The hex fields are checked before the KDF runs so that a malformed keystore fails fast
	// with a typed, value-free error. The GCM nonce is exactly 12 bytes; the ciphertext is the
	// 51-byte extended seed followed by the 16-byte authentication tag.
	const initializationVector = keystoreHexToBytes(json.crypto.cipherparams.iv);
	if (initializationVector?.length !== 12) {
		throw new IVLengthError();
	}
	const ciphertext = keystoreHexToBytes(json.crypto.ciphertext);
	if (ciphertext?.length !== SEED_BYTES + GCM_TAG_BYTES) {
		throw new KeyStoreDecryptionError();
	}

	if (json.crypto.kdf !== 'argon2id') {
		throw new InvalidKdfError();
	}
	const { kdfparams } = json.crypto;
	// Bound the untrusted KDF parameters from the keystore JSON before deriving the key, to
	// prevent maliciously large memory/time costs. The `decrypt` profile accepts go-qrl's
	// `--lightkdf` memory parameter (m = 4096) that `encrypt` would refuse to create.
	validateArgon2idParams(kdfparams, 'decrypt');
	// go-qrl stores the salt as unprefixed hex; a byte array is accepted for keystores built in
	// JavaScript. Both forms are normalized before being handed to Argon2.
	const uint8ArraySalt =
		typeof kdfparams.salt === 'string'
			? keystoreHexToBytes(kdfparams.salt)
			: bytesToUint8Array(kdfparams.salt);
	if (uint8ArraySalt === undefined) {
		throw new InvalidKdfError('Argon2id salt must be a hex string or a byte array');
	}
	validateArgon2idSalt(uint8ArraySalt);
	const derivedKey = argon2idSync(
		uint8ArrayPassword,
		uint8ArraySalt,
		kdfparams.t,
		kdfparams.m,
		kdfparams.p,
		kdfparams.dklen,
	);

	let seed: Uint8Array;
	try {
		seed = await createDecipheriv(ciphertext, derivedKey, initializationVector);
	} catch {
		// AES-GCM authentication failed. A wrong password and a tampered ciphertext or IV are
		// indistinguishable by construction, so one typed error covers both instead of the
		// WebCrypto `DOMException` leaking out.
		throw new KeyStoreDecryptionError();
	}

	const account = seedToAccount(seed);

	// Parity with go-qrl (accounts/keystore/passphrase.go GetKey): confirm the address derived
	// from the decrypted seed matches the address recorded in the keystore. This is a local sanity
	// check on the (unauthenticated) `address` label — it does NOT bind metadata as GCM AAD, so it
	// keeps keystores interoperable with go-qrl (see C18 explainer). The `Q` prefix is compared as
	// it is (go-qrl requires the upper-case letter, so `X…`, `q…` or `0x…` labels are mismatches)
	// and the hex body case-insensitively, because the stored address is lower-cased while a
	// derived address is checksum-cased (P4-L-44).
	if (
		!json.address.startsWith('Q') ||
		json.address.slice(1).toLowerCase() !== account.address.slice(1).toLowerCase()
	) {
		throw new KeyStoreMismatchError(json.address, account.address);
	}

	return account;
};
