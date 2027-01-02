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

import { Web3BaseWallet, Web3BaseWalletAccount, KeyStore } from '@theqrl/web3-types';
import { bytesToHex } from '@theqrl/web3-utils';
import { isNullish, isObject, Web3ValidatorError } from '@theqrl/web3-validator';
import { keystoreContainerError } from './keystore_utils.js';
import { WebStorage } from './types.js';

type BrowserError = { code: number; name: string };

/**
 * The typed error for a value handed to {@link Wallet.add} that is neither a seed nor an account
 * object. Its message never includes the value (I-6).
 */
const invalidWalletAccountError = (): Web3ValidatorError =>
	new Web3ValidatorError([
		{
			keyword: 'type',
			instancePath: '',
			schemaPath: '#/type',
			params: {},
			message:
				'account must be a 51-byte extended seed (0x-prefixed hex string or byte array) or an account object with a string address',
		},
	]);

/**
 * Wallet is an in memory `wallet` that can hold multiple accounts.
 * These accounts can be used when using web3.qrl.sendTransaction().
 *
 * Account objects carry their seed as a non-enumerable `seed` property, so it is readable as
 * `wallet[0].seed` but never shows up in `console.log`, spreads or `JSON.stringify` output.
 *
 * ### Parameters
 *  Web3AccountProvider - AccountProvider for the wallet
 *
 * ```ts
 * import Web3 from '@theqrl/web3';
 * const web3 = new Web3("https://localhost:8454")
 * web3.qrl.accounts.wallet
 * > Wallet(0) [
 *   _accountProvider: {
 *     create: [Function: createWithContext],
 *     seedToAccount: [Function: seedToAccountWithContext],
 *     decrypt: [Function: decryptWithContext]
 *   },
 *   _addressMap: Map(0) {},
 *   _defaultKeyName: 'web3js_wallet'
 * ]
 * ```
 */
export class Wallet<
	T extends Web3BaseWalletAccount = Web3BaseWalletAccount,
> extends Web3BaseWallet<T> {
	private readonly _addressMap = new Map<string, number>();
	private readonly _defaultKeyName = 'web3js_wallet';

	/**
	 * Get the storage object of the browser
	 *
	 * @returns the storage
	 */
	public static getStorage(): WebStorage | undefined {
		let storage: WebStorage | undefined;

		try {
			storage = window.localStorage;
			const x = '__storage_test__';
			storage.setItem(x, x);
			storage.removeItem(x);

			return storage;
		} catch (e: unknown) {
			return (e as BrowserError) &&
				// everything except Firefox
				((e as BrowserError).code === 22 ||
					// Firefox
					(e as BrowserError).code === 1014 ||
					// test name field too, because code might not be present
					// everything except Firefox
					(e as BrowserError).name === 'QuotaExceededError' ||
					// Firefox
					(e as BrowserError).name === 'NS_ERROR_DOM_QUOTA_REACHED') &&
				// acknowledge QuotaExceededError only if there's something already stored
				!isNullish(storage) &&
				storage.length !== 0
				? storage
				: undefined;
		}
	}
	/**
	 * Generates one or more accounts in the wallet. If wallets already exist they will not be overridden.
	 *
	 * @param numberOfAccounts - Number of accounts to create. Leave empty to create an empty wallet.
	 * @returns The wallet
	 * ```ts
	 * web3.qrl.accounts.wallet.create(2)
	 * > Wallet(2) [
	 *   {
	 *     address: 'Qda17b2C1C41186E677394991D6734D602F9b1Cfd086Ce7eD332cFD15F380DccE9b4fB45977CDBbfD6aecA449bd2d7F238849b40c53DD80477043dEC647888172',
	 *     signTransaction: [AsyncFunction (anonymous)],
	 *     sign: [Function: sign],
	 *     encrypt: [AsyncFunction: encrypt]
	 *   },
	 *   {
	 *     address: 'Q2aE20cb0bc8c841722b067a438f151754d843d9afE5b8Cb836187011D998A89E643822Fd20271285EDD5a457e4be02e420F723945DF6f24b9A1021896eA2368E',
	 *     signTransaction: [AsyncFunction (anonymous)],
	 *     sign: [Function: sign],
	 *     encrypt: [AsyncFunction: encrypt]
	 *   },
	 *   _accountProvider: {
	 *     create: [Function: createWithContext],
	 *     seedToAccount: [Function: seedToAccountWithContext],
	 *     decrypt: [Function: decryptWithContext]
	 *   },
	 *   _addressMap: Map(2) {
	 *     'Qda17b2c1c41186e677394991d6734d602f9b1cfd086ce7ed332cfd15f380dcce9b4fb45977cdbbfd6aeca449bd2d7f238849b40c53dd80477043dec647888172' => 0,
	 *     'Q2ae20cb0bc8c841722b067a438f151754d843d9afe5b8cb836187011d998a89e643822fd20271285edd5a457e4be02e420f723945df6f24b9a1021896ea2368e' => 1
	 *   },
	 *   _defaultKeyName: 'web3js_wallet'
	 * ]
	 *
	 * ```
	 */

	public create(numberOfAccounts: number) {
		for (let i = 0; i < numberOfAccounts; i += 1) {
			this.add(this._accountProvider.create());
		}

		return this;
	}

	/**
	 * Adds an account using a seed or account object to the wallet.
	 *
	 * @param account - A 51-byte extended seed (`0x`-prefixed hex string or `Uint8Array`) or account object
	 * @returns The wallet
	 * @throws Web3ValidatorError when `account` is neither a seed nor an object with a string `address`
	 * (`null`, `{}`, a number); a malformed seed is rejected by the account provider (`InvalidSeedError`,
	 * `SeedLengthError`).
	 *
	 * ```ts
	 * web3.qrl.accounts.wallet.add('0x010000c902ea9bbf1dd51aaa2ee9bed126aba921f6a6afac9cf09a21f3d915b057bace6787a894a71d1d103992aca0a6a4250c');
	 * > Wallet(1) [
	 *   {
	 *     address: 'Q00C9D5bf97f63945f1BbcD69FC72115FDBe0687F5eACB11d523EB17C72f5a8cB512A2da628b3Cb7128Bf9394a993f3BB733A9AF332a04BeA0395943B7aCA772a',
	 *     signTransaction: [AsyncFunction (anonymous)],
	 *     sign: [Function: sign],
	 *     encrypt: [AsyncFunction: encrypt]
	 *   },
	 *   _accountProvider: {
	 *     create: [Function: createWithContext],
	 *     seedToAccount: [Function: seedToAccountWithContext],
	 *     decrypt: [Function: decryptWithContext]
	 *   },
	 *   _addressMap: Map(1) { 'Q00c9d5bf97f63945f1bbcd69fc72115fdbe0687f5eacb11d523eb17c72f5a8cb512a2da628b3cb7128bf9394a993f3bb733a9af332a04bea0395943b7aca772a' => 0 },
	 *   _defaultKeyName: 'web3js_wallet'
	 * ]
	 * ```
	 */
	public add(account: T | string | Uint8Array): this {
		if (typeof account === 'string') {
			return this.add(this._accountProvider.seedToAccount(account));
		}
		if (account instanceof Uint8Array) {
			// A byte-array seed takes the same provider entry point as a hex seed, so the provider's
			// seed policy and typed errors apply to both spellings (I-6).
			return this.add(this._accountProvider.seedToAccount(bytesToHex(account)));
		}
		const candidate: unknown = account;
		if (!isObject(candidate) || typeof candidate.address !== 'string') {
			// `null`, a number, `{}` or an object without an address used to die with a raw
			// `TypeError` in the address bookkeeping below (I-6).
			throw invalidWalletAccountError();
		}
		let index = this.length;
		const existAccount = this.get(account.address);
		if (existAccount) {
			console.warn(`Account Q${account.address.slice(1).toLowerCase()} already exists.`);
			index = this._addressMap.get(account.address.toLowerCase()) ?? index;
		}
		this._addressMap.set(account.address.toLowerCase(), index);
		this[index] = account;

		return this;
	}
	/**
	 * Get the account of the wallet with either the index or public address.
	 *
	 * @param addressOrIndex - A string of the address or number index within the wallet.
	 * @returns The account object or undefined if the account doesn't exist
	 */

	public get(addressOrIndex: string | number): T | undefined {
		if (typeof addressOrIndex === 'string') {
			const index = this._addressMap.get(addressOrIndex.toLowerCase());

			if (!isNullish(index)) {
				return this[index];
			}

			return undefined;
		}

		return this[addressOrIndex];
	}

	/**
	 * Removes an account from the wallet.
	 *
	 * @param addressOrIndex - The account address, or index in the wallet.
	 * @returns true if the wallet was removed. false if it couldn't be found.
	 * ```ts
	 * web3.qrl.accounts.wallet.add('0x010000c902ea9bbf1dd51aaa2ee9bed126aba921f6a6afac9cf09a21f3d915b057bace6787a894a71d1d103992aca0a6a4250c');
	 *
	 * web3.qrl.accounts.wallet.remove('Q00C9D5bf97f63945f1BbcD69FC72115FDBe0687F5eACB11d523EB17C72f5a8cB512A2da628b3Cb7128Bf9394a993f3BB733A9AF332a04BeA0395943B7aCA772a');
	 * > true
	 * web3.qrl.accounts.wallet
	 * > Wallet(0) [
	 * _accountProvider: {
	 *   create: [Function: createWithContext],
	 *   seedToAccount: [Function: seedToAccountWithContext],
	 *   decrypt: [Function: decryptWithContext]
	 * },
	 * _addressMap: Map(0) {},
	 * _defaultKeyName: 'web3js_wallet'
	 * ]
	 * ```
	 */
	public remove(addressOrIndex: string | number): boolean {
		if (typeof addressOrIndex === 'string') {
			const index = this._addressMap.get(addressOrIndex.toLowerCase());
			if (isNullish(index)) {
				return false;
			}
			this.splice(index, 1);
			this._rebuildAddressMap();

			return true;
		}

		if (this[addressOrIndex]) {
			this.splice(addressOrIndex, 1);
			this._rebuildAddressMap();
			return true;
		}

		return false;
	}

	/**
	 * Rebuilds the address-to-index map from the current array contents.
	 * Must be called after any operation (e.g. splice) that shifts account
	 * indices, so that lookups by address keep resolving to the right account.
	 */
	private _rebuildAddressMap(): void {
		this._addressMap.clear();
		for (let i = 0; i < this.length; i += 1) {
			const account = this[i];
			if (!isNullish(account)) {
				this._addressMap.set(account.address.toLowerCase(), i);
			}
		}
	}

	/**
	 * Securely empties the wallet and removes all its accounts.
	 * Use this with *caution as it will remove all accounts stored in local wallet.
	 *
	 * @returns The wallet object
	 * ```ts
	 *
	 * web3.qrl.accounts.wallet.clear();
	 * > Wallet(0) [
	 * _accountProvider: {
	 *   create: [Function: createWithContext],
	 *   seedToAccount: [Function: seedToAccountWithContext],
	 *   decrypt: [Function: decryptWithContext]
	 * },
	 * _addressMap: Map(0) {},
	 * _defaultKeyName: 'web3js_wallet'
	 * ]
	 * ```
	 */
	public clear() {
		this._addressMap.clear();

		// Setting length clears the Array in JS.
		this.length = 0;

		return this;
	}

	/**
	 * Encrypts all wallet accounts to an array of encrypted keystore v1 objects.
	 *
	 * @param password - The password which will be used for encryption
	 * @param options - encryption options
	 * @returns An array of the encrypted keystore v1.
	 *
	 * ```ts
	 * web3.qrl.accounts.wallet.add('0x010000cea755979937e2dc6137c0e51ba0d1eb2a44920cefffb1a860cf194ea7d23d694045fd2c8a72ec5aecf1e7e5bb591ff2');
	 * web3.qrl.accounts.wallet.encrypt("123").then((res) => console.log(util.inspect(res, { depth: null })));
	 * >
	 * [
	 *   {
	 *     version: 1,
	 *     id: '039e0135-b74c-4b6b-8be7-398a52a70030',
	 *     address: 'Q79079e57c5d6a6f4cf9267af092f5a9196dd8fb6894770f6291a3c79faa5d288504600fa8b2df897f8169f4793fae489a1bafc2510858798e09937bddff69052',
	 *     crypto: {
	 *       ciphertext: 'ef6a98e4915b6138affa96055bdbd6b2a0edcfe8a12fcaf6ae77853604d22c1f975323c36e57fea929cef736977a58274eab20b7355d536be9119dbdc7bc2108befdf5',
	 *       cipherparams: { iv: 'f8eaaf8c815653b05091ec99' },
	 *       cipher: 'aes-256-gcm',
	 *       kdf: 'argon2id',
	 *       kdfparams: {
	 *         m: 262144,
	 *         t: 8,
	 *         p: 1,
	 *         dklen: 32,
	 *         salt: '210d0ec956787d865358ac45716e6dd42e68d48e346d795746509523aeb477dd'
	 *       }
	 *     }
	 *   }
	 * ]
	 * ```
	 */
	public async encrypt(
		password: string,
		options?: Record<string, unknown> | undefined,
	): Promise<KeyStore[]> {
		return Promise.all(this.map(async (account: T) => account.encrypt(password, options)));
	}

	/**
	 * Decrypts keystore v1 objects.
	 *
	 * @param encryptedWallets - An array of encrypted keystore v1 objects to decrypt
	 * @param password - The password to encrypt with
	 * @param options - decrypt options for the wallets
	 * @returns The decrypted wallet object
	 *
	 * Anything other than an array is rejected with a `Web3ValidatorError` before any keystore is
	 * touched.
	 *
	 * ```ts
	 * web3.qrl.accounts.wallet.decrypt([
	 *   {
	 *     version: 1,
	 *     id: '039e0135-b74c-4b6b-8be7-398a52a70030',
	 *     address: 'Q79079e57c5d6a6f4cf9267af092f5a9196dd8fb6894770f6291a3c79faa5d288504600fa8b2df897f8169f4793fae489a1bafc2510858798e09937bddff69052',
	 *     crypto: {
	 *       ciphertext: 'ef6a98e4915b6138affa96055bdbd6b2a0edcfe8a12fcaf6ae77853604d22c1f975323c36e57fea929cef736977a58274eab20b7355d536be9119dbdc7bc2108befdf5',
	 *       cipherparams: { iv: 'f8eaaf8c815653b05091ec99' },
	 *       cipher: 'aes-256-gcm',
	 *       kdf: 'argon2id',
	 *       kdfparams: {
	 *         m: 262144,
	 *         t: 8,
	 *         p: 1,
	 *         dklen: 32,
	 *         salt: '210d0ec956787d865358ac45716e6dd42e68d48e346d795746509523aeb477dd'
	 *       }
	 *     }
	 *   }
	 * ], "123").then((res) => console.log(util.inspect(res, { depth: null })));
	 * >
	 * Wallet(1) [
	 *   {
	 *     address: 'Q79079E57C5D6A6f4cf9267Af092f5a9196dd8FB6894770f6291A3C79faA5d288504600fa8b2df897F8169F4793faE489a1BaFC2510858798E09937BddFf69052',
	 *     signTransaction: [AsyncFunction (anonymous)],
	 *     sign: [Function: sign],
	 *     encrypt: [AsyncFunction: encrypt]
	 *   },
	 *   _accountProvider: {
	 *     create: [Function: createWithContext],
	 *     seedToAccount: [Function: seedToAccountWithContext],
	 *     decrypt: [Function: decryptWithContext]
	 *   },
	 *   _addressMap: Map(1) { 'Q79079e57c5d6a6f4cf9267af092f5a9196dd8fb6894770f6291a3c79faa5d288504600fa8b2df897f8169f4793fae489a1bafc2510858798e09937bddff69052' => 0 },
	 *   _defaultKeyName: 'web3js_wallet'
	 * ]
	 * ```
	 */
	public async decrypt(
		encryptedWallets: KeyStore[],
		password: string,
		options?: Record<string, unknown> | undefined,
	) {
		if (!Array.isArray(encryptedWallets)) {
			throw keystoreContainerError('encrypted wallets must be an array of keystore objects');
		}
		const results = await Promise.all(
			encryptedWallets.map(async (wallet: KeyStore) =>
				this._accountProvider.decrypt(wallet, password, options),
			),
		);
		for (const res of results) {
			this.add(res);
		}
		return this;
	}

	/**
	 * Stores the wallet encrypted and as string in local storage.
	 * **__NOTE:__** Browser only
	 *
	 * @param password - The password to encrypt the wallet
	 * @param keyName - (optional) The key used for the local storage position, defaults to `"web3js_wallet"`.
	 * @param options - (optional) encryption options
	 * @returns Will return boolean value true if saved properly
	 * ```ts
	 * web3.qrl.accounts.wallet.save('test#!$');
	 * >true
	 * ```
	 */
	public async save(
		password: string,
		keyName?: string,
		options?: Record<string, unknown> | undefined,
	) {
		const storage = Wallet.getStorage();

		if (!storage) {
			throw new Error('Local storage not available.');
		}

		storage.setItem(
			keyName ?? this._defaultKeyName,
			JSON.stringify(await this.encrypt(password, options)),
		);

		return true;
	}

	/**
	 * Loads a wallet from local storage and decrypts it.
	 * **__NOTE:__** Browser only
	 *
	 * The stored value must be the JSON array of keystores written by {@link Wallet.save}. A value
	 * that is not valid JSON, or that is not an array, is rejected with a `Web3ValidatorError`
	 * (the stored content is not included in the message); a stored `null` loads an empty wallet.
	 *
	 * @param password - The password to decrypt the wallet.
	 * @param keyName - (optional)The key used for local storage position, defaults to `web3js_wallet"`
	 * @returns Returns the wallet object
	 *
	 * ```ts
	 * web3.qrl.accounts.wallet.save('test#!$');
	 * > true
	 * web3.qrl.accounts.wallet.load('test#!$');
	 * > Wallet(1) [
	 *   {
	 *     address: 'Q79079E57C5D6A6f4cf9267Af092f5a9196dd8FB6894770f6291A3C79faA5d288504600fa8b2df897F8169F4793faE489a1BaFC2510858798E09937BddFf69052',
	 *     signTransaction: [AsyncFunction (anonymous)],
	 *     sign: [Function: sign],
	 *     encrypt: [AsyncFunction: encrypt]
	 *   },
	 *   _accountProvider: {
	 *     create: [Function: createWithContext],
	 *     seedToAccount: [Function: seedToAccountWithContext],
	 *     decrypt: [Function: decryptWithContext]
	 *   },
	 *   _addressMap: Map(1) { 'Q79079e57c5d6a6f4cf9267af092f5a9196dd8fb6894770f6291a3c79faa5d288504600fa8b2df897f8169f4793fae489a1bafc2510858798e09937bddff69052' => 0 },
	 *   _defaultKeyName: 'web3js_wallet'
	 * ]
	 * ```
	 */
	public async load(password: string, keyName?: string) {
		const storage = Wallet.getStorage();

		if (!storage) {
			throw new Error('Local storage not available.');
		}

		const key = keyName ?? this._defaultKeyName;
		const keystore = storage.getItem(key);

		if (keystore) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(keystore);
			} catch (error) {
				throw keystoreContainerError(`stored wallet "${key}" is not valid JSON`, error);
			}
			// A stored `null` is an empty slot. Anything else must be the array written by
			// `save`; `decrypt` rejects other shapes with a typed error instead of a `TypeError`.
			if (!isNullish(parsed)) {
				if (!Array.isArray(parsed)) {
					throw keystoreContainerError(
						`stored wallet "${key}" must be a JSON array of keystore objects`,
					);
				}
				await this.decrypt(parsed as KeyStore[], password);
			}
		}

		return this;
	}
}
